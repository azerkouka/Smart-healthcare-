"""Authentification et autorisation du portail.

Défense en profondeur : la Gateway a déjà rejeté les jetons invalides, mais le service
REVÉRIFIE la signature du JWT (secret partagé JWT_SECRET). Un appel qui contournerait la Gateway,
par exemple directement sur le port 8082, est donc refusé lui aussi. Le service applique ensuite
ses propres règles métier d'accès, dont la principale : un PATIENT n'accède qu'à SES données.

Sans JWT_SECRET (développement, tests unitaires historiques), l'authentification est désactivée.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Annotated

import jwt
from fastapi import Depends, Request

from .erreurs import ErreurApi

AUDIENCE = "smart-healthcare"
EMETTEURS = ("smart-healthcare-auth", "smart-healthcare-service")


@dataclass(frozen=True)
class Utilisateur:
    sujet: str
    role: str                       # PATIENT | MEDECIN | ADMIN | SYSTEME
    patient_id: str | None = None
    medecin_id: str | None = None


def non_authentifie(detail: str) -> ErreurApi:
    return ErreurApi(401, "non-authentifie", "Non authentifié", detail)


def acces_refuse(detail: str) -> ErreurApi:
    return ErreurApi(403, "acces-refuse", "Accès refusé", detail)


def utilisateur_courant(request: Request) -> Utilisateur | None:
    secret = getattr(request.app.state, "jwt_secret", None)
    if not secret:
        return None                                  # authentification désactivée (développement)
    entete = request.headers.get("authorization", "")
    if not entete.lower().startswith("bearer "):
        raise non_authentifie("Jeton JWT absent (en-tête Authorization: Bearer …)")
    try:
        c = jwt.decode(entete[7:].strip(), secret, algorithms=["HS256"], audience=AUDIENCE, leeway=30,
                       options={"require": ["exp", "sub", "iss"]})
    except jwt.ExpiredSignatureError:
        raise non_authentifie("Jeton expiré") from None
    except jwt.InvalidTokenError:
        raise non_authentifie("Jeton invalide") from None
    if c.get("iss") not in EMETTEURS:
        raise non_authentifie("Émetteur du jeton non reconnu")
    return Utilisateur(c["sub"], c.get("role", ""), c.get("patientId"), c.get("medecinId"))


UtilisateurCourant = Annotated[Utilisateur | None, Depends(utilisateur_courant)]


def exiger_roles(u: Utilisateur | None, *roles: str) -> None:
    if u is not None and u.role not in roles:
        raise acces_refuse(f"Action réservée aux rôles {', '.join(roles)}")


def exiger_acces_patient(u: Utilisateur | None, patient_id: str) -> None:
    """Un PATIENT ne peut accéder qu'à ses propres ressources ; les autres rôles accèdent à tout."""
    if u is not None and u.role == "PATIENT" and u.patient_id != patient_id:
        raise acces_refuse("Un patient ne peut accéder qu'à ses propres données")


def est_patient(u: Utilisateur | None) -> bool:
    return u is not None and u.role == "PATIENT"
