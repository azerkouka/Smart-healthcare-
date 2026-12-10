"""Petit serveur HTTP de supervision (port 8084).

Un healthcheck Docker ou la page admin ne parlent pas gRPC : ils interrogent
GET /health. Les clients gRPC, eux, utilisent le protocole standard grpc.health.v1.
"""
from __future__ import annotations

from aiohttp import web

from .bus import BusEvenements
from .moteur import MoteurTelemetrie


def creer_application(moteur: MoteurTelemetrie, mode_depot: str) -> web.Application:
    async def sante(_: web.Request) -> web.Response:
        base_ok = await moteur.depot.disponible()
        corps = {
            "statut": "UP" if base_ok else "DOWN",
            "service": "telemetrie-grpc",
            "baseDeDonnees": "UP" if base_ok else "DOWN",
            "depot": mode_depot,
            "abonnes": {
                "constantes": moteur.bus.nombre_abonnes(BusEvenements.SUJET_MESURES),
                "alertes": moteur.bus.nombre_abonnes(BusEvenements.SUJET_ALERTES),
            },
            "statistiques": moteur.statistiques,
        }
        return web.json_response(corps, status=200 if base_ok else 503)

    app = web.Application()
    app.router.add_get("/health", sante)
    return app


async def demarrer(moteur: MoteurTelemetrie, port: int, mode_depot: str) -> web.AppRunner:
    runner = web.AppRunner(creer_application(moteur, mode_depot), access_log=None)
    await runner.setup()
    await web.TCPSite(runner, "0.0.0.0", port).start()
    return runner
