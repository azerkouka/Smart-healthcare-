from dataclasses import replace

import pytest

from app.detection import Constantes
from app.validation import MesureInvalide, valider_constantes

VALIDE = Constantes("P001", frequence_cardiaque=75, spo2=97, frequence_respiratoire=15, temperature=36.8,
                    tension_systolique=125, tension_diastolique=80)


def test_mesure_valide():
    valider_constantes(VALIDE)


@pytest.mark.parametrize("patient_id", ["", "001", "X001", "P1", "P0000001"])
def test_identifiant_invalide(patient_id):
    with pytest.raises(MesureInvalide, match="identifiant"):
        valider_constantes(replace(VALIDE, patient_id=patient_id))


@pytest.mark.parametrize("surcharge", [
    dict(frequence_cardiaque=0), dict(frequence_cardiaque=400), dict(spo2=101), dict(spo2=10),
    dict(temperature=50.0), dict(frequence_respiratoire=0), dict(tension_systolique=300),
])
def test_valeur_hors_bornes(surcharge):
    with pytest.raises(MesureInvalide, match="hors"):
        valider_constantes(replace(VALIDE, **surcharge))


def test_diastolique_superieure_a_systolique():
    with pytest.raises(MesureInvalide, match="diastolique"):
        valider_constantes(replace(VALIDE, tension_systolique=90, tension_diastolique=95))
