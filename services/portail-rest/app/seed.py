"""Données de démo, cohérentes avec les autres services (voir docs/CONCEPTION.md § 6).

Exécuté au démarrage, uniquement si la base est vide. Toutes les dates sont relatives
à l'horloge du service : le planning est toujours « à partir d'aujourd'hui », quel que
soit le jour de la démonstration. Le planning est ensuite prolongé chaque heure
(completer_planning) : il couvre toujours les 14 prochains jours.
"""
from __future__ import annotations

import logging
from datetime import date, datetime, time, timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from .horloge import FUSEAU
from .modeles import Creneau, LigneOrdonnance, Medecin, Ordonnance, ProfilPatient, RendezVous

journal = logging.getLogger("portail.seed")

JOURS_PLANNING = 14
DUREE_CRENEAU = timedelta(minutes=30)

MEDECINS = [
    ("M001", "Mejri", "Leila", "CARDIOLOGIE", True),
    ("M002", "Kooli", "Sami", "PNEUMOLOGIE", True),
    ("M003", "Saidi", "Rim", "MEDECINE_GENERALE", True),
    ("M004", "Zouari", "Hatem", "URGENCES", False),
    ("M005", "Ferchichi", "Ines", "GERIATRIE", True),
]

# patient, nom, prénom, naissance, sexe, téléphone, adresse, ville, contact d'urgence, tél. contact, médecin traitant
PATIENTS = [
    ("P001", "Ben Salah", "Mohamed", date(1959, 3, 12), "M", "+216 22 345 678", "12 rue de Marseille", "Tunis",
     "Leila Ben Salah (épouse)", "+216 98 111 222", "M001"),
    ("P002", "Trabelsi", "Fatma", date(1954, 7, 21), "F", "+216 23 456 789", "5 avenue Habib Bourguiba", "La Marsa",
     "Ahmed Trabelsi (fils)", "+216 98 222 333", "M002"),
    ("P003", "Gharbi", "Ali", date(1981, 1, 5), "M", "+216 24 567 890", "Cité Ennasr 2, immeuble B", "Ariana",
     "Mouna Gharbi (sœur)", "+216 98 333 444", "M003"),
    ("P004", "Jlassi", "Amel", date(1988, 9, 14), "F", "+216 25 678 901", "17 rue Ibn Khaldoun", "Sfax",
     "Karim Jlassi (époux)", "+216 98 444 555", "M003"),
    ("P005", "Mansouri", "Karim", date(1972, 4, 30), "M", "+216 26 789 012", "8 rue de Rome", "Sousse",
     "Salma Mansouri (épouse)", "+216 98 555 666", "M003"),
    ("P006", "Hamdi", "Sonia", date(1997, 2, 18), "F", "+216 27 890 123", "23 rue d'Alger", "Tunis",
     "Walid Hamdi (époux)", "+216 98 666 777", "M003"),
    ("P007", "Chaabane", "Habib", date(1945, 11, 2), "M", "+216 28 901 234", "Résidence El Menzah 6, app. 4", "Tunis",
     "Sami Chaabane (fils)", "+216 98 777 888", "M005"),
    ("P008", "Bouazizi", "Nour", date(1992, 6, 8), "F", "+216 29 012 345", "41 avenue de la Liberté", "Bizerte",
     "Hela Bouazizi (mère)", "+216 98 888 999", "M003"),
    ("P009", "Khelifi", "Youssef", date(1965, 12, 19), "M", "+216 20 123 456", "3 rue Farhat Hached", "Nabeul",
     "Rym Khelifi (fille)", "+216 98 999 000", "M001"),
    ("P010", "Ayari", "Lina", date(2018, 5, 25), "F", None, "23 rue d'Alger", "Tunis",
     "Sonia Hamdi (mère)", "+216 27 890 123", "M003"),
]

# patient, médecin, il y a N jours, renouvelable, [(médicament, posologie, durée en jours)]
ORDONNANCES = [
    ("P001", "M001", 30, True, [("Bisoprolol 5 mg", "1 comprimé le matin", 90),
                                ("Acide acétylsalicylique 100 mg", "1 sachet par jour", 90),
                                ("Atorvastatine 40 mg", "1 comprimé le soir", 90)]),
    ("P001", "M001", 120, False, [("Trinitrine spray", "1 bouffée si douleur thoracique", None)]),
    ("P002", "M002", 45, True, [("Tiotropium 18 µg (inhalateur)", "1 inhalation le matin", 90),
                                ("Salbutamol 100 µg", "2 bouffées si gêne respiratoire", None)]),
    ("P005", "M003", 60, True, [("Amlodipine 5 mg", "1 comprimé par jour", 90)]),
    ("P006", "M003", 20, False, [("Fer + acide folique", "1 comprimé par jour", 60)]),
    ("P007", "M005", 15, True, [("Périndopril 5 mg", "1 comprimé le matin", 90),
                                ("Paracétamol 1 g", "1 comprimé si douleur, 3 par jour maximum", 10)]),
]


def _instant(jour: date, heure: int, minute: int = 0) -> datetime:
    return datetime.combine(jour, time(heure, minute), FUSEAU)


def _jour_ouvre(jour: date) -> date:
    while jour.weekday() >= 5:
        jour += timedelta(days=1)
    return jour


def _creneaux_du_jour(medecin_id: str, specialite: str, jour: date) -> list[Creneau]:
    """Planning type d'un médecin pour une journée."""
    if specialite == "URGENCES":
        plages = [(8, 20)]                               # urgences : 7 j / 7, 8 h – 20 h
    elif jour.weekday() < 5:
        plages = [(8, 12), (13, 17)]                     # consultations : jours ouvrés, pause de midi
    else:
        return []
    creneaux = []
    for debut_h, fin_h in plages:
        instant = _instant(jour, debut_h)
        while instant < _instant(jour, fin_h):
            creneaux.append(Creneau(medecin_id=medecin_id, debut=instant, fin=instant + DUREE_CRENEAU,
                                    statut="LIBRE", hors_planning=False))
            instant += DUREE_CRENEAU
    return creneaux


def _generer_planning(aujourdhui: date) -> list[Creneau]:
    return [c for decalage in range(JOURS_PLANNING) for medecin_id, *_, specialite, _tlc in MEDECINS
            for c in _creneaux_du_jour(medecin_id, specialite, aujourdhui + timedelta(days=decalage))]


def _jour_local(instant: datetime) -> date:
    """Jour calendaire dans le fuseau du service (SQLite rend des dates sans fuseau)."""
    return (instant.astimezone(FUSEAU) if instant.tzinfo else instant).date()


def completer_planning(session: Session, maintenant: datetime) -> int:
    """Planning glissant : crée les créneaux manquants des JOURS_PLANNING prochains jours.

    Sans cela, le planning créé au premier démarrage s'épuise au bout de 14 jours. Un jour
    déjà planifié pour un médecin n'est jamais retouché (créneaux réservés compris).
    Retourne le nombre de créneaux créés.
    """
    aujourdhui = maintenant.astimezone(FUSEAU).date()
    medecins = {m.id: m.specialite for m in session.scalars(select(Medecin))}
    if not medecins:
        return 0                                         # base non initialisée : rien à compléter
    deja = {(c.medecin_id, _jour_local(c.debut)) for c in session.scalars(
        select(Creneau).where(Creneau.debut >= _instant(aujourdhui, 0), Creneau.hors_planning.is_(False)))}
    nouveaux = [c for decalage in range(JOURS_PLANNING) for medecin_id, specialite in medecins.items()
                if (medecin_id, aujourdhui + timedelta(days=decalage)) not in deja
                for c in _creneaux_du_jour(medecin_id, specialite, aujourdhui + timedelta(days=decalage))]
    if nouveaux:
        session.add_all(nouveaux)
        session.commit()
        journal.info("Planning complété : %d créneaux ajoutés jusqu'au %s", len(nouveaux),
                     aujourdhui + timedelta(days=JOURS_PLANNING - 1))
    return len(nouveaux)


def initialiser(session: Session, maintenant: datetime) -> bool:
    """Charge les données de démo. Retourne False si la base contenait déjà des données."""
    if session.scalar(select(Medecin.id).limit(1)) is not None:
        journal.info("Données déjà présentes : initialisation de démo ignorée")
        return False

    aujourdhui = maintenant.astimezone(FUSEAU).date()
    session.add_all(Medecin(id=m, nom=n, prenom=p, specialite=s, teleconsultation=t) for m, n, p, s, t in MEDECINS)
    session.add_all(ProfilPatient(
        patient_id=pid, nom=nom, prenom=prenom, date_naissance=naissance, sexe=sexe, telephone=tel,
        email=f"{prenom.lower()}.{nom.lower().replace(' ', '')}@example.com" if tel else None,
        adresse=adresse, ville=ville, contact_urgence_nom=contact, contact_urgence_telephone=tel_contact,
        medecin_traitant_id=traitant)
        for pid, nom, prenom, naissance, sexe, tel, adresse, ville, contact, tel_contact, traitant in PATIENTS)
    session.flush()

    planning = _generer_planning(aujourdhui)
    session.add_all(planning)
    session.flush()
    index = {(c.medecin_id, c.debut): c for c in planning}

    def reserver(patient_id, medecin_id, instant, type_rdv, motif, statut="CONFIRME", passe=False):
        creneau = index.get((medecin_id, instant))
        if creneau is None:                          # créneau passé : créé pour l'historique
            creneau = Creneau(medecin_id=medecin_id, debut=instant, fin=instant + DUREE_CRENEAU, statut="LIBRE")
            session.add(creneau)
            session.flush()
        creneau.statut = "RESERVE" if statut == "CONFIRME" else "LIBRE"
        session.add(RendezVous(patient_id=patient_id, medecin_id=medecin_id, creneau_id=creneau.id, type=type_rdv,
                               statut=statut, motif=motif, origine="PORTAIL",
                               cree_le=maintenant - timedelta(days=15 if passe else 2)))

    j = lambda n: _jour_ouvre(aujourdhui + timedelta(days=n))  # noqa: E731
    reserver("P001", "M001", _instant(aujourdhui - timedelta(days=10), 10), "PRESENTIEL",
             "Consultation de cardiologie", passe=True)                                   # → HONORE
    reserver("P006", "M003", _instant(j(1), 9), "PRESENTIEL", "Suivi de grossesse")
    reserver("P002", "M002", _instant(j(2), 14), "TELECONSULTATION", "Suivi BPCO")
    reserver("P001", "M001", _instant(j(3), 10), "PRESENTIEL", "Contrôle post-infarctus")
    reserver("P004", "M003", _instant(j(4), 11), "PRESENTIEL", "Renouvellement traitement asthme",
             statut="ANNULE")

    for patient_id, medecin_id, il_y_a, renouvelable, lignes in ORDONNANCES:
        session.add(Ordonnance(patient_id=patient_id, medecin_id=medecin_id, renouvelable=renouvelable,
                               date=aujourdhui - timedelta(days=il_y_a),
                               lignes=[LigneOrdonnance(medicament=m, posologie=p, duree_jours=d) for m, p, d in lignes]))
    session.commit()
    journal.info("Données de démo créées : %d médecins, %d patients, %d créneaux, 5 rendez-vous, %d ordonnances",
                 len(MEDECINS), len(PATIENTS), len(planning), len(ORDONNANCES))
    return True
