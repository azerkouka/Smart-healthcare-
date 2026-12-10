"""Émission et vérification des JWT de la plateforme.

- Algorithme HS256, avec un secret partagé (JWT_SECRET) entre le service d'authentification et
  les services qui vérifient. En production, on passerait à RS256 (clé privée détenue par le seul
  service d'authentification, clé publique distribuée).
- Jeton utilisateur (8 h) : sub, role (PATIENT | MEDECIN | ADMIN), nom, patientId ou medecinId.
- Jeton de service (5 min, rôle SYSTEME) : appels entre services (orchestrateur, tableau de bord…).
"""
from __future__ import annotations

import uuid
from datetime import datetime, timedelta, timezone

import jwt

EMETTEUR_UTILISATEURS = "smart-healthcare-auth"
EMETTEUR_SERVICES = "smart-healthcare-service"
AUDIENCE = "smart-healthcare"
ROLES = ("PATIENT", "MEDECIN", "ADMIN", "SYSTEME")


class JetonInvalide(Exception):
    pass


def emettre(secret: str, *, sujet: str, role: str, duree: timedelta, emetteur: str = EMETTEUR_UTILISATEURS,
            nom: str | None = None, patient_id: str | None = None, medecin_id: str | None = None,
            maintenant: datetime | None = None) -> str:
    if role not in ROLES:
        raise ValueError(f"rôle inconnu : {role}")
    maintenant = maintenant or datetime.now(timezone.utc)
    charge = {"iss": emetteur, "aud": AUDIENCE, "sub": sujet, "role": role, "iat": maintenant,
              "exp": maintenant + duree, "jti": str(uuid.uuid4())}
    if nom:
        charge["nom"] = nom
    if patient_id:
        charge["patientId"] = patient_id
    if medecin_id:
        charge["medecinId"] = medecin_id
    return jwt.encode(charge, secret, algorithm="HS256")


def verifier(secret: str, jeton: str) -> dict:
    """Retourne les revendications (claims) d'un jeton valide, sinon lève JetonInvalide."""
    try:
        claims = jwt.decode(jeton, secret, algorithms=["HS256"], audience=AUDIENCE, leeway=30,
                            options={"require": ["exp", "iat", "sub", "iss", "aud"]})
    except jwt.ExpiredSignatureError as e:
        raise JetonInvalide("jeton expiré") from e
    except jwt.InvalidTokenError as e:
        raise JetonInvalide(f"jeton invalide ({e.__class__.__name__})") from e
    if claims.get("iss") not in (EMETTEUR_UTILISATEURS, EMETTEUR_SERVICES) or claims.get("role") not in ROLES:
        raise JetonInvalide("émetteur ou rôle non reconnu")
    return claims
