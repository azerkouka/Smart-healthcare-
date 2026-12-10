"""Client SOAP du service 1 (DPI / CNAM), basé sur zeep.

- Le client est construit depuis le WSDL du CONTRAT (fichier local), puis pointé vers l'adresse
  réelle du service : l'orchestrateur démarre même si le service SOAP n'est pas encore prêt.
- La corrélation est transmise dans l'en-tête SOAP typé dpi:Correlation (défini par le XSD).
- Un SOAP Fault « Client » portant un détail dpi:ErreurMetier devient une ErreurMetier avec son
  code (DROITS_FERMES, ACTE_NON_COUVERT…). Un Fault « Server » ou une erreur réseau devient une
  ErreurTransitoire.
- zeep est synchrone : chaque appel s'exécute dans un fil dédié (asyncio.to_thread) pour ne pas
  bloquer la boucle asyncio de l'orchestrateur.
"""
from __future__ import annotations

import asyncio
from datetime import date
from typing import Any

import requests
from zeep import Client
from zeep.exceptions import Fault, TransportError
from zeep.helpers import serialize_object
from zeep.transports import Transport

from ..erreurs import ErreurMetier, ErreurTransitoire

NS = "http://smart-healthcare.local/dpi/v1"
BINDING = "{http://smart-healthcare.local/dpi/v1/wsdl}DossierPatientSoapBinding"
SERVICE = "dpi-soap"


def _code_fault(fault: Fault) -> str:
    detail = fault.detail
    if detail is not None:
        code = detail.find(f".//{{{NS}}}code")
        if code is not None and code.text:
            return code.text
    return "FAULT"


def _simple(objet: Any) -> Any:
    """Objet zeep → structures Python simples (dict, list, str, nombres)."""
    return serialize_object(objet, dict)


class ClientDpi:
    def __init__(self, wsdl: str, adresse: str, delai_s: float = 10.0, jeton=lambda: None) -> None:
        self._jeton = jeton
        self._session = requests.Session()
        transport = Transport(session=self._session, timeout=delai_s, operation_timeout=delai_s)
        self._client = Client(wsdl, transport=transport)
        self._service = self._client.create_service(BINDING, adresse)
        self._entete_correlation = self._client.get_element(f"{{{NS}}}Correlation")

    def _appeler_sync(self, operation: str, correlation_id: str | None, **parametres) -> Any:
        entetes = [self._entete_correlation(correlationId=correlation_id, emetteur="orchestrateur")] if correlation_id else None
        if (j := self._jeton()):
            self._session.headers["Authorization"] = f"Bearer {j}"      # JWT au niveau HTTP
        try:
            return getattr(self._service, operation)(**parametres, _soapheaders=entetes)
        except Fault as f:
            if (f.code or "").endswith("Server"):
                raise ErreurTransitoire(SERVICE, f"Fault Server : {f.message}") from f
            raise ErreurMetier(SERVICE, _code_fault(f), f.message) from f
        except (requests.ConnectionError, requests.Timeout) as e:
            raise ErreurTransitoire(SERVICE, f"injoignable ({e.__class__.__name__})") from e
        except TransportError as e:
            if e.status_code >= 500:
                raise ErreurTransitoire(SERVICE, f"HTTP {e.status_code}") from e
            raise ErreurMetier(SERVICE, f"HTTP_{e.status_code}", str(e.message)[:200], e.status_code) from e

    async def _appeler(self, operation: str, correlation_id: str | None, **parametres) -> dict:
        return _simple(await asyncio.to_thread(self._appeler_sync, operation, correlation_id, **parametres))

    async def verifier_droits(self, patient_id: str, code_acte: str, correlation_id: str | None = None) -> dict:
        return await self._appeler("verifierDroitsCNAM", correlation_id, identifiantPatient=patient_id, codeActe=code_acte)

    async def consulter_historique(self, patient_id: str, debut: date, fin: date, correlation_id: str | None = None) -> dict:
        return await self._appeler("consulterHistorique", correlation_id, identifiantPatient=patient_id, dateDebut=debut, dateFin=fin)

    async def emettre_feuille(self, patient_id: str, medecin_id: str, actes: list[str], reference: str,
                              correlation_id: str | None = None) -> dict:
        reponse = await self._appeler(
            "emettreFeuilleDeSoins", correlation_id, identifiantPatient=patient_id, medecinId=medecin_id,
            actes={"acte": [{"codeActe": a} for a in actes]}, referenceExterne=reference)
        return reponse["feuilleDeSoins"] if isinstance(reponse, dict) and "feuilleDeSoins" in reponse else reponse
