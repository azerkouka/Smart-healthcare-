"""Écoute permanente du flux gRPC SurveillerAlertes (service 4) : c'est le déclencheur des workflows.

Le flux est rétabli automatiquement, avec un délai croissant (1 s → 15 s), si le service 4
redémarre ou si le réseau coupe.
"""
from __future__ import annotations

import asyncio
import logging

from .erreurs import ErreurTransitoire

journal = logging.getLogger("orchestrateur.ecoute")


class EcouteAlertes:
    def __init__(self, telemetrie, orchestrateur, niveau_minimum: str = "ORANGE") -> None:
        self.telemetrie = telemetrie
        self.orchestrateur = orchestrateur
        self.niveau_minimum = niveau_minimum
        self.connectee = False
        self.alertes_recues = 0
        self.derniere_alerte: dict | None = None
        self.derniere_decision: dict | None = None
        self._tache: asyncio.Task | None = None

    def etat(self) -> dict:
        return {"connectee": self.connectee, "alertesRecues": self.alertes_recues,
                "derniereAlerte": self.derniere_alerte, "derniereDecision": self.derniere_decision}

    async def _boucle(self) -> None:
        attente = 1.0
        while True:
            try:
                journal.info("Abonnement au flux gRPC SurveillerAlertes (niveau >= %s)", self.niveau_minimum)
                self.connectee = True
                async for alerte in self.telemetrie.surveiller_alertes(self.niveau_minimum):
                    attente = 1.0
                    self.alertes_recues += 1
                    self.derniere_alerte = alerte
                    self.derniere_decision = await self.orchestrateur.sur_alerte(alerte)
                # Fin normale du flux (serveur arrêté proprement) : on se réabonne
                self.connectee = False
            except ErreurTransitoire as e:
                self.connectee = False
                journal.warning("Flux d'alertes interrompu (%s) : nouvelle tentative dans %.0f s", e.message, attente)
            except asyncio.CancelledError:
                self.connectee = False
                raise
            except Exception:  # noqa: BLE001 : l'écoute ne doit jamais s'arrêter définitivement
                self.connectee = False
                journal.exception("Erreur inattendue dans l'écoute des alertes")
            await asyncio.sleep(attente)
            attente = min(attente * 2, 15.0)

    def demarrer(self) -> None:
        self._tache = asyncio.create_task(self._boucle())

    async def arreter(self) -> None:
        if self._tache:
            self._tache.cancel()
            try:
                await self._tache
            except asyncio.CancelledError:
                pass
