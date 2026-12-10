"""Configuration par variables d'environnement (12-factor)."""
from __future__ import annotations

import os
from dataclasses import dataclass


@dataclass(frozen=True)
class Config:
    grpc_port: int
    http_port: int
    database_url: str | None
    anti_rafale_s: float
    mesures_desescalade: int
    niveau_log: str
    jwt_secret: str | None = None

    @staticmethod
    def depuis_environnement() -> "Config":
        return Config(
            grpc_port=int(os.getenv("GRPC_PORT", "50051")),
            http_port=int(os.getenv("HTTP_PORT", "8084")),
            # Absente : dépôt en mémoire (lancement isolé, tests)
            database_url=os.getenv("DATABASE_URL") or None,
            anti_rafale_s=float(os.getenv("ANTI_RAFALE_SECONDES", "60")),
            mesures_desescalade=int(os.getenv("MESURES_DESESCALADE", "10")),
            niveau_log=os.getenv("LOG_LEVEL", "INFO"),
            jwt_secret=os.getenv("JWT_SECRET") or None,
        )
