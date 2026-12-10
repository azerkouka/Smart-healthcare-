"""Client gRPC du capteur : pousse les mesures en *client streaming* (EnvoyerMesures).

Un même flux transporte les mesures de tous les patients suivis (1 mesure/s/patient).
Le flux est volontairement fermé et rouvert toutes les `duree_flux_s` secondes : le
serveur renvoie alors son `Accuse`, ce qui rend la sémantique client-streaming
observable pendant la démo (dans les logs). En cas de coupure (serveur redémarré),
le capteur se reconnecte avec un backoff exponentiel.
"""
from __future__ import annotations

import asyncio
import logging
import time
import uuid

import grpc

from app.securite import jeton_service

from .pb import pb2, pb2_grpc
from .scenarios import PROFILS, PatientSimule, ProfilPatient

journal = logging.getLogger("capteur.client")


def vers_proto(d: dict) -> pb2.Mesure:
    m = pb2.Mesure(
        patient_id=d["patient_id"],
        capteur_id=d["capteur_id"],
        frequence_cardiaque=d["frequence_cardiaque"],
        spo2=d["spo2"],
        frequence_respiratoire=d["frequence_respiratoire"],
        temperature=d["temperature"],
        tension_systolique=d["tension_systolique"],
        tension_diastolique=d["tension_diastolique"],
        oxygene_supplementaire=d["oxygene_supplementaire"],
        conscience=pb2.Conscience.Value("CONSCIENCE_" + d["conscience"]),
        chute_detectee=d["chute_detectee"],
        acceleration_max_g=d["acceleration_max_g"],
    )
    m.horodatage.GetCurrentTime()
    return m


class Capteur:
    def __init__(self, adresse: str, patient_ids: list[str], intervalle_s: float = 1.0, duree_flux_s: float = 60.0,
                 secret: str | None = None) -> None:
        self.adresse = adresse
        self.secret = secret
        self.intervalle_s = intervalle_s
        self.duree_flux_s = duree_flux_s
        self.patients: dict[str, PatientSimule] = {}
        for pid in patient_ids:
            self.ajouter_patient(pid)
        self.connecte = False
        self.dernier_accuse: dict | None = None
        self._arret = asyncio.Event()

    def ajouter_patient(self, patient_id: str) -> PatientSimule:
        if patient_id not in self.patients:
            self.patients[patient_id] = PatientSimule(
                patient_id, PROFILS.get(patient_id, ProfilPatient()), debut_scenario=time.time()
            )
        return self.patients[patient_id]

    def appliquer_scenario(self, patient_id: str, scenario: str, parametres: dict | None) -> PatientSimule:
        patient = self.ajouter_patient(patient_id)
        patient.appliquer_scenario(scenario, parametres, time.time())
        journal.warning("Scénario %s appliqué à %s %s", scenario, patient_id, parametres or "")
        return patient

    async def _flux(self):
        fin = time.monotonic() + self.duree_flux_s
        while time.monotonic() < fin and not self._arret.is_set():
            maintenant = time.time()
            for patient in list(self.patients.values()):
                yield vers_proto(patient.generer(maintenant))
            await asyncio.sleep(self.intervalle_s)

    async def executer(self) -> None:
        attente = 1.0
        while not self._arret.is_set():
            try:
                async with grpc.aio.insecure_channel(self.adresse) as canal:
                    stub = pb2_grpc.TelemetrieMedicaleStub(canal)
                    await canal.channel_ready()
                    self.connecte = True
                    attente = 1.0
                    journal.info("Connecté à %s, flux ouvert pour %s", self.adresse, ",".join(self.patients))
                    metadonnees = [("x-correlation-id", f"capteur-{uuid.uuid4()}")]
                    jeton = jeton_service(self.secret, "capteur-simule")      # un jeton neuf par flux (5 min)
                    if jeton:
                        metadonnees.append(("authorization", f"Bearer {jeton}"))
                    accuse = await stub.EnvoyerMesures(self._flux(), metadata=tuple(metadonnees))
                    self.dernier_accuse = {
                        "mesuresRecues": accuse.mesures_recues,
                        "mesuresRejetees": accuse.mesures_rejetees,
                        "alertesDeclenchees": accuse.alertes_declenchees,
                        "erreurs": list(accuse.erreurs),
                    }
                    journal.info(
                        "Accusé reçu : %d mesures, %d rejetées, %d alertes",
                        accuse.mesures_recues, accuse.mesures_rejetees, accuse.alertes_declenchees,
                    )
            except grpc.aio.AioRpcError as e:
                self.connecte = False
                journal.warning("Serveur de télémétrie injoignable (%s), nouvelle tentative dans %.0f s", e.code().name, attente)
                await asyncio.sleep(attente)
                attente = min(attente * 2, 15.0)

    def arreter(self) -> None:
        self._arret.set()
