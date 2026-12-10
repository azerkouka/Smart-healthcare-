"""Implémentation gRPC (grpc.aio) du service TelemetrieMedicale.

En plus des 5 RPC du contrat, le serveur expose :
  - le protocole standard de health-check gRPC (grpc.health.v1), utilisé par l'orchestrateur ;
  - la réflexion de serveur, qui permet à grpcurl de découvrir le service sans le .proto.
"""
from __future__ import annotations

import logging
from datetime import datetime, timezone

import grpc
from grpc_health.v1 import health, health_pb2, health_pb2_grpc
from grpc_reflection.v1alpha import reflection

from .bus import BusEvenements
from .conversion import (
    alerte_vers_proto,
    datetime_vers_timestamp,
    dict_vers_mesure,
    mesure_vers_dict,
    timestamp_vers_datetime,
)
from .moteur import MoteurTelemetrie
from .pb import pb2, pb2_grpc
from .securite import IntercepteurJwt
from .validation import MOTIF_PATIENT, MesureInvalide

journal = logging.getLogger("telemetrie.grpc")

NOM_SERVICE = pb2.DESCRIPTOR.services_by_name["TelemetrieMedicale"].full_name
LIMITE_HISTORIQUE_DEFAUT = 500
LIMITE_HISTORIQUE_MAX = 5000
MAX_ERREURS_ACCUSE = 20


def _correlation(context: grpc.aio.ServicerContext) -> str | None:
    return dict(context.invocation_metadata() or ()).get("x-correlation-id")


async def _verifier_patient(context: grpc.aio.ServicerContext, patient_id: str) -> None:
    if not MOTIF_PATIENT.match(patient_id or ""):
        await context.abort(grpc.StatusCode.INVALID_ARGUMENT, f"patient_id invalide : {patient_id!r}")


def filtre_alertes(f: pb2.Filtre):
    """Construit le prédicat d'un abonnement SurveillerAlertes.

    Les valeurs des enums NiveauRisque et Priorite sont ordonnées par gravité
    croissante, ce qui permet une comparaison numérique directe.
    """
    patients = set(f.patient_ids)
    types = {pb2.TypeAlerte.Name(t).removeprefix("TYPE_ALERTE_") for t in f.types}
    niveau_min = f.niveau_minimum
    priorite_min = f.priorite_minimum

    def accepter(a: dict) -> bool:
        if patients and a["patient_id"] not in patients:
            return False
        if types and a["type"] not in types:
            return False
        if niveau_min and pb2.NiveauRisque.Value("NIVEAU_RISQUE_" + a["niveau_risque"]) < niveau_min:
            return False
        if priorite_min and pb2.Priorite.Value("PRIORITE_" + a["priorite"]) < priorite_min:
            return False
        return True

    return accepter


class ServiceTelemetrie(pb2_grpc.TelemetrieMedicaleServicer):
    def __init__(self, moteur: MoteurTelemetrie) -> None:
        self.moteur = moteur

    # --- Client streaming --------------------------------------------------
    async def EnvoyerMesures(self, request_iterator, context):
        debut = datetime.now(timezone.utc)
        recues = rejetees = alertes = 0
        erreurs: list[str] = []
        capteur_id = ""
        async for mesure in request_iterator:
            recues += 1
            capteur_id = mesure.capteur_id or capteur_id
            try:
                _, declenchees = await self.moteur.traiter(mesure_vers_dict(mesure))
                alertes += len(declenchees)
            except MesureInvalide as e:
                rejetees += 1
                if len(erreurs) < MAX_ERREURS_ACCUSE:
                    erreurs.append(f"{mesure.patient_id or '?'} : {e}")
        fin = datetime.now(timezone.utc)
        journal.info(
            "Flux capteur terminé : %d reçues, %d rejetées, %d alertes", recues, rejetees, alertes,
            extra={"capteurId": capteur_id, "correlationId": _correlation(context)},
        )
        return pb2.Accuse(
            capteur_id=capteur_id,
            mesures_recues=recues,
            mesures_rejetees=rejetees,
            alertes_declenchees=alertes,
            debut_flux=datetime_vers_timestamp(debut),
            fin_flux=datetime_vers_timestamp(fin),
            erreurs=erreurs,
        )

    # --- Server streaming --------------------------------------------------
    async def SuivreConstantes(self, request, context):
        await _verifier_patient(context, request.patient_id)
        pid = request.patient_id
        # On s'abonne AVANT de lire la dernière mesure, pour ne rien perdre entre les deux.
        abo = self.moteur.bus.abonner(BusEvenements.SUJET_MESURES, lambda m: m["patient_id"] == pid)
        journal.info("Abonnement constantes %s", pid, extra={"correlationId": _correlation(context)})
        try:
            if request.inclure_derniere:
                derniere = await self.moteur.derniere_mesure(pid)
                if derniere:
                    yield dict_vers_mesure(derniere)
            while True:
                yield dict_vers_mesure(await abo.suivant())
        finally:
            abo.fermer()
            journal.info("Fin d'abonnement constantes %s", pid)

    async def SurveillerAlertes(self, request, context):
        abo = self.moteur.bus.abonner(BusEvenements.SUJET_ALERTES, filtre_alertes(request))
        journal.info("Abonnement alertes", extra={"correlationId": _correlation(context)})
        try:
            while True:
                yield alerte_vers_proto(await abo.suivant())
        finally:
            abo.fermer()
            journal.info("Fin d'abonnement alertes")

    # --- Unaires -----------------------------------------------------------
    async def ObtenirDernieresMesures(self, request, context):
        ids = list(dict.fromkeys(request.patient_ids))  # dédoublonnage, ordre conservé
        if len(ids) > 500:
            await context.abort(grpc.StatusCode.INVALID_ARGUMENT, "500 patients maximum par lot")
        for pid in ids:
            await _verifier_patient(context, pid)
        trouvees = await self.moteur.dernieres_mesures(ids)
        reponse = pb2.DernieresMesures()
        for pid, m in trouvees.items():
            reponse.par_patient[pid].CopyFrom(dict_vers_mesure(m))
        return reponse

    async def ObtenirHistorique(self, request, context):
        await _verifier_patient(context, request.patient_id)
        fin = timestamp_vers_datetime(request.fin) or datetime.now(timezone.utc)
        debut = timestamp_vers_datetime(request.debut) or datetime.fromtimestamp(0, timezone.utc)
        if debut > fin:
            await context.abort(grpc.StatusCode.INVALID_ARGUMENT, "debut postérieur à fin")
        limite = min(request.limite or LIMITE_HISTORIQUE_DEFAUT, LIMITE_HISTORIQUE_MAX)
        mesures = await self.moteur.depot.historique(request.patient_id, debut, fin, limite)
        return pb2.HistoriqueMesures(
            patient_id=request.patient_id,
            mesures=[dict_vers_mesure(m) for m in mesures],
        )


def construire_serveur(moteur: MoteurTelemetrie, adresse: str, secret: str | None = None) -> tuple[grpc.aio.Server, health.HealthServicer, int]:
    """Construit le serveur. Retourne (serveur, servicer de santé, port réellement ouvert)."""
    # L'intercepteur vérifie le JWT de chaque appel (sauf health-check et réflexion)
    serveur = grpc.aio.server(interceptors=[IntercepteurJwt(secret)], options=[
        # Keepalive : détecte les abonnés disparus sur les streams longs
        ("grpc.keepalive_time_ms", 20_000),
        ("grpc.keepalive_timeout_ms", 5_000),
        ("grpc.keepalive_permit_without_calls", 1),
        ("grpc.http2.min_ping_interval_without_data_ms", 10_000),
    ])
    pb2_grpc.add_TelemetrieMedicaleServicer_to_server(ServiceTelemetrie(moteur), serveur)

    sante = health.aio.HealthServicer() if hasattr(health, "aio") else health.HealthServicer()
    health_pb2_grpc.add_HealthServicer_to_server(sante, serveur)

    reflection.enable_server_reflection(
        (NOM_SERVICE, health_pb2.DESCRIPTOR.services_by_name["Health"].full_name, reflection.SERVICE_NAME),
        serveur,
    )
    port = serveur.add_insecure_port(adresse)
    return serveur, sante, port
