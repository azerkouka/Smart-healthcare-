"""Clients HTTP : service 2 (REST), service 3 (GraphQL) et service 5 (REST).

Classification des erreurs :
  - réseau, délai dépassé, HTTP 5xx          → ErreurTransitoire (retentée)
  - HTTP 4xx (RFC 9457), erreur GraphQL typée → ErreurMetier (code = fin du `type` RFC 9457
    ou `extensions.code` GraphQL)
Chaque requête porte X-Correlation-Id. Les créations portent une Idempotency-Key, de sorte
qu'un appel retenté ne crée jamais de doublon.
"""
from __future__ import annotations

from typing import Any

import httpx

from ..erreurs import ErreurMetier, ErreurTransitoire


class _ClientHttp:
    service = "http"

    def __init__(self, base_url: str, delai_s: float = 10.0, transport: httpx.AsyncBaseTransport | None = None,
                 jeton=lambda: None) -> None:
        self._http = httpx.AsyncClient(base_url=base_url, timeout=delai_s, transport=transport)
        self._jeton = jeton                     # jeton de service (SYSTEME) ajouté à chaque appel

    async def fermer(self) -> None:
        await self._http.aclose()

    async def _requete(self, methode: str, chemin: str, *, correlation_id: str | None = None,
                       cle: str | None = None, **options) -> httpx.Response:
        entetes = {}
        if correlation_id:
            entetes["X-Correlation-Id"] = correlation_id
        if cle:
            entetes["Idempotency-Key"] = cle
        if (j := self._jeton()):
            entetes["Authorization"] = f"Bearer {j}"
        try:
            reponse = await self._http.request(methode, chemin, headers=entetes, **options)
        except httpx.TimeoutException as e:
            raise ErreurTransitoire(self.service, "délai dépassé") from e
        except httpx.TransportError as e:
            raise ErreurTransitoire(self.service, f"injoignable ({e.__class__.__name__})") from e
        if reponse.status_code >= 500:
            raise ErreurTransitoire(self.service, f"HTTP {reponse.status_code}")
        if reponse.status_code >= 400:
            try:
                probleme = reponse.json()
                code = str(probleme.get("type", "")).rsplit("/", 1)[-1] or f"HTTP_{reponse.status_code}"
                detail = probleme.get("detail") or probleme.get("title") or ""
            except ValueError:
                code, detail = f"HTTP_{reponse.status_code}", reponse.text[:200]
            raise ErreurMetier(self.service, code, detail, reponse.status_code)
        return reponse


class ClientPortail(_ClientHttp):
    """Service 2 : rendez-vous, créneaux, profils, ambulances."""
    service = "portail-rest"

    async def profil(self, patient_id: str, correlation_id: str | None = None) -> dict:
        return (await self._requete("GET", f"/api/patients/{patient_id}/profil", correlation_id=correlation_id)).json()

    async def medecins(self, teleconsultation: bool | None = None, correlation_id: str | None = None) -> list[dict]:
        params = {} if teleconsultation is None else {"teleconsultation": str(teleconsultation).lower()}
        return (await self._requete("GET", "/api/medecins", params=params, correlation_id=correlation_id)).json()

    async def creneaux_libres(self, medecin_id: str, type_rdv: str | None = None, taille: int = 5,
                              correlation_id: str | None = None) -> list[dict]:
        params = {"medecinId": medecin_id, "taille": taille, **({"type": type_rdv} if type_rdv else {})}
        return (await self._requete("GET", "/api/creneaux", params=params, correlation_id=correlation_id)).json()["elements"]

    async def reserver(self, corps: dict, cle: str, correlation_id: str | None = None) -> dict:
        return (await self._requete("POST", "/api/rendez-vous", json=corps, cle=cle, correlation_id=correlation_id)).json()

    async def annuler(self, rdv_id: str, correlation_id: str | None = None) -> None:
        try:
            await self._requete("DELETE", f"/api/rendez-vous/{rdv_id}", correlation_id=correlation_id)
        except ErreurMetier as e:
            if e.code != "deja-annule":      # compensation idempotente : déjà annulé = objectif atteint
                raise

    async def dispatcher_ambulance(self, corps: dict, cle: str, correlation_id: str | None = None) -> dict:
        return (await self._requete("POST", "/api/ambulances/dispatch", json=corps, cle=cle, correlation_id=correlation_id)).json()


class ClientDashboard(_ClientHttp):
    """Service 3 : mutations GraphQL du tableau de bord."""
    service = "dashboard-graphql"

    async def _executer(self, requete: str, variables: dict, correlation_id: str | None) -> dict:
        corps = (await self._requete("POST", "", json={"query": requete, "variables": variables}, correlation_id=correlation_id)).json()
        if corps.get("errors"):
            erreur = corps["errors"][0]
            code = (erreur.get("extensions") or {}).get("code", "GRAPHQL")
            if code == "INTERNAL_SERVER_ERROR":
                raise ErreurTransitoire(self.service, erreur.get("message", ""))
            raise ErreurMetier(self.service, code, erreur.get("message", ""))
        return corps["data"]

    async def ajouter_alerte(self, entree: dict, correlation_id: str | None = None) -> dict:
        data = await self._executer(
            "mutation($e: AjouterAlerteInput!) { ajouterAlerte(input: $e) { id niveauRisque patient { niveauRisque } } }",
            {"e": entree}, correlation_id)
        return data["ajouterAlerte"]

    async def ajouter_compte_rendu(self, entree: dict, correlation_id: str | None = None) -> dict:
        data = await self._executer(
            "mutation($e: AjouterCompteRenduInput!) { ajouterCompteRendu(input: $e) { id date decision } }",
            {"e": entree}, correlation_id)
        return data["ajouterCompteRendu"]


class ClientTeleconsultation(_ClientHttp):
    """Service 5 : création des téléconsultations."""
    service = "teleconsultation"

    async def creer(self, corps: dict, cle: str, correlation_id: str | None = None) -> dict:
        return (await self._requete("POST", "/teleconsultation/api/teleconsultations", json=corps, cle=cle,
                                    correlation_id=correlation_id)).json()


async def verifier_sante(http: httpx.AsyncClient, url: str) -> dict[str, Any]:
    """GET /health d'un composant : statut et latence (utilisé par la page d'administration)."""
    import time
    debut = time.perf_counter()
    try:
        r = await http.get(url, timeout=2.0)
        latence = round((time.perf_counter() - debut) * 1000)
        details = r.json() if r.headers.get("content-type", "").startswith(("application/json", "application/vnd")) else None
        return {"statut": "UP" if r.status_code == 200 else "DOWN", "latenceMs": latence, "details": details}
    except Exception as e:  # noqa: BLE001 : tout échec signifie « indisponible »
        return {"statut": "DOWN", "latenceMs": None, "erreur": e.__class__.__name__}
