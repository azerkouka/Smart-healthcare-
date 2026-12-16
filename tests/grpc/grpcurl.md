# Tester le service gRPC (S4 Télémétrie) avec grpcurl

**grpcurl** est un « curl pour gRPC ». Il tourne dans un conteneur (`fullstorydev/grpcurl`), lancé par
`docker compose run --rm grpcurl …` : **rien à installer**. La **réflexion** est activée sur le serveur,
donc grpcurl découvre lui-même les méthodes : le fichier `.proto` n'est pas nécessaire.

- Service : `smarthealthcare.telemetrie.v1.TelemetrieMedicale`, à l'adresse `telemetrie-grpc:50051`
  (réseau Docker ; `localhost:50051` depuis la machine).
- Sécurité : chaque appel doit porter la métadonnée `authorization: Bearer <jeton>`. Seuls le contrôle
  de santé et la réflexion (`list`, `describe`) sont publics.
- Jetons acceptés : un **jeton de service** (rôle SYSTEME, 5 min) ou un **jeton de médecin** (8 h).
  Un jeton de patient est refusé (`PermissionDenied`).

Toutes les commandes ci-dessous ont été exécutées et vérifiées. Port de la Gateway : 8080 par défaut,
**8088** si `GATEWAY_PORT=8088` dans `.env` (adapter la première commande).

---

## Windows PowerShell

À lancer depuis le dossier du projet. Dans PowerShell 5.1, les guillemets du JSON s'écrivent `\"`.

### 0. Préparation (une fois par fenêtre)

```powershell
cd "C:\chemin\vers\smart healthcare"
$TOKEN = (Invoke-RestMethod -Method Post -Uri http://localhost:8088/auth/jeton-service -ContentType "application/json" -Body '{"clientId":"outil-demo","clientSecret":"demo-secret-outillage"}').accessToken
$S = "smarthealthcare.telemetrie.v1.TelemetrieMedicale"
```

Le jeton de service expire après 5 minutes : relancer la ligne `$TOKEN = …` si les appels renvoient
`Unauthenticated`.

### 1. Découvrir le service

```powershell
docker compose run --rm -T grpcurl -plaintext telemetrie-grpc:50051 list
docker compose run --rm -T grpcurl -plaintext telemetrie-grpc:50051 describe $S
```

### 2. Santé (protocole standard grpc.health.v1)

```powershell
docker compose run --rm -T grpcurl -plaintext -d '{\"service\":\"smarthealthcare.telemetrie.v1.TelemetrieMedicale\"}' telemetrie-grpc:50051 grpc.health.v1.Health/Check
# { "status": "SERVING" }
```

### 3. Appels unaires

```powershell
docker compose run --rm -T grpcurl -plaintext -H "authorization: Bearer $TOKEN" -d '{\"patient_ids\":[\"P001\",\"P002\"]}' telemetrie-grpc:50051 "$S/ObtenirDernieresMesures"
docker compose run --rm -T grpcurl -plaintext -H "authorization: Bearer $TOKEN" -d '{\"patient_id\":\"P001\",\"limite\":3}' telemetrie-grpc:50051 "$S/ObtenirHistorique"
```

### 4. Flux serveur

```powershell
# Constantes en direct de P001 pendant 10 s (une mesure par seconde)
docker compose run --rm -T grpcurl -plaintext -max-time 10 -H "authorization: Bearer $TOKEN" -d '{\"patient_id\":\"P001\"}' telemetrie-grpc:50051 "$S/SuivreConstantes"

# Alertes de P001 pendant 60 s : lancer « .\scripts\demo.ps1 crise » dans un 2e terminal
docker compose run --rm -T grpcurl -plaintext -max-time 60 -H "authorization: Bearer $TOKEN" -d '{\"patient_ids\":[\"P001\"]}' telemetrie-grpc:50051 "$S/SurveillerAlertes"
```

À la fin d'un flux, le message `DeadlineExceeded` est normal : c'est la limite `-max-time` qui le ferme.

### 5. Flux client (envoyer des mesures comme un capteur)

Deux mesures, la seconde étant impossible (FC 400) :

```powershell
docker compose run --rm -T grpcurl -plaintext -H "authorization: Bearer $TOKEN" -d '{\"patient_id\":\"P001\",\"capteur_id\":\"MANUEL\",\"frequence_cardiaque\":80,\"spo2\":97,\"frequence_respiratoire\":16,\"temperature\":36.8,\"tension_systolique\":125,\"tension_diastolique\":78,\"conscience\":\"CONSCIENCE_ALERTE\"} {\"patient_id\":\"P001\",\"capteur_id\":\"MANUEL\",\"frequence_cardiaque\":400,\"spo2\":97,\"frequence_respiratoire\":16,\"temperature\":36.8,\"tension_systolique\":125,\"tension_diastolique\":78}' telemetrie-grpc:50051 "$S/EnvoyerMesures"
# Accusé : mesures_recues 2, mesures_rejetees 1, erreurs ["P001 : frequence_cardiaque=400 hors [20, 250]"]
```

> **Attention** : une mesure avec une FC entre 160 et 250 déclenche une **vraie** alerte de crise
> cardiaque, donc un workflow A (ambulance). À réserver à une démonstration volontaire.

### 6. Erreurs

| Essai | Résultat |
|---|---|
| sans `-H "authorization: …"` | `Code: Unauthenticated` « jeton JWT absent » |
| avec un jeton de `patient.p001` | `Code: PermissionDenied` « télémétrie réservée à la plateforme et aux soignants » |
| `-d '{\"patient_id\":\"ABC\",\"limite\":1}'` | `Code: InvalidArgument` « patient_id invalide : 'ABC' » |

---

## bash (Git Bash, Linux, macOS)

`jq` n'est pas nécessaire. On utilise une **fonction** `g` plutôt qu'une variable : bash ne réinterprète
pas des guillemets placés à l'intérieur d'une variable (erreur « Too many arguments »).

```bash
PORT=8088   # ou 8080
TOKEN=$(curl -s localhost:$PORT/auth/jeton-service -H 'Content-Type: application/json' \
  -d '{"clientId":"outil-demo","clientSecret":"demo-secret-outillage"}' | sed -E 's/.*"accessToken":"([^"]+)".*/\1/')
S=smarthealthcare.telemetrie.v1.TelemetrieMedicale
g() { docker compose run --rm -T grpcurl -plaintext -H "authorization: Bearer $TOKEN" "$@"; }
```

```bash
g telemetrie-grpc:50051 list
g -d '{"service":"smarthealthcare.telemetrie.v1.TelemetrieMedicale"}' telemetrie-grpc:50051 grpc.health.v1.Health/Check
g -d '{"patient_ids":["P001","P002"]}' telemetrie-grpc:50051 $S/ObtenirDernieresMesures
g -d '{"patient_id":"P001","limite":3}' telemetrie-grpc:50051 $S/ObtenirHistorique
g -max-time 10 -d '{"patient_id":"P001"}' telemetrie-grpc:50051 $S/SuivreConstantes
g -max-time 60 -d '{"niveau_minimum":"NIVEAU_RISQUE_ORANGE"}' telemetrie-grpc:50051 $S/SurveillerAlertes

# Flux client : un message JSON par ligne sur l'entrée standard
printf '%s\n' \
  '{"patient_id":"P001","capteur_id":"MANUEL","frequence_cardiaque":80,"spo2":97,"frequence_respiratoire":16,"temperature":36.8,"tension_systolique":125,"tension_diastolique":78,"conscience":"CONSCIENCE_ALERTE"}' \
  '{"patient_id":"P001","capteur_id":"MANUEL","frequence_cardiaque":400,"spo2":97,"frequence_respiratoire":16,"temperature":36.8,"tension_systolique":125,"tension_diastolique":78}' \
  | g -d @ telemetrie-grpc:50051 $S/EnvoyerMesures
```

---

## Les 5 méthodes en résumé

| Méthode | Type | Rôle |
|---|---|---|
| `EnvoyerMesures` | flux client | le capteur envoie ses mesures ; le serveur répond par un accusé (reçues, rejetées, alertes) |
| `SuivreConstantes` | flux serveur | constantes d'un patient en direct (courbes, téléconsultation) |
| `SurveillerAlertes` | flux serveur | alertes en continu, filtrables par patient, niveau, type, priorité (écouté par l'orchestrateur) |
| `ObtenirDernieresMesures` | unaire | dernière mesure de plusieurs patients (tableau de bord) |
| `ObtenirHistorique` | unaire | historique des mesures d'un patient |

Un champ qui vaut sa valeur par défaut (par exemple `score_news2: 0`) n'apparaît pas dans la réponse :
c'est la règle de protobuf.
