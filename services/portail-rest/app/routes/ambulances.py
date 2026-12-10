"""Déclenchement et suivi d'ambulance."""
from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Path, Response, status

from .. import identifiants, schemas
from ..deps import CleIdempotence, Maintenant, SessionDb
from ..metier import ambulances, vues
from ..securite import UtilisateurCourant, exiger_acces_patient, exiger_roles

routeur = APIRouter(prefix="/api/ambulances", tags=["Ambulances"])


@routeur.post("/dispatch", response_model_exclude_none=True, response_model=schemas.MissionAmbulance, status_code=status.HTTP_201_CREATED,
              summary="Déclencher une ambulance",
              description="Statut simulé selon le temps écoulé : DEMANDEE → ENGAGEE → SUR_PLACE → "
                          "EN_TRANSPORT → ARRIVEE_HOPITAL (temps accéléré pour la démonstration).",
              responses={400: {"description": "Entrée invalide"}, 404: {"description": "Patient inconnu"}})
def dispatcher(demande: schemas.DemandeAmbulance, session: SessionDb, maintenant: Maintenant,
               response: Response, cle_idempotence: CleIdempotence = None, utilisateur: UtilisateurCourant = None):
    exiger_roles(utilisateur, "MEDECIN", "ADMIN", "SYSTEME")
    mission, _ = ambulances.dispatcher(session, demande, cle_idempotence, maintenant)
    response.headers["Location"] = f"/api/ambulances/{identifiants.formater('ambulance', mission.id)}"
    return vues.mission(mission, maintenant)


@routeur.get("/{missionId}", response_model_exclude_none=True, response_model=schemas.MissionAmbulance, summary="Suivre une mission d'ambulance",
             responses={404: {"description": "Mission inconnue"}})
def suivre(mission_id: Annotated[str, Path(alias="missionId")], session: SessionDb, maintenant: Maintenant,
           utilisateur: UtilisateurCourant = None):
    mission = ambulances.charger(session, mission_id)
    exiger_acces_patient(utilisateur, mission.patient_id)
    return vues.mission(mission, maintenant)
