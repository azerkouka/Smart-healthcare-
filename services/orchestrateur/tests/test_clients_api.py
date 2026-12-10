"""Clients HTTP (classification des erreurs) et API de l'orchestrateur."""
import httpx
import pytest
from fastapi.testclient import TestClient

from app.clients.http import ClientDashboard, ClientPortail
from app.erreurs import ErreurMetier, ErreurTransitoire
from app.main import creer_application
from tests.factices import env  # noqa: F401  (fixture)


def portail(gestionnaire):
    return ClientPortail("http://portail", transport=httpx.MockTransport(gestionnaire))


async def test_rest_409_rfc9457_est_une_erreur_metier():
    c = portail(lambda r: httpx.Response(409, json={"type": "https://x/erreurs/creneau-indisponible", "title": "Créneau indisponible",
                                                      "status": 409, "detail": "Le créneau CR-000001 est déjà réservé"}))
    with pytest.raises(ErreurMetier) as e:
        await c.reserver({"patientId": "P001"}, cle="k")
    assert (e.value.code, e.value.statut) == ("creneau-indisponible", 409)


async def test_rest_5xx_et_reseau_sont_transitoires():
    with pytest.raises(ErreurTransitoire):
        await portail(lambda r: httpx.Response(503)).profil("P001")

    def coupe(r):
        raise httpx.ConnectError("refusée")
    with pytest.raises(ErreurTransitoire):
        await portail(coupe).profil("P001")


async def test_rest_entetes_correlation_et_idempotence():
    vus = {}

    def capturer(r):
        vus.update(r.headers)
        return httpx.Response(201, json={"id": "AMB-000001"})
    await portail(capturer).dispatcher_ambulance({"patientId": "P001"}, cle="WF-A-1:ambulance", correlation_id="WF-A-1")
    assert (vus["idempotency-key"], vus["x-correlation-id"]) == ("WF-A-1:ambulance", "WF-A-1")


async def test_compensation_idempotente_deja_annule():
    c = portail(lambda r: httpx.Response(409, json={"type": "https://x/erreurs/deja-annule", "title": "x", "status": 409}))
    await c.annuler("RDV-000001")                                         # pas d'exception : l'objectif est atteint


async def test_graphql_erreur_typee_et_erreur_interne():
    introuvable = ClientDashboard("http://gql/graphql", transport=httpx.MockTransport(
        lambda r: httpx.Response(200, json={"errors": [{"message": "Patient introuvable", "extensions": {"code": "INTROUVABLE"}}]})))
    with pytest.raises(ErreurMetier) as e:
        await introuvable.ajouter_alerte({})
    assert e.value.code == "INTROUVABLE"
    interne = ClientDashboard("http://gql/graphql", transport=httpx.MockTransport(
        lambda r: httpx.Response(200, json={"errors": [{"message": "x", "extensions": {"code": "INTERNAL_SERVER_ERROR"}}]})))
    with pytest.raises(ErreurTransitoire):
        await interne.ajouter_alerte({})


# --- API -------------------------------------------------------------------------------------
@pytest.fixture
def api(env):
    app = creer_application(env.config, clients=env.clients, depot=env.depot)
    with TestClient(app) as client:
        client.orch = lambda: app.state.orchestrateur
        yield client


def test_api_declenchement_et_consultation(api):
    r = api.post("/orchestrator/workflows", json={"type": "A", "patientId": "P001"})
    assert r.status_code == 202
    wid = r.json()["workflowId"]
    detail = api.get(f"/orchestrator/workflows/{wid}").json()
    assert detail["type"] == "A" and detail["etapes"][0]["code"] == "ALERTE_RECUE"
    assert api.get("/orchestrator/workflows", params={"type": "A"}).json()[0]["id"] == wid
    # Un second déclenchement pendant que A est actif ou vient d'être créé
    second = api.post("/orchestrator/workflows", json={"type": "A", "patientId": "P001"})
    assert second.status_code in (202, 409)


def test_api_validation_et_404(api):
    assert api.post("/orchestrator/workflows", json={"type": "C", "patientId": "P001"}).status_code == 422
    assert api.post("/orchestrator/workflows", json={"type": "A", "patientId": "X"}).status_code == 422
    assert api.get("/orchestrator/workflows/WF-A-999999").status_code == 404


def test_api_webhook_fin_de_teleconsultation(api):
    wid = api.post("/orchestrator/workflows", json={"type": "B", "patientId": "P002"}).json()["workflowId"]
    import time
    for _ in range(50):                                                   # attendre la mise en attente du workflow B
        if api.get(f"/orchestrator/workflows/{wid}").json()["statut"] == "EN_ATTENTE":
            break
        time.sleep(0.02)
    tlc = api.get(f"/orchestrator/workflows/{wid}").json()["contexte"]["teleconsultationId"]
    r = api.post("/orchestrator/callbacks/teleconsultation-terminee",
                 json={"teleconsultationId": tlc, "workflowId": wid, "decision": "RAS", "dureeSecondes": 300})
    assert r.status_code == 202 and r.json()["traite"] is True
    assert api.post("/orchestrator/callbacks/teleconsultation-terminee",
                    json={"teleconsultationId": tlc, "workflowId": wid, "decision": "INCONNUE"}).status_code == 422


def test_api_sante(api):
    r = api.get("/orchestrator/health").json()
    assert r["statut"] == "UP" and r["ecouteAlertes"] == "désactivée"
