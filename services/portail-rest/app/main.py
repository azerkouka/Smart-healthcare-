"""Point d'entrée : uvicorn --factory app.main:creer_application"""
from __future__ import annotations

import asyncio
import logging
import time
from contextlib import asynccontextmanager

from fastapi import FastAPI
from sqlalchemy import text
from sqlalchemy.exc import OperationalError

from . import erreurs, journal, seed
from .config import Config
from .db import Base, creer_moteur, fabrique_sessions
from .horloge import Horloge
from .journal import MiddlewareCorrelation
from .routes import ambulances, patients, referentiel, rendez_vous, sante

log = logging.getLogger("portail")

DESCRIPTION = """
API REST du portail patient : créneaux, rendez-vous, profil, ordonnances et déclenchement d'ambulance.

* Erreurs au format **RFC 9457** (`application/problem+json`).
* Listes **paginées** (`page` commence à 1, `taille` ≤ 100).
* `X-Correlation-Id` accepté sur toutes les routes et renvoyé dans la réponse.
* `Idempotency-Key` sur les créations : rejouer la même clé renvoie la ressource existante.

Contrat de référence : `contracts/rest/portail-rdv.openapi.yaml`.
"""

ETIQUETTES = [{"name": n} for n in
              ("Créneaux", "Rendez-vous", "Patients", "Ordonnances", "Ambulances", "Médecins", "Supervision")]


def _attendre_base(moteur, tentatives: int = 20, delai_s: float = 2.0) -> None:
    for essai in range(1, tentatives + 1):
        try:
            with moteur.connect() as cx:
                cx.execute(text("SELECT 1"))
            return
        except OperationalError as e:
            log.warning("Base indisponible (essai %d/%d) : %s", essai, tentatives, e.__class__.__name__)
            time.sleep(delai_s)
    raise RuntimeError("Base de données injoignable")


def creer_application(config: Config | None = None, horloge: Horloge | None = None) -> FastAPI:
    config = config or Config.depuis_environnement()
    journal.configurer(config.niveau_log)

    @asynccontextmanager
    async def cycle_de_vie(app: FastAPI):
        moteur = creer_moteur(config.database_url)
        _attendre_base(moteur)
        # Schéma géré par SQLAlchemy (création si absent) : suffisant pour ce service de démo
        Base.metadata.create_all(moteur)
        app.state.sessions = fabrique_sessions(moteur)
        tache_planning = None
        if config.donnees_demo:
            with app.state.sessions() as session:
                seed.initialiser(session, app.state.horloge.maintenant())
                seed.completer_planning(session, app.state.horloge.maintenant())

            async def prolonger_planning():
                # Planning glissant : chaque heure, les 14 prochains jours sont complétés
                while True:
                    await asyncio.sleep(3600)
                    try:
                        with app.state.sessions() as s:
                            await asyncio.to_thread(seed.completer_planning, s, app.state.horloge.maintenant())
                    except Exception:  # noqa: BLE001 : la tâche ne doit jamais s'arrêter sur une erreur passagère
                        log.exception("Prolongation du planning impossible (nouvel essai dans 1 h)")
            tache_planning = asyncio.create_task(prolonger_planning())
        log.info("Service portail-rest prêt")
        yield
        if tache_planning:
            tache_planning.cancel()
        moteur.dispose()

    app = FastAPI(title="Service 2 — Portail Patient & Rendez-vous", version="1.0.0", description=DESCRIPTION,
                  openapi_tags=ETIQUETTES, lifespan=cycle_de_vie)
    app.state.horloge = horloge or Horloge()
    # Secret JWT partagé : absent = authentification désactivée (développement)
    app.state.jwt_secret = config.jwt_secret
    app.add_middleware(MiddlewareCorrelation)
    erreurs.installer(app)
    for module in (referentiel, rendez_vous, patients, ambulances, sante):
        app.include_router(module.routeur)
    declarer_authentification(app)
    return app


def declarer_authentification(app: FastAPI) -> None:
    """Déclare l'authentification JWT dans l'OpenAPI générée, comme le contrat (`bearerAuth`).

    Le contrôle reste fait dans le code (app/securite.py) ; cette déclaration fait apparaître le bouton
    « Authorize » de Swagger UI (/docs), qui ajoute ensuite `Authorization: Bearer …` à chaque essai.
    """
    generer = app.openapi

    def openapi_avec_securite():
        if app.openapi_schema:
            return app.openapi_schema
        schema = generer()
        schema.setdefault("components", {}).setdefault("securitySchemes", {})["bearerAuth"] = {
            "type": "http", "scheme": "bearer", "bearerFormat": "JWT",
            "description": "Jeton obtenu par POST /auth/login (via la Gateway). Coller le jeton seul, sans « Bearer ».",
        }
        schema["security"] = [{"bearerAuth": []}]
        app.openapi_schema = schema
        return schema

    app.openapi = openapi_avec_securite
