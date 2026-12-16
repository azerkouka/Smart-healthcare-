"""Configuration par variables d'environnement."""
from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path

def _dossier_contrats() -> Path:
    """contracts/ du dépôt en local ; /contracts dans l'image Docker (ou CONTRATS_DIR)."""
    if os.environ.get("CONTRATS_DIR"):
        return Path(os.environ["CONTRATS_DIR"])
    parents = Path(__file__).resolve().parents
    return parents[3] / "contracts" if len(parents) > 3 else Path("/contracts")


_CONTRATS = _dossier_contrats()


@dataclass(frozen=True)
class Config:
    database_url: str | None = None                  # absente : dépôt en mémoire
    # Service 1 (SOAP) : WSDL lu depuis le CONTRAT (contract-first), adresse du service séparée
    wsdl_dpi: str = str(_CONTRATS / "soap" / "dpi-cnam.wsdl")
    url_dpi: str = "http://localhost:8081/soap/dpi"
    url_portail: str = "http://localhost:8082"
    url_dashboard: str = "http://localhost:4000/graphql"
    url_teleconsultation: str = "http://localhost:3000"
    adresse_telemetrie: str = "localhost:50051"
    # Écoute des alertes gRPC (désactivable pour les tests ou un lancement isolé)
    ecoute_alertes: bool = True
    # Workflow B : délai maximal d'attente de la fin de la téléconsultation
    delai_attente_appel_s: int = 7200
    # Crise qui dure : la télémétrie rappelle l'alerte ROUGE toutes les 60 s (anti-rafale). Des alertes espacées de
    # moins de `fenetre_episode_s` forment UN épisode : une seule intervention (ambulance) par épisode réussi.
    # Après un retour à la normale (plus d'alerte pendant ce délai), une nouvelle crise relance bien le workflow A.
    fenetre_episode_s: int = 150
    # Plafond de sécurité : au-delà, même au sein d'un épisode, une nouvelle intervention est possible
    delai_rearmement_a_s: int = 1800
    # Nouvelles tentatives des erreurs transitoires : 1 essai + 3 nouvelles tentatives
    delais_tentatives_s: tuple[float, ...] = (0.5, 1.0, 2.0)
    delai_appel_s: float = 10.0
    medecin_urgentiste: str = "M004"
    # URL de santé des composants (agrégées pour la page d'administration)
    urls_sante: dict[str, str] = field(default_factory=dict)
    niveau_log: str = "INFO"
    jwt_secret: str | None = None

    @staticmethod
    def depuis_environnement() -> "Config":
        e = os.environ.get
        portail, dashboard, tlc = e("PORTAIL_URL", "http://localhost:8082"), e("DASHBOARD_URL", "http://localhost:4000/graphql"), e("TELECONSULTATION_URL", "http://localhost:3000")
        return Config(
            database_url=e("DATABASE_URL") or None,
            wsdl_dpi=e("WSDL_DPI", str(_CONTRATS / "soap" / "dpi-cnam.wsdl")),
            url_dpi=e("DPI_URL", "http://localhost:8081/soap/dpi"),
            url_portail=portail, url_dashboard=dashboard, url_teleconsultation=tlc,
            adresse_telemetrie=e("TELEMETRIE_ADDR", "localhost:50051"),
            ecoute_alertes=e("ECOUTE_ALERTES", "true").lower() == "true",
            delai_attente_appel_s=int(e("DELAI_ATTENTE_APPEL_S", "7200")),
            fenetre_episode_s=int(e("FENETRE_EPISODE_S", "150")),
            delai_rearmement_a_s=int(e("DELAI_REARMEMENT_A_S", "1800")),
            medecin_urgentiste=e("MEDECIN_URGENTISTE", "M004"),
            urls_sante={
                "dpi-soap": e("SANTE_DPI", "http://localhost:8081/health"),
                "portail-rest": f"{portail}/health",
                "dashboard-graphql": dashboard.replace("/graphql", "/health"),
                "telemetrie-grpc": e("SANTE_TELEMETRIE", "http://localhost:8084/health"),
                "capteur-simule": e("SANTE_CAPTEUR", "http://localhost:8090/health"),
                "teleconsultation": f"{tlc}/teleconsultation/health",
            },
            niveau_log=e("LOG_LEVEL", "INFO"),
            jwt_secret=e("JWT_SECRET") or None,
        )
