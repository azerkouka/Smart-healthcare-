"""Bus en mémoire : chaque changement d'un workflow (étape commencée, réussie, échouée…) est
publié aux abonnés SSE. La page d'administration suit ainsi les workflows en direct."""
from __future__ import annotations

import asyncio
from typing import Any


class Bus:
    def __init__(self, taille: int = 200) -> None:
        self._abonnes: set[asyncio.Queue] = set()
        self._taille = taille

    def abonner(self) -> asyncio.Queue:
        file: asyncio.Queue = asyncio.Queue(maxsize=self._taille)
        self._abonnes.add(file)
        return file

    def desabonner(self, file: asyncio.Queue) -> None:
        self._abonnes.discard(file)

    def publier(self, evenement: Any) -> None:
        for file in list(self._abonnes):
            if file.full():
                file.get_nowait()             # un abonné lent ne bloque jamais l'orchestrateur
            file.put_nowait(evenement)

    @property
    def nombre_abonnes(self) -> int:
        return len(self._abonnes)
