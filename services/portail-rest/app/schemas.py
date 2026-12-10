"""Schémas de l'API (Pydantic v2), conformes à contracts/rest/portail-rdv.openapi.yaml.

Les noms Python sont en snake_case et sérialisés en camelCase (patientId, creneauId…) :
c'est la convention JSON du contrat.
"""
from __future__ import annotations

from datetime import date as Date, datetime
from enum import Enum
from typing import Generic, Literal, TypeVar

from pydantic import BaseModel, ConfigDict, Field, model_validator
from pydantic.alias_generators import to_camel

MOTIF_PATIENT = r"^P[0-9]{3,6}$"
MOTIF_TELEPHONE = r"^\+?[0-9 ]{8,20}$"
MOTIF_EMAIL = r"^[^@\s]+@[^@\s]+\.[^@\s]+$"


class ModeleApi(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True, from_attributes=True)


class TypeRendezVous(str, Enum):
    PRESENTIEL = "PRESENTIEL"
    TELECONSULTATION = "TELECONSULTATION"
    URGENCE = "URGENCE"


class StatutRendezVous(str, Enum):
    CONFIRME = "CONFIRME"
    ANNULE = "ANNULE"
    HONORE = "HONORE"


class Sante(ModeleApi):
    statut: Literal["UP", "DEGRADED", "DOWN"]
    service: str
    base_de_donnees: Literal["UP", "DOWN"]


class Medecin(ModeleApi):
    id: str
    nom: str
    prenom: str
    specialite: str
    teleconsultation: bool


class Creneau(ModeleApi):
    id: str
    medecin_id: str
    medecin_nom: str | None = None
    specialite: str | None = None
    debut: datetime
    fin: datetime
    statut: Literal["LIBRE", "RESERVE"]


class ReservationRendezVous(ModeleApi):
    patient_id: str = Field(pattern=MOTIF_PATIENT)
    creneau_id: str | None = Field(default=None, description="Obligatoire sauf pour URGENCE")
    type: TypeRendezVous
    motif: str | None = Field(default=None, max_length=500)
    origine: Literal["PORTAIL", "WORKFLOW"] = "PORTAIL"
    workflow_id: str | None = Field(default=None, max_length=60)

    @model_validator(mode="after")
    def _creneau_obligatoire(self):
        if self.type is not TypeRendezVous.URGENCE and not self.creneau_id:
            raise ValueError("creneauId est obligatoire pour un rendez-vous PRESENTIEL ou TELECONSULTATION")
        return self


class ModificationRendezVous(ModeleApi):
    creneau_id: str | None = None
    motif: str | None = Field(default=None, max_length=500)

    @model_validator(mode="after")
    def _au_moins_un_champ(self):
        if self.creneau_id is None and self.motif is None:
            raise ValueError("au moins un champ à modifier (creneauId ou motif)")
        return self


class RendezVous(ModeleApi):
    id: str
    patient_id: str
    medecin_id: str
    medecin_nom: str | None = None
    specialite: str | None = None
    creneau_id: str
    debut: datetime
    fin: datetime
    type: TypeRendezVous
    statut: StatutRendezVous
    motif: str | None = None
    origine: str
    workflow_id: str | None = None
    cree_le: datetime


class Profil(ModeleApi):
    patient_id: str
    nom: str
    prenom: str
    date_naissance: Date
    sexe: Literal["F", "M"]
    telephone: str | None = None
    email: str | None = None
    adresse: str | None = None
    ville: str | None = None
    contact_urgence_nom: str | None = None
    contact_urgence_telephone: str | None = None
    medecin_traitant_id: str | None = None


class MiseAJourProfil(ModeleApi):
    """Seules les coordonnées sont modifiables : l'état civil relève du DPI (service 1)."""
    model_config = ConfigDict(extra="forbid")

    telephone: str | None = Field(default=None, pattern=MOTIF_TELEPHONE)
    email: str | None = Field(default=None, pattern=MOTIF_EMAIL, max_length=120)
    adresse: str | None = Field(default=None, max_length=200)
    ville: str | None = Field(default=None, max_length=80)
    contact_urgence_nom: str | None = Field(default=None, max_length=120)
    contact_urgence_telephone: str | None = Field(default=None, pattern=MOTIF_TELEPHONE)

    @model_validator(mode="after")
    def _au_moins_un_champ(self):
        if not self.model_fields_set:
            raise ValueError("au moins un champ à modifier")
        return self


class LigneOrdonnance(ModeleApi):
    medicament: str
    posologie: str
    duree_jours: int | None = None


class Ordonnance(ModeleApi):
    id: str
    patient_id: str
    medecin_id: str
    medecin_nom: str | None = None
    date: Date
    lignes: list[LigneOrdonnance]
    renouvelable: bool


class DemandeAmbulance(ModeleApi):
    patient_id: str = Field(pattern=MOTIF_PATIENT)
    motif: str = Field(min_length=3, max_length=500)
    priorite: Literal["P1", "P2", "P3"] = Field(description="P1 = urgence vitale")
    adresse: str | None = Field(default=None, max_length=300, description="Par défaut : adresse du profil")
    workflow_id: str | None = Field(default=None, max_length=60)


class MissionAmbulance(ModeleApi):
    id: str
    patient_id: str
    motif: str
    priorite: Literal["P1", "P2", "P3"]
    adresse: str
    statut: Literal["DEMANDEE", "ENGAGEE", "SUR_PLACE", "EN_TRANSPORT", "ARRIVEE_HOPITAL"]
    vehicule: str
    delai_estime_minutes: int
    cree_le: datetime
    workflow_id: str | None = None


T = TypeVar("T")


class Page(ModeleApi, Generic[T]):
    elements: list[T]
    page: int
    taille: int
    total: int
    pages: int
