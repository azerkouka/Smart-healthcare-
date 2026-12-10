"""JWT de l'orchestrateur.

- Appels SORTANTS : chaque appel vers un service porte un jeton de service (rôle SYSTEME, 5 min),
  signé localement avec le secret partagé.
- Appels ENTRANTS : l'API est réservée aux soignants (suivi des workflows, déclenchement manuel) ;
  le webhook de fin de téléconsultation est réservé aux services (SYSTEME).
  EventSource (SSE) ne peut pas envoyer d'en-tête : le jeton est accepté en paramètre ?token=.
Sans JWT_SECRET : authentification désactivée (développement, tests historiques).
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

import jwt
from fastapi import HTTPException, Request, status

AUDIENCE = "smart-healthcare"
EMETTEURS = ("smart-healthcare-auth", "smart-healthcare-service")


@dataclass(frozen=True)
class Utilisateur:
    sujet: str
    role: str
    patient_id: str | None = None
    medecin_id: str | None = None


def jeton_service(secret: str | None, nom: str = "orchestrateur") -> str | None:
    if not secret:
        return None
    m = datetime.now(timezone.utc)
    return jwt.encode({"iss": "smart-healthcare-service", "aud": AUDIENCE, "sub": f"service:{nom}", "role": "SYSTEME",
                       "iat": m, "exp": m + timedelta(minutes=5)}, secret, algorithm="HS256")


def utilisateur_courant(request: Request) -> Utilisateur | None:
    secret = request.app.state.config.jwt_secret
    if not secret:
        return None
    entete = request.headers.get("authorization", "")
    jeton = entete[7:].strip() if entete.lower().startswith("bearer ") else request.query_params.get("token")
    if not jeton:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Jeton JWT absent", {"WWW-Authenticate": "Bearer"})
    try:
        c = jwt.decode(jeton, secret, algorithms=["HS256"], audience=AUDIENCE, leeway=30)
    except jwt.InvalidTokenError:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Jeton invalide ou expiré", {"WWW-Authenticate": "Bearer"}) from None
    if c.get("iss") not in EMETTEURS:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Émetteur du jeton non reconnu")
    return Utilisateur(c["sub"], c.get("role", ""), c.get("patientId"), c.get("medecinId"))


def exiger(request: Request, *roles: str) -> Utilisateur | None:
    u = utilisateur_courant(request)
    if u is not None and u.role not in roles:
        raise HTTPException(status.HTTP_403_FORBIDDEN, f"Action réservée aux rôles {', '.join(roles)}")
    return u
