"""Point d'entrée du capteur virtuel : python -m capteur.main"""
from __future__ import annotations

import asyncio
import logging
import os

from aiohttp import web

from app import journal as configuration_journal  # formateur JSON partagé avec le service
from .api import creer_application
from .client import Capteur

journal = logging.getLogger("capteur")


async def principal() -> None:
    configuration_journal.configurer("capteur-simule", os.getenv("LOG_LEVEL", "INFO"))
    capteur = Capteur(
        adresse=os.getenv("TELEMETRIE_ADDR", "localhost:50051"),
        patient_ids=[p.strip() for p in os.getenv("PATIENTS", "P001,P002,P005,P007").split(",") if p.strip()],
        intervalle_s=float(os.getenv("INTERVALLE_SECONDES", "1.0")),
        duree_flux_s=float(os.getenv("DUREE_FLUX_SECONDES", "60")),
        secret=os.getenv("JWT_SECRET") or None,
    )
    runner = web.AppRunner(creer_application(capteur), access_log=None)
    await runner.setup()
    port = int(os.getenv("HTTP_PORT", "8090"))
    await web.TCPSite(runner, "0.0.0.0", port).start()
    journal.info("Capteur virtuel : pilotage HTTP sur :%d, cible gRPC %s", port, capteur.adresse)
    try:
        await capteur.executer()
    finally:
        await runner.cleanup()


if __name__ == "__main__":
    try:
        asyncio.run(principal())
    except KeyboardInterrupt:
        pass
