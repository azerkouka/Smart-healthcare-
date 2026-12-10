"""Supervision."""
from __future__ import annotations

from fastapi import APIRouter
from fastapi.responses import JSONResponse
from sqlalchemy import text

from .. import schemas
from ..deps import SessionDb

routeur = APIRouter(tags=["Supervision"])


@routeur.get("/health", response_model=schemas.Sante, summary="État du service")
def sante(session: SessionDb):
    try:
        session.execute(text("SELECT 1"))
        base = "UP"
    except Exception:  # noqa: BLE001 : toute erreur signifie « base indisponible »
        base = "DOWN"
    corps = schemas.Sante(statut="UP" if base == "UP" else "DOWN", service="portail-rest", base_de_donnees=base)
    return JSONResponse(corps.model_dump(by_alias=True), status_code=200 if base == "UP" else 503)
