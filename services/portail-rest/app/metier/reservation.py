"""Règles de réservation des rendez-vous.

Ordre des contrôles d'une réservation (le premier échec l'emporte) :
  1. patient connu                                  sinon 404
  2. créneau existant (sauf URGENCE sans créneau)   sinon 404
  3. médecin compatible avec la téléconsultation    sinon 400
  4. créneau dans le futur                          sinon 409
  5. pas de chevauchement avec un autre RDV du patient (sauf URGENCE)   sinon 409
  6. réservation ATOMIQUE du créneau                sinon 409 (déjà pris)

Le point 6 est un `UPDATE creneau SET statut='RESERVE' WHERE id=? AND statut='LIBRE'`.
Si deux requêtes visent le même créneau au même instant, la base n'en laisse passer qu'une
(1 ligne modifiée) : l'autre voit 0 ligne modifiée et reçoit un 409. Il n'y a ni verrou
applicatif ni fenêtre de concurrence.
"""
from __future__ import annotations

from datetime import datetime, timedelta

from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from .. import identifiants
from ..erreurs import ErreurApi, conflit, introuvable, requete_invalide
from ..modeles import Creneau, Medecin, ProfilPatient, RendezVous
from ..schemas import ModificationRendezVous, ReservationRendezVous, TypeRendezVous

DUREE_URGENCE = timedelta(minutes=30)
FENETRE_URGENCE = timedelta(hours=2)
SPECIALITE_URGENCES = "URGENCES"


# --------------------------------------------------------------------------------------
# Chargements (404 si absent)
# --------------------------------------------------------------------------------------
def charger_patient(session: Session, patient_id: str) -> ProfilPatient:
    patient = session.get(ProfilPatient, patient_id)
    if patient is None:
        raise introuvable("patient", patient_id)
    return patient


def charger_creneau(session: Session, identifiant: str) -> Creneau:
    cle = identifiants.analyser("creneau", identifiant)
    creneau = session.get(Creneau, cle) if cle is not None else None
    if creneau is None:
        raise introuvable("créneau", identifiant)
    return creneau


def charger_rendez_vous(session: Session, identifiant: str) -> RendezVous:
    cle = identifiants.analyser("rendez-vous", identifiant)
    rdv = session.get(RendezVous, cle) if cle is not None else None
    if rdv is None:
        raise introuvable("rendez-vous", identifiant)
    return rdv


# --------------------------------------------------------------------------------------
# Règles élémentaires
# --------------------------------------------------------------------------------------
def statut_affiche(rdv: RendezVous, maintenant: datetime) -> str:
    """HONORE n'est pas stocké : c'est un rendez-vous confirmé dont la fin est passée."""
    if rdv.statut == "CONFIRME" and rdv.creneau.fin <= maintenant:
        return "HONORE"
    return rdv.statut


def verifier_futur(creneau: Creneau, maintenant: datetime) -> None:
    if creneau.debut <= maintenant:
        raise conflit("creneau-passe", "Créneau passé",
                      f"Le créneau {identifiants.formater('creneau', creneau.id)} a déjà commencé")


def verifier_teleconsultation(type_rdv: TypeRendezVous, creneau: Creneau) -> None:
    if type_rdv is TypeRendezVous.TELECONSULTATION and not creneau.medecin.teleconsultation:
        raise requete_invalide("teleconsultation-non-proposee", "Téléconsultation non proposée",
                               f"Le Dr {creneau.medecin.nom} ne pratique pas la téléconsultation")


def verifier_chevauchement(session: Session, patient_id: str, debut: datetime, fin: datetime,
                           exclure: int | None = None) -> None:
    requete = (select(RendezVous).join(RendezVous.creneau)
               .where(RendezVous.patient_id == patient_id, RendezVous.statut == "CONFIRME",
                      Creneau.debut < fin, Creneau.fin > debut))
    if exclure is not None:
        requete = requete.where(RendezVous.id != exclure)
    existant = session.scalars(requete).first()
    if existant is not None:
        raise conflit("chevauchement", "Chevauchement de rendez-vous",
                      f"Le patient {patient_id} a déjà le rendez-vous "
                      f"{identifiants.formater('rendez-vous', existant.id)} sur ce créneau horaire")


def reserver_atomiquement(session: Session, creneau: Creneau) -> None:
    resultat = session.execute(
        update(Creneau).where(Creneau.id == creneau.id, Creneau.statut == "LIBRE")
        .values(statut="RESERVE").execution_options(synchronize_session=False))
    if resultat.rowcount != 1:
        raise conflit("creneau-indisponible", "Créneau indisponible",
                      f"Le créneau {identifiants.formater('creneau', creneau.id)} est déjà réservé")
    session.refresh(creneau)


def attribuer_creneau_urgence(session: Session, maintenant: datetime) -> Creneau:
    """Premier créneau libre d'un urgentiste dans les 2 h ; à défaut, créneau hors planning."""
    candidats = session.scalars(
        select(Creneau).join(Creneau.medecin)
        .where(Medecin.specialite == SPECIALITE_URGENCES, Creneau.statut == "LIBRE",
               Creneau.hors_planning.is_(False), Creneau.debut > maintenant,
               Creneau.debut <= maintenant + FENETRE_URGENCE)
        .order_by(Creneau.debut)).all()
    for creneau in candidats:
        try:
            reserver_atomiquement(session, creneau)
            return creneau
        except ErreurApi:  # pris entre-temps par une autre requête : on essaie le suivant
            continue

    urgentiste = session.scalars(select(Medecin).where(Medecin.specialite == SPECIALITE_URGENCES)
                                 .order_by(Medecin.id)).first()
    if urgentiste is None:
        raise conflit("aucun-urgentiste", "Aucun urgentiste", "Aucun médecin urgentiste n'est référencé")
    # Début : maintenant, arrondi aux 5 minutes supérieures ; décalé si un créneau existe déjà
    debut = (maintenant + timedelta(minutes=5)).replace(second=0, microsecond=0)
    debut -= timedelta(minutes=debut.minute % 5)
    while session.scalar(select(Creneau.id).where(Creneau.medecin_id == urgentiste.id, Creneau.debut == debut)):
        debut += timedelta(minutes=5)
    creneau = Creneau(medecin_id=urgentiste.id, debut=debut, fin=debut + DUREE_URGENCE,
                      statut="RESERVE", hors_planning=True)
    session.add(creneau)
    session.flush()
    return creneau


# --------------------------------------------------------------------------------------
# Cas d'utilisation
# --------------------------------------------------------------------------------------
def reserver(session: Session, demande: ReservationRendezVous, cle_idempotence: str | None,
             maintenant: datetime) -> tuple[RendezVous, bool]:
    """Retourne (rendez-vous, créé). créé = False si la clé d'idempotence a déjà été traitée."""
    if cle_idempotence:
        existant = session.scalars(select(RendezVous).where(RendezVous.idempotency_key == cle_idempotence)).first()
        if existant is not None:
            return existant, False

    charger_patient(session, demande.patient_id)
    urgence = demande.type is TypeRendezVous.URGENCE

    if urgence and not demande.creneau_id:
        creneau = attribuer_creneau_urgence(session, maintenant)
    else:
        creneau = charger_creneau(session, demande.creneau_id)
        verifier_teleconsultation(demande.type, creneau)
        verifier_futur(creneau, maintenant)
        if not urgence:  # une urgence prime sur les autres rendez-vous du patient
            verifier_chevauchement(session, demande.patient_id, creneau.debut, creneau.fin)
        reserver_atomiquement(session, creneau)

    rdv = RendezVous(patient_id=demande.patient_id, medecin_id=creneau.medecin_id, creneau_id=creneau.id,
                     type=demande.type.value, statut="CONFIRME", motif=demande.motif, origine=demande.origine,
                     workflow_id=demande.workflow_id, idempotency_key=cle_idempotence, cree_le=maintenant)
    session.add(rdv)
    try:
        session.commit()
    except IntegrityError:
        # Deux requêtes simultanées avec la même clé d'idempotence : on renvoie celle qui a gagné
        session.rollback()
        existant = session.scalars(select(RendezVous).where(RendezVous.idempotency_key == cle_idempotence)).first()
        if existant is None:
            raise
        return existant, False
    session.refresh(rdv)
    return rdv, True


def modifier(session: Session, identifiant: str, modification: ModificationRendezVous,
             maintenant: datetime) -> RendezVous:
    rdv = charger_rendez_vous(session, identifiant)
    if statut_affiche(rdv, maintenant) != "CONFIRME":
        raise conflit("rendez-vous-non-modifiable", "Rendez-vous non modifiable",
                      f"Le rendez-vous {identifiant} est {statut_affiche(rdv, maintenant).lower()}")
    verifier_futur(rdv.creneau, maintenant)

    if modification.creneau_id is not None:
        nouveau = charger_creneau(session, modification.creneau_id)
        if nouveau.id != rdv.creneau_id:
            verifier_teleconsultation(TypeRendezVous(rdv.type), nouveau)
            verifier_futur(nouveau, maintenant)
            verifier_chevauchement(session, rdv.patient_id, nouveau.debut, nouveau.fin, exclure=rdv.id)
            reserver_atomiquement(session, nouveau)
            ancien = rdv.creneau
            ancien.statut = "LIBRE"                  # l'ancien créneau redevient réservable
            rdv.creneau_id, rdv.creneau = nouveau.id, nouveau
            rdv.medecin_id = nouveau.medecin_id
    if modification.motif is not None:
        rdv.motif = modification.motif
    rdv.modifie_le = maintenant
    session.commit()
    session.refresh(rdv)
    return rdv


def annuler(session: Session, identifiant: str, maintenant: datetime) -> None:
    rdv = charger_rendez_vous(session, identifiant)
    statut = statut_affiche(rdv, maintenant)
    if statut == "ANNULE":
        raise conflit("deja-annule", "Rendez-vous déjà annulé", f"Le rendez-vous {identifiant} est déjà annulé")
    if statut == "HONORE" or rdv.creneau.debut <= maintenant:
        raise conflit("rendez-vous-passe", "Rendez-vous passé",
                      f"Le rendez-vous {identifiant} a déjà eu lieu ou a commencé : annulation impossible")
    rdv.statut = "ANNULE"
    rdv.modifie_le = maintenant
    rdv.creneau.statut = "LIBRE"
    session.commit()
