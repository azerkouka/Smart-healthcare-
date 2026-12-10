"""Authentification gRPC par JWT (métadonnée `authorization: Bearer …`).

Le service de télémétrie n'est appelé que par la plateforme (orchestrateur, tableau de bord,
téléconsultation, capteur) : rôles SYSTEME, MEDECIN ou ADMIN. Le health-check standard et la
réflexion restent publics, pour la supervision et l'outillage (grpcurl list/describe).
Sans JWT_SECRET, l'intercepteur est inactif (développement, tests historiques).
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

import grpc
import jwt

AUDIENCE = "smart-healthcare"
EMETTEURS = ("smart-healthcare-auth", "smart-healthcare-service")
ROLES_AUTORISES = ("SYSTEME", "MEDECIN", "ADMIN")
METHODES_PUBLIQUES = ("/grpc.health.v1.Health/", "/grpc.reflection.")


def jeton_service(secret: str | None, nom: str) -> str | None:
    """Jeton SYSTEME de 5 minutes, signé localement (secret partagé), pour les appels sortants."""
    if not secret:
        return None
    maintenant = datetime.now(timezone.utc)
    return jwt.encode({"iss": "smart-healthcare-service", "aud": AUDIENCE, "sub": f"service:{nom}", "role": "SYSTEME",
                       "iat": maintenant, "exp": maintenant + timedelta(minutes=5)}, secret, algorithm="HS256")


def _refus(handler, code: grpc.StatusCode, message: str):
    """Gestionnaire du même type que la méthode visée, qui rejette l'appel."""
    async def unaire(_requete, contexte):
        await contexte.abort(code, message)

    async def flux_sortant(_requete, contexte):
        await contexte.abort(code, message)
        yield  # pragma: no cover

    if handler.request_streaming and handler.response_streaming:
        return grpc.stream_stream_rpc_method_handler(flux_sortant, handler.request_deserializer, handler.response_serializer)
    if handler.request_streaming:
        return grpc.stream_unary_rpc_method_handler(unaire, handler.request_deserializer, handler.response_serializer)
    if handler.response_streaming:
        return grpc.unary_stream_rpc_method_handler(flux_sortant, handler.request_deserializer, handler.response_serializer)
    return grpc.unary_unary_rpc_method_handler(unaire, handler.request_deserializer, handler.response_serializer)


class IntercepteurJwt(grpc.aio.ServerInterceptor):
    def __init__(self, secret: str | None) -> None:
        self.secret = secret

    async def intercept_service(self, continuation, details):
        handler = await continuation(details)
        if not self.secret or handler is None or details.method.startswith(METHODES_PUBLIQUES):
            return handler
        entete = dict(details.invocation_metadata or ()).get("authorization", "")
        if not entete.lower().startswith("bearer "):
            return _refus(handler, grpc.StatusCode.UNAUTHENTICATED, "jeton JWT absent (métadonnée authorization)")
        try:
            claims = jwt.decode(entete[7:].strip(), self.secret, algorithms=["HS256"], audience=AUDIENCE, leeway=30)
        except jwt.InvalidTokenError as e:
            return _refus(handler, grpc.StatusCode.UNAUTHENTICATED, f"jeton invalide ({e.__class__.__name__})")
        if claims.get("iss") not in EMETTEURS or claims.get("role") not in ROLES_AUTORISES:
            return _refus(handler, grpc.StatusCode.PERMISSION_DENIED, "télémétrie réservée à la plateforme et aux soignants")
        return handler
