"""Conformité au contrat contracts/rest/portail-rdv.openapi.yaml.

1. Toutes les opérations du contrat sont implémentées, et aucune de plus.
2. Les réponses réelles sont validées contre les schémas JSON du contrat (et non contre
   ceux générés par FastAPI) : c'est le contrat qui fait foi.
"""
from pathlib import Path

import pytest
import yaml
from jsonschema import Draft202012Validator
from referencing import Registry, Resource
from referencing.jsonschema import DRAFT202012

from tests.conftest import creneaux_libres, reserver

CONTRAT = Path(__file__).resolve().parents[3] / "contracts" / "rest" / "portail-rdv.openapi.yaml"
SPEC = yaml.safe_load(CONTRAT.read_text(encoding="utf-8"))
REGISTRE = Registry().with_resource("urn:contrat", Resource.from_contents(SPEC, default_specification=DRAFT202012))
METHODES = {"get", "post", "put", "patch", "delete"}


def valider(nom_schema, instance):
    Draft202012Validator({"$ref": f"urn:contrat#/components/schemas/{nom_schema}"}, registry=REGISTRE).validate(instance)


def _operations(paths):
    return {(chemin, m) for chemin, ops in paths.items() for m in ops if m in METHODES}


def test_operations_identiques_au_contrat(client):
    implementees = _operations(client.app.openapi()["paths"])
    assert implementees == _operations(SPEC["paths"])


def test_reponses_conformes_aux_schemas_du_contrat(client):
    valider("PageCreneaux", client.get("/api/creneaux").json())
    c = creneaux_libres(client, medecinId="M002", date="2026-11-24")[0]
    valider("RendezVous", reserver(client, "P002", c["id"], "TELECONSULTATION").json())
    valider("PageRendezVous", client.get("/api/rendez-vous", params={"patientId": "P001"}).json())
    valider("Profil", client.get("/api/patients/P001/profil").json())
    valider("PageOrdonnances", client.get("/api/patients/P001/ordonnances").json())
    valider("MissionAmbulance", client.post("/api/ambulances/dispatch",
                                            json={"patientId": "P001", "motif": "Test", "priorite": "P1"}).json())
    valider("Medecin", client.get("/api/medecins").json()[0])
    valider("Sante", client.get("/health").json())


@pytest.mark.parametrize("requete", [
    lambda c: c.get("/api/rendez-vous/RDV-999999"),
    lambda c: c.get("/api/creneaux", params={"taille": 0}),
    lambda c: reserver(c, "P003", "CR-999999"),
])
def test_erreurs_conformes_au_schema_probleme(client, requete):
    valider("Probleme", requete(client).json())
