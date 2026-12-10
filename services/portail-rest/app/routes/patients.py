"""Profil patient et ordonnances."""
from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Path
from sqlalchemy import select

from .. import identifiants, schemas
from ..deps import Page, SessionDb, Taille
from ..erreurs import introuvable
from ..metier import vues
from ..metier.reservation import charger_patient
from ..modeles import Ordonnance
from ..securite import UtilisateurCourant, acces_refuse, exiger_acces_patient

routeur = APIRouter(prefix="/api")
IdPatient = Annotated[str, Path(alias="patientId", pattern=schemas.MOTIF_PATIENT)]


@routeur.get("/patients/{patientId}/profil", response_model_exclude_none=True, response_model=schemas.Profil, tags=["Patients"],
             summary="Consulter le profil", responses={404: {"description": "Patient inconnu"}})
def consulter_profil(patient_id: IdPatient, session: SessionDb, utilisateur: UtilisateurCourant = None):
    exiger_acces_patient(utilisateur, patient_id)
    return charger_patient(session, patient_id)


@routeur.patch("/patients/{patientId}/profil", response_model_exclude_none=True, response_model=schemas.Profil, tags=["Patients"],
               summary="Mettre à jour les coordonnées",
               responses={400: {"description": "Entrée invalide"}, 404: {"description": "Patient inconnu"}})
def modifier_profil(patient_id: IdPatient, modification: schemas.MiseAJourProfil, session: SessionDb,
                    utilisateur: UtilisateurCourant = None):
    exiger_acces_patient(utilisateur, patient_id)
    if utilisateur is not None and utilisateur.role not in ("PATIENT", "ADMIN"):
        raise acces_refuse("Les coordonnées sont modifiées par le patient lui-même ou par un administrateur")
    patient = charger_patient(session, patient_id)
    for champ in modification.model_fields_set:
        setattr(patient, champ, getattr(modification, champ))
    session.commit()
    session.refresh(patient)
    return patient


@routeur.get("/patients/{patientId}/ordonnances", response_model_exclude_none=True, response_model=schemas.Page[schemas.Ordonnance],
             tags=["Ordonnances"], summary="Historique des ordonnances du patient (plus récentes d'abord)")
def lister_ordonnances(patient_id: IdPatient, session: SessionDb, page: Page = 1, taille: Taille = 20,
                       utilisateur: UtilisateurCourant = None):
    exiger_acces_patient(utilisateur, patient_id)
    charger_patient(session, patient_id)
    requete = select(Ordonnance).where(Ordonnance.patient_id == patient_id).order_by(
        Ordonnance.date.desc(), Ordonnance.id.desc())
    return vues.paginer(session, requete, page, taille, vues.ordonnance)


@routeur.get("/ordonnances/{ordonnanceId}", response_model_exclude_none=True, response_model=schemas.Ordonnance, tags=["Ordonnances"],
             summary="Consulter une ordonnance", responses={404: {"description": "Ordonnance inconnue"}})
def consulter_ordonnance(ordonnance_id: Annotated[str, Path(alias="ordonnanceId")], session: SessionDb,
                         utilisateur: UtilisateurCourant = None):
    cle = identifiants.analyser("ordonnance", ordonnance_id)
    ordonnance = session.get(Ordonnance, cle) if cle is not None else None
    if ordonnance is None:
        raise introuvable("ordonnance", ordonnance_id)
    exiger_acces_patient(utilisateur, ordonnance.patient_id)
    return vues.ordonnance(ordonnance)
