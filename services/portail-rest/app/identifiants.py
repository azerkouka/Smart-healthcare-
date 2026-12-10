"""Identifiants publics lisibles (RDV-000042, CR-000123…) ↔ clés techniques entières.

L'API n'expose jamais l'entier brut : un préfixe rend l'identifiant explicite dans les
logs et les échanges entre services (un « RDV-… » ne se confond pas avec un « AMB-… »).
"""
from __future__ import annotations

import re

PREFIXES = {"creneau": "CR", "rendez-vous": "RDV", "ordonnance": "ORD", "ambulance": "AMB"}


def formater(ressource: str, cle: int) -> str:
    return f"{PREFIXES[ressource]}-{cle:06d}"


def analyser(ressource: str, identifiant: str) -> int | None:
    """Retourne la clé entière, ou None si l'identifiant est mal formé (traité comme introuvable)."""
    m = re.fullmatch(rf"{PREFIXES[ressource]}-(\d{{1,9}})", identifiant or "")
    return int(m.group(1)) if m else None
