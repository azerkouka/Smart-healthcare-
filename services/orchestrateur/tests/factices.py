"""Clients factices des 5 services : ils enregistrent chaque appel et permettent d'injecter
des pannes transitoires ou des refus métier."""
from __future__ import annotations

from decimal import Decimal

import pytest

from app.clients import Clients
from app.config import Config
from app.erreurs import ErreurMetier, ErreurTransitoire
from app.moteur.bus import Bus
from app.moteur.depot import DepotMemoire
from app.moteur.orchestrateur import Orchestrateur


class _Base:
    service = "?"

    def __init__(self):
        self.appels: list[tuple] = []
        self.pannes: dict[str, int] = {}        # méthode → nombre d'erreurs transitoires à produire

    def _appel(self, nom, *args, cid=None):
        self.appels.append((nom, args, cid))
        if self.pannes.get(nom, 0) > 0:
            self.pannes[nom] -= 1
            raise ErreurTransitoire(self.service, "injoignable (panne simulée)")

    def appels_de(self, nom):
        return [a for a in self.appels if a[0] == nom]


class FauxDpi(_Base):
    service = "dpi-soap"
    REFUS = {("P003", None): "DROITS_FERMES", ("P005", "TLC"): "ACTE_NON_COUVERT"}

    async def verifier_droits(self, p, acte, cid=None):
        self._appel("verifier_droits", p, acte, cid=cid)
        code = self.REFUS.get((p, acte)) or self.REFUS.get((p, None))
        if code:
            raise ErreurMetier(self.service, code, f"refus simulé pour {p}")
        ald = p in ("P001", "P002", "P007")
        return {"filiere": "PUBLIQUE", "priseEnCharge": "PEC-PUB", "tauxRemboursement": Decimal("100.00" if ald else "80.00"),
                "motifTaux": "ALD" if ald else "STANDARD", "plafondRestant": None}

    async def consulter_historique(self, p, debut, fin, cid=None):
        self._appel("consulter_historique", p, debut, fin, cid=cid)
        return {"affectionsLongueDuree": {"ald": [{"code": "ALD-05", "libelle": "Cardiopathie ischémique"}]},
                "actes": {"acte": [{"dateSoins": "2026-10-29T10:00:00+01:00", "codeActe": "B-TROPO", "libelle": "Dosage de la troponine"}]}}

    async def emettre_feuille(self, p, medecin, actes, reference, cid=None):
        self._appel("emettre_feuille", p, medecin, tuple(actes), reference, cid=cid)
        return {"numero": "FS-2026-000100", "montantTotal": Decimal("170.000"), "partCNAM": Decimal("170.000"), "partPatient": Decimal("0.000")}


class FauxPortail(_Base):
    service = "portail-rest"

    def __init__(self):
        super().__init__()
        self.pris: set[str] = set()               # créneaux qui répondent 409
        self.reservations: list[dict] = []
        self.annulations: list[str] = []
        self.ambulance_refusee = False

    async def profil(self, p, cid=None):
        self._appel("profil", p, cid=cid)
        return {"patientId": p, "medecinTraitantId": {"P001": "M001", "P002": "M002", "P007": "M005"}.get(p, "M003")}

    async def medecins(self, teleconsultation=None, correlation_id=None):
        self._appel("medecins", teleconsultation, cid=correlation_id)
        return [{"id": m, "nom": n, "prenom": "Dr", "specialite": s, "teleconsultation": True}
                for m, n, s in (("M001", "Mejri", "CARDIOLOGIE"), ("M002", "Kooli", "PNEUMOLOGIE"),
                                ("M003", "Saidi", "MEDECINE_GENERALE"), ("M005", "Ferchichi", "GERIATRIE"))]

    async def creneaux_libres(self, medecin, type_rdv=None, taille=5, correlation_id=None):
        self._appel("creneaux_libres", medecin, type_rdv, cid=correlation_id)
        return [{"id": f"CR-{medecin}-{i}"} for i in range(1, 4)]

    async def reserver(self, corps, cle, correlation_id=None):
        self._appel("reserver", corps, cle, cid=correlation_id)
        if corps.get("creneauId") in self.pris:
            raise ErreurMetier(self.service, "creneau-indisponible", "déjà réservé", 409)
        rdv = {"id": f"RDV-{len(self.reservations) + 1:06d}", "debut": "2026-11-30T09:00:00+01:00",
               "medecinId": corps.get("creneauId", "CR-M004").split("-")[1] if corps.get("creneauId") else "M004", **corps}
        self.reservations.append(rdv)
        return rdv

    async def annuler(self, rdv_id, correlation_id=None):
        self._appel("annuler", rdv_id, cid=correlation_id)
        self.annulations.append(rdv_id)

    async def dispatcher_ambulance(self, corps, cle, correlation_id=None):
        self._appel("dispatcher_ambulance", corps, cle, cid=correlation_id)
        if self.ambulance_refusee:
            raise ErreurMetier(self.service, "patient-introuvable", "patient inconnu", 404)
        return {"id": "AMB-000001", "statut": "DEMANDEE", "vehicule": "SMUR-TUN-01", "delaiEstimeMinutes": 8}


class FauxDashboard(_Base):
    service = "dashboard-graphql"

    def __init__(self):
        super().__init__()
        self.alertes: list[dict] = []
        self.comptes_rendus: list[dict] = []

    async def ajouter_alerte(self, entree, correlation_id=None):
        self._appel("ajouter_alerte", entree, cid=correlation_id)
        self.alertes.append(entree)
        return {"id": f"alerte-{len(self.alertes)}"}

    async def ajouter_compte_rendu(self, entree, correlation_id=None):
        self._appel("ajouter_compte_rendu", entree, cid=correlation_id)
        self.comptes_rendus.append(entree)
        return {"id": "cr-1"}


class FauxTeleconsultation(_Base):
    service = "teleconsultation"

    def __init__(self):
        super().__init__()
        self.en_panne = False

    async def creer(self, corps, cle, correlation_id=None):
        self._appel("creer", corps, cle, cid=correlation_id)
        if self.en_panne:
            raise ErreurTransitoire(self.service, "HTTP 503")
        return {"id": "TLC-000010", "statut": "PLANIFIEE", "lienPatient": "http://localhost:8080/patient/teleconsultations/TLC-000010",
                "lienMedecin": "http://localhost:8080/medecin/teleconsultations/TLC-000010", **corps}


class FausseTelemetrie:
    async def sante(self):
        return "SERVING"

    async def fermer(self):
        pass


def alerte(patient="P001", niveau="ROUGE", type_="CRISE_CARDIAQUE"):
    return {"alerteId": "a-1", "patientId": patient, "type": type_, "priorite": "CRITIQUE" if niveau == "ROUGE" else "MOYENNE",
            "niveauRisque": niveau, "scoreNews2": 12 if niveau == "ROUGE" else 5,
            "message": "FC 165 bpm, TAS 82 mmHg" if niveau == "ROUGE" else "Score NEWS2 = 5 (ORANGE)", "horodatage": "2026-11-28T10:00:00Z"}


@pytest.fixture
def env():
    class Env:
        pass
    e = Env()
    e.clients = Clients(dpi=FauxDpi(), portail=FauxPortail(), dashboard=FauxDashboard(),
                        teleconsultation=FauxTeleconsultation(), telemetrie=FausseTelemetrie())
    e.depot = DepotMemoire()
    e.bus = Bus()
    e.config = Config(delais_tentatives_s=(0, 0, 0), ecoute_alertes=False, delai_attente_appel_s=3600)
    e.orch = Orchestrateur(e.depot, e.bus, e.clients, e.config)

    async def lancer(a):
        decision = await e.orch.sur_alerte(a)
        await e.orch.attendre_taches()
        return decision, (await e.depot.obtenir(decision["workflowId"]) if decision.get("workflowId") else None)
    e.lancer = lancer
    e.etapes = lambda wf: [(x["code"], x["statut"]) for x in wf["etapes"]]
    return e
