"""Tests d'intégration : un vrai serveur gRPC (grpc.aio) démarré en mémoire sur un port libre."""
import asyncio

import grpc
import pytest
from grpc_health.v1 import health_pb2, health_pb2_grpc

from app.bus import BusEvenements
from app.depot import DepotMemoire
from app.detection import DetecteurAlertes
from app.main import _definir_sante
from app.moteur import MoteurTelemetrie
from app.pb import pb2, pb2_grpc
from app.serveur_grpc import construire_serveur

DELAI = 3.0


def mesure(patient_id="P001", **surcharges):
    valeurs = dict(frequence_cardiaque=75, spo2=97, frequence_respiratoire=15, temperature=36.8,
                   tension_systolique=125, tension_diastolique=80,
                   conscience=pb2.Conscience.Value("CONSCIENCE_ALERTE"))
    valeurs.update(surcharges)
    m = pb2.Mesure(patient_id=patient_id, capteur_id=f"TEST-{patient_id}", **valeurs)
    m.horodatage.GetCurrentTime()
    return m


CRISE = dict(frequence_cardiaque=165, tension_systolique=82, tension_diastolique=50)
ORANGE = dict(frequence_respiratoire=22, spo2=93, frequence_cardiaque=95)


@pytest.fixture
async def env():
    moteur = MoteurTelemetrie(DepotMemoire(), BusEvenements(), DetecteurAlertes())
    serveur, sante, port = construire_serveur(moteur, "127.0.0.1:0")
    await serveur.start()
    await _definir_sante(sante, health_pb2.HealthCheckResponse.SERVING)
    canal = grpc.aio.insecure_channel(f"127.0.0.1:{port}")
    yield moteur, pb2_grpc.TelemetrieMedicaleStub(canal), canal
    await canal.close()
    await serveur.stop(None)


async def attendre_abonnes(moteur, sujet, n=1):
    for _ in range(100):
        if moteur.bus.nombre_abonnes(sujet) >= n:
            return
        await asyncio.sleep(0.02)
    raise AssertionError("abonnement non établi")


async def test_envoyer_mesures_retourne_un_accuse(env):
    _, stub, _ = env
    flux = [mesure(), mesure("P002"), mesure(frequence_cardiaque=400), mesure("P003", **CRISE), mesure()]
    accuse = await stub.EnvoyerMesures(iter(flux))
    assert (accuse.mesures_recues, accuse.mesures_rejetees, accuse.alertes_declenchees) == (5, 1, 1)
    assert accuse.capteur_id.startswith("TEST-")
    assert len(accuse.erreurs) == 1 and "frequence_cardiaque=400" in accuse.erreurs[0]
    assert accuse.fin_flux.ToDatetime() >= accuse.debut_flux.ToDatetime()


async def test_dernieres_mesures_par_lot(env):
    _, stub, _ = env
    await stub.EnvoyerMesures(iter([mesure("P001"), mesure("P002", **ORANGE)]))
    rep = await stub.ObtenirDernieresMesures(pb2.ListePatients(patient_ids=["P001", "P002", "P999"]))
    assert set(rep.par_patient) == {"P001", "P002"}                  # P999 : aucune mesure
    p2 = rep.par_patient["P002"]
    assert p2.score_news2 == 5
    assert p2.niveau_risque == pb2.NIVEAU_RISQUE_ORANGE


async def test_suivre_constantes_derniere_puis_temps_reel(env):
    moteur, stub, _ = env
    await stub.EnvoyerMesures(iter([mesure("P001", frequence_cardiaque=80)]))
    appel = stub.SuivreConstantes(pb2.PatientId(patient_id="P001", inclure_derniere=True))
    premiere = await asyncio.wait_for(appel.read(), DELAI)
    assert premiere.frequence_cardiaque == 80                        # la dernière mesure connue d'abord
    await stub.EnvoyerMesures(iter([mesure("P002", frequence_cardiaque=99), mesure("P001", frequence_cardiaque=81)]))
    suivante = await asyncio.wait_for(appel.read(), DELAI)
    assert (suivante.patient_id, suivante.frequence_cardiaque) == ("P001", 81)   # P002 filtré
    appel.cancel()
    await asyncio.sleep(0.1)
    assert moteur.bus.nombre_abonnes(BusEvenements.SUJET_MESURES) == 0          # désabonnement à l'annulation


async def test_surveiller_alertes_filtre(env):
    moteur, stub, _ = env
    filtre = pb2.Filtre(niveau_minimum=pb2.NIVEAU_RISQUE_ROUGE, patient_ids=["P002"])
    appel = stub.SurveillerAlertes(filtre)
    await attendre_abonnes(moteur, BusEvenements.SUJET_ALERTES)
    await stub.EnvoyerMesures(iter([
        mesure("P002", **ORANGE),   # alerte ORANGE : filtrée par le niveau
        mesure("P001", **CRISE),    # autre patient : filtrée
        mesure("P002", **CRISE),    # attendue
    ]))
    alerte = await asyncio.wait_for(appel.read(), DELAI)
    assert alerte.patient_id == "P002"
    assert alerte.type == pb2.TYPE_ALERTE_CRISE_CARDIAQUE
    assert alerte.priorite == pb2.PRIORITE_CRITIQUE
    assert alerte.mesure_declenchante.frequence_cardiaque == 165
    assert alerte.alerte_id
    appel.cancel()


async def test_historique_chronologique_et_limite(env):
    _, stub, _ = env
    await stub.EnvoyerMesures(iter([mesure("P005", frequence_cardiaque=70 + i) for i in range(10)]))
    rep = await stub.ObtenirHistorique(pb2.RequeteHistorique(patient_id="P005", limite=4))
    assert [m.frequence_cardiaque for m in rep.mesures] == [76, 77, 78, 79]   # les 4 plus récentes, dans l'ordre


async def test_identifiant_invalide_rejete(env):
    _, stub, _ = env
    appel = stub.SuivreConstantes(pb2.PatientId(patient_id="ABC"))
    with pytest.raises(grpc.aio.AioRpcError) as erreur:
        await asyncio.wait_for(appel.read(), DELAI)
    assert erreur.value.code() == grpc.StatusCode.INVALID_ARGUMENT


async def test_health_check_standard(env):
    _, _, canal = env
    rep = await health_pb2_grpc.HealthStub(canal).Check(
        health_pb2.HealthCheckRequest(service="smarthealthcare.telemetrie.v1.TelemetrieMedicale"))
    assert rep.status == health_pb2.HealthCheckResponse.SERVING
