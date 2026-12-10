"""Validation des mesures entrantes (bornes physiologiquement plausibles).

Une mesure hors bornes vient d'un capteur défaillant ou mal posé : elle est rejetée
(et comptée dans l'accusé) plutôt que de déclencher une fausse alerte.
"""
from __future__ import annotations

import re

from .detection import Constantes

MOTIF_PATIENT = re.compile(r"^P[0-9]{3,6}$")

BORNES: dict[str, tuple[float, float]] = {
    "frequence_cardiaque": (20, 250),
    "spo2": (50, 100),
    "frequence_respiratoire": (4, 60),
    "temperature": (30.0, 44.0),
    "tension_systolique": (50, 260),
    "tension_diastolique": (20, 160),
    "acceleration_max_g": (0.0, 16.0),
}


class MesureInvalide(ValueError):
    """Mesure rejetée : identifiant mal formé ou valeur hors bornes."""


def valider_patient_id(patient_id: str) -> None:
    if not MOTIF_PATIENT.match(patient_id or ""):
        raise MesureInvalide(f"identifiant patient invalide : {patient_id!r} (attendu P001…)")


def valider_constantes(c: Constantes) -> None:
    valider_patient_id(c.patient_id)
    erreurs = []
    for champ, (mini, maxi) in BORNES.items():
        valeur = getattr(c, champ)
        if not (mini <= valeur <= maxi):
            erreurs.append(f"{champ}={valeur} hors [{mini}, {maxi}]")
    if c.tension_diastolique >= c.tension_systolique:
        erreurs.append("tension diastolique >= systolique")
    if erreurs:
        raise MesureInvalide("; ".join(erreurs))
