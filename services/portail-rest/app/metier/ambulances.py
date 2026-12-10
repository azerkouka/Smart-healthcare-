"""Déclenchement d'ambulance avec un statut simulé.

Le statut n'est pas stocké : il est **calculé à chaque lecture** à partir de l'âge de la
mission. Il n'y a donc ni tâche de fond ni minuterie, et le résultat est déterministe
(testable avec une horloge fixe). Le temps est accéléré pour la démonstration : une
mission complète dure environ 6 minutes.
"""
from __future__ import annotations

import math
from datetime import datetime, timedelta

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from .. import identifiants
from ..erreurs import introuvable
from ..modeles import MissionAmbulance
from ..schemas import DemandeAmbulance
from .reservation import charger_patient

# (âge maximal de la mission, statut affiché)
PALIERS = (
    (timedelta(seconds=20), "DEMANDEE"),
    (timedelta(seconds=60), "ENGAGEE"),
    (timedelta(minutes=3), "SUR_PLACE"),
    (timedelta(minutes=6), "EN_TRANSPORT"),
)
ARRIVEE = "ARRIVEE_HOPITAL"
ARRIVEE_SUR_PLACE = timedelta(seconds=60)

DELAI_INITIAL_MINUTES = {"P1": 8, "P2": 15, "P3": 30}
FLOTTE = {
    "P1": ["SMUR-TUN-01", "SMUR-TUN-02"],       # urgence vitale : équipe médicalisée
    "P2": ["AMB-TUN-11", "AMB-TUN-12", "AMB-TUN-13"],
    "P3": ["AMB-TUN-21", "AMB-TUN-22"],
}


def statut(mission: MissionAmbulance, maintenant: datetime) -> str:
    age = maintenant - mission.cree_le
    for limite, libelle in PALIERS:
        if age < limite:
            return libelle
    return ARRIVEE


def delai_restant_minutes(mission: MissionAmbulance, maintenant: datetime) -> int:
    """Délai estimé avant l'arrivée sur place, décroissant jusqu'à 0."""
    age = maintenant - mission.cree_le
    if age >= ARRIVEE_SUR_PLACE:
        return 0
    restant = mission.delai_initial_minutes * (1 - age / ARRIVEE_SUR_PLACE)
    return max(1, math.ceil(restant))


def charger(session: Session, identifiant: str) -> MissionAmbulance:
    cle = identifiants.analyser("ambulance", identifiant)
    mission = session.get(MissionAmbulance, cle) if cle is not None else None
    if mission is None:
        raise introuvable("mission", identifiant)
    return mission


def dispatcher(session: Session, demande: DemandeAmbulance, cle_idempotence: str | None,
               maintenant: datetime) -> tuple[MissionAmbulance, bool]:
    if cle_idempotence:
        existante = session.scalars(select(MissionAmbulance)
                                    .where(MissionAmbulance.idempotency_key == cle_idempotence)).first()
        if existante is not None:
            return existante, False

    patient = charger_patient(session, demande.patient_id)
    adresse = demande.adresse or ", ".join(p for p in (patient.adresse, patient.ville) if p) \
        or "Adresse inconnue : localisation par le téléphone du patient"

    # Attribution tournante d'un véhicule de la flotte adaptée à la priorité
    deja = session.scalar(select(func.count()).select_from(MissionAmbulance)
                          .where(MissionAmbulance.priorite == demande.priorite)) or 0
    flotte = FLOTTE[demande.priorite]
    mission = MissionAmbulance(
        patient_id=patient.patient_id, motif=demande.motif, priorite=demande.priorite, adresse=adresse,
        vehicule=flotte[deja % len(flotte)], delai_initial_minutes=DELAI_INITIAL_MINUTES[demande.priorite],
        cree_le=maintenant, workflow_id=demande.workflow_id, idempotency_key=cle_idempotence)
    session.add(mission)
    try:
        session.commit()
    except IntegrityError:
        session.rollback()
        existante = session.scalars(select(MissionAmbulance)
                                    .where(MissionAmbulance.idempotency_key == cle_idempotence)).first()
        if existante is None:
            raise
        return existante, False
    session.refresh(mission)
    return mission, True
