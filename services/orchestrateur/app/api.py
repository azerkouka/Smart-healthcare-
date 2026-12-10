"""API de l'orchestrateur (préfixe /orchestrator, exposé tel quel par la Gateway)."""
from __future__ import annotations

import asyncio
import json
from typing import Literal

import httpx
from fastapi import APIRouter, HTTPException, Path, Query, Request, status
from fastapi.encoders import jsonable_encoder
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, ConfigDict, Field

from .clients.http import verifier_sante
from .erreurs import ErreurTransitoire
from .securite import exiger

routeur = APIRouter(prefix="/orchestrator")
MOTIF_PATIENT = r"^P[0-9]{3,6}$"
TYPES_ALERTE = Literal["CRISE_CARDIAQUE", "DETRESSE_RESPIRATOIRE", "CHUTE", "SCORE_NEWS2_ELEVE"]


class DeclenchementManuel(BaseModel):
    type: Literal["A", "B"] = Field(description="A : urgence (alerte ROUGE) ; B : pré-alerte (ORANGE)")
    patientId: str = Field(pattern=MOTIF_PATIENT)
    typeAlerte: TYPES_ALERTE | None = None
    message: str | None = Field(default=None, max_length=300)


class FinTeleconsultation(BaseModel):
    """Webhook envoyé par le service 5 à la fin d'un appel rattaché à un workflow."""
    model_config = ConfigDict(extra="allow")
    evenement: str = "teleconsultation-terminee"
    teleconsultationId: str
    workflowId: str
    decision: Literal["RAS", "CONSULTATION_PRESENTIELLE", "AMBULANCE"]
    dureeSecondes: int | None = 0
    notes: str | None = None


def _orch(request: Request):
    return request.app.state.orchestrateur


def _sse(evenement: str, donnees) -> str:
    return f"event: {evenement}\ndata: {json.dumps(jsonable_encoder(donnees), ensure_ascii=False)}\n\n"


ENTETES_SSE = {"Cache-Control": "no-cache", "X-Accel-Buffering": "no"}


@routeur.get("/health", tags=["Supervision"], summary="Santé de l'orchestrateur")
async def sante_orchestrateur(request: Request):
    base = await request.app.state.depot.disponible()
    return {"statut": "UP" if base else "DOWN", "service": "orchestrateur", "baseDeDonnees": "UP" if base else "DOWN",
            "ecouteAlertes": request.app.state.ecoute.etat() if request.app.state.ecoute else "désactivée",
            "abonnesSse": request.app.state.bus.nombre_abonnes}


@routeur.get("/sante", tags=["Supervision"], summary="Santé agrégée de tous les services de la plateforme")
async def sante_plateforme(request: Request):
    exiger(request, "MEDECIN", "ADMIN")
    config, clients = request.app.state.config, request.app.state.clients
    async with httpx.AsyncClient() as http:
        noms = list(config.urls_sante)
        resultats = await asyncio.gather(*(verifier_sante(http, config.urls_sante[n]) for n in noms))
    services = [{"service": n, "protocole": p, **r} for n, p, r in
                zip(noms, ["SOAP", "REST", "GraphQL", "gRPC", "gRPC (client)", "REST + WebSocket"], resultats)]
    services.append({"service": "telemetrie-grpc (grpc.health.v1)", "protocole": "gRPC",
                     "statut": "UP" if await clients.telemetrie.sante() == "SERVING" else "DOWN"})
    services.append({"service": "orchestrateur", "protocole": "REST + SSE", **(await sante_orchestrateur(request))})
    return {"statutGlobal": "UP" if all(s["statut"] == "UP" for s in services) else "DEGRADED", "services": services}


@routeur.post("/workflows", status_code=status.HTTP_202_ACCEPTED, tags=["Workflows"],
              summary="Déclencher manuellement un workflow (simule une alerte de télémétrie)")
async def declencher(demande: DeclenchementManuel, request: Request):
    exiger(request, "MEDECIN", "ADMIN")
    decision = await _orch(request).declencher_manuellement(demande.type, demande.patientId, demande.typeAlerte, demande.message)
    if decision["action"] == "IGNOREE":
        raise HTTPException(status.HTTP_409_CONFLICT, detail=decision["raison"])
    return {**decision, "workflow": await request.app.state.depot.obtenir(decision["workflowId"])}


@routeur.get("/workflows", tags=["Workflows"], summary="Lister les workflows (les plus récents d'abord)")
async def lister(request: Request,
                 statut: str | None = None, type: Literal["A", "B"] | None = None,
                 patientId: str | None = Query(default=None, pattern=MOTIF_PATIENT),
                 limite: int = Query(default=50, ge=1, le=200)):
    exiger(request, "MEDECIN", "ADMIN")
    return await request.app.state.depot.lister(statut=statut, type_=type, patient_id=patientId, limite=limite)


@routeur.get("/workflows/flux", tags=["Workflows"], summary="Flux SSE des mises à jour de workflows (temps réel)")
async def flux_workflows(request: Request):
    exiger(request, "MEDECIN", "ADMIN")
    bus = request.app.state.bus

    async def generer():
        file = bus.abonner()
        try:
            yield ": connecté au flux des workflows\n\n"
            while True:
                if await request.is_disconnected():
                    break
                try:
                    evenement = await asyncio.wait_for(file.get(), timeout=15)
                    yield _sse("workflow", evenement["workflow"])
                except asyncio.TimeoutError:
                    yield ": battement\n\n"           # maintient la connexion ouverte à travers les proxys
        finally:
            bus.desabonner(file)
    return StreamingResponse(generer(), media_type="text/event-stream", headers=ENTETES_SSE)


@routeur.get("/workflows/{workflowId}", tags=["Workflows"], summary="Détail d'un workflow et de ses étapes")
async def obtenir(request: Request, workflowId: str = Path()):
    exiger(request, "MEDECIN", "ADMIN")
    wf = await request.app.state.depot.obtenir(workflowId)
    if wf is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail=f"Workflow {workflowId} introuvable")
    return wf


@routeur.post("/callbacks/teleconsultation-terminee", status_code=status.HTTP_202_ACCEPTED, tags=["Workflows"],
              summary="Webhook du service 5 : fin d'une téléconsultation (reprise du workflow B)")
async def fin_teleconsultation(evenement: FinTeleconsultation, request: Request):
    exiger(request, "SYSTEME")                     # seul le service de téléconsultation notifie
    return await _orch(request).sur_fin_teleconsultation(evenement.model_dump())


@routeur.get("/flux/constantes/{patientId}", tags=["Temps réel"],
             summary="Pont gRPC → SSE : constantes en direct d'un patient (courbes du navigateur)")
async def flux_constantes(request: Request, patientId: str = Path(pattern=MOTIF_PATIENT)):
    u = exiger(request, "MEDECIN", "ADMIN", "PATIENT")
    if u is not None and u.role == "PATIENT" and u.patient_id != patientId:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Un patient ne suit que ses propres constantes")
    telemetrie = request.app.state.clients.telemetrie

    async def generer():
        yield ": connecté au flux des constantes\n\n"
        try:
            async for mesure in telemetrie.suivre_constantes(patientId):
                if await request.is_disconnected():
                    break
                yield _sse("vitals", mesure)
        except ErreurTransitoire as e:
            yield _sse("erreur", {"message": f"Télémétrie indisponible : {e.message}"})
    return StreamingResponse(generer(), media_type="text/event-stream", headers=ENTETES_SSE)
