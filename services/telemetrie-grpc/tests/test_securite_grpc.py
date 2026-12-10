"""Intercepteur JWT du serveur gRPC : vrai serveur grpc.aio, appels unaires et flux."""
import asyncio
from datetime import datetime, timedelta, timezone

import grpc
import jwt
import pytest
from grpc_health.v1 import health_pb2, health_pb2_grpc

from app.bus import BusEvenements
from app.depot import DepotMemoire
from app.detection import DetecteurAlertes
from app.main import _definir_sante
from app.moteur import MoteurTelemetrie
from app.pb import pb2, pb2_grpc
from app.securite import jeton_service
from app.serveur_grpc import construire_serveur

SECRET = "secret-de-test-suffisamment-long-pour-hs256"


def jeton(role, secret=SECRET):
    m = datetime.now(timezone.utc)
    return jwt.encode({"iss": "smart-healthcare-auth", "aud": "smart-healthcare", "sub": "u", "role": role,
                       "iat": m, "exp": m + timedelta(hours=1)}, secret, algorithm="HS256")


def meta(j):
    return (("authorization", f"Bearer {j}"),)


@pytest.fixture
async def stub():
    moteur = MoteurTelemetrie(DepotMemoire(), BusEvenements(), DetecteurAlertes())
    serveur, sante, port = construire_serveur(moteur, "127.0.0.1:0", SECRET)
    await serveur.start()
    await _definir_sante(sante, health_pb2.HealthCheckResponse.SERVING)
    canal = grpc.aio.insecure_channel(f"127.0.0.1:{port}")
    yield pb2_grpc.TelemetrieMedicaleStub(canal), canal
    await canal.close()
    await serveur.stop(None)


async def test_sans_jeton_unauthenticated(stub):
    s, _ = stub
    with pytest.raises(grpc.aio.AioRpcError) as e:
        await s.ObtenirDernieresMesures(pb2.ListePatients(patient_ids=["P001"]))
    assert e.value.code() == grpc.StatusCode.UNAUTHENTICATED


async def test_jeton_falsifie_unauthenticated(stub):
    s, _ = stub
    with pytest.raises(grpc.aio.AioRpcError) as e:
        await s.ObtenirDernieresMesures(pb2.ListePatients(patient_ids=["P001"]), metadata=meta(jeton("ADMIN", "autre-secret-assez-long-pour-hs256-xxxx")))
    assert e.value.code() == grpc.StatusCode.UNAUTHENTICATED


async def test_patient_permission_denied_y_compris_sur_un_flux(stub):
    s, _ = stub
    appel = s.SuivreConstantes(pb2.PatientId(patient_id="P001"), metadata=meta(jeton("PATIENT")))
    with pytest.raises(grpc.aio.AioRpcError) as e:
        await asyncio.wait_for(appel.read(), 3)
    assert e.value.code() == grpc.StatusCode.PERMISSION_DENIED


async def test_jeton_de_service_autorise_client_streaming(stub):
    s, _ = stub
    m = pb2.Mesure(patient_id="P001", frequence_cardiaque=75, spo2=97, frequence_respiratoire=15, temperature=36.8,
                   tension_systolique=125, tension_diastolique=80)
    accuse = await s.EnvoyerMesures(iter([m]), metadata=meta(jeton_service(SECRET, "capteur-simule")))
    assert accuse.mesures_recues == 1


async def test_health_check_reste_public(stub):
    _, canal = stub
    r = await health_pb2_grpc.HealthStub(canal).Check(health_pb2.HealthCheckRequest(service=""))
    assert r.status == health_pb2.HealthCheckResponse.SERVING
