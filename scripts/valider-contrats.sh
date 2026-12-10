#!/usr/bin/env bash
# =============================================================================
# Validation statique des 7 contrats de contracts/, avec Docker pour seul prérequis.
#
#   .proto  → compilé par protoc (5 RPC)
#   XSD     → compilé ; exemples invalides rejetés ; enveloppes tests/soap/*.xml vérifiées
#   WSDL    → références message / élément XSD / binding cohérentes
#   OpenAPI → validés (OpenAPI 3.1)
#   SDL     → schéma GraphQL valide ; requêtes réelles du client web et de l'orchestrateur valides
#   AsyncAPI→ document 3.0 valide (canaux, opérations)
#
# La conformité du CODE aux contrats est vérifiée par les tests des services
# (./scripts/tester-tout.sh) : voir docs/TESTER-LES-CONTRATS.md.
#
# Sous Windows : à lancer depuis Git Bash.
# =============================================================================
set -uo pipefail

RACINE="$(cd "$(dirname "$0")/.." && pwd)"
if command -v cygpath >/dev/null 2>&1; then
  RACINE_MONTAGE="$(cygpath -w "$RACINE")"
  export MSYS_NO_PATHCONV=1
else
  RACINE_MONTAGE="$RACINE"
fi

if ! docker info >/dev/null 2>&1; then
  echo "Docker ne répond pas : démarrez Docker Desktop, puis relancez ce script." >&2
  exit 2
fi

echo "########## gRPC, SOAP, OpenAPI (Python) ##########"
docker run --rm -v "$RACINE_MONTAGE:/depot:ro" -v smart-healthcare-cache-pip:/root/.cache/pip \
  -e PIP_DISABLE_PIP_VERSION_CHECK=1 -e PYTHONDONTWRITEBYTECODE=1 -w /depot python:3.12-slim \
  sh -c "pip install -q --root-user-action=ignore -r scripts/contrats/requirements.txt && python scripts/contrats/valider_contrats.py /depot"
code_python=$?

echo
echo "########## GraphQL, AsyncAPI (Node) ##########"
docker run --rm -v "$RACINE_MONTAGE:/depot:ro" -v smart-healthcare-cache-npm:/root/.npm \
  node:22-slim sh -c "cp -r /depot/scripts/contrats /tmp/v && cd /tmp/v && npm ci --no-audit --no-fund --loglevel=error && node valider.mjs /depot"
code_node=$?

echo
if [ $code_python -eq 0 ] && [ $code_node -eq 0 ]; then
  echo "=> Les 7 contrats sont valides."
  exit 0
fi
echo "=> Au moins un contrat est invalide (voir les lignes [KO] ci-dessus)."
exit 1
