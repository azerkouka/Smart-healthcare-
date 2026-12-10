"""Classification des erreurs des services appelés.

C'est la distinction centrale de la politique de reprise :
  - ErreurTransitoire : réseau coupé, délai dépassé, HTTP 5xx, gRPC UNAVAILABLE, SOAP Fault « Server ».
    Réessayer a du sens : le même appel peut réussir un instant plus tard.
  - ErreurMetier : SOAP Fault « Client » (DROITS_FERMES…), HTTP 4xx, erreur GraphQL typée.
    Réessayer est inutile : la réponse sera la même. C'est la règle de l'étape qui décide
    (continuer, se dégrader ou compenser).
"""
from __future__ import annotations


class ErreurService(Exception):
    def __init__(self, service: str, message: str) -> None:
        super().__init__(f"{service} : {message}")
        self.service = service
        self.message = message


class ErreurTransitoire(ErreurService):
    """Erreur temporaire : l'appel peut être retenté."""


class ErreurMetier(ErreurService):
    """Refus métier : l'appel ne doit pas être retenté."""

    def __init__(self, service: str, code: str, message: str, statut: int | None = None) -> None:
        super().__init__(service, f"{code} : {message}")
        self.code = code
        self.statut = statut
