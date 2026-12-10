"""Bus d'événements en mémoire (publication / abonnement) pour les streams gRPC.

Chaque abonné (un stream SuivreConstantes ou SurveillerAlertes ouvert) possède sa
propre file asyncio bornée. Si un consommateur lent laisse sa file se remplir,
les événements les plus **anciens** sont jetés : en temps réel, la mesure
la plus récente est toujours la plus utile, et un abonné lent ne doit jamais
bloquer le traitement des capteurs.
"""
from __future__ import annotations

import asyncio
from typing import Any, Callable

Filtre = Callable[[Any], bool]


class Abonnement:
    def __init__(self, bus: "BusEvenements", sujet: str, filtre: Filtre | None, taille: int) -> None:
        self._bus = bus
        self.sujet = sujet
        self.filtre = filtre
        self.file: asyncio.Queue = asyncio.Queue(maxsize=taille)
        self.evenements_perdus = 0

    def _deposer(self, evenement: Any) -> None:
        if self.filtre is not None and not self.filtre(evenement):
            return
        if self.file.full():
            self.file.get_nowait()          # on jette le plus ancien
            self.evenements_perdus += 1
        self.file.put_nowait(evenement)

    async def suivant(self) -> Any:
        return await self.file.get()

    def fermer(self) -> None:
        self._bus._retirer(self)


class BusEvenements:
    SUJET_MESURES = "mesures"
    SUJET_ALERTES = "alertes"

    def __init__(self, taille_file: int = 500) -> None:
        self._taille = taille_file
        self._abonnes: dict[str, set[Abonnement]] = {}

    def abonner(self, sujet: str, filtre: Filtre | None = None) -> Abonnement:
        abo = Abonnement(self, sujet, filtre, self._taille)
        self._abonnes.setdefault(sujet, set()).add(abo)
        return abo

    def _retirer(self, abo: Abonnement) -> None:
        self._abonnes.get(abo.sujet, set()).discard(abo)

    def publier(self, sujet: str, evenement: Any) -> None:
        for abo in list(self._abonnes.get(sujet, ())):
            abo._deposer(evenement)

    def nombre_abonnes(self, sujet: str) -> int:
        return len(self._abonnes.get(sujet, ()))
