"""Rendez-vous : consulter, réserver, modifier, annuler."""
from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Path, Query, Response, status
from sqlalchemy import select

from .. import identifiants, schemas
from ..deps import CleIdempotence, Maintenant, Page, SessionDb, Taille
from ..erreurs import requete_invalide
from ..metier import reservation, vues
from ..modeles import Creneau, RendezVous
from ..securite import UtilisateurCourant, acces_refuse, exiger_acces_patient, est_patient

routeur = APIRouter(prefix="/api/rendez-vous", tags=["Rendez-vous"])
IdRdv = Annotated[str, Path(alias="rdvId")]

ERREURS = {400: {"description": "Entrée invalide"}, 404: {"description": "Ressource inexistante"},
           409: {"description": "Conflit métier"}}


@routeur.get("", response_model_exclude_none=True, response_model=schemas.Page[schemas.RendezVous], summary="Lister les rendez-vous")
def lister(session: SessionDb, maintenant: Maintenant, page: Page = 1, taille: Taille = 20,
           patient_id: Annotated[str | None, Query(alias="patientId", pattern=schemas.MOTIF_PATIENT)] = None,
           patient_ids: Annotated[str | None, Query(alias="patientIds", description="Lot CSV, ex. P001,P002")] = None,
           medecin_id: Annotated[str | None, Query(alias="medecinId")] = None,
           statut: schemas.StatutRendezVous | None = None,
           a_venir: Annotated[bool | None, Query(alias="aVenir")] = None, utilisateur: UtilisateurCourant = None):
    if est_patient(utilisateur):
        # Un patient ne voit que SES rendez-vous : le filtre patientId lui est imposé
        if (patient_id and patient_id != utilisateur.patient_id) or patient_ids:
            raise acces_refuse("Un patient ne peut consulter que ses propres rendez-vous")
        patient_id = utilisateur.patient_id
    requete = select(RendezVous).join(RendezVous.creneau)
    if patient_id:
        requete = requete.where(RendezVous.patient_id == patient_id)
    if patient_ids:
        lot = [p.strip() for p in patient_ids.split(",") if p.strip()]
        if len(lot) > 500:
            raise requete_invalide("lot-trop-grand", "Lot trop grand", "500 patients maximum par lot")
        requete = requete.where(RendezVous.patient_id.in_(lot))
    if medecin_id:
        requete = requete.where(RendezVous.medecin_id == medecin_id)
    # HONORE est un statut déduit : CONFIRME et terminé
    if statut is schemas.StatutRendezVous.ANNULE:
        requete = requete.where(RendezVous.statut == "ANNULE")
    elif statut is schemas.StatutRendezVous.CONFIRME:
        requete = requete.where(RendezVous.statut == "CONFIRME", Creneau.fin > maintenant)
    elif statut is schemas.StatutRendezVous.HONORE:
        requete = requete.where(RendezVous.statut == "CONFIRME", Creneau.fin <= maintenant)
    if a_venir is True:
        requete = requete.where(Creneau.debut >= maintenant)
    elif a_venir is False:
        requete = requete.where(Creneau.debut < maintenant)
    requete = requete.order_by(Creneau.debut, RendezVous.id)
    return vues.paginer(session, requete, page, taille, lambda r: vues.rendez_vous(r, maintenant))


@routeur.post("", response_model_exclude_none=True, response_model=schemas.RendezVous, status_code=status.HTTP_201_CREATED,
              summary="Réserver un rendez-vous", responses=ERREURS)
def reserver(demande: schemas.ReservationRendezVous, session: SessionDb, maintenant: Maintenant,
             response: Response, cle_idempotence: CleIdempotence = None, utilisateur: UtilisateurCourant = None):
    exiger_acces_patient(utilisateur, demande.patient_id)
    if est_patient(utilisateur) and (demande.type is schemas.TypeRendezVous.URGENCE or demande.origine == "WORKFLOW"):
        raise acces_refuse("Les rendez-vous d'URGENCE et ceux des workflows sont créés par la plateforme, pas par le patient")
    if utilisateur is not None and demande.origine == "WORKFLOW" and utilisateur.role != "SYSTEME":
        raise acces_refuse("L'origine WORKFLOW est réservée à l'orchestrateur")
    rdv, _ = reservation.reserver(session, demande, cle_idempotence, maintenant)
    response.headers["Location"] = f"/api/rendez-vous/{identifiants.formater('rendez-vous', rdv.id)}"
    return vues.rendez_vous(rdv, maintenant)


@routeur.get("/{rdvId}", response_model_exclude_none=True, response_model=schemas.RendezVous, summary="Consulter un rendez-vous",
             responses={404: ERREURS[404]})
def consulter(rdv_id: IdRdv, session: SessionDb, maintenant: Maintenant, utilisateur: UtilisateurCourant = None):
    rdv = reservation.charger_rendez_vous(session, rdv_id)
    exiger_acces_patient(utilisateur, rdv.patient_id)
    return vues.rendez_vous(rdv, maintenant)


@routeur.patch("/{rdvId}", response_model_exclude_none=True, response_model=schemas.RendezVous,
               summary="Modifier un rendez-vous (changer de créneau et/ou de motif)", responses=ERREURS)
def modifier(rdv_id: IdRdv, modification: schemas.ModificationRendezVous, session: SessionDb, maintenant: Maintenant,
             utilisateur: UtilisateurCourant = None):
    exiger_acces_patient(utilisateur, reservation.charger_rendez_vous(session, rdv_id).patient_id)
    return vues.rendez_vous(reservation.modifier(session, rdv_id, modification, maintenant), maintenant)


@routeur.delete("/{rdvId}", status_code=status.HTTP_204_NO_CONTENT, summary="Annuler un rendez-vous",
                responses={404: ERREURS[404], 409: ERREURS[409]})
def annuler(rdv_id: IdRdv, session: SessionDb, maintenant: Maintenant, utilisateur: UtilisateurCourant = None):
    exiger_acces_patient(utilisateur, reservation.charger_rendez_vous(session, rdv_id).patient_id)
    reservation.annuler(session, rdv_id, maintenant)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
