"""Modèle de simulation des constantes d'un patient, avec des scénarios injectables.

Les scénarios sont **déterministes** (aucun bruit pendant un scénario). Un scénario
démontré devant le jury produit donc toujours le même niveau de risque : les seuils
NEWS2 sont des bornes entières, et un bruit aléatoire ferait osciller le niveau.
Le bruit n'est appliqué qu'au scénario « normal », pour que les courbes paraissent vivantes.

Scénarios :
  normal          constantes de base du patient, avec un léger bruit gaussien
  tachycardie     FC → 128, FR → 22, T° → 38,4 en 20 s           ⇒ NEWS2 5–6 (ORANGE)
  desaturation    SpO2 −1 point toutes les 4 s jusqu'à `spo2Cible` (84 par défaut),
                  avec FR, FC et T° qui suivent                   ⇒ ORANGE, puis ROUGE, puis détresse respiratoire
                  (spo2Cible = 92 sur P002 : ORANGE stable, idéal pour le workflow B)
  crise_cardiaque FC 165, TAS 82, SpO2 90, FR 26 d'emblée        ⇒ ROUGE + alerte CRISE_CARDIAQUE
  chute           pic d'accélération à 3,4 g, puis FC élevée et conscience altérée ⇒ alerte CHUTE
"""
from __future__ import annotations

import math
import random
from dataclasses import dataclass, field

SCENARIOS = ("normal", "tachycardie", "desaturation", "crise_cardiaque", "chute")


@dataclass(frozen=True)
class ProfilPatient:
    """Constantes de base d'un patient stable."""
    frequence_cardiaque: int = 75
    spo2: int = 97
    frequence_respiratoire: int = 15
    temperature: float = 36.7
    tension_systolique: int = 125
    tension_diastolique: int = 78
    oxygene_supplementaire: bool = False


# Profils de démo, cohérents avec docs/CONCEPTION.md § 6
PROFILS: dict[str, ProfilPatient] = {
    "P001": ProfilPatient(74, 97, 15, 36.7, 128, 78),   # post-infarctus, ALD cardiaque
    "P002": ProfilPatient(82, 95, 17, 36.9, 132, 80),   # BPCO : SpO2 de base basse (1 point NEWS2)
    "P005": ProfilPatient(78, 97, 16, 36.6, 148, 92),   # hypertension
    "P007": ProfilPatient(68, 96, 16, 36.4, 124, 72),   # 81 ans, risque de chute
}


def _interpoler(a: float, b: float, k: float) -> float:
    return a + (b - a) * max(0.0, min(1.0, k))


def _arrondi(x: float) -> int:
    """Arrondi « scolaire » (0,5 → supérieur), contrairement à round() qui arrondit au pair."""
    return int(math.floor(x + 0.5))


@dataclass
class PatientSimule:
    patient_id: str
    profil: ProfilPatient = field(default_factory=ProfilPatient)
    scenario: str = "normal"
    parametres: dict = field(default_factory=dict)
    debut_scenario: float = 0.0
    rng: random.Random = field(default_factory=random.Random)
    _chute_emise: bool = False

    @property
    def capteur_id(self) -> str:
        return f"CAPTEUR-{self.patient_id}-01"

    def appliquer_scenario(self, scenario: str, parametres: dict | None, maintenant: float) -> None:
        if scenario not in SCENARIOS:
            raise ValueError(f"scénario inconnu : {scenario!r} (attendu : {', '.join(SCENARIOS)})")
        self.scenario = scenario
        self.parametres = dict(parametres or {})
        self.debut_scenario = maintenant
        self._chute_emise = False

    def generer(self, maintenant: float) -> dict:
        """Produit une mesure (dict aux noms de champs du .proto) à l'instant `maintenant`."""
        p = self.profil
        dt = maintenant - self.debut_scenario
        v = {
            "frequence_cardiaque": float(p.frequence_cardiaque),
            "spo2": float(p.spo2),
            "frequence_respiratoire": float(p.frequence_respiratoire),
            "temperature": p.temperature,
            "tension_systolique": float(p.tension_systolique),
            "tension_diastolique": float(p.tension_diastolique),
            "oxygene_supplementaire": p.oxygene_supplementaire,
            "conscience": "ALERTE",
            "chute_detectee": False,
            "acceleration_max_g": 1.0,
        }

        if self.scenario == "normal":
            g = self.rng.gauss
            v["frequence_cardiaque"] += g(0, 1.5)
            v["spo2"] = min(100.0, v["spo2"] + g(0, 0.4))
            v["frequence_respiratoire"] += g(0, 0.4)
            v["temperature"] += g(0, 0.05)
            v["tension_systolique"] += g(0, 2)
            v["tension_diastolique"] += g(0, 1.5)
            v["acceleration_max_g"] = 1.0 + abs(g(0, 0.05))

        elif self.scenario == "tachycardie":
            k = dt / 20.0
            v["frequence_cardiaque"] = _interpoler(p.frequence_cardiaque, 128, k)
            v["frequence_respiratoire"] = _interpoler(p.frequence_respiratoire, 22, k)
            v["temperature"] = _interpoler(p.temperature, 38.4, k)

        elif self.scenario == "desaturation":
            cible = int(self.parametres.get("spo2Cible", 84))
            spo2 = max(cible, p.spo2 - int(dt // 4))
            baisse = p.spo2 - spo2
            v["spo2"] = spo2
            v["frequence_respiratoire"] = p.frequence_respiratoire + 1.5 * baisse
            v["frequence_cardiaque"] = p.frequence_cardiaque + 3 * baisse
            v["temperature"] = p.temperature + min(1.4, 0.35 * baisse)

        elif self.scenario == "crise_cardiaque":
            # Début brutal, sans rampe. Avec une rampe, une mesure intermédiaire
            # (FC 135, TAS 97…) donnerait déjà NEWS2 ROUGE, et une alerte « score »
            # partirait avant l'alerte CRISE_CARDIAQUE.
            v["frequence_cardiaque"] = 165
            v["tension_systolique"] = 82
            v["tension_diastolique"] = 50
            v["spo2"] = 90
            v["frequence_respiratoire"] = 26

        elif self.scenario == "chute":
            if not self._chute_emise:
                self._chute_emise = True
                v["chute_detectee"] = True
                v["acceleration_max_g"] = 3.4
            v["frequence_cardiaque"] = p.frequence_cardiaque + 40
            # Patient sonné pendant 20 s : il ne répond qu'à la voix
            v["conscience"] = "REPONSE_VOIX" if dt < 20 else "ALERTE"

        return {
            "patient_id": self.patient_id,
            "capteur_id": self.capteur_id,
            "frequence_cardiaque": _arrondi(v["frequence_cardiaque"]),
            "spo2": _arrondi(v["spo2"]),
            "frequence_respiratoire": _arrondi(v["frequence_respiratoire"]),
            "temperature": round(v["temperature"], 1),
            "tension_systolique": _arrondi(v["tension_systolique"]),
            "tension_diastolique": _arrondi(v["tension_diastolique"]),
            "oxygene_supplementaire": v["oxygene_supplementaire"],
            "conscience": v["conscience"],
            "chute_detectee": v["chute_detectee"],
            "acceleration_max_g": round(v["acceleration_max_g"], 2),
        }

    def etat(self) -> dict:
        return {"patientId": self.patient_id, "scenario": self.scenario, "parametres": self.parametres}
