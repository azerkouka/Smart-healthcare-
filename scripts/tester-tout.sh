#!/usr/bin/env bash
# =============================================================================
# Lance TOUS les tests automatisés de la plateforme, avec Docker pour seul prérequis.
# Chaque service est testé dans l'image officielle de son langage (python:3.12, node:22,
# maven/temurin 17), avec le dépôt monté : rien à installer sur la machine.
#
#   ./scripts/tester-tout.sh                 # les 7 services
#   ./scripts/tester-tout.sh auth portail-rest
#   ./scripts/tester-tout.sh --e2e           # + parcours navigateur et workflows A/B avec les vrais services
#                                            #   (plateforme démarrée, BASE_URL facultatif)
#
# Sous Windows : à lancer depuis Git Bash.
# Caches (pip, npm, Maven) dans des volumes Docker : les relances sont rapides.
# =============================================================================
set -uo pipefail

RACINE="$(cd "$(dirname "$0")/.." && pwd)"
# Git Bash : chemin Windows pour le montage, et pas de conversion automatique des chemins
if command -v cygpath >/dev/null 2>&1; then
  RACINE_MONTAGE="$(cygpath -w "$RACINE")"
  export MSYS_NO_PATHCONV=1
else
  RACINE_MONTAGE="$RACINE"
fi

E2E=0
SERVICES=()
for a in "$@"; do
  if [ "$a" = "--e2e" ]; then E2E=1; else SERVICES+=("$a"); fi
done
[ ${#SERVICES[@]} -eq 0 ] && SERVICES=(auth telemetrie-grpc dpi-soap portail-rest dashboard-graphql teleconsultation orchestrateur)

# Commande de test de chaque service (exécutée dans /depot/services/<service>)
commande() {
  case "$1" in
    auth|portail-rest)
      echo "python:3.12-slim|pip install -q --root-user-action=ignore -r requirements-dev.txt && python -m pytest -q -p no:cacheprovider" ;;
    telemetrie-grpc|orchestrateur)
      echo "python:3.12-slim|pip install -q --root-user-action=ignore -r requirements-dev.txt && python generer_stubs.py && python -m pytest -q -p no:cacheprovider" ;;
    dashboard-graphql|teleconsultation)
      echo "node:22-slim|npm ci --no-audit --no-fund --loglevel=error && npm test" ;;
    dpi-soap)
      # Journal Maven complet dans un fichier : on n'affiche que les résultats (dont le total final)
      echo "maven:3.9-eclipse-temurin-17|mvn -B test -Dstyle.color=never > /tmp/mvn.log 2>&1; c=\$?; grep -E 'Tests run:|FAIL|ERROR\\]' /tmp/mvn.log | tail -12; exit \$c" ;;
    *) return 1 ;;
  esac
}

declare -A RESULTAT RESUME
for s in "${SERVICES[@]}"; do
  ligne="$(commande "$s")" || { echo "Service inconnu : $s"; exit 2; }
  image="${ligne%%|*}"; cmd="${ligne#*|}"
  echo
  echo "=== $s ($image) ==="
  journal="$(mktemp)"
  debut=$(date +%s)
  # node_modules et target sont masqués par des volumes anonymes (vierges à chaque lancement, d'où
  # l'absence de « mvn clean ») : les binaires de la machine
  # hôte (Windows) ne sont pas utilisés dans le conteneur Linux, et inversement.
  docker run --rm \
    -v "$RACINE_MONTAGE:/depot" \
    -v "/depot/services/$s/node_modules" \
    -v "/depot/services/$s/target" \
    -v smart-healthcare-cache-pip:/root/.cache/pip \
    -v smart-healthcare-cache-npm:/root/.npm \
    -v smart-healthcare-cache-maven:/root/.m2 \
    -e PYTHONDONTWRITEBYTECODE=1 -e PIP_DISABLE_PIP_VERSION_CHECK=1 -e CI=true \
    -w "/depot/services/$s" "$image" sh -c "$cmd" 2>&1 | tee "$journal"
  code=${PIPESTATUS[0]}
  duree=$(( $(date +%s) - debut ))
  # Ligne de synthèse propre à chaque outil (pytest, vitest, surefire)
  resume="$(grep -E '[0-9]+ passed|Tests +[0-9]+ passed|Tests run: [0-9]+, Failures' "$journal" | tail -1 | sed -E 's/\x1b\[[0-9;]*m//g; s/^ +//')"
  RESULTAT[$s]=$([ "$code" -eq 0 ] && echo "OK" || echo "ÉCHEC")
  RESUME[$s]="${resume:-?} (${duree} s)"
  rm -f "$journal"
done

if [ $E2E -eq 1 ]; then
  echo
  echo "=== client-web : parcours de bout en bout (Chromium, Playwright) ==="
  port="${GATEWAY_PORT:-8080}"
  # Le navigateur du conteneur doit visiter http://localhost (contexte sécurisé, sinon pas de caméra pour
  # WebRTC) : un relais TCP renvoie localhost:<port> du conteneur vers la machine hôte.
  docker run --rm --add-host host.docker.internal:host-gateway \
    -v "$RACINE_MONTAGE:/depot" -v /depot/client-web/node_modules \
    -e BASE_URL="http://localhost:$port" -e CAPTEUR_URL="http://localhost:8090" \
    -w /depot/client-web mcr.microsoft.com/playwright:v1.65.1-noble \
    sh -c "npm ci --no-audit --no-fund --loglevel=error && (node e2e/relais.mjs $port 8090 &) && sleep 1 && node e2e/parcours.mjs; a=\$?; node e2e/workflows.mjs; b=\$?; exit \$((a + b))" 2>&1 | tee /tmp/e2e.log
  code=${PIPESTATUS[0]}
  RESULTAT[client-web-e2e]=$([ "$code" -eq 0 ] && echo "OK" || echo "ÉCHEC")
  RESUME[client-web-e2e]="$(grep -E 'vérifications réussies' /tmp/e2e.log | sed 's/ Captures : e2e\/captures\///' | paste -sd ' ; ' -)"
  SERVICES+=(client-web-e2e)
fi

echo
echo "================================ SYNTHÈSE ================================"
echec=0
for s in "${SERVICES[@]}"; do
  printf "  %-20s %-6s %s\n" "$s" "${RESULTAT[$s]}" "${RESUME[$s]}"
  [ "${RESULTAT[$s]}" = "OK" ] || echec=1
done
exit $echec
