"""Conversions entre messages Protocol Buffers et représentation interne (dict).

Les énumérations proto sont préfixées (ex. NIVEAU_RISQUE_ORANGE) ; en interne on
manipule les valeurs métier sans préfixe (ORANGE), identiques à celles du SDL GraphQL.
"""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from google.protobuf.timestamp_pb2 import Timestamp

from .pb import pb2


def _sans_prefixe(enum_type, valeur: int, prefixe: str) -> str:
    return enum_type.Name(valeur).removeprefix(prefixe)


def _avec_prefixe(enum_type, valeur: str, prefixe: str) -> int:
    return enum_type.Value(prefixe + valeur)


def conscience_vers_str(v: int) -> str:
    return _sans_prefixe(pb2.Conscience, v, "CONSCIENCE_")


def niveau_vers_proto(niveau: str) -> int:
    return _avec_prefixe(pb2.NiveauRisque, niveau, "NIVEAU_RISQUE_")


def niveau_vers_str(v: int) -> str:
    return _sans_prefixe(pb2.NiveauRisque, v, "NIVEAU_RISQUE_")


def type_alerte_vers_str(v: int) -> str:
    return _sans_prefixe(pb2.TypeAlerte, v, "TYPE_ALERTE_")


def priorite_vers_proto(p: str) -> int:
    return _avec_prefixe(pb2.Priorite, p, "PRIORITE_")


def timestamp_vers_datetime(ts: Timestamp) -> datetime | None:
    """Un Timestamp non renseigné (0, 0) devient None."""
    if ts.seconds == 0 and ts.nanos == 0:
        return None
    return ts.ToDatetime(tzinfo=timezone.utc)


def datetime_vers_timestamp(dt: datetime) -> Timestamp:
    ts = Timestamp()
    ts.FromDatetime(dt)
    return ts


def mesure_vers_dict(m: pb2.Mesure) -> dict[str, Any]:
    return {
        "patient_id": m.patient_id,
        "capteur_id": m.capteur_id,
        "horodatage": timestamp_vers_datetime(m.horodatage),
        "frequence_cardiaque": m.frequence_cardiaque,
        "spo2": m.spo2,
        "frequence_respiratoire": m.frequence_respiratoire,
        "temperature": round(m.temperature, 1),
        "tension_systolique": m.tension_systolique,
        "tension_diastolique": m.tension_diastolique,
        "oxygene_supplementaire": m.oxygene_supplementaire,
        "conscience": conscience_vers_str(m.conscience),
        "chute_detectee": m.chute_detectee,
        "acceleration_max_g": round(m.acceleration_max_g, 2),
    }


def dict_vers_mesure(d: dict[str, Any]) -> pb2.Mesure:
    m = pb2.Mesure(
        patient_id=d["patient_id"],
        capteur_id=d.get("capteur_id") or "",
        frequence_cardiaque=d["frequence_cardiaque"],
        spo2=d["spo2"],
        frequence_respiratoire=d["frequence_respiratoire"],
        temperature=d["temperature"],
        tension_systolique=d["tension_systolique"],
        tension_diastolique=d["tension_diastolique"],
        oxygene_supplementaire=d["oxygene_supplementaire"],
        conscience=_avec_prefixe(pb2.Conscience, d["conscience"], "CONSCIENCE_"),
        chute_detectee=d["chute_detectee"],
        acceleration_max_g=d["acceleration_max_g"],
        score_news2=d.get("score_news2", 0),
        niveau_risque=niveau_vers_proto(d["niveau_risque"]) if d.get("niveau_risque") else 0,
    )
    if d.get("horodatage"):
        m.horodatage.CopyFrom(datetime_vers_timestamp(d["horodatage"]))
    return m


def alerte_vers_proto(a: dict[str, Any]) -> pb2.Alerte:
    alerte = pb2.Alerte(
        alerte_id=str(a["alerte_id"]),
        patient_id=a["patient_id"],
        type=pb2.TypeAlerte.Value("TYPE_ALERTE_" + a["type"]),
        priorite=priorite_vers_proto(a["priorite"]),
        niveau_risque=niveau_vers_proto(a["niveau_risque"]),
        score_news2=a["score_news2"],
        message=a["message"],
    )
    alerte.horodatage.CopyFrom(datetime_vers_timestamp(a["horodatage"]))
    if a.get("mesure"):
        alerte.mesure_declenchante.CopyFrom(dict_vers_mesure(a["mesure"]))
    return alerte
