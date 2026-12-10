"""Configuration par variables d'environnement."""
from __future__ import annotations

import os
from dataclasses import dataclass


def _url_sqlalchemy(url: str) -> str:
    """Accepte une URL PostgreSQL « standard » et sélectionne le pilote psycopg 3."""
    if url.startswith("postgresql://"):
        return "postgresql+psycopg://" + url.removeprefix("postgresql://")
    return url


@dataclass(frozen=True)
class Config:
    database_url: str
    donnees_demo: bool
    niveau_log: str
    url_publique: str  # base des liens renvoyés (ex. en-tête Location)
    jwt_secret: str | None = None

    @staticmethod
    def depuis_environnement() -> "Config":
        return Config(
            database_url=_url_sqlalchemy(os.getenv(
                "DATABASE_URL", "postgresql://portail_user:portail_pwd@localhost:5432/portail_db")),
            donnees_demo=os.getenv("DEMO_DONNEES", "true").lower() == "true",
            niveau_log=os.getenv("LOG_LEVEL", "INFO"),
            url_publique=os.getenv("URL_PUBLIQUE", ""),
            jwt_secret=os.getenv("JWT_SECRET") or None,
        )
