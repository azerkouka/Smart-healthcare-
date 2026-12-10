"""Persistance des workflows et de leurs étapes (base orchestrateur_db).

Chaque étape est enregistrée AVANT d'être exécutée (EN_COURS), puis mise à jour : si
l'orchestrateur s'arrête au milieu d'un workflow, on sait exactement où il en était.

Représentation (dict) :
  workflow = { id, type, statut, patientId, correlationId, parentId, declencheur, contexte,
               debut, fin, etapes: [ … ] }
  etape    = { id, ordre, code, libelle, protocole, statut, tentatives, debut, fin,
               requete, reponse, erreur }
"""
from __future__ import annotations

import asyncio
import copy
import json
import logging
from datetime import datetime
from typing import Any, Protocol

journal = logging.getLogger("orchestrateur.depot")

STATUTS_ACTIFS = ("EN_COURS", "EN_ATTENTE")


class Depot(Protocol):
    async def initialiser(self) -> None: ...
    async def fermer(self) -> None: ...
    async def disponible(self) -> bool: ...
    async def creer_workflow(self, type_: str, patient_id: str, declencheur: dict, parent_id: str | None,
                             correlation_id: str | None, debut: datetime) -> dict: ...
    async def maj_workflow(self, workflow_id: str, **champs) -> None: ...
    async def ajouter_etape(self, workflow_id: str, etape: dict) -> dict: ...
    async def maj_etape(self, etape_id: int, **champs) -> None: ...
    async def obtenir(self, workflow_id: str) -> dict | None: ...
    async def lister(self, *, statut: str | None, type_: str | None, patient_id: str | None, limite: int) -> list[dict]: ...
    async def actifs_du_patient(self, patient_id: str) -> list[dict]: ...
    async def par_statut(self, statuts: tuple[str, ...]) -> list[dict]: ...


class DepotMemoire:
    def __init__(self) -> None:
        self._workflows: dict[str, dict] = {}
        self._compteurs = {"A": 0, "B": 0}
        self._id_etape = 0

    async def initialiser(self) -> None: ...
    async def fermer(self) -> None: ...
    async def disponible(self) -> bool: return True

    async def creer_workflow(self, type_, patient_id, declencheur, parent_id, correlation_id, debut):
        self._compteurs[type_] += 1
        wid = f"WF-{type_}-{self._compteurs[type_]:06d}"
        self._workflows[wid] = {"id": wid, "type": type_, "statut": "EN_COURS", "patientId": patient_id,
                                "correlationId": correlation_id or wid, "parentId": parent_id,
                                "declencheur": declencheur, "contexte": {}, "debut": debut, "fin": None, "etapes": []}
        return copy.deepcopy(self._workflows[wid])

    async def maj_workflow(self, workflow_id, **champs):
        self._workflows[workflow_id].update(copy.deepcopy(champs))

    async def ajouter_etape(self, workflow_id, etape):
        self._id_etape += 1
        wf = self._workflows[workflow_id]
        e = {"id": self._id_etape, "ordre": len(wf["etapes"]) + 1, "tentatives": 0, "fin": None,
             "requete": None, "reponse": None, "erreur": None, **copy.deepcopy(etape)}
        wf["etapes"].append(e)
        return copy.deepcopy(e)

    async def maj_etape(self, etape_id, **champs):
        for wf in self._workflows.values():
            for e in wf["etapes"]:
                if e["id"] == etape_id:
                    e.update(copy.deepcopy(champs))
                    return

    async def obtenir(self, workflow_id):
        return copy.deepcopy(self._workflows.get(workflow_id))

    async def lister(self, *, statut=None, type_=None, patient_id=None, limite=50):
        res = [w for w in self._workflows.values()
               if (not statut or w["statut"] == statut) and (not type_ or w["type"] == type_)
               and (not patient_id or w["patientId"] == patient_id)]
        return copy.deepcopy(sorted(res, key=lambda w: w["debut"], reverse=True)[:limite])

    async def actifs_du_patient(self, patient_id):
        return [copy.deepcopy(w) for w in self._workflows.values() if w["patientId"] == patient_id and w["statut"] in STATUTS_ACTIFS]

    async def par_statut(self, statuts):
        return [copy.deepcopy(w) for w in self._workflows.values() if w["statut"] in statuts]


SCHEMA_SQL = """
CREATE SEQUENCE IF NOT EXISTS seq_workflow_a;
CREATE SEQUENCE IF NOT EXISTS seq_workflow_b;
CREATE TABLE IF NOT EXISTS workflow (
    id              VARCHAR(20)  PRIMARY KEY,
    type            CHAR(1)      NOT NULL CHECK (type IN ('A', 'B')),
    statut          VARCHAR(30)  NOT NULL,
    patient_id      VARCHAR(10)  NOT NULL,
    correlation_id  VARCHAR(60)  NOT NULL,
    parent_id       VARCHAR(20)  REFERENCES workflow(id),
    declencheur     JSONB        NOT NULL,
    contexte        JSONB        NOT NULL DEFAULT '{}',
    debut           TIMESTAMPTZ  NOT NULL,
    fin             TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_workflow_patient ON workflow (patient_id, statut);
CREATE INDEX IF NOT EXISTS idx_workflow_debut ON workflow (debut DESC);
CREATE TABLE IF NOT EXISTS etape_workflow (
    id           SERIAL       PRIMARY KEY,
    workflow_id  VARCHAR(20)  NOT NULL REFERENCES workflow(id),
    ordre        INTEGER      NOT NULL,
    code         VARCHAR(40)  NOT NULL,
    libelle      VARCHAR(200) NOT NULL,
    protocole    VARCHAR(10)  NOT NULL,
    statut       VARCHAR(12)  NOT NULL,
    tentatives   INTEGER      NOT NULL DEFAULT 0,
    debut        TIMESTAMPTZ  NOT NULL,
    fin          TIMESTAMPTZ,
    requete      JSONB,
    reponse      JSONB,
    erreur       TEXT
);
CREATE INDEX IF NOT EXISTS idx_etape_workflow ON etape_workflow (workflow_id, ordre);
"""

_COLS_WF = {"statut": "statut", "contexte": "contexte", "fin": "fin"}
_COLS_ETAPE = {"statut": "statut", "tentatives": "tentatives", "fin": "fin", "requete": "requete", "reponse": "reponse", "erreur": "erreur"}
_JSON = {"contexte", "requete", "reponse", "declencheur"}


def _json(v: Any) -> str | None:
    return None if v is None else json.dumps(v, ensure_ascii=False, default=str)


class DepotPostgres:
    def __init__(self, dsn: str) -> None:
        self._dsn = dsn
        self._pool = None

    async def initialiser(self) -> None:
        import asyncpg
        for essai in range(1, 21):
            try:
                self._pool = await asyncpg.create_pool(self._dsn, min_size=1, max_size=5)
                break
            except (OSError, asyncpg.PostgresError) as e:
                journal.warning("PostgreSQL indisponible (essai %d/20) : %s", essai, e)
                await asyncio.sleep(2)
        else:
            raise RuntimeError("PostgreSQL injoignable")
        async with self._pool.acquire() as cx:
            await cx.execute(SCHEMA_SQL)

    async def fermer(self) -> None:
        if self._pool:
            await self._pool.close()

    async def disponible(self) -> bool:
        try:
            async with self._pool.acquire() as cx:
                await cx.fetchval("SELECT 1")
            return True
        except Exception:  # noqa: BLE001
            return False

    async def creer_workflow(self, type_, patient_id, declencheur, parent_id, correlation_id, debut):
        async with self._pool.acquire() as cx:
            n = await cx.fetchval(f"SELECT nextval('seq_workflow_{type_.lower()}')")
            wid = f"WF-{type_}-{n:06d}"
            await cx.execute(
                "INSERT INTO workflow (id, type, statut, patient_id, correlation_id, parent_id, declencheur, debut) "
                "VALUES ($1, $2, 'EN_COURS', $3, $4, $5, $6::jsonb, $7)",
                wid, type_, patient_id, correlation_id or wid, parent_id, _json(declencheur), debut)
        return await self.obtenir(wid)

    async def maj_workflow(self, workflow_id, **champs):
        cols = [(c, champs[k]) for k, c in _COLS_WF.items() if k in champs]
        sets = ", ".join(f"{c} = ${i + 2}{'::jsonb' if c in _JSON else ''}" for i, (c, _) in enumerate(cols))
        valeurs = [_json(v) if c in _JSON else v for c, v in cols]
        async with self._pool.acquire() as cx:
            await cx.execute(f"UPDATE workflow SET {sets} WHERE id = $1", workflow_id, *valeurs)

    async def ajouter_etape(self, workflow_id, etape):
        async with self._pool.acquire() as cx:
            ordre = await cx.fetchval("SELECT coalesce(max(ordre), 0) + 1 FROM etape_workflow WHERE workflow_id = $1", workflow_id)
            ligne = await cx.fetchrow(
                "INSERT INTO etape_workflow (workflow_id, ordre, code, libelle, protocole, statut, debut, requete) "
                "VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb) RETURNING *",
                workflow_id, ordre, etape["code"], etape["libelle"], etape["protocole"], etape["statut"],
                etape["debut"], _json(etape.get("requete")))
        return self._etape(ligne)

    async def maj_etape(self, etape_id, **champs):
        cols = [(c, champs[k]) for k, c in _COLS_ETAPE.items() if k in champs]
        sets = ", ".join(f"{c} = ${i + 2}{'::jsonb' if c in _JSON else ''}" for i, (c, _) in enumerate(cols))
        valeurs = [_json(v) if c in _JSON else v for c, v in cols]
        async with self._pool.acquire() as cx:
            await cx.execute(f"UPDATE etape_workflow SET {sets} WHERE id = $1", etape_id, *valeurs)

    @staticmethod
    def _etape(l) -> dict:
        return {"id": l["id"], "ordre": l["ordre"], "code": l["code"], "libelle": l["libelle"], "protocole": l["protocole"],
                "statut": l["statut"], "tentatives": l["tentatives"], "debut": l["debut"], "fin": l["fin"],
                "requete": json.loads(l["requete"]) if l["requete"] else None,
                "reponse": json.loads(l["reponse"]) if l["reponse"] else None, "erreur": l["erreur"]}

    async def _completer(self, cx, lignes) -> list[dict]:
        if not lignes:
            return []
        ids = [l["id"] for l in lignes]
        etapes = await cx.fetch("SELECT * FROM etape_workflow WHERE workflow_id = ANY($1::varchar[]) ORDER BY ordre", ids)
        par_wf: dict[str, list] = {}
        for e in etapes:
            par_wf.setdefault(e["workflow_id"], []).append(self._etape(e))
        return [{"id": l["id"], "type": l["type"], "statut": l["statut"], "patientId": l["patient_id"],
                 "correlationId": l["correlation_id"], "parentId": l["parent_id"],
                 "declencheur": json.loads(l["declencheur"]), "contexte": json.loads(l["contexte"]),
                 "debut": l["debut"], "fin": l["fin"], "etapes": par_wf.get(l["id"], [])} for l in lignes]

    async def obtenir(self, workflow_id):
        async with self._pool.acquire() as cx:
            res = await self._completer(cx, await cx.fetch("SELECT * FROM workflow WHERE id = $1", workflow_id))
        return res[0] if res else None

    async def lister(self, *, statut=None, type_=None, patient_id=None, limite=50):
        conditions, params = [], []
        for col, val in (("statut", statut), ("type", type_), ("patient_id", patient_id)):
            if val:
                params.append(val)
                conditions.append(f"{col} = ${len(params)}")
        params.append(limite)
        where = f"WHERE {' AND '.join(conditions)}" if conditions else ""
        async with self._pool.acquire() as cx:
            return await self._completer(cx, await cx.fetch(f"SELECT * FROM workflow {where} ORDER BY debut DESC LIMIT ${len(params)}", *params))

    async def actifs_du_patient(self, patient_id):
        async with self._pool.acquire() as cx:
            return await self._completer(cx, await cx.fetch(
                "SELECT * FROM workflow WHERE patient_id = $1 AND statut = ANY($2::varchar[])", patient_id, list(STATUTS_ACTIFS)))

    async def par_statut(self, statuts):
        async with self._pool.acquire() as cx:
            return await self._completer(cx, await cx.fetch("SELECT * FROM workflow WHERE statut = ANY($1::varchar[])", list(statuts)))
