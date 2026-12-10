"""Clients des services, un par protocole."""
from __future__ import annotations

from dataclasses import dataclass
from typing import Any


@dataclass
class Clients:
    dpi: Any               # S1 SOAP (zeep)
    portail: Any           # S2 REST (httpx)
    dashboard: Any         # S3 GraphQL (httpx)
    teleconsultation: Any  # S5 REST (httpx)
    telemetrie: Any        # S4 gRPC (grpc.aio)
