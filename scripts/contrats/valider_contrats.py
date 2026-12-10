"""Validation statique des contrats : gRPC (.proto), SOAP (XSD + WSDL), REST (OpenAPI 3.1).

Lancé par scripts/valider-contrats.sh (dans un conteneur python:3.12-slim), ou directement :
    pip install -r scripts/contrats/requirements.txt
    python scripts/contrats/valider_contrats.py .
"""
from __future__ import annotations

import os
import sys
import tempfile
from pathlib import Path

import yaml
from lxml import etree
from openapi_spec_validator import validate as valider_openapi

RACINE = Path(sys.argv[1] if len(sys.argv) > 1 else ".").resolve()
C = RACINE / "contracts"
succes = True


def titre(t: str) -> None:
    print(f"\n=== {t} ===")


def resultat(ok: bool, texte: str) -> None:
    global succes
    succes &= ok
    print(f"  [{'OK' if ok else 'KO'}] {texte}")


# --- 1. gRPC : compilation réelle par protoc ---------------------------------------------
titre("gRPC : contracts/grpc/telemetrie.proto")
import grpc_tools
from grpc_tools import protoc

sortie = tempfile.mkdtemp()
inclusions = str(Path(grpc_tools.__file__).parent / "_proto")
code = protoc.main(["protoc", f"-I{C / 'grpc'}", f"-I{inclusions}", f"--python_out={sortie}",
                    f"--grpc_python_out={sortie}", str(C / "grpc" / "telemetrie.proto")])
resultat(code == 0, f"compilation protoc (stubs générés : {', '.join(sorted(os.listdir(sortie)))})")
if code == 0:
    sys.path.insert(0, sortie)
    import telemetrie_pb2 as pb

    service = pb.DESCRIPTOR.services_by_name["TelemetrieMedicale"]
    for m in service.methods:
        genre = ("flux bidirectionnel" if m.client_streaming and m.server_streaming else
                 "flux client" if m.client_streaming else "flux serveur" if m.server_streaming else "unaire")
        print(f"       rpc {m.name:26s} {genre}")
    resultat(len(service.methods) == 5, "5 RPC déclarées")

# --- 2. SOAP : XSD compilable, exemples valides et invalides, enveloppes de test ----------
titre("SOAP : contracts/soap/dpi-cnam.xsd")
schema = etree.XMLSchema(etree.parse(str(C / "soap" / "dpi-cnam.xsd")))
resultat(True, "XSD compilé par lxml")
NS = 'xmlns="http://smart-healthcare.local/dpi/v1"'
exemples = {
    "identifiant patient mal formé « 12 » (doit être rejeté)":
        (f'<VerifierDroitsCNAMRequest {NS}><identifiantPatient>12</identifiantPatient><codeActe>C</codeActe></VerifierDroitsCNAMRequest>', False),
    "feuille de soins sans acte (doit être rejetée)":
        (f'<EmettreFeuilleDeSoinsRequest {NS}><identifiantPatient>P001</identifiantPatient><medecinId>M001</medecinId><actes/></EmettreFeuilleDeSoinsRequest>', False),
}
for nom, (xml, attendu) in exemples.items():
    valide = schema.validate(etree.fromstring(xml))
    resultat(valide == attendu, nom)

# Les enveloppes réellement envoyées par les tests (tests/soap/*.xml) respectent-elles l'XSD ?
SOAP_ENV = "{http://schemas.xmlsoap.org/soap/envelope/}"
for f in sorted((RACINE / "tests" / "soap").glob("*.xml")):
    corps = etree.parse(str(f)).getroot().find(f"{SOAP_ENV}Body")
    requete = next(e for e in corps if isinstance(e.tag, str))
    valide = schema.validate(requete)
    attendu = "requete-invalide" not in f.name          # 08 est volontairement non conforme
    detail = "" if valide else f" ({schema.error_log.last_error.message[:70]}…)"
    resultat(valide == attendu, f"tests/soap/{f.name} : {'conforme' if valide else 'non conforme'}"
                                f"{' (attendu)' if not attendu else ''}{detail}")

titre("SOAP : contracts/soap/dpi-cnam.wsdl")
W = "{http://schemas.xmlsoap.org/wsdl/}"
wsdl = etree.parse(str(C / "soap" / "dpi-cnam.wsdl")).getroot()
messages = {m.get("name") for m in wsdl.iter(f"{W}message")}
elements_xsd = {e.get("name") for e in etree.parse(str(C / "soap" / "dpi-cnam.xsd")).getroot()
                if isinstance(e.tag, str) and e.tag.endswith("element")}
manquants = [p.get("element") for p in wsdl.iter(f"{W}part") if p.get("element").split(":")[1] not in elements_xsd]
resultat(not manquants, f"chaque part de message pointe vers un élément de l'XSD{f' (manquants : {manquants})' if manquants else ''}")
ops_type = [o.get("name") for o in wsdl.find(f"{W}portType").iter(f"{W}operation")]
ops_binding = [o.get("name") for o in wsdl.find(f"{W}binding").findall(f"{W}operation")]
refs = [io.get("message").split(":")[1] for o in wsdl.find(f"{W}portType").iter(f"{W}operation") for io in o if io.get("message")]
resultat(all(r in messages for r in refs), f"{len(messages)} messages, tous référencés correctement")
resultat(ops_type == ops_binding, f"le binding couvre les {len(ops_type)} opérations : {', '.join(ops_type)}")

# --- 3. REST : OpenAPI 3.1 ------------------------------------------------------------------
titre("REST : OpenAPI")
for f in ["portail-rdv.openapi.yaml", "teleconsultation.openapi.yaml"]:
    spec = yaml.safe_load((C / "rest" / f).read_text(encoding="utf-8"))
    try:
        valider_openapi(spec)
        n = sum(len([k for k in v if k in ("get", "post", "put", "patch", "delete")]) for v in spec["paths"].values())
        resultat(True, f"{f} : OpenAPI {spec['openapi']} valide, {len(spec['paths'])} chemins, {n} opérations")
    except Exception as e:  # noqa: BLE001 : toute erreur de validation est rapportée
        resultat(False, f"{f} : {str(e).splitlines()[0]}")

print(f"\nRÉSULTAT : {'TOUS LES CONTRATS SONT VALIDES' if succes else 'ÉCHEC'}")
sys.exit(0 if succes else 1)
