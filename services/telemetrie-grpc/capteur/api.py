"""API HTTP de pilotage du capteur (port 8090), utilisée pour la démo.

    GET  /health                 état du capteur et du flux gRPC
    GET  /scenarios              scénario courant de chaque patient
    POST /scenarios              {"patientId": "P001", "scenario": "crise_cardiaque", "spo2Cible": 92?}
    POST /scenarios/reinitialiser    tous les patients repassent en « normal »
"""
from __future__ import annotations

import time

from aiohttp import web

from .client import Capteur
from .scenarios import SCENARIOS
from .pb import pb2  # noqa: F401  (garantit que les stubs sont présents au démarrage)


def creer_application(capteur: Capteur) -> web.Application:
    async def sante(_: web.Request) -> web.Response:
        return web.json_response({
            "statut": "UP" if capteur.connecte else "DEGRADED",
            "service": "capteur-simule",
            "fluxGrpcConnecte": capteur.connecte,
            "cible": capteur.adresse,
            "patients": list(capteur.patients),
            "dernierAccuse": capteur.dernier_accuse,
        })

    async def lister(_: web.Request) -> web.Response:
        return web.json_response({
            "scenariosDisponibles": list(SCENARIOS),
            "patients": [p.etat() for p in capteur.patients.values()],
        })

    async def appliquer(requete: web.Request) -> web.Response:
        try:
            corps = await requete.json()
        except ValueError:
            return web.json_response({"erreur": "corps JSON invalide"}, status=400)
        patient_id = corps.get("patientId")
        scenario = corps.get("scenario")
        if not patient_id or not scenario:
            return web.json_response({"erreur": "patientId et scenario sont obligatoires"}, status=400)
        parametres = {k: v for k, v in corps.items() if k not in ("patientId", "scenario")}
        try:
            patient = capteur.appliquer_scenario(patient_id, scenario, parametres)
        except ValueError as e:
            return web.json_response({"erreur": str(e)}, status=400)
        return web.json_response(patient.etat())

    async def reinitialiser(_: web.Request) -> web.Response:
        for patient in capteur.patients.values():
            patient.appliquer_scenario("normal", None, time.time())
        return web.json_response({"patients": [p.etat() for p in capteur.patients.values()]})

    app = web.Application()
    app.router.add_get("/health", sante)
    app.router.add_get("/scenarios", lister)
    app.router.add_post("/scenarios", appliquer)
    app.router.add_post("/scenarios/reinitialiser", reinitialiser)
    return app
