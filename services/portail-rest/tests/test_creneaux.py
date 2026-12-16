"""Consultation des créneaux libres : filtres, pagination, validation."""
from tests.conftest import assert_probleme, creneaux_libres


def test_liste_paginee_et_triee(client):
    r = client.get("/api/creneaux", params={"taille": 5, "page": 2})
    assert r.status_code == 200
    corps = r.json()
    assert (corps["page"], corps["taille"], len(corps["elements"])) == (2, 5, 5)
    assert corps["pages"] == -(-corps["total"] // 5)
    debuts = [c["debut"] for c in corps["elements"]]
    assert debuts == sorted(debuts)
    assert all(c["statut"] == "LIBRE" for c in corps["elements"])
    assert set(corps["elements"][0]) >= {"id", "medecinId", "medecinNom", "specialite", "debut", "fin", "statut"}


def test_filtre_medecin_et_jour(client):
    # Mardi 24/11 : 16 créneaux de 30 min pour M002 (8 h – 12 h, 13 h – 17 h)
    elements = creneaux_libres(client, medecinId="M002", date="2026-11-24")
    assert len(elements) == 16
    assert all(c["medecinId"] == "M002" and c["debut"].startswith("2026-11-24T") for c in elements)
    assert elements[0]["debut"] == "2026-11-24T08:00:00+01:00"            # heure de Tunis explicite


def test_creneaux_deja_reserves_exclus(client):
    # Le jeu de démo réserve M003 le 24/11 à 9 h (suivi de grossesse de P006)
    elements = creneaux_libres(client, medecinId="M003", date="2026-11-24")
    assert len(elements) == 15
    assert "2026-11-24T09:00:00+01:00" not in [c["debut"] for c in elements]


def test_creneaux_passes_exclus(client, horloge):
    horloge.avancer(hours=3, minutes=10)                                   # lundi 10:10
    elements = creneaux_libres(client, medecinId="M003", date="2026-11-23")
    assert len(elements) == 11                                             # 8:00 → 10:00 ne sont plus proposés
    assert elements[0]["debut"] == "2026-11-23T10:30:00+01:00"


def test_filtre_teleconsultation_exclut_urgentiste(client):
    elements = creneaux_libres(client, type="TELECONSULTATION", date="2026-11-24")
    assert elements and "M004" not in {c["medecinId"] for c in elements}


def test_filtre_specialite(client):
    elements = creneaux_libres(client, specialite="cardiologie", date="2026-11-24")
    assert {c["medecinId"] for c in elements} == {"M001"}


def test_weekend_seul_urgentiste(client):
    elements = creneaux_libres(client, date="2026-11-28")                 # samedi
    assert {c["medecinId"] for c in elements} == {"M004"}


def test_taille_superieure_a_100_refusee(client):
    corps = assert_probleme(client.get("/api/creneaux", params={"taille": 101}), 400, "requete-invalide")
    assert corps["erreurs"][0]["champ"] == "query.taille"


def test_date_invalide_refusee(client):
    assert_probleme(client.get("/api/creneaux", params={"date": "24/11/2026"}), 400, "requete-invalide")


def test_medecins(client):
    r = client.get("/api/medecins", params={"teleconsultation": "true"})
    assert [m["id"] for m in r.json()] == ["M001", "M002", "M003", "M005"]


def test_planning_glissant_au_dela_des_14_premiers_jours(client, horloge):
    """Le planning créé au premier démarrage s'épuise au bout de 14 jours : il doit être prolongé."""
    from app import seed
    assert creneaux_libres(client, medecinId="M003", date="2026-12-14") == []      # hors de la fenêtre initiale
    horloge.avancer(days=20)                                                         # dimanche 13 décembre
    with client.app.state.sessions() as session:
        crees = seed.completer_planning(session, horloge.maintenant())
        assert crees > 0
        assert seed.completer_planning(session, horloge.maintenant()) == 0          # idempotent : rien en double
    assert len(creneaux_libres(client, medecinId="M003", date="2026-12-14")) == 16  # lundi : 8 h-12 h et 13 h-17 h
    assert creneaux_libres(client, medecinId="M003", date="2026-12-19") == []       # samedi : pas de consultation
    assert len(creneaux_libres(client, medecinId="M004", date="2026-12-19")) == 24  # l'urgentiste travaille 7 j / 7


def test_planning_complete_sans_toucher_aux_jours_existants(client):
    """Un jour déjà planifié (avec ses réservations) n'est jamais régénéré."""
    from app import seed
    avant = creneaux_libres(client, medecinId="M003", date="2026-11-24")
    with client.app.state.sessions() as session:
        assert seed.completer_planning(session, client.app.state.horloge.maintenant()) == 0
    assert creneaux_libres(client, medecinId="M003", date="2026-11-24") == avant     # le 9 h réservé reste exclu
