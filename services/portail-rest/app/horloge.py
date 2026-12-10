"""Horloge injectable : toute règle qui dépend de « maintenant » (créneau passé, statut
d'une ambulance, rendez-vous honoré…) l'obtient d'ici. Les tests la remplacent par une
horloge fixe, ce qui rend le comportement déterministe.
"""
from __future__ import annotations

from datetime import datetime, timezone
from zoneinfo import ZoneInfo

# Fuseau de référence de l'hôpital : il définit les journées et les plages de consultation.
FUSEAU = ZoneInfo("Africa/Tunis")


class Horloge:
    def maintenant(self) -> datetime:
        """Instant courant, en UTC (toujours « aware »)."""
        return datetime.now(timezone.utc)


class HorlogeFixe(Horloge):
    def __init__(self, instant: datetime) -> None:
        self.instant = instant

    def maintenant(self) -> datetime:
        return self.instant

    def avancer(self, **delta) -> None:
        from datetime import timedelta
        self.instant += timedelta(**delta)
