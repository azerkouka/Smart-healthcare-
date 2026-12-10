"""Moteur de télémétrie : la logique de traitement, indépendante du transport gRPC.

Traitement d'une mesure :
    validation → NEWS2 → détection des alertes → persistance → publication sur le bus
"""
from __future__ import annotations

import logging
import uuid
from datetime import datetime, timezone
from typing import Any

from .bus import BusEvenements
from .depot import Depot
from .detection import Constantes, DetecteurAlertes
from .news2 import calculer_news2
from .validation import valider_constantes

journal = logging.getLogger("telemetrie.moteur")


def constantes_depuis_dict(m: dict[str, Any]) -> Constantes:
    return Constantes(
        patient_id=m["patient_id"],
        frequence_cardiaque=m["frequence_cardiaque"],
        spo2=m["spo2"],
        frequence_respiratoire=m["frequence_respiratoire"],
        temperature=m["temperature"],
        tension_systolique=m["tension_systolique"],
        tension_diastolique=m["tension_diastolique"],
        oxygene_supplementaire=m["oxygene_supplementaire"],
        conscience=m["conscience"],
        chute_detectee=m["chute_detectee"],
        acceleration_max_g=m["acceleration_max_g"],
    )


class MoteurTelemetrie:
    def __init__(self, depot: Depot, bus: BusEvenements, detecteur: DetecteurAlertes) -> None:
        self.depot = depot
        self.bus = bus
        self.detecteur = detecteur
        self._cache_dernieres: dict[str, dict[str, Any]] = {}
        self.statistiques = {"mesures_acceptees": 0, "mesures_rejetees": 0, "alertes_emises": 0}

    async def traiter(self, mesure: dict[str, Any]) -> tuple[dict[str, Any], list[dict[str, Any]]]:
        """Traite une mesure brute. Lève MesureInvalide si elle est rejetée."""
        c = constantes_depuis_dict(mesure)
        try:
            valider_constantes(c)
        except Exception:
            self.statistiques["mesures_rejetees"] += 1
            raise

        resultat = calculer_news2(
            frequence_respiratoire=c.frequence_respiratoire,
            spo2=c.spo2,
            oxygene_supplementaire=c.oxygene_supplementaire,
            tension_systolique=c.tension_systolique,
            frequence_cardiaque=c.frequence_cardiaque,
            conscience=c.conscience,
            temperature=c.temperature,
        )
        niveau, detectees = self.detecteur.analyser(c, resultat)

        enrichie = dict(mesure)
        enrichie["horodatage"] = mesure.get("horodatage") or datetime.now(timezone.utc)
        enrichie["score_news2"] = resultat.score
        enrichie["niveau_risque"] = niveau.value

        await self.depot.enregistrer_mesure(enrichie)
        self._cache_dernieres[c.patient_id] = enrichie
        self.statistiques["mesures_acceptees"] += 1
        self.bus.publier(BusEvenements.SUJET_MESURES, enrichie)

        alertes = []
        for a in detectees:
            alerte = {
                "alerte_id": uuid.uuid4(),
                "patient_id": c.patient_id,
                "type": a.type.value,
                "priorite": a.priorite.value,
                "niveau_risque": a.niveau.value,
                "score_news2": a.score_news2,
                "message": a.message,
                "horodatage": datetime.now(timezone.utc),
                "mesure": enrichie,
            }
            await self.depot.enregistrer_alerte(alerte)
            self.bus.publier(BusEvenements.SUJET_ALERTES, alerte)
            alertes.append(alerte)
            self.statistiques["alertes_emises"] += 1
            journal.warning(
                "ALERTE %s %s %s : %s", a.priorite.value, a.type.value, c.patient_id, a.message,
                extra={"patientId": c.patient_id, "typeAlerte": a.type.value, "priorite": a.priorite.value},
            )
        return enrichie, alertes

    async def derniere_mesure(self, patient_id: str) -> dict[str, Any] | None:
        if patient_id in self._cache_dernieres:
            return self._cache_dernieres[patient_id]
        trouvees = await self.depot.dernieres_mesures([patient_id])
        return trouvees.get(patient_id)

    async def dernieres_mesures(self, patient_ids: list[str]) -> dict[str, dict[str, Any]]:
        resultat = {pid: self._cache_dernieres[pid] for pid in patient_ids if pid in self._cache_dernieres}
        manquants = [pid for pid in patient_ids if pid not in resultat]
        if manquants:
            resultat.update(await self.depot.dernieres_mesures(manquants))
        return resultat
