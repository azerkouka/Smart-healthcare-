"""Tests unitaires du barème NEWS2 : chaque borne de chaque paramètre, puis des scores complets."""
import pytest

from app.news2 import (
    Niveau,
    calculer_news2,
    niveau_depuis_score,
    points_conscience,
    points_frequence_cardiaque,
    points_frequence_respiratoire,
    points_oxygene,
    points_spo2,
    points_temperature,
    points_tension_systolique,
)


@pytest.mark.parametrize("fr, attendu", [(5, 3), (8, 3), (9, 1), (11, 1), (12, 0), (20, 0), (21, 2), (24, 2), (25, 3), (40, 3)])
def test_frequence_respiratoire(fr, attendu):
    assert points_frequence_respiratoire(fr) == attendu


@pytest.mark.parametrize("spo2, attendu", [(80, 3), (91, 3), (92, 2), (93, 2), (94, 1), (95, 1), (96, 0), (100, 0)])
def test_spo2(spo2, attendu):
    assert points_spo2(spo2) == attendu


@pytest.mark.parametrize("o2, attendu", [(True, 2), (False, 0)])
def test_oxygene(o2, attendu):
    assert points_oxygene(o2) == attendu


@pytest.mark.parametrize("tas, attendu", [(70, 3), (90, 3), (91, 2), (100, 2), (101, 1), (110, 1), (111, 0), (219, 0), (220, 3)])
def test_tension_systolique(tas, attendu):
    assert points_tension_systolique(tas) == attendu


@pytest.mark.parametrize("fc, attendu", [(35, 3), (40, 3), (41, 1), (50, 1), (51, 0), (90, 0), (91, 1), (110, 1), (111, 2), (130, 2), (131, 3)])
def test_frequence_cardiaque(fc, attendu):
    assert points_frequence_cardiaque(fc) == attendu


@pytest.mark.parametrize("t, attendu", [(34.0, 3), (35.0, 3), (35.1, 1), (36.0, 1), (36.1, 0), (38.0, 0), (38.1, 1), (39.0, 1), (39.1, 2), (41.0, 2)])
def test_temperature(t, attendu):
    assert points_temperature(t) == attendu


@pytest.mark.parametrize("conscience, attendu", [
    ("ALERTE", 0), ("INCONNUE", 0),
    ("CONFUSION_NOUVELLE", 3), ("REPONSE_VOIX", 3), ("REPONSE_DOULEUR", 3), ("AUCUNE_REPONSE", 3),
])
def test_conscience(conscience, attendu):
    assert points_conscience(conscience) == attendu


@pytest.mark.parametrize("score, niveau", [(0, Niveau.VERT), (4, Niveau.VERT), (5, Niveau.ORANGE), (6, Niveau.ORANGE), (7, Niveau.ROUGE), (20, Niveau.ROUGE)])
def test_niveau_depuis_score(score, niveau):
    assert niveau_depuis_score(score) is niveau


def _calculer(**surcharges):
    stable = dict(frequence_respiratoire=15, spo2=97, oxygene_supplementaire=False, tension_systolique=125,
                  frequence_cardiaque=75, conscience="ALERTE", temperature=36.8)
    stable.update(surcharges)
    return calculer_news2(**stable)


def test_patient_stable_score_nul():
    r = _calculer()
    assert (r.score, r.niveau) == (0, Niveau.VERT)
    assert r.principaux_contributeurs() == []


def test_score_4_reste_vert():
    r = _calculer(frequence_respiratoire=22, spo2=93)  # 2 + 2
    assert (r.score, r.niveau) == (4, Niveau.VERT)


def test_score_5_orange():
    r = _calculer(frequence_respiratoire=22, spo2=93, frequence_cardiaque=95)  # 2 + 2 + 1
    assert (r.score, r.niveau) == (5, Niveau.ORANGE)


def test_score_7_rouge():
    r = _calculer(frequence_respiratoire=25, spo2=91, frequence_cardiaque=95)  # 3 + 3 + 1
    assert (r.score, r.niveau) == (7, Niveau.ROUGE)


def test_score_maximal_20():
    r = calculer_news2(frequence_respiratoire=8, spo2=91, oxygene_supplementaire=True, tension_systolique=90,
                       frequence_cardiaque=131, conscience="AUCUNE_REPONSE", temperature=35.0)
    assert (r.score, r.niveau) == (20, Niveau.ROUGE)


def test_principaux_contributeurs_tries_par_poids():
    r = _calculer(frequence_respiratoire=25, spo2=93, frequence_cardiaque=95)  # FR 3, SpO2 2, FC 1
    assert r.principaux_contributeurs() == ["frequence_respiratoire", "spo2", "frequence_cardiaque"]
