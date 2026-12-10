"""Règles de réservation des rendez-vous (réserver, modifier, annuler)."""
from tests.conftest import assert_probleme, creneaux_libres, reserver


def _creneau(client, medecin="M001", jour="2026-11-24", index=0):
    return creneaux_libres(client, medecinId=medecin, date=jour)[index]


# --- Réservation --------------------------------------------------------------------------
def test_reservation_nominale(client):
    c = _creneau(client)
    r = reserver(client, "P003", c["id"], motif="Douleur thoracique à l'effort")
    assert r.status_code == 201, r.text
    rdv = r.json()
    assert r.headers["location"] == f"/api/rendez-vous/{rdv['id']}"
    assert rdv["id"].startswith("RDV-") and rdv["statut"] == "CONFIRME"
    assert (rdv["medecinId"], rdv["creneauId"], rdv["debut"]) == ("M001", c["id"], c["debut"])
    assert rdv["medecinNom"] == "Dr Leila Mejri"
    assert c["id"] not in [x["id"] for x in creneaux_libres(client, medecinId="M001", date="2026-11-24")]


def test_creneau_deja_pris_409(client):
    c = _creneau(client)
    assert reserver(client, "P003", c["id"]).status_code == 201
    assert_probleme(reserver(client, "P005", c["id"]), 409, "creneau-indisponible")


def test_chevauchement_pour_un_meme_patient_409(client):
    a = _creneau(client, "M001")
    b = next(c for c in creneaux_libres(client, medecinId="M002", date="2026-11-24") if c["debut"] == a["debut"])
    assert reserver(client, "P003", a["id"]).status_code == 201
    corps = assert_probleme(reserver(client, "P003", b["id"]), 409, "chevauchement")
    assert "P003" in corps["detail"]


def test_creneau_passe_409(client, horloge):
    c = _creneau(client, jour="2026-11-23")                    # lundi 8:00
    horloge.avancer(hours=2)                                   # il est 9:00
    assert_probleme(reserver(client, "P003", c["id"]), 409, "creneau-passe")


def test_teleconsultation_impossible_avec_urgentiste_400(client):
    c = _creneau(client, "M004")
    assert_probleme(reserver(client, "P003", c["id"], "TELECONSULTATION"), 400, "teleconsultation-non-proposee")


def test_teleconsultation_nominale(client):
    c = _creneau(client, "M002")
    r = reserver(client, "P002", c["id"], "TELECONSULTATION", origine="WORKFLOW", workflowId="WF-B-42")
    assert r.status_code == 201
    assert (r.json()["type"], r.json()["origine"], r.json()["workflowId"]) == ("TELECONSULTATION", "WORKFLOW", "WF-B-42")


def test_creneau_obligatoire_hors_urgence_400(client):
    corps = assert_probleme(reserver(client, "P003"), 400, "requete-invalide")
    assert "creneauId" in corps["erreurs"][0]["message"]


def test_ressources_inconnues_404(client):
    assert_probleme(reserver(client, "P999", _creneau(client)["id"]), 404, "patient-introuvable")
    assert_probleme(reserver(client, "P003", "CR-999999"), 404, "creneau-introuvable")
    assert_probleme(reserver(client, "P003", "n-importe-quoi"), 404, "creneau-introuvable")


def test_identifiant_patient_mal_forme_400(client):
    assert_probleme(reserver(client, "12", _creneau(client)["id"]), 400, "requete-invalide")


# --- Urgences ------------------------------------------------------------------------------
def test_urgence_premier_creneau_libre_urgentiste(client):
    r = reserver(client, "P001", type_rdv="URGENCE", motif="Alerte télémétrie : crise cardiaque")
    assert r.status_code == 201, r.text
    rdv = r.json()
    assert rdv["medecinId"] == "M004"
    assert rdv["debut"] == "2026-11-23T08:00:00+01:00"          # premier créneau urgentiste (il est 7:00)


def test_urgence_hors_planning_si_aucun_creneau_dans_les_2h(client, horloge):
    horloge.avancer(hours=14)                                   # lundi 21:00 : urgences fermées jusqu'à demain 8 h
    r = reserver(client, "P001", type_rdv="URGENCE")
    assert r.status_code == 201
    assert (r.json()["medecinId"], r.json()["debut"]) == ("M004", "2026-11-23T21:05:00+01:00")
    # Le créneau improvisé n'apparaît pas dans le planning public
    assert all(c["debut"] != "2026-11-23T21:05:00+01:00" for c in creneaux_libres(client, medecinId="M004"))


def test_urgence_ignore_le_chevauchement(client):
    """Une urgence prime : elle est acceptée même si le patient a déjà un RDV au même moment."""
    c = _creneau(client, "M001", jour="2026-11-23")             # lundi 8:00
    assert reserver(client, "P003", c["id"]).status_code == 201
    urgence = _creneau(client, "M004", jour="2026-11-23")       # lundi 8:00 aussi
    assert reserver(client, "P003", urgence["id"], "URGENCE").status_code == 201


# --- Idempotence ---------------------------------------------------------------------------
def test_idempotence(client):
    c = _creneau(client)
    r1 = reserver(client, "P003", c["id"], cle="WF-A-1:etape-3")
    r2 = reserver(client, "P003", c["id"], cle="WF-A-1:etape-3")   # retry de l'orchestrateur
    assert r1.status_code == r2.status_code == 201
    assert r1.json()["id"] == r2.json()["id"]
    total = client.get("/api/rendez-vous", params={"patientId": "P003"}).json()["total"]
    assert total == 1


# --- Lecture -------------------------------------------------------------------------------
def test_statut_honore_deduit(client):
    r = client.get("/api/rendez-vous", params={"patientId": "P001", "statut": "HONORE"})
    assert r.json()["total"] == 1                                # RDV de démo il y a 10 jours
    assert r.json()["elements"][0]["statut"] == "HONORE"


def test_filtres_lot_et_a_venir(client):
    r = client.get("/api/rendez-vous", params={"patientIds": "P001,P002", "aVenir": "true"})
    patients = {e["patientId"] for e in r.json()["elements"]}
    assert patients == {"P001", "P002"}
    assert all(e["statut"] == "CONFIRME" for e in r.json()["elements"])


def test_consulter_inconnu_404(client):
    assert_probleme(client.get("/api/rendez-vous/RDV-999999"), 404, "rendez-vous-introuvable")


# --- Modification --------------------------------------------------------------------------
def test_modifier_creneau_libere_l_ancien(client):
    ancien, nouveau = _creneau(client, index=0), _creneau(client, index=1)
    rdv = reserver(client, "P003", ancien["id"]).json()
    r = client.patch(f"/api/rendez-vous/{rdv['id']}", json={"creneauId": nouveau["id"], "motif": "Décalé"})
    assert r.status_code == 200, r.text
    assert (r.json()["creneauId"], r.json()["motif"]) == (nouveau["id"], "Décalé")
    libres = [c["id"] for c in creneaux_libres(client, medecinId="M001", date="2026-11-24")]
    assert ancien["id"] in libres and nouveau["id"] not in libres


def test_modifier_vers_creneau_pris_409(client):
    a, b = _creneau(client, index=0), _creneau(client, index=1)
    rdv = reserver(client, "P003", a["id"]).json()
    reserver(client, "P005", b["id"])
    assert_probleme(client.patch(f"/api/rendez-vous/{rdv['id']}", json={"creneauId": b["id"]}),
                    409, "creneau-indisponible")


def test_modifier_corps_vide_400(client):
    rdv = reserver(client, "P003", _creneau(client)["id"]).json()
    assert_probleme(client.patch(f"/api/rendez-vous/{rdv['id']}", json={}), 400, "requete-invalide")


# --- Annulation ----------------------------------------------------------------------------
def test_annuler_libere_le_creneau(client):
    c = _creneau(client)
    rdv = reserver(client, "P003", c["id"]).json()
    assert client.delete(f"/api/rendez-vous/{rdv['id']}").status_code == 204
    assert client.get(f"/api/rendez-vous/{rdv['id']}").json()["statut"] == "ANNULE"
    assert c["id"] in [x["id"] for x in creneaux_libres(client, medecinId="M001", date="2026-11-24")]
    assert_probleme(client.delete(f"/api/rendez-vous/{rdv['id']}"), 409, "deja-annule")
    assert_probleme(client.patch(f"/api/rendez-vous/{rdv['id']}", json={"motif": "x"}), 409,
                    "rendez-vous-non-modifiable")


def test_annuler_rendez_vous_passe_409(client):
    honore = client.get("/api/rendez-vous", params={"patientId": "P001", "statut": "HONORE"}).json()["elements"][0]
    assert_probleme(client.delete(f"/api/rendez-vous/{honore['id']}"), 409, "rendez-vous-passe")


def test_correlation_renvoyee(client):
    r = client.get("/api/rendez-vous", headers={"X-Correlation-Id": "WF-A-7"})
    assert r.headers["x-correlation-id"] == "WF-A-7"
    assert client.get("/api/rendez-vous").headers["x-correlation-id"]      # générée si absente
