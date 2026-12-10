"""Point d'entrée : python -m app.main"""
from __future__ import annotations

import asyncio
import logging
import signal

from grpc_health.v1 import health_pb2

from . import journal as configuration_journal
from . import sante_http
from .bus import BusEvenements
from .config import Config
from .depot import DepotMemoire, DepotPostgres
from .detection import DetecteurAlertes
from .moteur import MoteurTelemetrie
from .serveur_grpc import NOM_SERVICE, construire_serveur

journal = logging.getLogger("telemetrie")


async def _definir_sante(sante, statut) -> None:
    resultat = sante.set("", statut)
    if asyncio.iscoroutine(resultat):  # HealthServicer asynchrone
        await resultat
    resultat = sante.set(NOM_SERVICE, statut)
    if asyncio.iscoroutine(resultat):
        await resultat


async def principal() -> None:
    cfg = Config.depuis_environnement()
    configuration_journal.configurer("telemetrie-grpc", cfg.niveau_log)

    depot = DepotPostgres(cfg.database_url) if cfg.database_url else DepotMemoire()
    mode_depot = "postgres" if cfg.database_url else "memoire"
    await depot.initialiser()

    moteur = MoteurTelemetrie(
        depot,
        BusEvenements(),
        DetecteurAlertes(anti_rafale_s=cfg.anti_rafale_s, mesures_desescalade=cfg.mesures_desescalade),
    )
    serveur, sante, _ = construire_serveur(moteur, f"0.0.0.0:{cfg.grpc_port}", cfg.jwt_secret)
    await serveur.start()
    await _definir_sante(sante, health_pb2.HealthCheckResponse.SERVING)
    runner = await sante_http.demarrer(moteur, cfg.http_port, mode_depot)
    journal.info("Service de télémétrie démarré : gRPC :%d, HTTP :%d, dépôt %s", cfg.grpc_port, cfg.http_port, mode_depot)

    arret = asyncio.Event()
    boucle = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            boucle.add_signal_handler(sig, arret.set)
        except (NotImplementedError, AttributeError):
            pass  # Windows : Ctrl+C lève KeyboardInterrupt, géré par asyncio.run
    try:
        await arret.wait()
    finally:
        journal.info("Arrêt en cours…")
        await _definir_sante(sante, health_pb2.HealthCheckResponse.NOT_SERVING)
        await serveur.stop(grace=3)
        await runner.cleanup()
        await depot.fermer()


if __name__ == "__main__":
    try:
        asyncio.run(principal())
    except KeyboardInterrupt:
        pass
