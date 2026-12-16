"""Chef d'orchestre : décide quel workflow lancer, et quand.

Règles de déclenchement (docs/CONCEPTION.md § 8) :
  - alerte ROUGE  → workflow A ; alerte ORANGE → workflow B ;
  - un seul workflow actif par patient (déduplication des alertes répétées) ;
  - une alerte ROUGE pendant un workflow B actif → B est ESCALADÉ, et A démarre (rattaché à B) ;
  - fin de téléconsultation (webhook du service 5) → reprise du workflow B en attente ;
  - attente trop longue → B en ÉCHEC ; workflow interrompu par un redémarrage → ÉCHEC tracé.
"""
from __future__ import annotations

import asyncio
import logging
import uuid
from datetime import datetime, timedelta, timezone
from typing import Callable

from .bus import Bus
from .depot import Depot
from .execution import Executeur
from .workflows import Workflows

journal = logging.getLogger("orchestrateur")


class Orchestrateur:
    def __init__(self, depot: Depot, bus: Bus, clients, config, horloge: Callable[[], datetime] | None = None) -> None:
        self.depot = depot
        self.config = config
        self.horloge = horloge or (lambda: datetime.now(timezone.utc))
        self.ex = Executeur(depot, bus, self.horloge, config.delais_tentatives_s)
        self.workflows = Workflows(self.ex, clients, config, self)
        self._verrou = asyncio.Lock()
        # Dernière alerte ROUGE du capteur par patient : délimite les épisodes de crise (voir sur_alerte)
        self._derniere_alerte_rouge: dict[str, datetime] = {}
        self._taches: set[asyncio.Task] = set()

    # --- exécution en tâche de fond --------------------------------------------------------
    def _lancer(self, coro) -> asyncio.Task:
        tache = asyncio.create_task(coro)
        self._taches.add(tache)

        def fin(t: asyncio.Task) -> None:
            self._taches.discard(t)
            if not t.cancelled() and t.exception():
                journal.error("Workflow interrompu par une erreur inattendue", exc_info=t.exception())
        tache.add_done_callback(fin)
        return tache

    async def attendre_taches(self) -> None:
        """Attend la fin des workflows en cours d'exécution (tests, arrêt propre)."""
        while self._taches:
            await asyncio.gather(*list(self._taches), return_exceptions=True)

    # --- déclenchement ---------------------------------------------------------------------
    async def sur_alerte(self, alerte: dict) -> dict:
        """Décide de l'action pour une alerte. Retourne {action, workflowId?, raison?}."""
        niveau, p = alerte.get("niveauRisque"), alerte.get("patientId")
        if niveau not in ("ROUGE", "ORANGE"):
            return {"action": "IGNOREE", "raison": f"niveau {niveau} : aucun workflow"}

        async with self._verrou:                      # décision atomique par rapport aux autres alertes
            actifs = await self.depot.actifs_du_patient(p)
            if niveau == "ROUGE":
                if any(w["type"] == "A" for w in actifs):
                    return self._ignoree(alerte, "un workflow A est déjà en cours pour ce patient")
                parent = next((w for w in actifs if w["type"] == "B"), None)
                # Crise qui dure : le capteur rappelle l'alerte toutes les 60 s. Ces rappels appartiennent au même
                # épisode : si son intervention a abouti (ambulance engagée), on ne la relance pas.
                # Un déclenchement manuel (décision humaine) passe toujours.
                if alerte.get("origine") != "MANUELLE":
                    maintenant = self.horloge()
                    precedente = self._derniere_alerte_rouge.get(p)
                    self._derniere_alerte_rouge[p] = maintenant
                    meme_episode = precedente is not None and (maintenant - precedente).total_seconds() < self.config.fenetre_episode_s
                    if meme_episode and not parent:
                        recente = await self._intervention_recente(p)
                        if recente:
                            return self._ignoree(alerte, f"crise toujours en cours : intervention {recente['id']} déjà engagée")
                if parent:
                    await self._escalader(parent, alerte)
                wf = await self.depot.creer_workflow("A", p, alerte, parent["id"] if parent else None,
                                                     parent["correlationId"] if parent else None, self.horloge())
                self._lancer(self.workflows.executer_a(wf))
                action = "ESCALADE_VERS_A" if parent else "WORKFLOW_A"
            else:
                if actifs:
                    return self._ignoree(alerte, f"workflow {actifs[0]['id']} déjà actif pour ce patient")
                wf = await self.depot.creer_workflow("B", p, alerte, None, None, self.horloge())
                self._lancer(self.workflows.executer_b(wf))
                action = "WORKFLOW_B"
        await self.ex.publier(wf["id"])
        journal.info("Alerte %s %s : %s %s", niveau, p, action, wf["id"],
                     extra={"correlationId": wf["correlationId"], "workflowId": wf["id"], "patientId": p})
        return {"action": action, "workflowId": wf["id"]}

    async def _intervention_recente(self, patient_id: str) -> dict | None:
        """Dernier workflow A réussi du patient, s'il a commencé il y a moins que le délai de réarmement.
        Un workflow A en ÉCHEC (ambulance non engagée) ne compte pas : une nouvelle alerte doit le relancer."""
        derniers = await self.depot.lister(statut=None, type_="A", patient_id=patient_id, limite=5)
        maintenant = self.horloge()
        for w in derniers:
            if w["statut"] not in ("TERMINE", "TERMINE_AVEC_AVERTISSEMENTS"):
                continue
            debut = w["debut"] if isinstance(w["debut"], datetime) else datetime.fromisoformat(str(w["debut"]))
            if (maintenant - debut).total_seconds() < self.config.delai_rearmement_a_s:
                return w
        return None

    def _ignoree(self, alerte: dict, raison: str) -> dict:
        journal.info("Alerte %s %s ignorée : %s", alerte.get("niveauRisque"), alerte.get("patientId"), raison)
        return {"action": "IGNOREE", "raison": raison}

    async def _escalader(self, b: dict, alerte: dict) -> None:
        """Le patient passe au ROUGE pendant une pré-alerte : B s'arrête, A prend le relais."""
        for e in b["etapes"]:
            if e["statut"] == "EN_COURS":
                await self.depot.maj_etape(e["id"], statut="IGNOREE", fin=self.horloge(),
                                           erreur=f"Escalade : alerte ROUGE {alerte.get('type')}")
        await self.depot.maj_workflow(b["id"], statut="ESCALADE", fin=self.horloge())
        await self.ex.publier(b["id"])

    async def declencher_manuellement(self, type_: str, patient_id: str, type_alerte: str | None, message: str | None) -> dict:
        """Déclenchement manuel (démonstration, tests) : il simule une alerte de télémétrie."""
        niveau = "ROUGE" if type_ == "A" else "ORANGE"
        alerte = {
            "alerteId": f"MANUELLE-{uuid.uuid4()}", "patientId": patient_id,
            "type": type_alerte or ("CRISE_CARDIAQUE" if type_ == "A" else "SCORE_NEWS2_ELEVE"),
            "priorite": "CRITIQUE" if type_ == "A" else "MOYENNE", "niveauRisque": niveau, "scoreNews2": None,
            "message": message or ("Déclenchement manuel : urgence vitale" if type_ == "A" else "Déclenchement manuel : pré-alerte"),
            "horodatage": self.horloge().isoformat(), "origine": "MANUELLE",
        }
        return await self.sur_alerte(alerte)

    # --- workflow B : reprise et sous-workflow ----------------------------------------------
    async def sur_fin_teleconsultation(self, evenement: dict) -> dict:
        """Webhook du service 5. Idempotent : un second envoi pour le même appel est ignoré."""
        async with self._verrou:
            wf = await self.depot.obtenir(evenement.get("workflowId") or "")
            if wf is None:
                return {"traite": False, "raison": "workflow inconnu"}
            if wf["type"] != "B" or wf["statut"] != "EN_ATTENTE":
                return {"traite": False, "raison": f"workflow {wf['id']} au statut {wf['statut']} : rien à reprendre"}
            if wf["contexte"].get("teleconsultationId") != evenement.get("teleconsultationId"):
                return {"traite": False, "raison": "téléconsultation inattendue pour ce workflow"}
            await self.ex.changer_statut(wf, "EN_COURS")        # sous verrou : pas de double reprise
        self._lancer(self.workflows.suite_b(wf, evenement))
        return {"traite": True, "workflowId": wf["id"]}

    async def lancer_sous_workflow_a(self, parent: dict, fin: dict) -> dict:
        alerte = {**parent["declencheur"], "type": parent["declencheur"].get("type", "SCORE_NEWS2_ELEVE"),
                  "niveauRisque": "ROUGE", "priorite": "CRITIQUE", "origine": "DECISION_TELECONSULTATION",
                  "message": f"Décision du médecin en téléconsultation {fin.get('teleconsultationId')} : AMBULANCE"}
        wf = await self.depot.creer_workflow("A", parent["patientId"], alerte, parent["id"], parent["correlationId"], self.horloge())
        await self.ex.note(wf, "ESCALADE_DEPUIS_B", f"Escalade depuis {parent['id']} (décision du médecin)", "Interne", "SUCCES")
        return await self.workflows.executer_a(wf, depuis_etape=3)

    # --- maintenance -----------------------------------------------------------------------
    async def verifier_attentes_expirees(self) -> list[str]:
        expires = []
        limite = self.horloge() - timedelta(seconds=self.config.delai_attente_appel_s)
        for wf in await self.depot.par_statut(("EN_ATTENTE",)):
            depuis = wf["contexte"].get("attenteDepuis")
            if depuis and datetime.fromisoformat(depuis) < limite:
                await self.ex.cloturer(wf, "ATTENTE_FIN_APPEL", "ECHEC",
                                       erreur=f"Téléconsultation non réalisée en {self.config.delai_attente_appel_s // 60} min")
                await self.ex.terminer(wf, "ECHEC")
                expires.append(wf["id"])
        return expires

    async def reprendre_au_demarrage(self) -> list[str]:
        """Un workflow EN_COURS au démarrage a été interrompu par un arrêt : son échec est tracé.
        Les workflows EN_ATTENTE restent valides (leur reprise viendra du webhook)."""
        interrompus = []
        for wf in await self.depot.par_statut(("EN_COURS",)):
            for e in wf["etapes"]:
                if e["statut"] == "EN_COURS":
                    await self.depot.maj_etape(e["id"], statut="ECHEC", fin=self.horloge(), erreur="Interrompu par un redémarrage")
            await self.depot.maj_workflow(wf["id"], statut="ECHEC", fin=self.horloge())
            interrompus.append(wf["id"])
        return interrompus
