"""Journalisation JSON. Chaque ligne d'un workflow porte son correlationId et son workflowId."""
from __future__ import annotations

import json
import logging
from datetime import datetime, timezone

_CHAMPS_STANDARD = set(vars(logging.makeLogRecord({})).keys()) | {"message", "asctime"}


class FormateurJSON(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        donnees = {
            "horodatage": datetime.fromtimestamp(record.created, timezone.utc).isoformat(timespec="milliseconds"),
            "niveau": record.levelname,
            "service": "orchestrateur",
            "logger": record.name,
            "message": record.getMessage(),
        }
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
    for bruyant in ("zeep", "httpx", "httpcore", "urllib3", "uvicorn.access"):
        logging.getLogger(bruyant).setLevel(logging.WARNING)
