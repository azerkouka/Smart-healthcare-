"""Exécution d'une étape de workflow : persistance, nouvelles tentatives, journal, publication.

    étape enregistrée EN_COURS → appel du service
        ├─ succès                → SUCCES (résumé de la réponse enregistré)
        ├─ ErreurTransitoire     → nouvelle tentative après 0,5 s, 1 s, 2 s, puis ECHEC
        └─ ErreurMetier          → ECHEC immédiat (réessayer donnerait la même réponse)
    en cas d'ECHEC : EchecEtape est levée, et le WORKFLOW décide (continuer, compenser, arrêter).

Les nouvelles tentatives sont sûres, car chaque création porte une clé d'idempotence
(Idempotency-Key en REST, referenceExterne en SOAP) : rejouer ne crée jamais de doublon.
"""
from __future__ import annotations

import asyncio
import logging
import time
from datetime import datetime, timezone
from typing import Any, Awaitable, Callable

from ..erreurs import ErreurMetier, ErreurTransitoire
from .bus import Bus
from .depot import Depot

journal = logging.getLogger("orchestrateur.workflow")


class EchecEtape(Exception):
    """Une étape a échoué définitivement. `cause` est l'erreur du service."""

    def __init__(self, code_etape: str, cause: Exception) -> None:
        super().__init__(f"{code_etape} : {cause}")
        self.code_etape = code_etape
        self.cause = cause

    @property
    def metier(self) -> bool:
        return isinstance(self.cause, ErreurMetier)

    @property
    def code(self) -> str | None:
        return getattr(self.cause, "code", None)


class WorkflowInterrompu(Exception):
    """Le workflow a été escaladé (ex. B → A) pendant son exécution : il s'arrête proprement."""


class Executeur:
    def __init__(self, depot: Depot, bus: Bus, horloge: Callable[[], datetime] | None = None,
                 delais_s: tuple[float, ...] = (0.5, 1.0, 2.0)) -> None:
        self.depot = depot
        self.bus = bus
        self.horloge = horloge or (lambda: datetime.now(timezone.utc))
        self.delais_s = delais_s

    # --- publication et journal ---------------------------------------------------------
    async def publier(self, workflow_id: str) -> None:
        self.bus.publier({"type": "workflow", "workflow": await self.depot.obtenir(workflow_id)})

    @staticmethod
    def _log(niveau: int, wf: dict, message: str, **extra) -> None:
        journal.log(niveau, message, extra={"correlationId": wf["correlationId"], "workflowId": wf["id"],
                                            "patientId": wf["patientId"], **extra})

    # --- étapes ------------------------------------------------------------------------------
    async def _verifier_interruption(self, wf: dict) -> None:
        courant = await self.depot.obtenir(wf["id"])
        if courant and courant["statut"] == "ESCALADE":
            raise WorkflowInterrompu(wf["id"])

    async def etape(self, wf: dict, code: str, libelle: str, protocole: str, fonction: Callable[[], Awaitable[Any]], *,
                    requete: Any = None, resumer: Callable[[Any], Any] | None = None, reessayer: bool = True) -> Any:
        await self._verifier_interruption(wf)
        e = await self.depot.ajouter_etape(wf["id"], {"code": code, "libelle": libelle, "protocole": protocole,
                                                      "statut": "EN_COURS", "debut": self.horloge(), "requete": requete})
        await self.publier(wf["id"])
        debut = time.perf_counter()
        tentative = 0
        while True:
            tentative += 1
            try:
                resultat = await fonction()
            except ErreurTransitoire as err:
                if reessayer and tentative <= len(self.delais_s):
                    attente = self.delais_s[tentative - 1]
                    self._log(logging.WARNING, wf, f"{code} : erreur transitoire, nouvelle tentative dans {attente} s",
                              etape=code, tentative=tentative, erreur=str(err))
                    await self.depot.maj_etape(e["id"], tentatives=tentative, erreur=str(err))
                    await asyncio.sleep(attente)
                    continue
                await self._echouer(wf, e, code, err, tentative, debut)
            except ErreurMetier as err:
                await self._echouer(wf, e, code, err, tentative, debut)
            except Exception as err:  # noqa: BLE001 : défaut inattendu, traité comme un échec non retenté
                journal.exception("Erreur inattendue dans l'étape %s", code)
                await self._echouer(wf, e, code, err, tentative, debut)
            else:
                await self.depot.maj_etape(e["id"], statut="SUCCES", tentatives=tentative, fin=self.horloge(), erreur=None,
                                           reponse=resumer(resultat) if resumer else None)
                await self.publier(wf["id"])
                self._log(logging.INFO, wf, f"{code} réussie", etape=code, protocole=protocole, statut="SUCCES",
                          tentatives=tentative, dureeMs=round((time.perf_counter() - debut) * 1000))
                return resultat

    async def _echouer(self, wf, e, code, err, tentative, debut) -> None:
        await self.depot.maj_etape(e["id"], statut="ECHEC", tentatives=tentative, fin=self.horloge(), erreur=str(err))
        await self.publier(wf["id"])
        self._log(logging.WARNING, wf, f"{code} en échec", etape=code, statut="ECHEC", tentatives=tentative,
                  erreur=str(err), dureeMs=round((time.perf_counter() - debut) * 1000))
        raise EchecEtape(code, err)

    async def note(self, wf: dict, code: str, libelle: str, protocole: str, statut: str, *,
                   reponse: Any = None, erreur: str | None = None) -> None:
        """Étape sans appel de service : réception d'une alerte, étape ignorée, attente…"""
        await self._verifier_interruption(wf)
        maintenant = self.horloge()
        e = await self.depot.ajouter_etape(wf["id"], {"code": code, "libelle": libelle, "protocole": protocole,
                                                      "statut": statut, "debut": maintenant})
        await self.depot.maj_etape(e["id"], reponse=reponse, erreur=erreur,
                                   fin=None if statut == "EN_COURS" else maintenant)
        await self.publier(wf["id"])
        self._log(logging.INFO, wf, f"{code} : {statut}", etape=code, statut=statut)

    async def cloturer(self, wf: dict, code: str, statut: str, *, reponse: Any = None, erreur: str | None = None) -> None:
        """Clôture une étape restée EN_COURS (ex. l'attente de fin d'appel)."""
        courant = await self.depot.obtenir(wf["id"])
        for e in courant["etapes"]:
            if e["code"] == code and e["statut"] == "EN_COURS":
                await self.depot.maj_etape(e["id"], statut=statut, fin=self.horloge(), reponse=reponse, erreur=erreur)
        await self.publier(wf["id"])

    async def marquer_compensee(self, wf: dict, code: str) -> None:
        courant = await self.depot.obtenir(wf["id"])
        for e in courant["etapes"]:
            if e["code"] == code and e["statut"] == "SUCCES":
                await self.depot.maj_etape(e["id"], statut="COMPENSEE")
        await self.publier(wf["id"])

    # --- workflow -----------------------------------------------------------------------------
    async def contexte(self, wf: dict, **valeurs) -> None:
        wf["contexte"].update(valeurs)
        await self.depot.maj_workflow(wf["id"], contexte=wf["contexte"])

    async def changer_statut(self, wf: dict, statut: str) -> None:
        wf["statut"] = statut
        await self.depot.maj_workflow(wf["id"], statut=statut)
        await self.publier(wf["id"])

    async def terminer(self, wf: dict, statut: str | None = None) -> dict:
        """Statut final : TERMINE, TERMINE_AVEC_AVERTISSEMENTS (une étape non critique a échoué), ECHEC ou COMPENSE."""
        courant = await self.depot.obtenir(wf["id"])
        if statut is None:
            statut = "TERMINE_AVEC_AVERTISSEMENTS" if any(e["statut"] == "ECHEC" for e in courant["etapes"]) else "TERMINE"
        wf["statut"] = statut
        await self.depot.maj_workflow(wf["id"], statut=statut, fin=self.horloge())
        await self.publier(wf["id"])
        self._log(logging.INFO, wf, f"Workflow {wf['type']} {statut}", statut=statut)
        return await self.depot.obtenir(wf["id"])
