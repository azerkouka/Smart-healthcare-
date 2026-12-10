"""Tests unitaires de la détection : seuils critiques, anti-rafale, escalade de niveau, hystérésis."""
from dataclasses import replace

import pytest

from app.detection import Constantes, DetecteurAlertes, Priorite, TypeAlerte, detecter_seuils_critiques
from app.news2 import Niveau, calculer_news2


class HorlogeFactice:
    def __init__(self):
        self.t = 1000.0

    def __call__(self):
        return self.t


STABLE = Constantes("P001", frequence_cardiaque=75, spo2=97, frequence_respiratoire=15, temperature=36.8,
                    tension_systolique=125, tension_diastolique=80)
ORANGE = replace(STABLE, frequence_respiratoire=22, spo2=93, frequence_cardiaque=95)   # NEWS2 = 5
ROUGE = replace(STABLE, frequence_respiratoire=25, spo2=91, frequence_cardiaque=95)    # NEWS2 = 7
CRISE = replace(STABLE, frequence_cardiaque=165, tension_systolique=82, tension_diastolique=50)


def analyser(detecteur, c):
    r = calculer_news2(frequence_respiratoire=c.frequence_respiratoire, spo2=c.spo2,
                       oxygene_supplementaire=c.oxygene_supplementaire, tension_systolique=c.tension_systolique,
                       frequence_cardiaque=c.frequence_cardiaque, conscience=c.conscience, temperature=c.temperature)
    return detecteur.analyser(c, r)


@pytest.fixture
def horloge():
    return HorlogeFactice()


@pytest.fixture
def detecteur(horloge):
    return DetecteurAlertes(anti_rafale_s=60, mesures_desescalade=10, horloge=horloge)


# --- Seuils critiques -------------------------------------------------------------
@pytest.mark.parametrize("surcharge, type_attendu", [
    (dict(frequence_cardiaque=150), TypeAlerte.CRISE_CARDIAQUE),
    (dict(frequence_cardiaque=40), TypeAlerte.CRISE_CARDIAQUE),
    (dict(tension_systolique=80, frequence_cardiaque=130), TypeAlerte.CRISE_CARDIAQUE),
    (dict(spo2=85), TypeAlerte.DETRESSE_RESPIRATOIRE),
    (dict(frequence_respiratoire=30), TypeAlerte.DETRESSE_RESPIRATOIRE),
    (dict(chute_detectee=True), TypeAlerte.CHUTE),
    (dict(acceleration_max_g=2.5), TypeAlerte.CHUTE),
])
def test_seuil_critique_detecte(surcharge, type_attendu):
    types = [t for t, _ in detecter_seuils_critiques(replace(STABLE, **surcharge))]
    assert types == [type_attendu]


@pytest.mark.parametrize("surcharge", [
    dict(frequence_cardiaque=149), dict(frequence_cardiaque=41),
    dict(tension_systolique=81, frequence_cardiaque=130), dict(tension_systolique=80, frequence_cardiaque=129),
    dict(spo2=86), dict(frequence_respiratoire=29), dict(acceleration_max_g=2.4),
])
def test_juste_sous_le_seuil_pas_d_urgence(surcharge):
    assert detecter_seuils_critiques(replace(STABLE, **surcharge)) == []


def test_plusieurs_urgences_simultanees():
    c = replace(STABLE, frequence_cardiaque=160, spo2=82, chute_detectee=True)
    types = {t for t, _ in detecter_seuils_critiques(c)}
    assert types == {TypeAlerte.CRISE_CARDIAQUE, TypeAlerte.DETRESSE_RESPIRATOIRE, TypeAlerte.CHUTE}


# --- Comportement du détecteur ----------------------------------------------------------
def test_patient_stable_aucune_alerte(detecteur):
    niveau, alertes = analyser(detecteur, STABLE)
    assert niveau is Niveau.VERT and alertes == []


def test_crise_cardiaque_alerte_critique_sans_doublon_de_score(detecteur):
    niveau, alertes = analyser(detecteur, CRISE)
    assert niveau is Niveau.ROUGE
    assert [(a.type, a.priorite, a.niveau) for a in alertes] == [
        (TypeAlerte.CRISE_CARDIAQUE, Priorite.CRITIQUE, Niveau.ROUGE)
    ]
    assert "165" in alertes[0].message


def test_anti_rafale_par_patient_et_par_type(detecteur, horloge):
    assert len(analyser(detecteur, CRISE)[1]) == 1
    horloge.t += 30
    assert analyser(detecteur, CRISE)[1] == []                   # dans la fenêtre de 60 s
    autre_patient = replace(CRISE, patient_id="P002")
    assert len(analyser(detecteur, autre_patient)[1]) == 1       # un autre patient n'est pas bloqué
    horloge.t += 31
    assert len(analyser(detecteur, CRISE)[1]) == 1               # 61 s plus tard : nouvelle alerte


def test_escalade_vert_orange_rouge(detecteur):
    _, a1 = analyser(detecteur, ORANGE)
    assert [(a.type, a.priorite, a.niveau, a.score_news2) for a in a1] == [
        (TypeAlerte.SCORE_NEWS2_ELEVE, Priorite.MOYENNE, Niveau.ORANGE, 5)
    ]
    _, a2 = analyser(detecteur, ORANGE)
    assert a2 == []                                              # niveau inchangé : pas de répétition
    _, a3 = analyser(detecteur, ROUGE)
    assert [(a.type, a.priorite, a.niveau) for a in a3] == [(TypeAlerte.SCORE_NEWS2_ELEVE, Priorite.HAUTE, Niveau.ROUGE)]


def test_hysteresis_pas_de_rafale_si_oscillation(detecteur):
    analyser(detecteur, ORANGE)
    for _ in range(9):                                           # 9 mesures VERT : pas encore de désescalade
        analyser(detecteur, STABLE)
    assert detecteur.niveau_courant("P001") is Niveau.ORANGE
    assert analyser(detecteur, ORANGE)[1] == []                  # retour ORANGE : pas de nouvelle alerte


def test_desescalade_apres_10_mesures_puis_nouvelle_alerte(detecteur):
    analyser(detecteur, ORANGE)
    for _ in range(10):
        analyser(detecteur, STABLE)
    assert detecteur.niveau_courant("P001") is Niveau.VERT
    assert len(analyser(detecteur, ORANGE)[1]) == 1              # nouvelle dégradation : nouvelle alerte


def test_message_score_cite_les_contributeurs(detecteur):
    _, alertes = analyser(detecteur, ORANGE)
    assert "FR" in alertes[0].message and "SpO2" in alertes[0].message
