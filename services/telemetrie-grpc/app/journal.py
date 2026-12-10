"""Journalisation structurée JSON (une ligne par événement, avec le correlationId s'il est connu)."""
from __future__ import annotations

import json
import logging
from datetime import datetime, timezone

_CHAMPS_STANDARD = set(vars(logging.makeLogRecord({})).keys()) | {"message", "asctime"}


class FormateurJSON(logging.Formatter):
    def __init__(self, service: str) -> None:
        super().__init__()
        self.service = service

    def format(self, record: logging.LogRecord) -> str:
        donnees = {
            "horodatage": datetime.fromtimestamp(record.created, timezone.utc).isoformat(timespec="milliseconds"),
            "niveau": record.levelname,
            "service": self.service,
            "logger": record.name,
            "message": record.getMessage(),
        }
        # Champs passés via extra={...}
        donnees.update({k: v for k, v in vars(record).items() if k not in _CHAMPS_STANDARD})
        if record.exc_info:
            donnees["exception"] = self.formatException(record.exc_info)
        return json.dumps(donnees, ensure_ascii=False, default=str)


def configurer(service: str, niveau: str = "INFO") -> None:
    gestionnaire = logging.StreamHandler()
    gestionnaire.setFormatter(FormateurJSON(service))
    racine = logging.getLogger()
    racine.handlers[:] = [gestionnaire]
    racine.setLevel(niveau)
