"""Dépendances FastAPI partagées par les routes."""
from __future__ import annotations

from datetime import datetime
from typing import Annotated

from fastapi import Depends, Header, Query, Request
from sqlalchemy.orm import Session

from .db import obtenir_session


def maintenant(request: Request) -> datetime:
    return request.app.state.horloge.maintenant()


SessionDb = Annotated[Session, Depends(obtenir_session)]
Maintenant = Annotated[datetime, Depends(maintenant)]
Page = Annotated[int, Query(ge=1, description="Numéro de page (commence à 1)")]
Taille = Annotated[int, Query(ge=1, le=100, description="Éléments par page (100 maximum)")]
CleIdempotence = Annotated[str | None, Header(alias="Idempotency-Key", max_length=128,
                                              description="Rejouer la même clé renvoie la ressource déjà créée")]
