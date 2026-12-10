"""Persistance des mesures et des alertes.

Deux implémentations du même contrat :
  - DepotPostgres : base `telemetrie_db` (asyncpg), utilisée en Docker ;
  - DepotMemoire  : sans dépendance, utilisée par les tests et pour lancer le
                    service seul (sans DATABASE_URL).

Représentation interne d'une mesure : dict dont les clés reprennent les noms de
champs du .proto (`frequence_cardiaque`, `spo2`…), `horodatage` en datetime UTC,
`conscience` et `niveau_risque` en chaînes ("ALERTE", "ORANGE"…).
"""
from __future__ import annotations

import asyncio
import logging
from collections import defaultdict, deque
from datetime import datetime
from typing import Any, Protocol

journal = logging.getLogger("telemetrie.depot")

COLONNES_MESURE = (
    "patient_id", "capteur_id", "horodatage", "frequence_cardiaque", "spo2",
    "frequence_respiratoire", "temperature", "tension_systolique", "tension_diastolique",
    "oxygene_supplementaire", "conscience", "chute_detectee", "acceleration_max_g",
    "score_news2", "niveau_risque",
)
COLONNES_ALERTE = (
    "alerte_id", "patient_id", "type", "priorite", "niveau_risque", "score_news2",
    "message", "horodatage",
)

SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS mesure (
    id                      BIGSERIAL PRIMARY KEY,
    patient_id              VARCHAR(10)  NOT NULL,
    capteur_id              VARCHAR(60),
    horodatage              TIMESTAMPTZ  NOT NULL,
    frequence_cardiaque     INTEGER      NOT NULL,
    spo2                    INTEGER      NOT NULL,
    frequence_respiratoire  INTEGER      NOT NULL,
    temperature             NUMERIC(4,1) NOT NULL,
    tension_systolique      INTEGER      NOT NULL,
    tension_diastolique     INTEGER      NOT NULL,
    oxygene_supplementaire  BOOLEAN      NOT NULL DEFAULT FALSE,
    conscience              VARCHAR(30)  NOT NULL,
    chute_detectee          BOOLEAN      NOT NULL DEFAULT FALSE,
    acceleration_max_g      NUMERIC(5,2) NOT NULL DEFAULT 0,
    score_news2             INTEGER      NOT NULL,
    niveau_risque           VARCHAR(10)  NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_mesure_patient_date ON mesure (patient_id, horodatage DESC);

CREATE TABLE IF NOT EXISTS alerte (
    alerte_id     UUID PRIMARY KEY,
    patient_id    VARCHAR(10)  NOT NULL,
    type          VARCHAR(40)  NOT NULL,
    priorite      VARCHAR(20)  NOT NULL,
    niveau_risque VARCHAR(10)  NOT NULL,
    score_news2   INTEGER      NOT NULL,
    message       TEXT         NOT NULL,
    horodatage    TIMESTAMPTZ  NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_alerte_patient_date ON alerte (patient_id, horodatage DESC);
"""


class Depot(Protocol):
    async def initialiser(self) -> None: ...
    async def fermer(self) -> None: ...
    async def disponible(self) -> bool: ...
    async def enregistrer_mesure(self, mesure: dict[str, Any]) -> None: ...
    async def enregistrer_alerte(self, alerte: dict[str, Any]) -> None: ...
    async def dernieres_mesures(self, patient_ids: list[str]) -> dict[str, dict[str, Any]]: ...
    async def historique(self, patient_id: str, debut: datetime, fin: datetime, limite: int) -> list[dict[str, Any]]: ...


class DepotMemoire:
    """Dépôt en mémoire : il conserve les N dernières mesures de chaque patient."""

    def __init__(self, capacite_par_patient: int = 20_000) -> None:
        self._mesures: dict[str, deque] = defaultdict(lambda: deque(maxlen=capacite_par_patient))
        self.alertes: list[dict[str, Any]] = []

    async def initialiser(self) -> None:
        return None

    async def fermer(self) -> None:
        return None

    async def disponible(self) -> bool:
        return True

    async def enregistrer_mesure(self, mesure: dict[str, Any]) -> None:
        self._mesures[mesure["patient_id"]].append(dict(mesure))

    async def enregistrer_alerte(self, alerte: dict[str, Any]) -> None:
        self.alertes.append(dict(alerte))

    async def dernieres_mesures(self, patient_ids: list[str]) -> dict[str, dict[str, Any]]:
        return {pid: dict(self._mesures[pid][-1]) for pid in patient_ids if self._mesures.get(pid)}

    async def historique(self, patient_id: str, debut: datetime, fin: datetime, limite: int) -> list[dict[str, Any]]:
        dans_periode = [m for m in self._mesures.get(patient_id, ()) if debut <= m["horodatage"] <= fin]
        return [dict(m) for m in dans_periode[-limite:]]


class DepotPostgres:
    def __init__(self, dsn: str, tentatives: int = 15, delai_s: float = 2.0) -> None:
        self._dsn = dsn
        self._tentatives = tentatives
        self._delai_s = delai_s
        self._pool = None

    async def initialiser(self) -> None:
        import asyncpg  # import local : inutile en mode mémoire

        derniere_erreur: Exception | None = None
        for essai in range(1, self._tentatives + 1):
            try:
                self._pool = await asyncpg.create_pool(self._dsn, min_size=1, max_size=5)
                break
            except (OSError, asyncpg.PostgresError) as e:
                derniere_erreur = e
                journal.warning("PostgreSQL indisponible (essai %d/%d) : %s", essai, self._tentatives, e)
                await asyncio.sleep(self._delai_s)
        else:
            raise RuntimeError(f"Connexion PostgreSQL impossible : {derniere_erreur}")
        async with self._pool.acquire() as cx:
            await cx.execute(SCHEMA_SQL)
        journal.info("Schéma telemetrie_db prêt")

    async def fermer(self) -> None:
        if self._pool is not None:
            await self._pool.close()

    async def disponible(self) -> bool:
        try:
            async with self._pool.acquire() as cx:
                await cx.fetchval("SELECT 1")
            return True
        except Exception:  # noqa: BLE001 : toute erreur signifie « indisponible »
            return False

    async def enregistrer_mesure(self, mesure: dict[str, Any]) -> None:
        valeurs = [mesure[c] for c in COLONNES_MESURE]
        place = ", ".join(f"${i}" for i in range(1, len(COLONNES_MESURE) + 1))
        async with self._pool.acquire() as cx:
            await cx.execute(f"INSERT INTO mesure ({', '.join(COLONNES_MESURE)}) VALUES ({place})", *valeurs)

    async def enregistrer_alerte(self, alerte: dict[str, Any]) -> None:
        valeurs = [alerte[c] for c in COLONNES_ALERTE]
        place = ", ".join(f"${i}" for i in range(1, len(COLONNES_ALERTE) + 1))
        async with self._pool.acquire() as cx:
            await cx.execute(f"INSERT INTO alerte ({', '.join(COLONNES_ALERTE)}) VALUES ({place})", *valeurs)

    @staticmethod
    def _vers_dict(ligne) -> dict[str, Any]:
        d = {c: ligne[c] for c in COLONNES_MESURE}
        d["temperature"] = float(d["temperature"])
        d["acceleration_max_g"] = float(d["acceleration_max_g"])
        return d

    async def dernieres_mesures(self, patient_ids: list[str]) -> dict[str, dict[str, Any]]:
        if not patient_ids:
            return {}
        async with self._pool.acquire() as cx:
            lignes = await cx.fetch(
                f"SELECT DISTINCT ON (patient_id) {', '.join(COLONNES_MESURE)} FROM mesure "
                "WHERE patient_id = ANY($1::varchar[]) ORDER BY patient_id, horodatage DESC",
                patient_ids,
            )
        return {l["patient_id"]: self._vers_dict(l) for l in lignes}

    async def historique(self, patient_id: str, debut: datetime, fin: datetime, limite: int) -> list[dict[str, Any]]:
        # Les N mesures les plus récentes de la période, renvoyées dans l'ordre chronologique.
        async with self._pool.acquire() as cx:
            lignes = await cx.fetch(
                f"SELECT {', '.join(COLONNES_MESURE)} FROM mesure "
                "WHERE patient_id = $1 AND horodatage BETWEEN $2 AND $3 "
                "ORDER BY horodatage DESC LIMIT $4",
                patient_id, debut, fin, limite,
            )
        return [self._vers_dict(l) for l in reversed(lignes)]
