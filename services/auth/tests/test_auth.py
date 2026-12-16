"""Service d'authentification : connexion, jetons, vérification pour la Gateway, anti force brute."""
from datetime import timedelta

import jwt
import pytest
from fastapi.testclient import TestClient

from app import jetons
from app.main import creer_application

SECRET = "secret-de-test-suffisamment-long-pour-hs256"


@pytest.fixture
def client():
    with TestClient(creer_application("sqlite://", SECRET)) as c:
        yield c


def connexion(client, username, password="demo1234"):
    return client.post("/auth/login", json={"username": username, "password": password})


@pytest.mark.parametrize("username, role, patient, medecin", [
    ("patient.p001", "PATIENT", "P001", None), ("dr.kooli", "MEDECIN", None, "M002"), ("admin", "ADMIN", None, None),
])
def test_connexion_des_trois_roles(client, username, role, patient, medecin):
    r = connexion(client, username)
    assert r.status_code == 200
    corps = r.json()
    assert corps["tokenType"] == "Bearer" and corps["expireDans"] == 8 * 3600
    claims = jetons.verifier(SECRET, corps["accessToken"])
    assert (claims["sub"], claims["role"], claims.get("patientId"), claims.get("medecinId")) == (username, role, patient, medecin)
    assert claims["aud"] == "smart-healthcare" and claims["iss"] == "smart-healthcare-auth"


def test_identifiants_invalides_meme_reponse(client):
    """Même réponse pour un compte inconnu et un mauvais mot de passe : pas d'énumération des comptes."""
    a, b = connexion(client, "inconnu"), connexion(client, "admin", "mauvais")
    assert a.status_code == b.status_code == 401
    assert a.json()["detail"] == b.json()["detail"]
    assert a.headers["content-type"].startswith("application/problem+json")


def test_anti_force_brute(client):
    for _ in range(5):
        assert connexion(client, "dr.mejri", "faux").status_code == 401
    r = connexion(client, "dr.mejri", "demo1234")              # même le bon mot de passe est bloqué
    assert r.status_code == 429 and r.headers["retry-after"] == "60"
    assert connexion(client, "dr.kooli").status_code == 200    # les autres comptes ne sont pas touchés


def test_verify_pour_la_gateway(client):
    jeton = connexion(client, "patient.p002").json()["accessToken"]
    r = client.get("/auth/verify", headers={"Authorization": f"Bearer {jeton}"})
    assert r.status_code == 200
    assert (r.headers["x-user-id"], r.headers["x-user-role"], r.headers["x-patient-id"]) == ("patient.p002", "PATIENT", "P002")


def test_verify_jeton_dans_l_uri_d_origine(client):
    """WebSocket et EventSource : le jeton est dans l'URL d'origine que transmet la Gateway."""
    jeton = connexion(client, "dr.saidi").json()["accessToken"]
    r = client.get("/auth/verify", headers={"X-Original-URI": f"/orchestrator/flux?token={jeton}"})
    assert r.status_code == 200 and r.headers["x-medecin-id"] == "M003"


def test_verify_jeton_signalr_access_token(client):
    """SignalR (service 5) place le jeton dans ?access_token= lors de l'ouverture du WebSocket."""
    jeton = connexion(client, "dr.saidi").json()["accessToken"]
    uri = f"/teleconsultation/hubs/salle?id=Zx9-connexion&access_token={jeton}"
    r = client.get("/auth/verify", headers={"X-Original-URI": uri})
    assert r.status_code == 200 and r.headers["x-medecin-id"] == "M003"
    assert client.get("/auth/verify", headers={"X-Original-URI": "/teleconsultation/hubs/salle?id=Zx9"}).status_code == 401


@pytest.mark.parametrize("jeton", [
    None,
    "pas.un.jwt",
    jetons.emettre("un-autre-secret-de-plus-de-32-caracteres!!", sujet="pirate", role="ADMIN", duree=timedelta(hours=1)),
    jetons.emettre(SECRET, sujet="admin", role="ADMIN", duree=timedelta(seconds=-120)),          # expiré
])
def test_verify_refuse(client, jeton):
    r = client.get("/auth/verify", headers={"Authorization": f"Bearer {jeton}"} if jeton else {})
    assert r.status_code == 401 and "Bearer" in r.headers["www-authenticate"]


def test_jeton_alg_none_refuse(client):
    """Attaque classique : un jeton non signé (alg=none) doit être rejeté."""
    falsifie = jwt.encode({"sub": "admin", "role": "ADMIN", "aud": "smart-healthcare", "iss": "smart-healthcare-auth",
                           "iat": 1, "exp": 9999999999}, key=None, algorithm="none")
    assert client.get("/auth/verify", headers={"Authorization": f"Bearer {falsifie}"}).status_code == 401


def test_me_et_jeton_service(client):
    jeton = connexion(client, "admin").json()["accessToken"]
    assert client.get("/auth/me", headers={"Authorization": f"Bearer {jeton}"}).json()["role"] == "ADMIN"
    assert client.post("/auth/jeton-service", json={"clientId": "outil-demo", "clientSecret": "faux"}).status_code == 401
    service = client.post("/auth/jeton-service", json={"clientId": "outil-demo", "clientSecret": "demo-secret-outillage"}).json()
    claims = jetons.verifier(SECRET, service["accessToken"])
    assert (claims["role"], claims["iss"], service["expireDans"]) == ("SYSTEME", "smart-healthcare-service", 300)


def test_comptes_demo_et_sante(client):
    corps = client.get("/auth/comptes-demo").json()
    assert corps["motDePasse"] == "demo1234" and {c["role"] for c in corps["comptes"]} == {"PATIENT", "MEDECIN", "ADMIN"}
    assert client.get("/auth/health").json()["statut"] == "UP"


def test_secret_trop_court_refuse():
    with pytest.raises(RuntimeError):
        creer_application("sqlite://", "court")
