"""Comptes utilisateurs : modèle, comptes de démo, vérification des mots de passe (bcrypt)."""
from __future__ import annotations

import bcrypt
from sqlalchemy import Boolean, Integer, String, select
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column


class Base(DeclarativeBase):
    pass


class Utilisateur(Base):
    __tablename__ = "utilisateur"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    username: Mapped[str] = mapped_column(String(60), unique=True, index=True)
    password_hash: Mapped[str] = mapped_column(String(100))
    role: Mapped[str] = mapped_column(String(10))
    patient_id: Mapped[str | None] = mapped_column(String(10))
    medecin_id: Mapped[str | None] = mapped_column(String(10))
    nom_affiche: Mapped[str] = mapped_column(String(120))
    actif: Mapped[bool] = mapped_column(Boolean, default=True)


MOT_DE_PASSE_DEMO = "demo1234"

# (identifiant, rôle, nom affiché, patientId, medecinId), cohérents avec les données des autres services
COMPTES_DEMO = [
    ("patient.p001", "PATIENT", "Mohamed Ben Salah", "P001", None),
    ("patient.p002", "PATIENT", "Fatma Trabelsi", "P002", None),
    ("patient.p003", "PATIENT", "Ali Gharbi", "P003", None),
    ("patient.p004", "PATIENT", "Amel Jlassi", "P004", None),
    ("patient.p005", "PATIENT", "Karim Mansouri", "P005", None),
    ("patient.p006", "PATIENT", "Sonia Hamdi", "P006", None),
    ("patient.p007", "PATIENT", "Habib Chaabane", "P007", None),
    ("dr.mejri", "MEDECIN", "Dr Leila Mejri (cardiologie)", None, "M001"),
    ("dr.kooli", "MEDECIN", "Dr Sami Kooli (pneumologie)", None, "M002"),
    ("dr.saidi", "MEDECIN", "Dr Rim Saidi (médecine générale)", None, "M003"),
    ("dr.zouari", "MEDECIN", "Dr Hatem Zouari (urgences)", None, "M004"),
    ("dr.ferchichi", "MEDECIN", "Dr Ines Ferchichi (gériatrie)", None, "M005"),
    ("admin", "ADMIN", "Administrateur de la plateforme", None, None),
]


def hacher(mot_de_passe: str) -> str:
    # Coût 10 : environ 50 ms par vérification. Suffisant pour la démo ; 12 ou plus en production.
    return bcrypt.hashpw(mot_de_passe.encode(), bcrypt.gensalt(rounds=10)).decode()


def verifier_mot_de_passe(mot_de_passe: str, hachage: str) -> bool:
    return bcrypt.checkpw(mot_de_passe.encode(), hachage.encode())


# Hachage « leurre » : on fait le même calcul bcrypt pour un identifiant inconnu, afin que le temps
# de réponse ne révèle pas quels comptes existent (énumération des utilisateurs).
_HACHAGE_LEURRE = hacher("leurre-non-utilise")


def authentifier(session: Session, username: str, mot_de_passe: str) -> Utilisateur | None:
    u = session.scalars(select(Utilisateur).where(Utilisateur.username == username)).first()
    if u is None or not u.actif:
        verifier_mot_de_passe(mot_de_passe, _HACHAGE_LEURRE)
        return None
    return u if verifier_mot_de_passe(mot_de_passe, u.password_hash) else None


def initialiser(session: Session) -> int:
    if session.scalar(select(Utilisateur.id).limit(1)) is not None:
        return 0
    hachage = hacher(MOT_DE_PASSE_DEMO)        # même mot de passe pour tous les comptes de démo
    session.add_all(Utilisateur(username=u, password_hash=hachage, role=r, nom_affiche=n, patient_id=p, medecin_id=m)
                    for u, r, n, p, m in COMPTES_DEMO)
    session.commit()
    return len(COMPTES_DEMO)
