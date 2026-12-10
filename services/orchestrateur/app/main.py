"""Point d'entrée : uvicorn --factory app.main:creer_application"""
from __future__ import annotations

import asyncio
import contextlib
import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI

from . import journal
from .api import routeur
from .clients import Clients
from .config import Config
from .ecoute import EcouteAlertes
from .moteur.bus import Bus
from .moteur.depot import DepotMemoire, DepotPostgres
from .moteur.orchestrateur import Orchestrateur

log = logging.getLogger("orchestrateur")

DESCRIPTION = """
Orchestrateur des processus métier, en **mode codé** (déterministe, testable, traçable).

* **Workflow A** (alerte ROUGE) : gRPC → SOAP (historique, droits) → REST (ambulance, RDV d'urgence) → GraphQL (fiche d'intervention) → SOAP (feuille de soins).
* **Workflow B** (alerte ORANGE) : gRPC → SOAP (couverture) → REST (RDV de téléconsultation) → S5 (téléconsultation) → attente de la fin d'appel → suite selon la décision → SOAP (feuille) → GraphQL (compte rendu).
* Chaque étape est persistée, journalisée avec un identifiant de corrélation, et retentée en cas d'erreur transitoire.
* Suivi en temps réel : `GET /orchestrator/workflows/flux` (Server-Sent Events).
"""


def creer_clients(config: Config) -> Clients:
    from .clients.dpi_soap import ClientDpi
    from .clients.http import ClientDashboard, ClientPortail, ClientTeleconsultation
    from .clients.telemetrie import ClientTelemetrie
    from .securite import jeton_service
    jeton = lambda: jeton_service(config.jwt_secret)  # noqa: E731 : jeton SYSTEME neuf (5 min) pour chaque appel
    return Clients(
        dpi=ClientDpi(config.wsdl_dpi, config.url_dpi, config.delai_appel_s, jeton=jeton),
        portail=ClientPortail(config.url_portail, config.delai_appel_s, jeton=jeton),
        dashboard=ClientDashboard(config.url_dashboard, config.delai_appel_s, jeton=jeton),
        teleconsultation=ClientTeleconsultation(config.url_teleconsultation, config.delai_appel_s, jeton=jeton),
        telemetrie=ClientTelemetrie(config.adresse_telemetrie, jeton=jeton),
    )


def creer_application(config: Config | None = None, clients: Clients | None = None, depot=None, horloge=None) -> FastAPI:
    config = config or Config.depuis_environnement()
    journal.configurer(config.niveau_log)

    @asynccontextmanager
    async def cycle_de_vie(app: FastAPI):
        app.state.clients = clients or creer_clients(config)
        app.state.depot = depot or (DepotPostgres(config.database_url) if config.database_url else DepotMemoire())
        await app.state.depot.initialiser()
        app.state.bus = Bus()
        orch = app.state.orchestrateur = Orchestrateur(app.state.depot, app.state.bus, app.state.clients, config, horloge)
        interrompus = await orch.reprendre_au_demarrage()
        if interrompus:
            log.warning("Workflows interrompus par le redémarrage précédent : %s", ", ".join(interrompus))

        app.state.ecoute = EcouteAlertes(app.state.clients.telemetrie, orch) if config.ecoute_alertes else None
        if app.state.ecoute:
            app.state.ecoute.demarrer()

        async def surveiller_attentes():
            while True:
                await asyncio.sleep(60)
                with contextlib.suppress(Exception):
                    expires = await orch.verifier_attentes_expirees()
                    if expires:
                        log.warning("Workflows B expirés (pas de fin d'appel) : %s", ", ".join(expires))
        maintenance = asyncio.create_task(surveiller_attentes())
        log.info("Orchestrateur prêt (écoute des alertes : %s)", "active" if app.state.ecoute else "désactivée")
        yield
        maintenance.cancel()
        if app.state.ecoute:
            await app.state.ecoute.arreter()
        await orch.attendre_taches()
        for c in (app.state.clients.portail, app.state.clients.dashboard, app.state.clients.teleconsultation, app.state.clients.telemetrie):
            with contextlib.suppress(Exception):
                await c.fermer()
        await app.state.depot.fermer()

    app = FastAPI(title="Orchestrateur Smart Healthcare", version="1.0.0", description=DESCRIPTION, lifespan=cycle_de_vie,
                  openapi_url="/orchestrator/openapi.json", docs_url="/orchestrator/docs")
    app.state.config = config
    app.include_router(routeur)
    declarer_authentification(app)
    return app


def declarer_authentification(app: FastAPI) -> None:
    """Déclare l'authentification JWT dans l'OpenAPI générée : Swagger UI (/orchestrator/docs) affiche alors
    le bouton « Authorize », qui ajoute `Authorization: Bearer …` à chaque essai. Le contrôle reste dans app/securite.py."""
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
