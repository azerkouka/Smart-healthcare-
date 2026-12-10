"""Sécurité : JWT vérifié par le service, rôles, et isolation des données d'un patient."""
from datetime import datetime, timedelta, timezone

import jwt
import pytest
from fastapi.testclient import TestClient

from app.config import Config
from app.main import creer_application
from tests.conftest import LUNDI_7H, assert_probleme

SECRET = "secret-de-test-suffisamment-long-pour-hs256"


def jeton(role, sujet="u", secret=SECRET, expire_dans=timedelta(hours=1), **claims):
    maintenant = datetime.now(timezone.utc)
    return jwt.encode({"iss": "smart-healthcare-auth", "aud": "smart-healthcare", "sub": sujet, "role": role,
                       "iat": maintenant, "exp": maintenant + expire_dans, **claims}, secret, algorithm="HS256")


PATIENT_1 = {"Authorization": f"Bearer {jeton('PATIENT', 'patient.p001', patientId='P001')}"}
MEDECIN = {"Authorization": f"Bearer {jeton('MEDECIN', 'dr.mejri', medecinId='M001')}"}
ADMIN = {"Authorization": f"Bearer {jeton('ADMIN', 'admin')}"}
SYSTEME = {"Authorization": f"Bearer {jeton('SYSTEME', 'service:orchestrateur')}"}


@pytest.fixture
def client(horloge):
    from app.horloge import HorlogeFixe
    app = creer_application(Config(database_url="sqlite://", donnees_demo=True, niveau_log="WARNING", url_publique="",
                                   jwt_secret=SECRET), HorlogeFixe(LUNDI_7H))
    with TestClient(app) as c:
        yield c


@pytest.mark.parametrize("entetes", [
    {},
    {"Authorization": "Basic YWRtaW46YWRtaW4="},
    {"Authorization": f"Bearer {jeton('ADMIN', secret='un-autre-secret-assez-long-pour-hs256-xx')}"},
    {"Authorization": f"Bearer {jeton('ADMIN', expire_dans=timedelta(minutes=-5))}"},
])
def test_jeton_absent_falsifie_ou_expire_401(client, entetes):
    assert_probleme(client.get("/api/medecins", headers=entetes), 401, "non-authentifie")


def test_sante_reste_publique(client):
    assert client.get("/health").status_code == 200


def test_patient_ne_voit_que_ses_rendez_vous(client):
    r = client.get("/api/rendez-vous", headers=PATIENT_1).json()
    assert r["total"] >= 1 and {e["patientId"] for e in r["elements"]} == {"P001"}       # filtre imposé
    assert_probleme(client.get("/api/rendez-vous", params={"patientId": "P002"}, headers=PATIENT_1), 403, "acces-refuse")
    assert_probleme(client.get("/api/rendez-vous", params={"patientIds": "P001,P002"}, headers=PATIENT_1), 403, "acces-refuse")
    tous = client.get("/api/rendez-vous", headers=MEDECIN).json()
    assert {e["patientId"] for e in tous["elements"]} > {"P001"}                          # le médecin voit tout


def test_patient_ne_lit_pas_le_rendez_vous_d_un_autre(client):
    autre = client.get("/api/rendez-vous", params={"patientId": "P006"}, headers=MEDECIN).json()["elements"][0]
    assert_probleme(client.get(f"/api/rendez-vous/{autre['id']}", headers=PATIENT_1), 403, "acces-refuse")
    assert_probleme(client.delete(f"/api/rendez-vous/{autre['id']}", headers=PATIENT_1), 403, "acces-refuse")
    assert client.get(f"/api/rendez-vous/{autre['id']}", headers=MEDECIN).status_code == 200


def test_patient_reserve_pour_lui_seulement(client):
    creneau = client.get("/api/creneaux", params={"medecinId": "M003", "taille": 2}, headers=PATIENT_1).json()["elements"]
    r = client.post("/api/rendez-vous", json={"patientId": "P001", "creneauId": creneau[0]["id"], "type": "PRESENTIEL"}, headers=PATIENT_1)
    assert r.status_code == 201
    assert_probleme(client.post("/api/rendez-vous", json={"patientId": "P002", "creneauId": creneau[1]["id"], "type": "PRESENTIEL"},
                                headers=PATIENT_1), 403, "acces-refuse")
    assert_probleme(client.post("/api/rendez-vous", json={"patientId": "P001", "type": "URGENCE"}, headers=PATIENT_1), 403, "acces-refuse")


def test_origine_workflow_reservee_au_systeme(client):
    corps = {"patientId": "P001", "type": "URGENCE", "origine": "WORKFLOW", "workflowId": "WF-A-1"}
    assert_probleme(client.post("/api/rendez-vous", json=corps, headers=MEDECIN), 403, "acces-refuse")
    assert client.post("/api/rendez-vous", json=corps, headers=SYSTEME).status_code == 201


def test_profil_et_ordonnances(client):
    assert client.get("/api/patients/P001/profil", headers=PATIENT_1).status_code == 200
    assert_probleme(client.get("/api/patients/P002/profil", headers=PATIENT_1), 403, "acces-refuse")
    assert_probleme(client.get("/api/patients/P002/ordonnances", headers=PATIENT_1), 403, "acces-refuse")
    ordo = client.get("/api/patients/P002/ordonnances", headers=MEDECIN).json()["elements"][0]
    assert_probleme(client.get(f"/api/ordonnances/{ordo['id']}", headers=PATIENT_1), 403, "acces-refuse")
    # Coordonnées : modifiées par le patient lui-même ou par un administrateur, pas par un médecin
    assert client.patch("/api/patients/P001/profil", json={"ville": "Ariana"}, headers=PATIENT_1).status_code == 200
    assert_probleme(client.patch("/api/patients/P001/profil", json={"ville": "Sousse"}, headers=MEDECIN), 403, "acces-refuse")
    assert client.patch("/api/patients/P001/profil", json={"ville": "Sousse"}, headers=ADMIN).status_code == 200


def test_ambulance_reservee_aux_soignants_et_au_systeme(client):
    corps = {"patientId": "P001", "motif": "Crise cardiaque", "priorite": "P1"}
    assert_probleme(client.post("/api/ambulances/dispatch", json=corps, headers=PATIENT_1), 403, "acces-refuse")
    mission = client.post("/api/ambulances/dispatch", json=corps, headers=SYSTEME).json()
    assert client.get(f"/api/ambulances/{mission['id']}", headers=PATIENT_1).status_code == 200      # sa propre ambulance
