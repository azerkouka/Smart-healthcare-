# Service 4 : Télémétrie médicale et alertes temps réel (gRPC)

Ce service reçoit en continu les constantes vitales envoyées par les capteurs de suivi à domicile.
Pour chaque mesure, il calcule le **score NEWS2** et détecte les **urgences vitales**. Il diffuse
ensuite les constantes et les alertes en *streaming* aux autres services : orchestrateur,
téléconsultation et dashboard.

Le dossier contient aussi le **capteur IoT virtuel** (`capteur/`), qui simule plusieurs patients et
permet d'injecter des scénarios cliniques à la demande.

## Pourquoi gRPC ?

- **Streaming natif dans les deux sens** : un capteur pousse un flux continu (*client streaming*),
  et les consommateurs reçoivent un flux continu (*server streaming*), le tout sur une seule connexion HTTP/2.
- **Faible latence et messages compacts** : Protocol Buffers est un format binaire, environ 3 à 10 fois
  plus petit que le JSON équivalent. Cela compte pour des mesures à 1 Hz × N patients.
- **Contrat fort et multi-langage** : le même `.proto` génère les stubs Python (serveur, capteur,
  orchestrateur) et Node.js (téléconsultation, GraphQL).

## Contrat

[`contracts/grpc/telemetrie.proto`](../../contracts/grpc/telemetrie.proto), package `smarthealthcare.telemetrie.v1`.

| RPC | Type | Rôle |
|---|---|---|
| `EnvoyerMesures(stream Mesure) → Accuse` | client streaming | un capteur pousse ses mesures ; un accusé récapitulatif est renvoyé à la fermeture du flux |
| `SuivreConstantes(PatientId) → stream Mesure` | server streaming | constantes en direct d'un patient (`inclure_derniere` envoie d'abord la dernière mesure connue) |
| `SurveillerAlertes(Filtre) → stream Alerte` | server streaming | alertes filtrables par niveau, patient, type et priorité |
| `ObtenirDernieresMesures(ListePatients) → DernieresMesures` | unaire | dernière mesure d'un lot de patients (DataLoader GraphQL) |
| `ObtenirHistorique(RequeteHistorique) → HistoriqueMesures` | unaire | série temporelle pour les courbes |

Le serveur expose aussi le **health-check standard** `grpc.health.v1.Health` et la **réflexion**
(`grpc.reflection.v1alpha`), si bien que grpcurl fonctionne sans le `.proto`.

## Logique métier

### Score NEWS2 ([app/news2.py](app/news2.py))

C'est le barème officiel du Royal College of Physicians (échelle SpO₂ n°1). Il note 7 paramètres :
FR, SpO₂, O₂ supplémentaire, TAS, FC, conscience (ACVPU) et température.

| Score | Niveau |
|---|---|
| 0 – 4 | **VERT** |
| ≥ 5 | **ORANGE** |
| ≥ 7 | **ROUGE** |

### Détection des alertes ([app/detection.py](app/detection.py))

| Type | Condition | Priorité |
|---|---|---|
| `CRISE_CARDIAQUE` | FC ≥ 150, ou FC ≤ 40, ou (TAS ≤ 80 et FC ≥ 130) | CRITIQUE (niveau forcé à ROUGE) |
| `DETRESSE_RESPIRATOIRE` | SpO₂ ≤ 85 ou FR ≥ 30 | CRITIQUE |
| `CHUTE` | drapeau de l'accéléromètre ou pic ≥ 2,5 g | CRITIQUE |
| `SCORE_NEWS2_ELEVE` | **montée** de niveau : VERT → ORANGE (MOYENNE), puis → ROUGE (HAUTE) | MOYENNE / HAUTE |

Deux protections contre les rafales d'alertes :
- **Anti-rafale** : une alerte critique est émise au plus une fois toutes les 60 s par patient et par type.
  Si l'urgence persiste, un rappel part chaque minute.
- **Hystérésis** : le niveau ne redescend qu'après 10 mesures consécutives à un niveau inférieur.
  Une FC qui oscille entre 90 et 91 ne génère donc pas une alerte par seconde.

Une mesure **physiologiquement impossible** (FC 400, TAD ≥ TAS…) est rejetée et comptée dans
l'accusé. Elle ne déclenche jamais d'alerte.

### Architecture interne

```
gRPC (serveur_grpc.py) ──► MoteurTelemetrie (moteur.py) ──► validation ─► NEWS2 ─► détection
                                   │                                              │
                                   ├──► Depot (PostgreSQL ou mémoire)              │
                                   └──► BusEvenements (pub/sub asyncio) ◄─────────┘
                                             │
                     streams SuivreConstantes / SurveillerAlertes (une file bornée par abonné)
```

Un abonné lent ne bloque jamais les capteurs : sa file est bornée, et ce sont les événements les plus anciens qui sont jetés.

## Capteur IoT virtuel

Par défaut, il envoie 1 mesure par seconde pour P001, P002, P005 et P007, sur un flux client-streaming
renouvelé toutes les 60 s (un `Accuse` est journalisé à chaque renouvellement). Il se reconnecte
automatiquement, avec un backoff exponentiel, si le serveur redémarre.

| Scénario | Effet | Résultat attendu |
|---|---|---|
| `normal` | constantes de base avec un léger bruit | VERT, aucune alerte |
| `tachycardie` | FC → 128, FR → 22, T° → 38,4 en 20 s | ORANGE (NEWS2 5 à 6) |
| `desaturation` | SpO₂ −1 point toutes les 4 s jusqu'à `spo2Cible` (84 par défaut) | ORANGE → ROUGE → `DETRESSE_RESPIRATOIRE` |
| `desaturation` + `"spo2Cible": 92` | idem, avec un arrêt à 92 % | **ORANGE stable** (démo du workflow B sur P002) |
| `crise_cardiaque` | FC 165, TAS 82, SpO₂ 90, FR 26 d'emblée | `CRISE_CARDIAQUE` CRITIQUE (démo du workflow A sur P001) |
| `chute` | pic de 3,4 g, FC +40, réponse à la voix pendant 20 s | `CHUTE` CRITIQUE |

API de pilotage, sur le port 8090 :

```bash
curl -X POST localhost:8090/scenarios -H 'Content-Type: application/json' \
     -d '{"patientId":"P001","scenario":"crise_cardiaque"}'
curl -X POST localhost:8090/scenarios -H 'Content-Type: application/json' \
     -d '{"patientId":"P002","scenario":"desaturation","spo2Cible":92}'
curl localhost:8090/scenarios                       # état courant
curl -X POST localhost:8090/scenarios/reinitialiser  # tout le monde revient en « normal »
```

PowerShell :

```powershell
Invoke-RestMethod -Method Post http://localhost:8090/scenarios -ContentType 'application/json' `
  -Body '{"patientId":"P001","scenario":"crise_cardiaque"}'
```

## Variables d'environnement

| Variable | Défaut | Rôle |
|---|---|---|
| `GRPC_PORT` | `50051` | port gRPC |
| `HTTP_PORT` | `8084` (service) / `8090` (capteur) | `/health` du service ; API de pilotage du capteur |
| `DATABASE_URL` | *(absente)* | `postgresql://…/telemetrie_db`. Si elle est absente, le dépôt est en mémoire. |
| `ANTI_RAFALE_SECONDES` | `60` | délai minimal entre deux alertes critiques identiques |
| `MESURES_DESESCALADE` | `10` | nombre de mesures consécutives avant de redescendre de niveau |
| `LOG_LEVEL` | `INFO` | logs JSON sur stdout |
| `TELEMETRIE_ADDR` | `localhost:50051` | *(capteur)* adresse du serveur gRPC |
| `PATIENTS` | `P001,P002,P005,P007` | *(capteur)* patients simulés |
| `INTERVALLE_SECONDES` | `1.0` | *(capteur)* période d'échantillonnage |
| `DUREE_FLUX_SECONDES` | `60` | *(capteur)* durée d'un flux client-streaming |

## Lancement

### Avec Docker (recommandé)

```bash
docker compose up --build -d postgres telemetrie-grpc capteur-simule
curl localhost:8084/health
```

### Lancement isolé (sans Docker ni PostgreSQL)

```powershell
cd services/telemetrie-grpc
python -m venv .venv
.\.venv\Scripts\pip install -r requirements-dev.txt
.\.venv\Scripts\python generer_stubs.py         # stubs générés depuis contracts/grpc
.\.venv\Scripts\python -m app.main              # dépôt en mémoire (pas de DATABASE_URL)
# dans un second terminal :
.\.venv\Scripts\python -m capteur.main
```

## Tests

```powershell
.\.venv\Scripts\python -m pytest -q
```

Sans rien installer (Docker seul), depuis la racine du dépôt : `./scripts/tester-tout.sh telemetrie-grpc`.

| Fichier | Contenu |
|---|---|
| `test_news2.py` | chaque borne de chaque paramètre du barème, et des scores complets (0, 4, 5, 7, 20) |
| `test_detection.py` | seuils critiques (et valeurs juste en dessous), anti-rafale, escalade, hystérésis |
| `test_validation.py` | identifiants mal formés, valeurs hors bornes |
| `test_scenarios_capteur.py` | chaque scénario du capteur, rejoué sur 2 à 5 minutes simulées, produit exactement les alertes prévues pour la démo |
| `test_serveur_grpc.py` | vrai serveur `grpc.aio` sur un port libre : les 5 RPC, filtres, désabonnement, `INVALID_ARGUMENT`, health-check |

Les commandes grpcurl sont dans [tests/grpc/grpcurl.md](../../tests/grpc/grpcurl.md).

## Sécurité

L'authentification JWT, transmise dans la métadonnée `authorization`, sera ajoutée en phase 8 par un
intercepteur serveur. Le service n'est pas exposé à l'extérieur : seuls l'orchestrateur, la
téléconsultation et le dashboard l'appellent, depuis le réseau Docker.
