"""Service d'authentification : uvicorn --factory app.main:creer_application

  POST /auth/login          identifiant + mot de passe → JWT (8 h)
  GET  /auth/verify         utilisé par la Gateway Nginx (auth_request) : 200 + X-User-* ou 401
  GET  /auth/me             identité du porteur du jeton
  POST /auth/jeton-service  identifiants client → jeton SYSTEME (outillage : grpcurl, scripts)
  GET  /auth/comptes-demo   comptes de démonstration (page de connexion)
"""
from __future__ import annotations

import json
import logging
import os
import time
from collections import defaultdict, deque
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from urllib.parse import parse_qs, urlsplit

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, Field
from sqlalchemy import create_engine, text
from sqlalchemy.orm import sessionmaker

from . import comptes, jetons

journal = logging.getLogger("auth")
DUREE_JETON = timedelta(hours=8)
DUREE_JETON_SERVICE = timedelta(minutes=5)
ECHECS_MAX, FENETRE_ECHECS_S = 5, 60


class Connexion(BaseModel):
    username: str = Field(min_length=1, max_length=60)
    password: str = Field(min_length=1, max_length=200)


class DemandeJetonService(BaseModel):
    clientId: str
    clientSecret: str


def _probleme(statut: int, code: str, titre: str, detail: str, entetes: dict | None = None) -> JSONResponse:
    return JSONResponse({"type": f"https://smart-healthcare.local/erreurs/{code}", "title": titre, "status": statut,
                         "detail": detail}, status_code=statut, media_type="application/problem+json", headers=entetes)


def _jeton_de_la_requete(request: Request) -> str | None:
    """Authorization: Bearer …, ou paramètre ?token= / ?access_token= (convention SignalR) : les WebSocket
    et EventSource du navigateur ne peuvent pas envoyer d'en-tête. Derrière la Gateway, l'URI d'origine
    arrive dans X-Original-URI."""
    entete = request.headers.get("authorization", "")
    if entete.lower().startswith("bearer "):
        return entete[7:].strip()
    uri = request.headers.get("x-original-uri") or str(request.url)
    parametres = parse_qs(urlsplit(uri).query)
    return (parametres.get("token") or parametres.get("access_token") or [None])[0]


def creer_application(database_url: str | None = None, secret: str | None = None) -> FastAPI:
    logging.basicConfig(level=os.getenv("LOG_LEVEL", "INFO"), format="%(message)s")
    url = database_url or os.getenv("DATABASE_URL", "sqlite://")
    if url.startswith("postgresql://"):
        url = "postgresql+psycopg://" + url.removeprefix("postgresql://")
    secret = secret or os.getenv("JWT_SECRET") or ""
    if len(secret) < 32:
        raise RuntimeError("JWT_SECRET doit contenir au moins 32 caractères")
    clients_service = dict(c.split(":", 1) for c in os.getenv("CLIENTS_SERVICE", "outil-demo:demo-secret-outillage").split(",") if ":" in c)
    echecs: dict[str, deque] = defaultdict(deque)

    @asynccontextmanager
    async def cycle(app: FastAPI):
        if url.startswith("sqlite"):
            from sqlalchemy.pool import StaticPool
            moteur = create_engine(url, connect_args={"check_same_thread": False}, poolclass=StaticPool)
        else:
            moteur = create_engine(url, pool_pre_ping=True)
            for essai in range(20):                       # attente de PostgreSQL au démarrage
                try:
                    with moteur.connect() as cx:
                        cx.execute(text("SELECT 1"))
                    break
                except Exception:  # noqa: BLE001
                    time.sleep(2)
        comptes.Base.metadata.create_all(moteur)
        app.state.sessions = sessionmaker(bind=moteur)
        with app.state.sessions() as s:
            n = comptes.initialiser(s)
        journal.info(json.dumps({"service": "auth", "message": f"Service d'authentification prêt ({n} comptes de démo créés)"}))
        yield
        moteur.dispose()

    app = FastAPI(title="Service d'authentification", version="1.0.0", lifespan=cycle,
                  docs_url="/auth/docs", openapi_url="/auth/openapi.json")

    @app.post("/auth/login", tags=["Authentification"])
    def connexion(demande: Connexion):
        # Anti force brute : 5 échecs par minute et par identifiant
        tentatives = echecs[demande.username]
        while tentatives and tentatives[0] < time.monotonic() - FENETRE_ECHECS_S:
            tentatives.popleft()
        if len(tentatives) >= ECHECS_MAX:
            return _probleme(429, "trop-de-tentatives", "Trop de tentatives",
                             "Trop d'échecs de connexion : réessayez dans une minute", {"Retry-After": str(FENETRE_ECHECS_S)})
        with app.state.sessions() as s:
            u = comptes.authentifier(s, demande.username, demande.password)
        if u is None:
            tentatives.append(time.monotonic())
            return _probleme(401, "identifiants-invalides", "Identifiants invalides", "Identifiant ou mot de passe incorrect")
        tentatives.clear()
        jeton = jetons.emettre(secret, sujet=u.username, role=u.role, duree=DUREE_JETON, nom=u.nom_affiche,
                               patient_id=u.patient_id, medecin_id=u.medecin_id)
        journal.info(json.dumps({"service": "auth", "message": "Connexion réussie", "utilisateur": u.username, "role": u.role}))
        return {"accessToken": jeton, "tokenType": "Bearer", "expireDans": int(DUREE_JETON.total_seconds()),
                "utilisateur": {"username": u.username, "role": u.role, "nom": u.nom_affiche,
                                "patientId": u.patient_id, "medecinId": u.medecin_id}}

    @app.get("/auth/verify", tags=["Authentification"], summary="Contrôle d'accès de la Gateway (auth_request)")
    def verification(request: Request):
        jeton = _jeton_de_la_requete(request)
        if not jeton:
            return Response(status_code=401, headers={"WWW-Authenticate": 'Bearer realm="smart-healthcare"'})
        try:
            c = jetons.verifier(secret, jeton)
        except jetons.JetonInvalide as e:
            # En-têtes HTTP en ASCII uniquement (RFC 6750) : pas de message accentué ici
            motif = "expired" if "expiré" in str(e) else "invalid"
            return Response(status_code=401, headers={"WWW-Authenticate": f'Bearer error="invalid_token", error_description="{motif}"'})
        # La Gateway transmet ces en-têtes aux services (traçabilité). Les services revérifient le jeton eux-mêmes.
        return Response(status_code=200, headers={"X-User-Id": c["sub"], "X-User-Role": c["role"],
                                                  "X-Patient-Id": c.get("patientId", ""), "X-Medecin-Id": c.get("medecinId", "")})

    @app.get("/auth/me", tags=["Authentification"])
    def moi(request: Request):
        jeton = _jeton_de_la_requete(request)
        try:
            c = jetons.verifier(secret, jeton or "")
        except jetons.JetonInvalide as e:
            return _probleme(401, "non-authentifie", "Non authentifié", str(e))
        return {"username": c["sub"], "role": c["role"], "nom": c.get("nom"), "patientId": c.get("patientId"),
                "medecinId": c.get("medecinId"), "expire": datetime.fromtimestamp(c["exp"], timezone.utc).isoformat()}

    @app.post("/auth/jeton-service", tags=["Authentification"], summary="Jeton SYSTEME pour l'outillage (grpcurl, scripts)")
    def jeton_service(demande: DemandeJetonService):
        if clients_service.get(demande.clientId) != demande.clientSecret:
            return _probleme(401, "client-invalide", "Client invalide", "Identifiants client incorrects")
        return {"accessToken": jetons.emettre(secret, sujet=f"service:{demande.clientId}", role="SYSTEME",
                                              duree=DUREE_JETON_SERVICE, emetteur=jetons.EMETTEUR_SERVICES),
                "tokenType": "Bearer", "expireDans": int(DUREE_JETON_SERVICE.total_seconds())}

    @app.get("/auth/comptes-demo", tags=["Démonstration"], summary="Comptes de démonstration (mot de passe commun)")
    def comptes_demo():
        return {"motDePasse": comptes.MOT_DE_PASSE_DEMO,
                "comptes": [{"username": u, "role": r, "nom": n} for u, r, n, *_ in comptes.COMPTES_DEMO]}

    @app.get("/auth/health", tags=["Supervision"])
    def sante():
        with app.state.sessions() as s:
            s.execute(text("SELECT 1"))
        return {"statut": "UP", "service": "auth", "baseDeDonnees": "UP"}

    return app
