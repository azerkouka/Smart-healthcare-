"""Vérifie que chaque scénario du capteur produit le niveau de risque attendu pour la démo.

On rejoue N secondes de simulation (1 mesure/s) dans la vraie chaîne NEWS2 + détection.
"""
import random

import pytest

from app.detection import DetecteurAlertes
from app.moteur import constantes_depuis_dict
from app.news2 import Niveau, calculer_news2
from capteur.scenarios import PROFILS, PatientSimule


def rejouer(patient_id, scenario, duree_s, **parametres):
    """Retourne (niveaux successifs, alertes [(t, type, priorite)])."""
    t = {"v": 0.0}
    detecteur = DetecteurAlertes(anti_rafale_s=60, horloge=lambda: t["v"])
    patient = PatientSimule(patient_id, PROFILS[patient_id], rng=random.Random(42))
    patient.appliquer_scenario(scenario, parametres, 0.0)
    niveaux, alertes = [], []
    for seconde in range(duree_s):
        t["v"] = float(seconde)
        c = constantes_depuis_dict(patient.generer(float(seconde)))
        r = calculer_news2(frequence_respiratoire=c.frequence_respiratoire, spo2=c.spo2,
                           oxygene_supplementaire=c.oxygene_supplementaire, tension_systolique=c.tension_systolique,
                           frequence_cardiaque=c.frequence_cardiaque, conscience=c.conscience, temperature=c.temperature)
        niveau, detectees = detecteur.analyser(c, r)
        niveaux.append(niveau)
        alertes += [(seconde, a.type.value, a.priorite.value) for a in detectees]
    return niveaux, alertes


@pytest.mark.parametrize("patient_id", list(PROFILS))
def test_normal_ne_declenche_aucune_alerte(patient_id):
    niveaux, alertes = rejouer(patient_id, "normal", 300)
    assert alertes == []
    assert set(niveaux) == {Niveau.VERT}


def test_tachycardie_orange_sans_rouge():
    niveaux, alertes = rejouer("P001", "tachycardie", 120)
    assert [(t, p) for _, t, p in alertes] == [("SCORE_NEWS2_ELEVE", "MOYENNE")]
    assert niveaux[-1] is Niveau.ORANGE and Niveau.ROUGE not in niveaux


def test_desaturation_stabilisee_a_92_reste_orange():
    """Configuration de démo du workflow B : P002 se dégrade jusqu'à ORANGE et y reste."""
    niveaux, alertes = rejouer("P002", "desaturation", 180, spo2Cible=92)
    assert [(t, p) for _, t, p in alertes] == [("SCORE_NEWS2_ELEVE", "MOYENNE")]
    assert niveaux[-1] is Niveau.ORANGE and Niveau.ROUGE not in niveaux


def test_desaturation_complete_orange_puis_rouge_puis_detresse_avec_rappel():
    _, alertes = rejouer("P002", "desaturation", 120)
    assert [(t, p) for _, t, p in alertes] == [
        ("SCORE_NEWS2_ELEVE", "MOYENNE"),
        ("SCORE_NEWS2_ELEVE", "HAUTE"),
        ("DETRESSE_RESPIRATOIRE", "CRITIQUE"),
        ("DETRESSE_RESPIRATOIRE", "CRITIQUE"),   # rappel : l'urgence persiste au-delà de l'anti-rafale
    ]
    instants = [s for s, _, _ in alertes]
    assert instants[0] < instants[1] < instants[2]
    assert instants[3] - instants[2] == 60       # exactement une fenêtre anti-rafale plus tard


def test_crise_cardiaque_premiere_alerte_est_critique():
    niveaux, alertes = rejouer("P001", "crise_cardiaque", 30)
    assert alertes[0] == (0, "CRISE_CARDIAQUE", "CRITIQUE")
    assert len(alertes) == 1                                  # anti-rafale : une seule en 30 s
    assert set(niveaux) == {Niveau.ROUGE}


def test_chute_une_seule_alerte():
    _, alertes = rejouer("P007", "chute", 60)
    assert [(t, p) for _, t, p in alertes] == [("CHUTE", "CRITIQUE")]
