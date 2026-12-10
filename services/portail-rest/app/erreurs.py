"""Erreurs au format RFC 9457 (Problem Details, application/problem+json).

Toutes les erreurs du service, qu'elles soient métier, de validation, de route
inconnue ou inattendues, ont la même forme. Un client (orchestrateur, front)
les traite donc de façon uniforme, à partir du `status` et du `type`.
"""
from __future__ import annotations

import logging
import unicodedata

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

from .journal import correlation_courante

BASE_TYPE = "https://smart-healthcare.local/erreurs/"
journal = logging.getLogger("portail.erreurs")


class ErreurApi(Exception):
    """Erreur métier traduite en réponse HTTP."""

    def __init__(self, statut: int, code: str, titre: str, detail: str) -> None:
        super().__init__(detail)
        self.statut = statut
        self.code = code
        self.titre = titre
        self.detail = detail


def introuvable(ressource: str, identifiant: str) -> ErreurApi:
    slug = unicodedata.normalize("NFKD", ressource).encode("ascii", "ignore").decode()
    return ErreurApi(404, f"{slug}-introuvable", f"{ressource.capitalize()} introuvable",
                     f"Aucun(e) {ressource} ne correspond à l'identifiant {identifiant}")


def conflit(code: str, titre: str, detail: str) -> ErreurApi:
    return ErreurApi(409, code, titre, detail)


def requete_invalide(code: str, titre: str, detail: str) -> ErreurApi:
    return ErreurApi(400, code, titre, detail)


def _probleme(request: Request, statut: int, code: str, titre: str, detail: str | None, **extra) -> JSONResponse:
    corps = {
        "type": BASE_TYPE + code,
        "title": titre,
        "status": statut,
        "detail": detail,
        "instance": request.url.path,
        "correlationId": correlation_courante.get(),
        **extra,
    }
    return JSONResponse(corps, status_code=statut, media_type="application/problem+json")


def installer(app: FastAPI) -> None:
    @app.exception_handler(ErreurApi)
    async def _metier(request: Request, e: ErreurApi):
        journal.info("Refus %d %s : %s", e.statut, e.code, e.detail)
        return _probleme(request, e.statut, e.code, e.titre, e.detail)

    @app.exception_handler(RequestValidationError)
    async def _validation(request: Request, e: RequestValidationError):
        # Le contrat impose 400 (et non le 422 par défaut de FastAPI) pour une entrée invalide
        erreurs = [{"champ": ".".join(str(p) for p in err["loc"] if p != "body"), "message": err["msg"]}
                   for err in e.errors()]
        return _probleme(request, 400, "requete-invalide", "Requête invalide",
                         "Un ou plusieurs champs sont invalides", erreurs=erreurs)

    @app.exception_handler(StarletteHTTPException)
    async def _http(request: Request, e: StarletteHTTPException):
        connus = {
            400: ("requete-invalide", "Requête invalide",
                  "Corps de requête illisible : JSON mal formé ou encodage autre que UTF-8"),
            404: ("ressource-introuvable", "Ressource introuvable", f"Aucune route ne correspond à {request.url.path}"),
            405: ("methode-non-autorisee", "Méthode non autorisée",
                  f"La méthode {request.method} n'est pas acceptée sur {request.url.path}"),
        }
        code, titre, detail = connus.get(e.status_code, ("erreur-http", str(e.detail), None))
        return _probleme(request, e.status_code, code, titre, detail)

    @app.exception_handler(Exception)
    async def _inattendue(request: Request, e: Exception):
        journal.exception("Erreur inattendue")
        return _probleme(request, 500, "erreur-interne", "Erreur interne",
                         "Une erreur inattendue est survenue ; réessayez plus tard")
