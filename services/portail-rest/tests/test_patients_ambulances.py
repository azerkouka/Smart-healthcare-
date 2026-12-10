"""Profil, ordonnances et ambulances."""
import pytest

from tests.conftest import assert_probleme


# --- Profil --------------------------------------------------------------------------------
def test_profil(client):
    r = client.get("/api/patients/P001/profil")
    assert r.status_code == 200
    p = r.json()
    assert (p["nom"], p["dateNaissance"], p["medecinTraitantId"]) == ("Ben Salah", "1959-03-12", "M001")
    assert p["contactUrgenceNom"].startswith("Leila")


def test_profil_inconnu_et_mal_forme(client):
    assert_probleme(client.get("/api/patients/P999/profil"), 404, "patient-introuvable")
    assert_probleme(client.get("/api/patients/X1/profil"), 400, "requete-invalide")


def test_mise_a_jour_coordonnees(client):
    r = client.patch("/api/patients/P006/profil", json={"telephone": "+216 55 000 111", "ville": "Ariana"})
    assert r.status_code == 200
    assert (r.json()["telephone"], r.json()["ville"], r.json()["nom"]) == ("+216 55 000 111", "Ariana", "Hamdi")
    assert client.get("/api/patients/P006/profil").json()["ville"] == "Ariana"


@pytest.mark.parametrize("corps", [
    {"telephone": "abc"},
    {"email": "pas-un-email"},
    {"nom": "Autre"},                    # l'état civil n'est pas modifiable ici (il relève du DPI)
    {},
])
def test_mise_a_jour_invalide_400(client, corps):
    assert_probleme(client.patch("/api/patients/P006/profil", json=corps), 400, "requete-invalide")


# --- Ordonnances ---------------------------------------------------------------------------
def test_ordonnances_plus_recentes_d_abord(client):
    r = client.get("/api/patients/P001/ordonnances").json()
    assert r["total"] == 2
    dates = [o["date"] for o in r["elements"]]
    assert dates == sorted(dates, reverse=True)
    assert r["elements"][0]["lignes"][0]["medicament"] == "Bisoprolol 5 mg"
    ordonnance = client.get(f"/api/ordonnances/{r['elements'][0]['id']}")
    assert ordonnance.status_code == 200 and len(ordonnance.json()["lignes"]) == 3


def test_ordonnances_vides_et_inconnues(client):
    assert client.get("/api/patients/P009/ordonnances").json()["total"] == 0
    assert_probleme(client.get("/api/ordonnances/ORD-999999"), 404, "ordonnance-introuvable")


# --- Ambulances ----------------------------------------------------------------------------
def _dispatch(client, **corps):
    return client.post("/api/ambulances/dispatch",
                       json={"patientId": "P001", "motif": "Crise cardiaque (alerte télémétrie)", "priorite": "P1", **corps})


def test_dispatch_p1(client):
    r = _dispatch(client, workflowId="WF-A-1")
    assert r.status_code == 201, r.text
    m = r.json()
    assert m["id"].startswith("AMB-") and r.headers["location"] == f"/api/ambulances/{m['id']}"
    assert (m["statut"], m["vehicule"], m["delaiEstimeMinutes"]) == ("DEMANDEE", "SMUR-TUN-01", 8)
    assert m["adresse"] == "12 rue de Marseille, Tunis"                      # adresse du profil par défaut


@pytest.mark.parametrize("ecoule, statut, delai", [
    ({"seconds": 10}, "DEMANDEE", 7),
    ({"seconds": 30}, "ENGAGEE", 4),
    ({"minutes": 2}, "SUR_PLACE", 0),
    ({"minutes": 4}, "EN_TRANSPORT", 0),
    ({"minutes": 7}, "ARRIVEE_HOPITAL", 0),
])
def test_progression_simulee_du_statut(client, horloge, ecoule, statut, delai):
    mission = _dispatch(client).json()
    horloge.avancer(**ecoule)
    m = client.get(f"/api/ambulances/{mission['id']}").json()
    assert (m["statut"], m["delaiEstimeMinutes"]) == (statut, delai)


def test_dispatch_idempotent_et_flotte_tournante(client):
    a = client.post("/api/ambulances/dispatch", headers={"Idempotency-Key": "WF-A-9:ambulance"},
                    json={"patientId": "P001", "motif": "Crise cardiaque", "priorite": "P1"}).json()
    b = client.post("/api/ambulances/dispatch", headers={"Idempotency-Key": "WF-A-9:ambulance"},
                    json={"patientId": "P001", "motif": "Crise cardiaque", "priorite": "P1"}).json()
    assert a["id"] == b["id"]
    c = _dispatch(client, patientId="P007").json()
    assert c["vehicule"] == "SMUR-TUN-02"                                      # véhicule suivant de la flotte


def test_dispatch_erreurs(client):
    assert_probleme(_dispatch(client, patientId="P999"), 404, "patient-introuvable")
    assert_probleme(_dispatch(client, priorite="P9"), 400, "requete-invalide")
    assert_probleme(client.get("/api/ambulances/AMB-999999"), 404, "mission-introuvable")


def test_route_inconnue_au_format_probleme(client):
    assert_probleme(client.get("/api/inexistant"), 404, "ressource-introuvable")


def test_corps_illisible_400_en_francais(client):
    """Corps non UTF-8 (ex. console Windows) : erreur claire au format problème, pas un message de framework."""
    r = client.post("/api/rendez-vous", content="{\"motif\": \"diab\xe8te\"}".encode("latin-1"),
                    headers={"Content-Type": "application/json"})
    corps = assert_probleme(r, 400, "requete-invalide")
    assert "UTF-8" in corps["detail"] or corps.get("erreurs")


def test_sante(client):
    assert client.get("/health").json() == {"statut": "UP", "service": "portail-rest", "baseDeDonnees": "UP"}
