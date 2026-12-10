"""Sécurité de l'orchestrateur : API protégée et jetons de service sur les appels sortants."""
from dataclasses import replace
from datetime import datetime, timedelta, timezone

import httpx
import jwt
import pytest
from fastapi.testclient import TestClient

from app.clients.http import ClientPortail
from app.main import creer_application
from app.securite import jeton_service
from tests.factices import env  # noqa: F401  (fixture)

SECRET = "secret-de-test-suffisamment-long-pour-hs256"


def jeton(role, **claims):
    m = datetime.now(timezone.utc)
    return jwt.encode({"iss": "smart-healthcare-auth", "aud": "smart-healthcare", "sub": "u", "role": role, "iat": m,
                       "exp": m + timedelta(hours=1), **claims}, SECRET, algorithm="HS256")


@pytest.fixture
def api(env):
    app = creer_application(replace(env.config, jwt_secret=SECRET), clients=env.clients, depot=env.depot)
    with TestClient(app) as client:
        yield client


def entete(role, **claims):
    return {"Authorization": f"Bearer {jeton(role, **claims)}"}


def test_api_protegee(api):
    assert api.get("/orchestrator/workflows").status_code == 401
    assert api.get("/orchestrator/workflows", headers=entete("PATIENT", patientId="P001")).status_code == 403
    assert api.get("/orchestrator/workflows", headers=entete("MEDECIN", medecinId="M001")).status_code == 200
    assert api.get("/orchestrator/health").status_code == 200                       # supervision publique


def test_jeton_en_parametre_pour_eventsource(api):
    """EventSource (SSE) ne peut pas envoyer d'en-tête : ?token= est accepté."""
    assert api.get("/orchestrator/workflows", params={"token": jeton("ADMIN")}).status_code == 200


def test_declenchement_reserve_aux_soignants(api):
    corps = {"type": "A", "patientId": "P001"}
    assert api.post("/orchestrator/workflows", json=corps, headers=entete("PATIENT", patientId="P001")).status_code == 403
    assert api.post("/orchestrator/workflows", json=corps, headers=entete("MEDECIN")).status_code == 202


def test_webhook_reserve_aux_services(api):
    corps = {"teleconsultationId": "TLC-1", "workflowId": "WF-B-000001", "decision": "RAS"}
    assert api.post("/orchestrator/callbacks/teleconsultation-terminee", json=corps, headers=entete("MEDECIN")).status_code == 403
    r = api.post("/orchestrator/callbacks/teleconsultation-terminee", json=corps,
                 headers={"Authorization": f"Bearer {jeton_service(SECRET, 'teleconsultation')}"})
    assert r.status_code == 202 and r.json()["raison"] == "workflow inconnu"


def test_patient_ne_suit_que_ses_constantes(api):
    assert api.get("/orchestrator/flux/constantes/P002", headers=entete("PATIENT", patientId="P001")).status_code == 403


async def test_appels_sortants_portent_un_jeton_de_service():
    vu = {}

    def capturer(requete):
        vu["authorization"] = requete.headers.get("authorization")
        return httpx.Response(200, json={"patientId": "P001"})
    client = ClientPortail("http://portail", transport=httpx.MockTransport(capturer), jeton=lambda: jeton_service(SECRET))
    await client.profil("P001")
    claims = jwt.decode(vu["authorization"][7:], SECRET, algorithms=["HS256"], audience="smart-healthcare")
    assert (claims["role"], claims["sub"], claims["iss"]) == ("SYSTEME", "service:orchestrateur", "smart-healthcare-service")
