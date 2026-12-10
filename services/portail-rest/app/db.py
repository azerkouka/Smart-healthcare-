"""Accès à la base portail_db (SQLAlchemy 2, sessions par requête)."""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Iterator

from fastapi import Request
from sqlalchemy import DateTime, create_engine
from sqlalchemy.engine import Engine
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker
from sqlalchemy.types import TypeDecorator


class Base(DeclarativeBase):
    pass


class DateHeureUTC(TypeDecorator):
    """Horodatage toujours manipulé en UTC « aware » côté Python.

    PostgreSQL (timestamptz) et SQLite (tests) ne traitent pas les fuseaux de la même
    façon. Ce type normalise : écriture en UTC, relecture en UTC aware, quel que soit
    le moteur.
    """
    impl = DateTime(timezone=True)
    cache_ok = True

    def process_bind_param(self, valeur: datetime | None, dialect):
        if valeur is None:
            return None
        if valeur.tzinfo is None:
            raise ValueError("datetime sans fuseau refusé (utiliser un datetime UTC aware)")
        valeur = valeur.astimezone(timezone.utc)
        # SQLite ne stocke pas le fuseau : on enregistre l'UTC « nu », relu plus bas en UTC
        return valeur.replace(tzinfo=None) if dialect.name == "sqlite" else valeur

    def process_result_value(self, valeur: datetime | None, dialect):
        if valeur is None:
            return None
        return valeur.replace(tzinfo=timezone.utc) if valeur.tzinfo is None else valeur.astimezone(timezone.utc)


def creer_moteur(url: str) -> Engine:
    if url.startswith("sqlite"):
        from sqlalchemy.pool import StaticPool
        return create_engine(url, connect_args={"check_same_thread": False}, poolclass=StaticPool)
    return create_engine(url, pool_pre_ping=True, pool_size=5, max_overflow=5)


def fabrique_sessions(moteur: Engine) -> sessionmaker[Session]:
    return sessionmaker(bind=moteur, expire_on_commit=False)


def obtenir_session(request: Request) -> Iterator[Session]:
    """Dépendance FastAPI : une session par requête, fermée à la fin."""
    session = request.app.state.sessions()
    try:
        yield session
    finally:
        session.close()
