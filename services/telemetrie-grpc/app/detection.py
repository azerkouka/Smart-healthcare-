"""Détection des alertes à partir des constantes et du score NEWS2.

Deux mécanismes complémentaires :

1. **Seuils critiques** (urgence vitale), indépendants du score et détectés
   immédiatement sur une seule mesure → niveau ROUGE, priorité CRITIQUE :
     - CRISE_CARDIAQUE       : FC >= 150, ou FC <= 40, ou (TAS <= 80 et FC >= 130)
     - DETRESSE_RESPIRATOIRE : SpO2 <= 85, ou FR >= 30
     - CHUTE                 : drapeau de l'accéléromètre, ou pic >= 2,5 g
   Anti-rafale : au plus une alerte par (patient, type) pendant `anti_rafale_s`.

2. **Aggravation du score** : alerte SCORE_NEWS2_ELEVE uniquement lors d'un
   changement de niveau **à la hausse** (VERT→ORANGE, VERT/ORANGE→ROUGE).
   Hystérésis : le niveau ne redescend qu'après `mesures_desescalade` mesures
   consécutives à un niveau inférieur. Sans cela, une valeur qui oscille autour
   d'un seuil (FC 90/91) déclencherait une alerte à chaque oscillation.
"""
from __future__ import annotations

import time
from dataclasses import dataclass
from enum import Enum
from typing import Callable

from .news2 import Niveau, ResultatNEWS2

SEUIL_FC_HAUTE = 150
SEUIL_FC_BASSE = 40
SEUIL_TAS_CHOC = 80
SEUIL_FC_CHOC = 130
SEUIL_SPO2_CRITIQUE = 85
SEUIL_FR_CRITIQUE = 30
SEUIL_ACCELERATION_CHUTE_G = 2.5


class TypeAlerte(str, Enum):
    SCORE_NEWS2_ELEVE = "SCORE_NEWS2_ELEVE"
    CRISE_CARDIAQUE = "CRISE_CARDIAQUE"
    DETRESSE_RESPIRATOIRE = "DETRESSE_RESPIRATOIRE"
    CHUTE = "CHUTE"


class Priorite(str, Enum):
    MOYENNE = "MOYENNE"
    HAUTE = "HAUTE"
    CRITIQUE = "CRITIQUE"

    @property
    def rang(self) -> int:
        return {"MOYENNE": 1, "HAUTE": 2, "CRITIQUE": 3}[self.value]


@dataclass(frozen=True)
class Constantes:
    """Vue métier d'une mesure (indépendante de Protocol Buffers)."""
    patient_id: str
    frequence_cardiaque: int
    spo2: int
    frequence_respiratoire: int
    temperature: float
    tension_systolique: int
    tension_diastolique: int
    oxygene_supplementaire: bool = False
    conscience: str = "ALERTE"
    chute_detectee: bool = False
    acceleration_max_g: float = 0.0


@dataclass(frozen=True)
class AlerteDetectee:
    type: TypeAlerte
    priorite: Priorite
    niveau: Niveau
    score_news2: int
    message: str


_LIBELLES = {
    "frequence_respiratoire": "FR",
    "spo2": "SpO2",
    "oxygene_supplementaire": "O2",
    "tension_systolique": "TAS",
    "frequence_cardiaque": "FC",
    "conscience": "conscience",
    "temperature": "T°",
}


def detecter_seuils_critiques(c: Constantes) -> list[tuple[TypeAlerte, str]]:
    """Retourne les urgences vitales présentes sur cette mesure (avec un message lisible)."""
    resultats: list[tuple[TypeAlerte, str]] = []

    if c.frequence_cardiaque >= SEUIL_FC_HAUTE:
        resultats.append((TypeAlerte.CRISE_CARDIAQUE,
                          f"FC {c.frequence_cardiaque} bpm, TAS {c.tension_systolique} mmHg : suspicion de crise cardiaque"))
    elif c.frequence_cardiaque <= SEUIL_FC_BASSE:
        resultats.append((TypeAlerte.CRISE_CARDIAQUE,
                          f"Bradycardie sévère : FC {c.frequence_cardiaque} bpm"))
    elif c.tension_systolique <= SEUIL_TAS_CHOC and c.frequence_cardiaque >= SEUIL_FC_CHOC:
        resultats.append((TypeAlerte.CRISE_CARDIAQUE,
                          f"État de choc : TAS {c.tension_systolique} mmHg, FC {c.frequence_cardiaque} bpm"))

    if c.spo2 <= SEUIL_SPO2_CRITIQUE or c.frequence_respiratoire >= SEUIL_FR_CRITIQUE:
        resultats.append((TypeAlerte.DETRESSE_RESPIRATOIRE,
                          f"Détresse respiratoire : SpO2 {c.spo2} %, FR {c.frequence_respiratoire}/min"))

    if c.chute_detectee or c.acceleration_max_g >= SEUIL_ACCELERATION_CHUTE_G:
        resultats.append((TypeAlerte.CHUTE,
                          f"Chute détectée (pic d'accélération {c.acceleration_max_g:.1f} g)"))

    return resultats


class DetecteurAlertes:
    """Détecteur avec état : il mémorise le niveau courant et les dernières alertes critiques de chaque patient."""

    def __init__(
        self,
        anti_rafale_s: float = 60.0,
        mesures_desescalade: int = 10,
        horloge: Callable[[], float] = time.monotonic,
    ) -> None:
        self.anti_rafale_s = anti_rafale_s
        self.mesures_desescalade = mesures_desescalade
        self._horloge = horloge
        self._niveaux: dict[str, Niveau] = {}
        self._compteur_baisse: dict[str, int] = {}
        self._dernieres_critiques: dict[tuple[str, TypeAlerte], float] = {}

    def niveau_courant(self, patient_id: str) -> Niveau:
        return self._niveaux.get(patient_id, Niveau.VERT)

    def analyser(self, c: Constantes, r: ResultatNEWS2) -> tuple[Niveau, list[AlerteDetectee]]:
        """Analyse une mesure. Retourne le niveau de la mesure et les alertes à émettre."""
        maintenant = self._horloge()
        critiques = detecter_seuils_critiques(c)
        niveau_mesure = Niveau.ROUGE if critiques else r.niveau
        alertes: list[AlerteDetectee] = []

        # 1) Urgences vitales, avec anti-rafale par (patient, type)
        for type_alerte, message in critiques:
            cle = (c.patient_id, type_alerte)
            derniere = self._dernieres_critiques.get(cle)
            if derniere is None or maintenant - derniere >= self.anti_rafale_s:
                self._dernieres_critiques[cle] = maintenant
                alertes.append(AlerteDetectee(type_alerte, Priorite.CRITIQUE, Niveau.ROUGE, r.score, message))

        # 2) Évolution du niveau, avec hystérésis à la baisse
        precedent = self.niveau_courant(c.patient_id)
        if niveau_mesure.rang > precedent.rang:
            self._niveaux[c.patient_id] = niveau_mesure
            self._compteur_baisse[c.patient_id] = 0
            # Si une urgence vitale vient d'être signalée, elle porte déjà l'escalade.
            if not critiques:
                priorite = Priorite.HAUTE if niveau_mesure is Niveau.ROUGE else Priorite.MOYENNE
                contributeurs = ", ".join(_LIBELLES[p] for p in r.principaux_contributeurs()[:3])
                alertes.append(AlerteDetectee(
                    TypeAlerte.SCORE_NEWS2_ELEVE, priorite, niveau_mesure, r.score,
                    f"Score NEWS2 = {r.score} ({niveau_mesure.value}) : dégradation clinique ({contributeurs})",
                ))
        elif niveau_mesure.rang < precedent.rang:
            n = self._compteur_baisse.get(c.patient_id, 0) + 1
            if n >= self.mesures_desescalade:
                self._niveaux[c.patient_id] = niveau_mesure
                n = 0
            self._compteur_baisse[c.patient_id] = n
        else:
            self._compteur_baisse[c.patient_id] = 0

        return niveau_mesure, alertes
