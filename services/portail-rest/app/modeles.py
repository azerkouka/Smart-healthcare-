"""Modèle de données de la base portail_db (voir docs/CONCEPTION.md § 7)."""
from __future__ import annotations

from datetime import date as Date, datetime

from sqlalchemy import Boolean, Date as ColonneDate, ForeignKey, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column, relationship

from .db import Base, DateHeureUTC


class Medecin(Base):
    __tablename__ = "medecin"

    id: Mapped[str] = mapped_column(String(10), primary_key=True)          # M001…
    nom: Mapped[str] = mapped_column(String(80))
    prenom: Mapped[str] = mapped_column(String(80))
    specialite: Mapped[str] = mapped_column(String(40), index=True)
    teleconsultation: Mapped[bool] = mapped_column(Boolean, default=False)


class ProfilPatient(Base):
    """Coordonnées du patient. L'état civil fait référence dans le DPI (service 1) :
    il est ici en lecture seule."""
    __tablename__ = "profil_patient"

    patient_id: Mapped[str] = mapped_column(String(10), primary_key=True)  # P001…
    nom: Mapped[str] = mapped_column(String(80))
    prenom: Mapped[str] = mapped_column(String(80))
    date_naissance: Mapped[Date] = mapped_column(ColonneDate)
    sexe: Mapped[str] = mapped_column(String(1))
    telephone: Mapped[str | None] = mapped_column(String(20))
    email: Mapped[str | None] = mapped_column(String(120))
    adresse: Mapped[str | None] = mapped_column(String(200))
    ville: Mapped[str | None] = mapped_column(String(80))
    contact_urgence_nom: Mapped[str | None] = mapped_column(String(120))
    contact_urgence_telephone: Mapped[str | None] = mapped_column(String(20))
    medecin_traitant_id: Mapped[str | None] = mapped_column(ForeignKey("medecin.id"))


class Creneau(Base):
    __tablename__ = "creneau"
    # Un médecin ne peut pas avoir deux créneaux qui commencent au même instant
    __table_args__ = (UniqueConstraint("medecin_id", "debut", name="uq_creneau_medecin_debut"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    medecin_id: Mapped[str] = mapped_column(ForeignKey("medecin.id"), index=True)
    debut: Mapped[datetime] = mapped_column(DateHeureUTC, index=True)
    fin: Mapped[datetime] = mapped_column(DateHeureUTC)
    statut: Mapped[str] = mapped_column(String(10), default="LIBRE")       # LIBRE | RESERVE
    # Créneau créé à la volée pour une urgence, hors du planning publié
    hors_planning: Mapped[bool] = mapped_column(Boolean, default=False)

    medecin: Mapped[Medecin] = relationship(lazy="joined")


class RendezVous(Base):
    __tablename__ = "rendez_vous"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    patient_id: Mapped[str] = mapped_column(ForeignKey("profil_patient.patient_id"), index=True)
    medecin_id: Mapped[str] = mapped_column(ForeignKey("medecin.id"), index=True)
    creneau_id: Mapped[int] = mapped_column(ForeignKey("creneau.id"))
    type: Mapped[str] = mapped_column(String(20))                          # PRESENTIEL | TELECONSULTATION | URGENCE
    # Statut stocké : CONFIRME ou ANNULE. HONORE est déduit (rendez-vous confirmé et terminé).
    statut: Mapped[str] = mapped_column(String(10), default="CONFIRME")
    motif: Mapped[str | None] = mapped_column(Text)
    origine: Mapped[str] = mapped_column(String(20), default="PORTAIL")    # PORTAIL | WORKFLOW
    workflow_id: Mapped[str | None] = mapped_column(String(60))
    idempotency_key: Mapped[str | None] = mapped_column(String(128), unique=True)
    cree_le: Mapped[datetime] = mapped_column(DateHeureUTC)
    modifie_le: Mapped[datetime | None] = mapped_column(DateHeureUTC)

    creneau: Mapped[Creneau] = relationship(lazy="joined")
    medecin: Mapped[Medecin] = relationship(lazy="joined")


class Ordonnance(Base):
    __tablename__ = "ordonnance"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    patient_id: Mapped[str] = mapped_column(ForeignKey("profil_patient.patient_id"), index=True)
    medecin_id: Mapped[str] = mapped_column(ForeignKey("medecin.id"))
    date: Mapped[Date] = mapped_column(ColonneDate)
    renouvelable: Mapped[bool] = mapped_column(Boolean, default=False)

    medecin: Mapped[Medecin] = relationship(lazy="joined")
    lignes: Mapped[list["LigneOrdonnance"]] = relationship(
        lazy="selectin", cascade="all, delete-orphan", order_by="LigneOrdonnance.id")


class LigneOrdonnance(Base):
    __tablename__ = "ligne_ordonnance"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    ordonnance_id: Mapped[int] = mapped_column(ForeignKey("ordonnance.id"), index=True)
    medicament: Mapped[str] = mapped_column(String(120))
    posologie: Mapped[str] = mapped_column(String(200))
    duree_jours: Mapped[int | None] = mapped_column(Integer)


class MissionAmbulance(Base):
    __tablename__ = "mission_ambulance"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    patient_id: Mapped[str] = mapped_column(ForeignKey("profil_patient.patient_id"), index=True)
    motif: Mapped[str] = mapped_column(Text)
    priorite: Mapped[str] = mapped_column(String(2))                       # P1 | P2 | P3
    adresse: Mapped[str] = mapped_column(String(300))
    vehicule: Mapped[str] = mapped_column(String(30))
    delai_initial_minutes: Mapped[int] = mapped_column(Integer)
    cree_le: Mapped[datetime] = mapped_column(DateHeureUTC)
    workflow_id: Mapped[str | None] = mapped_column(String(60))
    idempotency_key: Mapped[str | None] = mapped_column(String(128), unique=True)
