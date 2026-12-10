"""Journalisation JSON et identifiant de corrélation (en-tête X-Correlation-Id)."""
from __future__ import annotations

import json
import logging
import time
import uuid
from contextvars import ContextVar
from datetime import datetime, timezone

from starlette.types import ASGIApp, Message, Receive, Scope, Send

correlation_courante: ContextVar[str | None] = ContextVar("correlation", default=None)
ENTETE = "x-correlation-id"
_CHAMPS_STANDARD = set(vars(logging.makeLogRecord({})).keys()) | {"message", "asctime"}


class FormateurJSON(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        donnees = {
            "horodatage": datetime.fromtimestamp(record.created, timezone.utc).isoformat(timespec="milliseconds"),
            "niveau": record.levelname,
            "service": "portail-rest",
            "logger": record.name,
            "message": record.getMessage(),
        }
        if correlation_courante.get():
            donnees["correlationId"] = correlation_courante.get()
        donnees.update({k: v for k, v in vars(record).items() if k not in _CHAMPS_STANDARD})
        if record.exc_info:
            donnees["exception"] = self.formatException(record.exc_info)
        return json.dumps(donnees, ensure_ascii=False, default=str)


def configurer(niveau: str = "INFO") -> None:
    gestionnaire = logging.StreamHandler()
    gestionnaire.setFormatter(FormateurJSON())
    racine = logging.getLogger()
    racine.handlers[:] = [gestionnaire]
    racine.setLevel(niveau)
    # Le log d'accès d'uvicorn est remplacé par celui du middleware (qui inclut la corrélation)
    logging.getLogger("uvicorn.access").disabled = True


class MiddlewareCorrelation:
    """Middleware ASGI : reprend ou crée le X-Correlation-Id, le renvoie dans la réponse
    et journalise chaque requête (méthode, chemin, statut, durée)."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app
        self.journal = logging.getLogger("portail.acces")

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        entetes = dict(scope.get("headers") or [])
        correlation = entetes.get(ENTETE.encode(), b"").decode() or str(uuid.uuid4())
        jeton = correlation_courante.set(correlation)
        debut = time.perf_counter()
        statut = {"code": 500}

        async def envoyer(message: Message) -> None:
            if message["type"] == "http.response.start":
                statut["code"] = message["status"]
                message.setdefault("headers", []).append((ENTETE.encode(), correlation.encode()))
            await send(message)

        try:
            await self.app(scope, receive, envoyer)
        finally:
            if scope["path"] != "/health":
                self.journal.info("%s %s -> %d", scope["method"], scope["path"], statut["code"],
                                  extra={"dureeMs": round((time.perf_counter() - debut) * 1000, 1)})
            correlation_courante.reset(jeton)
