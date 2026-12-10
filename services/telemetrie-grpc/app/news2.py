"""Calcul du score NEWS2 (National Early Warning Score 2).

Barème du Royal College of Physicians (2017), échelle SpO2 n°1 (patients sans
hypercapnie connue). Simplification assumée pour le projet : pas d'échelle SpO2 n°2.

Niveaux de risque retenus par la plateforme :
    VERT   : score 0 à 4
    ORANGE : score >= 5
    ROUGE  : score >= 7
"""
from __future__ import annotations

from dataclasses import dataclass
from enum import Enum


class Niveau(str, Enum):
    VERT = "VERT"
    ORANGE = "ORANGE"
    ROUGE = "ROUGE"

    @property
    def rang(self) -> int:
        """Ordre de gravité, pour comparer deux niveaux."""
        return _RANG[self]


_RANG = {Niveau.VERT: 0, Niveau.ORANGE: 1, Niveau.ROUGE: 2}

SEUIL_ORANGE = 5
SEUIL_ROUGE = 7

# Échelle ACVPU : seul un patient « Alerte » (éveillé) obtient 0 point.
CONSCIENCE_ALERTE = "ALERTE"
CONSCIENCES_ALTEREES = {"CONFUSION_NOUVELLE", "REPONSE_VOIX", "REPONSE_DOULEUR", "AUCUNE_REPONSE"}


def points_frequence_respiratoire(fr: int) -> int:
    if fr <= 8:
        return 3
    if fr <= 11:
        return 1
    if fr <= 20:
        return 0
    if fr <= 24:
        return 2
    return 3


def points_spo2(spo2: int) -> int:
    if spo2 <= 91:
        return 3
    if spo2 <= 93:
        return 2
    if spo2 <= 95:
        return 1
    return 0


def points_oxygene(oxygene_supplementaire: bool) -> int:
    return 2 if oxygene_supplementaire else 0


def points_tension_systolique(tas: int) -> int:
    if tas <= 90:
        return 3
    if tas <= 100:
        return 2
    if tas <= 110:
        return 1
    if tas <= 219:
        return 0
    return 3


def points_frequence_cardiaque(fc: int) -> int:
    if fc <= 40:
        return 3
    if fc <= 50:
        return 1
    if fc <= 90:
        return 0
    if fc <= 110:
        return 1
    if fc <= 130:
        return 2
    return 3


def points_conscience(conscience: str) -> int:
    # Une valeur inconnue (capteur sans évaluation neurologique) ne pénalise pas.
    return 3 if conscience in CONSCIENCES_ALTEREES else 0


def points_temperature(temperature: float) -> int:
    # Arrondi au dixième : les capteurs envoient des valeurs comme 38.05.
    t = round(temperature, 1)
    if t <= 35.0:
        return 3
    if t <= 36.0:
        return 1
    if t <= 38.0:
        return 0
    if t <= 39.0:
        return 1
    return 2


def niveau_depuis_score(score: int) -> Niveau:
    if score >= SEUIL_ROUGE:
        return Niveau.ROUGE
    if score >= SEUIL_ORANGE:
        return Niveau.ORANGE
    return Niveau.VERT


@dataclass(frozen=True)
class ResultatNEWS2:
    score: int
    niveau: Niveau
    detail: dict[str, int]  # points par paramètre, utile pour expliquer une alerte

    def principaux_contributeurs(self) -> list[str]:
        """Paramètres qui contribuent au score, du plus lourd au plus léger."""
        return [k for k, v in sorted(self.detail.items(), key=lambda kv: -kv[1]) if v > 0]


def calculer_news2(
    *,
    frequence_respiratoire: int,
    spo2: int,
    oxygene_supplementaire: bool,
    tension_systolique: int,
    frequence_cardiaque: int,
    conscience: str,
    temperature: float,
) -> ResultatNEWS2:
    """Calcule le score NEWS2 et le niveau de risque associé."""
    detail = {
        "frequence_respiratoire": points_frequence_respiratoire(frequence_respiratoire),
        "spo2": points_spo2(spo2),
        "oxygene_supplementaire": points_oxygene(oxygene_supplementaire),
        "tension_systolique": points_tension_systolique(tension_systolique),
        "frequence_cardiaque": points_frequence_cardiaque(frequence_cardiaque),
        "conscience": points_conscience(conscience),
        "temperature": points_temperature(temperature),
    }
    score = sum(detail.values())
    return ResultatNEWS2(score=score, niveau=niveau_depuis_score(score), detail=detail)
