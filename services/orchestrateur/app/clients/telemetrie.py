"""Client gRPC du service 4 (télémétrie) :
  - SurveillerAlertes (server streaming) : déclencheur des workflows ;
  - SuivreConstantes (server streaming) : pont gRPC → SSE pour les courbes du navigateur ;
  - health-check standard grpc.health.v1.
"""
from __future__ import annotations

from datetime import datetime, timezone
from typing import AsyncIterator

import grpc
from grpc_health.v1 import health_pb2, health_pb2_grpc

from ..erreurs import ErreurTransitoire
from ..pb import pb2, pb2_grpc

NOM_SERVICE = "smarthealthcare.telemetrie.v1.TelemetrieMedicale"


def _iso(ts) -> str:
    if not ts.seconds and not ts.nanos:
        return datetime.now(timezone.utc).isoformat()
    return ts.ToDatetime(tzinfo=timezone.utc).isoformat()


def alerte_vers_dict(a) -> dict:
    return {
        "alerteId": a.alerte_id,
        "patientId": a.patient_id,
        "type": pb2.TypeAlerte.Name(a.type).removeprefix("TYPE_ALERTE_"),
        "priorite": pb2.Priorite.Name(a.priorite).removeprefix("PRIORITE_"),
        "niveauRisque": pb2.NiveauRisque.Name(a.niveau_risque).removeprefix("NIVEAU_RISQUE_"),
        "scoreNews2": a.score_news2,
        "message": a.message,
        "horodatage": _iso(a.horodatage),
    }


def mesure_vers_dict(m) -> dict:
    return {
        "patientId": m.patient_id, "horodatage": _iso(m.horodatage),
        "frequenceCardiaque": m.frequence_cardiaque, "spo2": m.spo2, "frequenceRespiratoire": m.frequence_respiratoire,
        "temperature": round(m.temperature, 1), "tensionSystolique": m.tension_systolique,
        "tensionDiastolique": m.tension_diastolique, "scoreNews2": m.score_news2,
        "niveauRisque": pb2.NiveauRisque.Name(m.niveau_risque).removeprefix("NIVEAU_RISQUE_"),
    }


class ClientTelemetrie:
    def __init__(self, adresse: str, jeton=lambda: None) -> None:
        self._jeton = jeton
        self._canal = grpc.aio.insecure_channel(adresse, options=[("grpc.keepalive_time_ms", 20_000)])
        self._stub = pb2_grpc.TelemetrieMedicaleStub(self._canal)
        self._sante = health_pb2_grpc.HealthStub(self._canal)

    async def fermer(self) -> None:
        await self._canal.close()

    async def surveiller_alertes(self, niveau_minimum: str = "ORANGE") -> AsyncIterator[dict]:
        filtre = pb2.Filtre(niveau_minimum=pb2.NiveauRisque.Value(f"NIVEAU_RISQUE_{niveau_minimum}"))
        try:
            async for alerte in self._stub.SurveillerAlertes(filtre, metadata=(("x-correlation-id", "orchestrateur-ecoute"), *self._meta())):
                yield alerte_vers_dict(alerte)
        except grpc.aio.AioRpcError as e:
            raise ErreurTransitoire("telemetrie-grpc", e.code().name) from e

    async def suivre_constantes(self, patient_id: str) -> AsyncIterator[dict]:
        try:
            async for m in self._stub.SuivreConstantes(pb2.PatientId(patient_id=patient_id, inclure_derniere=True), metadata=self._meta()):
                yield mesure_vers_dict(m)
        except grpc.aio.AioRpcError as e:
            raise ErreurTransitoire("telemetrie-grpc", e.code().name) from e

    def _meta(self) -> tuple:
        j = self._jeton()
        return (("authorization", f"Bearer {j}"),) if j else ()

    async def sante(self) -> str:
        """SERVING, NOT_SERVING ou INJOIGNABLE (protocole standard grpc.health.v1)."""
        try:
            r = await self._sante.Check(health_pb2.HealthCheckRequest(service=NOM_SERVICE), timeout=2)
            return health_pb2.HealthCheckResponse.ServingStatus.Name(r.status)
        except grpc.aio.AioRpcError:
            return "INJOIGNABLE"
