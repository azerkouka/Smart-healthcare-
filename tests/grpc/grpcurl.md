# Tester le service gRPC avec grpcurl

grpcurl tourne dans un conteneur (`fullstorydev/grpcurl`, profil compose `outils`), donc il n'y a rien
à installer. La **réflexion** est activée sur le serveur : le `.proto` n'est pas nécessaire.

> **Quoting.** Les exemples sont en bash. Sous **Windows PowerShell 5.1**, il faut échapper les
> guillemets du JSON : `-d '{\"patient_id\":\"P001\"}'`.

## Authentification (phase 8)

Les appels du service sont protégés par JWT : un intercepteur serveur vérifie la métadonnée
`authorization: Bearer …`. Le **health-check** et la **réflexion** (`list`, `describe`) restent publics.
Pour l'outillage, on obtient un jeton de service (rôle SYSTEME, 5 min) :

```bash
TOKEN=$(curl -s localhost:8080/auth/jeton-service -H 'Content-Type: application/json' \
  -d '{"clientId":"outil-demo","clientSecret":"demo-secret-outillage"}' | jq -r .accessToken)
```

```bash
G="docker compose run --rm -T grpcurl -plaintext -H \"authorization: Bearer $TOKEN\""
S=smarthealthcare.telemetrie.v1.TelemetrieMedicale
```

Sans jeton, on obtient : `Code: Unauthenticated, Message: jeton JWT absent (métadonnée authorization)`.
Un jeton PATIENT donne `PermissionDenied`.

## Découverte

```bash
$G telemetrie-grpc:50051 list
$G telemetrie-grpc:50051 describe $S
$G telemetrie-grpc:50051 describe smarthealthcare.telemetrie.v1.Mesure
```

## Santé (protocole standard grpc.health.v1)

```bash
$G -d '{"service":"smarthealthcare.telemetrie.v1.TelemetrieMedicale"}' \
   telemetrie-grpc:50051 grpc.health.v1.Health/Check
# { "status": "SERVING" }
```

## Server streaming

```bash
# Constantes en direct de P002 pendant 10 s (la dernière mesure connue d'abord)
$G -max-time 10 -d '{"patient_id":"P002","inclure_derniere":true}' \
   telemetrie-grpc:50051 $S/SuivreConstantes

# Toutes les alertes ORANGE ou plus graves (laisser tourner, puis injecter un scénario)
$G -max-time 60 -d '{"niveau_minimum":"NIVEAU_RISQUE_ORANGE"}' \
   telemetrie-grpc:50051 $S/SurveillerAlertes

# Seulement les urgences vitales de P001
$G -max-time 60 -d '{"patient_ids":["P001"],"priorite_minimum":"PRIORITE_CRITIQUE"}' \
   telemetrie-grpc:50051 $S/SurveillerAlertes
```

## Unaires

```bash
$G -d '{"patient_ids":["P001","P002","P005"]}' telemetrie-grpc:50051 $S/ObtenirDernieresMesures
$G -d '{"patient_id":"P001","limite":5}'       telemetrie-grpc:50051 $S/ObtenirHistorique
```

## Client streaming (envoi manuel de mesures)

grpcurl lit sur l'entrée standard un message JSON par objet : c'est ainsi qu'on simule un capteur.

```bash
cat <<'EOF' | docker compose run --rm -T grpcurl -plaintext -d @ telemetrie-grpc:50051 $S/EnvoyerMesures
{"patient_id":"P006","capteur_id":"MANUEL","frequence_cardiaque":80,"spo2":97,"frequence_respiratoire":16,"temperature":36.8,"tension_systolique":120,"tension_diastolique":75,"conscience":"CONSCIENCE_ALERTE"}
{"patient_id":"P006","capteur_id":"MANUEL","frequence_cardiaque":400,"spo2":97,"frequence_respiratoire":16,"temperature":36.8,"tension_systolique":120,"tension_diastolique":75}
{"patient_id":"P006","capteur_id":"MANUEL","frequence_cardiaque":170,"spo2":97,"frequence_respiratoire":16,"temperature":36.8,"tension_systolique":120,"tension_diastolique":75,"conscience":"CONSCIENCE_ALERTE"}
EOF
# Accusé attendu : mesures_recues 3, mesures_rejetees 1 (FC 400), alertes_declenchees 1 (FC 170 : crise cardiaque)
# et erreurs: ["P006 : frequence_cardiaque=400 hors [20, 250]"]
```

## Erreurs

```bash
$G -d '{"patient_id":"ABC"}' telemetrie-grpc:50051 $S/SuivreConstantes
# ERROR: Code: InvalidArgument  Message: patient_id invalide : 'ABC'
```
