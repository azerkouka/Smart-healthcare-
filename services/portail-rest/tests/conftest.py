"""Fixtures : application complète sur SQLite en mémoire, horloge fixe, données de démo chargées."""
from datetime import datetime, timezone

import pytest
from fastapi.testclient import TestClient

from app.config import Config
from app.horloge import FUSEAU, HorlogeFixe
from app.main import creer_application

# Lundi 23 novembre 2026, 07:00 à Tunis : avant l'ouverture des consultations (08:00)
LUNDI_7H = datetime(2026, 11, 23, 7, 0, tzinfo=FUSEAU).astimezone(timezone.utc)


@pytest.fixture
def horloge():
    return HorlogeFixe(LUNDI_7H)


@pytest.fixture
def client(horloge):
    app = creer_application(Config(database_url="sqlite://", donnees_demo=True, niveau_log="WARNING", url_publique=""),
                            horloge)
    with TestClient(app) as c:
        yield c


def creneaux_libres(client, **filtres):
    params = {"taille": 100, **filtres}
    reponse = client.get("/api/creneaux", params=params)
    assert reponse.status_code == 200, reponse.text
    return reponse.json()["elements"]


def reserver(client, patient_id, creneau_id=None, type_rdv="PRESENTIEL", **extra):
    corps = {"patientId": patient_id, "type": type_rdv, **extra}
    if creneau_id:
        corps["creneauId"] = creneau_id
    entetes = {"Idempotency-Key": extra.pop("cle")} if "cle" in extra else {}
    corps.pop("cle", None)
    return client.post("/api/rendez-vous", json=corps, headers=entetes)


def assert_probleme(reponse, statut, code):
    """Vérifie une erreur RFC 9457."""
    assert reponse.status_code == statut, reponse.text
    assert reponse.headers["content-type"].startswith("application/problem+json")
    corps = reponse.json()
    assert corps["status"] == statut
    assert corps["type"].endswith("/" + code), corps
    assert corps["correlationId"]
    return corps
