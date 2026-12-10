"""Conversion des entités ORM vers les schémas de l'API."""
from __future__ import annotations

from datetime import datetime
from math import ceil

from sqlalchemy import Select, func, select
from sqlalchemy.orm import Session

from .. import identifiants, schemas
from ..horloge import FUSEAU
from ..modeles import Creneau, MissionAmbulance, Ordonnance, RendezVous
from . import ambulances
from .reservation import statut_affiche


def _local(instant: datetime) -> datetime:
    """Les dates sont renvoyées dans le fuseau de l'hôpital (avec leur décalage explicite)."""
    return instant.astimezone(FUSEAU)


def creneau(c: Creneau) -> schemas.Creneau:
    return schemas.Creneau(id=identifiants.formater("creneau", c.id), medecin_id=c.medecin_id,
                           medecin_nom=f"Dr {c.medecin.prenom} {c.medecin.nom}", specialite=c.medecin.specialite,
                           debut=_local(c.debut), fin=_local(c.fin), statut=c.statut)


def rendez_vous(r: RendezVous, maintenant: datetime) -> schemas.RendezVous:
    return schemas.RendezVous(
        id=identifiants.formater("rendez-vous", r.id), patient_id=r.patient_id, medecin_id=r.medecin_id,
        medecin_nom=f"Dr {r.medecin.prenom} {r.medecin.nom}", specialite=r.medecin.specialite,
        creneau_id=identifiants.formater("creneau", r.creneau_id), debut=_local(r.creneau.debut),
        fin=_local(r.creneau.fin), type=r.type, statut=statut_affiche(r, maintenant), motif=r.motif,
        origine=r.origine, workflow_id=r.workflow_id, cree_le=_local(r.cree_le))


def ordonnance(o: Ordonnance) -> schemas.Ordonnance:
    return schemas.Ordonnance(
        id=identifiants.formater("ordonnance", o.id), patient_id=o.patient_id, medecin_id=o.medecin_id,
        medecin_nom=f"Dr {o.medecin.prenom} {o.medecin.nom}", date=o.date, renouvelable=o.renouvelable,
        lignes=[schemas.LigneOrdonnance(medicament=l.medicament, posologie=l.posologie, duree_jours=l.duree_jours)
                for l in o.lignes])


def mission(m: MissionAmbulance, maintenant: datetime) -> schemas.MissionAmbulance:
    return schemas.MissionAmbulance(
        id=identifiants.formater("ambulance", m.id), patient_id=m.patient_id, motif=m.motif, priorite=m.priorite,
        adresse=m.adresse, statut=ambulances.statut(m, maintenant), vehicule=m.vehicule,
        delai_estime_minutes=ambulances.delai_restant_minutes(m, maintenant), cree_le=_local(m.cree_le),
        workflow_id=m.workflow_id)


def paginer(session: Session, requete: Select, page: int, taille: int, convertir) -> dict:
    total = session.scalar(select(func.count()).select_from(requete.order_by(None).subquery())) or 0
    lignes = session.scalars(requete.limit(taille).offset((page - 1) * taille)).unique().all()
    return {"elements": [convertir(x) for x in lignes], "page": page, "taille": taille,
            "total": total, "pages": ceil(total / taille) if total else 0}
