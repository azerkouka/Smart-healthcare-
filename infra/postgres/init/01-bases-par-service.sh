#!/bin/sh
# =============================================================================
# Pattern « database per service » : une base logique et un utilisateur dédié par
# service. Chaque utilisateur ne peut se connecter qu'à SA base (REVOKE CONNECT
# FROM PUBLIC). Exécuté une seule fois, à la création du volume PostgreSQL.
# =============================================================================
set -eu

creer_base() {
  base="$1"; utilisateur="$2"; mot_de_passe="$3"
  echo ">> Création de la base $base (propriétaire $utilisateur)"
  psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres <<SQL
CREATE USER $utilisateur WITH PASSWORD '$mot_de_passe';
CREATE DATABASE $base OWNER $utilisateur;
REVOKE CONNECT ON DATABASE $base FROM PUBLIC;
GRANT CONNECT ON DATABASE $base TO $utilisateur;
SQL
}

creer_base dpi_db              dpi_user              "${DPI_DB_PASSWORD:-dpi_pwd}"
creer_base portail_db          portail_user          "${PORTAIL_DB_PASSWORD:-portail_pwd}"
creer_base dashboard_db        dashboard_user        "${DASHBOARD_DB_PASSWORD:-dashboard_pwd}"
creer_base telemetrie_db       telemetrie_user       "${TELEMETRIE_DB_PASSWORD:-telemetrie_pwd}"
creer_base teleconsultation_db teleconsultation_user "${TELECONSULTATION_DB_PASSWORD:-teleconsultation_pwd}"
creer_base orchestrateur_db    orchestrateur_user    "${ORCHESTRATEUR_DB_PASSWORD:-orchestrateur_pwd}"
creer_base auth_db             auth_user             "${AUTH_DB_PASSWORD:-auth_pwd}"
