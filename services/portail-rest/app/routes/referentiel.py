"""Médecins et créneaux libres."""
from __future__ import annotations

from datetime import date, datetime, time, timedelta
from typing import Annotated

from fastapi import APIRouter, Query
from sqlalchemy import select

from .. import schemas
from ..deps import Maintenant, Page, SessionDb, Taille
from ..horloge import FUSEAU
from ..metier import vues
from ..modeles import Creneau, Medecin
from ..securite import UtilisateurCourant

routeur = APIRouter(prefix="/api")


@routeur.get("/medecins", response_model_exclude_none=True, response_model=list[schemas.Medecin], tags=["Médecins"], summary="Lister les médecins")
def lister_medecins(session: SessionDb, utilisateur: UtilisateurCourant,
                    specialite: str | None = None,
                    teleconsultation: bool | None = None):
    requete = select(Medecin).order_by(Medecin.id)
    if specialite:
        requete = requete.where(Medecin.specialite == specialite.upper())
    if teleconsultation is not None:
        requete = requete.where(Medecin.teleconsultation.is_(teleconsultation))
    return session.scalars(requete).all()


@routeur.get("/creneaux", response_model_exclude_none=True, response_model=schemas.Page[schemas.Creneau], tags=["Créneaux"],
             summary="Consulter les créneaux libres",
             description="Uniquement les créneaux LIBRES, futurs et publiés (hors créneaux d'urgence), triés par date.")
def lister_creneaux(session: SessionDb, maintenant: Maintenant, utilisateur: UtilisateurCourant, page: Page = 1, taille: Taille = 20,
                    medecin_id: Annotated[str | None, Query(alias="medecinId", pattern=r"^M[0-9]{3,6}$")] = None,
                    specialite: str | None = None,
                    jour: Annotated[date | None, Query(alias="date", description="Jour (AAAA-MM-JJ)")] = None,
                    type: schemas.TypeRendezVous | None = None):
    requete = (select(Creneau).join(Creneau.medecin)
               .where(Creneau.statut == "LIBRE", Creneau.hors_planning.is_(False), Creneau.debut > maintenant))
    if medecin_id:
        requete = requete.where(Creneau.medecin_id == medecin_id)
    if specialite:
        requete = requete.where(Medecin.specialite == specialite.upper())
    if jour:
        # Le « jour » s'entend dans le fuseau de l'hôpital
        debut_jour = datetime.combine(jour, time.min, FUSEAU)
        requete = requete.where(Creneau.debut >= debut_jour, Creneau.debut < debut_jour + timedelta(days=1))
    if type is schemas.TypeRendezVous.TELECONSULTATION:
        requete = requete.where(Medecin.teleconsultation.is_(True))
    requete = requete.order_by(Creneau.debut, Creneau.medecin_id)
    return vues.paginer(session, requete, page, taille, vues.creneau)
