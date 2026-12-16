# Smart Healthcare : hôpital connecté et suivi de santé à domicile

Plateforme orientée services (SOA) qui relie un hôpital et des patients suivis à domicile.
Des capteurs transmettent les constantes vitales en continu. Le score **NEWS2** classe chaque mesure,
et une alerte déclenche automatiquement un **workflow orchestré** :
- urgence vitale : ambulance, rendez-vous, droits CNAM et feuille de soins ;
- pré-alerte : **téléconsultation vidéo** avec le médecin.

Elle comprend **5 services hétérogènes**, chacun avec un protocole différent : SOAP, REST, GraphQL, gRPC, WebRTC et WebSocket. S'y ajoutent un orchestrateur, une API Gateway avec JWT, un client web React et une IA locale.

```bash
docker compose up --build
```

**Tout démarre avec cette seule commande** : bases de données, jeux de démonstration, modèle d'IA, capteurs simulés. Rien n'est à installer à part Docker, et aucune clé d'API ni service payant n'est nécessaire.

---

## Sommaire

1. [Démarrage](#1-démarrage)
2. [Architecture](#2-architecture)
3. [Services et protocoles](#3-services-et-protocoles)
4. [Scénarios principaux](#4-scénarios-principaux-diagrammes-de-séquence)
5. [Sécurité](#5-sécurité)
6. [Données de démonstration](#6-données-de-démonstration)
7. [Tests](#7-tests)
8. [Arborescence](#8-arborescence)
9. [Choix et limites assumées](#9-choix-et-limites-assumées)

---

## 1. Démarrage

### Prérequis

**Docker Desktop**, ou Docker Engine avec le plugin Compose v2. Prévoir **6 Go de mémoire** pour Docker et environ **5 Go de disque**, dont 2 Go pour le modèle d'IA.

### Lancer

```bash
docker compose up --build          # premier lancement : 5 à 10 min (images + modèle IA)
```

Ouvrir ensuite **http://localhost:8080**. Toute la plateforme passe par ce seul port : client web, API, WebSocket et SSE.

| Événement au premier démarrage | Durée indicative |
|---|---|
| Build des images (Maven, npm, pip, Vite) | 3 à 6 min |
| Création des 7 bases et chargement des données de démo | automatique, quelques secondes |
| Téléchargement du modèle `qwen2.5:3b` (Ollama, 2 Go) | 2 à 5 min, en arrière-plan : la plateforme est utilisable avant la fin, et le brouillon IA bascule entre-temps sur un modèle de texte |

Si le port **8080** est déjà pris (Oracle Database l'utilise, par exemple), on le change dans un fichier `.env` :

```bash
cp .env.example .env               # puis, dans .env :
GATEWAY_PORT=8088
URL_PUBLIQUE=http://localhost:8088 # liens de téléconsultation envoyés aux participants
```

### Comptes de démonstration (mot de passe : `demo1234`)

| Rôle | Identifiants | Espace |
|---|---|---|
| Patient | `patient.p001` … `patient.p007` | rendez-vous, ordonnances, profil, téléconsultations |
| Médecin | `dr.mejri` (cardiologie), `dr.kooli` (pneumologie), `dr.saidi`, `dr.zouari` (urgences), `dr.ferchichi` (gériatrie) | tableau de bord temps réel, dossiers, téléconsultations |
| Administrateur | `admin` | workflows en direct, santé des services |

### Déclencher les scénarios

Le **capteur virtuel** (port 8090) simule 4 patients à domicile : P001, P002, P005 et P007.

```bash
# Crise cardiaque de P001 → alerte ROUGE → workflow A (ambulance, CNAM, feuille de soins…)
curl -X POST localhost:8090/scenarios -H 'Content-Type: application/json' \
     -d '{"patientId":"P001","scenario":"crise_cardiaque"}'

# Désaturation de P002 (SpO₂ 92 %) → alerte ORANGE → workflow B (téléconsultation)
curl -X POST localhost:8090/scenarios -H 'Content-Type: application/json' \
     -d '{"patientId":"P002","scenario":"desaturation","spo2Cible":92}'

# Retour à la normale
curl -X POST localhost:8090/scenarios/reinitialiser
```

Autres scénarios : `tachycardie` et `chute`. Le déroulé complet de la soutenance, avec le script de pilotage `scripts\demo.ps1`, est dans [`docs/DEMO.md`](docs/DEMO.md).

### Arrêter

```bash
docker compose down        # conserve les données
docker compose down -v     # repart de zéro (bases ET modèle IA à retélécharger)
```

---

## 2. Architecture

```mermaid
flowchart LR
  subgraph Navigateur
    WEB["Client web React<br/>patient · médecin · admin"]
  end
  WEB -- "HTTP · WebSocket · SSE" --> GW
  WEB -. "WebRTC pair à pair<br/>(vidéo médecin ↔ patient)" .-> WEB

  GW["API Gateway Nginx :8080<br/>routage · JWT (auth_request) · CORS"]
  GW -- "/" --> CW[client-web<br/>Nginx statique]
  GW -- /auth --> AUTH[Auth JWT<br/>FastAPI]
  GW -- /soap --> S1["S1 DPI & CNAM<br/><b>SOAP</b> · Spring-WS"]
  GW -- /api --> S2["S2 Portail & RDV<br/><b>REST</b> · FastAPI"]
  GW -- "/graphql (HTTP + WS)" --> S3["S3 Tableau de bord<br/><b>GraphQL</b> · Apollo"]
  GW -- "/teleconsultation (HTTP + WS)" --> S5["S5 Téléconsultation<br/><b>REST + SignalR</b> (C#)"]
  GW -- "/orchestrator (REST + SSE)" --> ORCH[Orchestrateur<br/>FastAPI]

  CAP[Capteur IoT virtuel] -- "gRPC client-stream" --> S4["S4 Télémétrie<br/><b>gRPC</b> · NEWS2"]

  S4 -- "gRPC SurveillerAlertes" --> ORCH
  ORCH -- "SOAP (zeep)" --> S1
  ORCH -- REST --> S2
  ORCH -- "GraphQL mutations" --> S3
  ORCH -- REST --> S5
  S5 -- "webhook fin d'appel" --> ORCH
  S3 -- "gRPC + REST (DataLoader)" --> S4 & S2 & S5
  S5 -- "gRPC SuivreConstantes" --> S4
  S5 -- "HTTP (réseau interne)" --> OLL[Ollama<br/>IA locale qwen2.5:3b]

  subgraph PG["PostgreSQL 16 : une base par service"]
    direction TB
    B[(dpi_db · portail_db · dashboard_db · telemetrie_db<br/>teleconsultation_db · orchestrateur_db · auth_db)]
  end
  S1 & S2 & S3 & S4 & S5 & ORCH & AUTH --- PG
```

### Principes

- **Contrats d'abord** : `contracts/` est la source unique de vérité. Le WSDL et l'XSD génèrent le code JAXB ; le `.proto` génère les stubs Python, Node et C# ; le SDL est chargé tel quel ; les OpenAPI sont comparés au code par les tests.
- **Base de données par service** : 7 bases logiques et 7 utilisateurs, avec `REVOKE CONNECT FROM PUBLIC`. Aucun service ne lit la base d'un autre ; toute donnée externe passe par l'API du service propriétaire.
- **Orchestration codée** : les workflows A et B sont écrits explicitement. Chaque étape est persistée *avant* d'être exécutée (reprise après arrêt). Une erreur transitoire est rejouée (retry) ; une erreur métier suit la politique de l'étape : continuer, compenser ou échouer.
- **Corrélation de bout en bout** : un identifiant traverse tous les protocoles (`X-Correlation-Id` en HTTP, en-tête `dpi:Correlation` en SOAP, métadonnée `x-correlation-id` en gRPC). On le retrouve dans les journaux JSON des 7 services.
- **Résilience** :
  - disjoncteurs et dégradation gracieuse : le tableau de bord reste utilisable si une source tombe, et la réponse signale ce qui manque dans `extensions.avertissements` ;
  - idempotence : `Idempotency-Key` en REST, `referenceExterne` en SOAP ;
  - reconnexions automatiques des flux gRPC, SSE et WebSocket.

La conception complète (modèles de données, politique d'erreur étape par étape) est dans [`docs/CONCEPTION.md`](docs/CONCEPTION.md).

---

## 3. Services et protocoles

| Service | Protocole | Pourquoi ce protocole | Technologies | Contrat | Doc |
|---|---|---|---|---|---|
| **S1** Dossier patient et facturation CNAM | **SOAP** 1.1 document/literal | SI institutionnel : contrat strict validé par XSD, **SOAP Faults typées** | Java 17, Spring Boot 4.1, Spring-WS, JAXB, JPA, Flyway | [`dpi-cnam.wsdl`](contracts/soap/dpi-cnam.wsdl), [`.xsd`](contracts/soap/dpi-cnam.xsd) | [README](services/dpi-soap/README.md) |
| **S2** Portail patient et rendez-vous | **REST** JSON | ressources CRUD, sémantique HTTP, erreurs RFC 9457 | Python 3.12, FastAPI, SQLAlchemy 2 | [`portail-rdv.openapi.yaml`](contracts/rest/portail-rdv.openapi.yaml) | [README](services/portail-rest/README.md) |
| **S3** Tableau de bord médical | **GraphQL** (+ subscriptions WebSocket) | requêtes à la carte, 4 sources en un aller-retour, **DataLoader** | Node 22, Apollo Server 5, graphql-ws, DataLoader | [`dashboard.graphql`](contracts/graphql/dashboard.graphql) | [README](services/dashboard-graphql/README.md) |
| **S4** Télémétrie médicale | **gRPC** (HTTP/2, 3 types de streaming) | flux continus et compacts, contrat `.proto` multi-langage | Python, grpcio asyncio, NEWS2 | [`telemetrie.proto`](contracts/grpc/telemetrie.proto) | [README](services/telemetrie-grpc/README.md) |
| **S5** Téléconsultation (bonus) | **WebRTC** + **SignalR** (WebSocket) + REST | vidéo pair à pair, signalisation et constantes en temps réel | **C# / .NET 10**, ASP.NET Core, SignalR, Ollama | [AsyncAPI](contracts/asyncapi/teleconsultation.asyncapi.yaml), [OpenAPI](contracts/rest/teleconsultation.openapi.yaml) | [README](services/teleconsultation/README.md) |
| Orchestrateur | REST + **SSE** | workflows A et B, pont gRPC → navigateur | FastAPI, zeep, grpcio, httpx | Swagger `/orchestrator/docs` | [README](services/orchestrateur/README.md) |
| Authentification | REST | JWT (HS256, 3 rôles plus SYSTEME) | FastAPI, PyJWT, bcrypt | Swagger `/auth/docs` | [README](services/auth/README.md) |
| API Gateway | HTTP, WS, SSE | point d'entrée unique, contrôle JWT | Nginx 1.30 | [`nginx.conf`](gateway/nginx.conf) | [README](gateway/README.md) |
| Client web | — | 3 espaces, temps réel, vidéo | React 19, Vite 8, TypeScript | — | [README](client-web/README.md) |

### Ports

En usage normal, **seul le 8080 sert**. Les autres ports restent exposés pour les outils et le débogage : Swagger, SoapUI, Apollo Sandbox, grpcurl.

| Port | Composant | | Port | Composant |
|---|---|---|---|---|
| **8080** | **Gateway** (client web et toutes les API) | | 3000 | S5 téléconsultation |
| 8081 | S1 SOAP (`/soap/dpi.wsdl`) | | 8000 | orchestrateur (`/orchestrator/docs`) |
| 8082 | S2 REST (`/docs`) | | 8090 | capteur virtuel (scénarios) |
| 4000 | S3 GraphQL (Apollo Sandbox) | | 5432 | PostgreSQL |
| 50051, 8084 | S4 gRPC, santé HTTP | | | |

Un appel direct sur ces ports est **refusé sans jeton** : chaque service revérifie lui-même le JWT.

---

## 4. Scénarios principaux (diagrammes de séquence)

### Authentification et contrôle d'accès en deux niveaux

```mermaid
sequenceDiagram
  autonumber
  actor U as Navigateur
  participant G as Gateway Nginx
  participant A as Auth
  participant S as Service (ex. S2)
  U->>G: POST /auth/login {username, password}
  G->>A: (route publique)
  A-->>U: 200 {accessToken JWT 8 h, utilisateur}
  U->>G: GET /api/rendez-vous + Authorization: Bearer …
  G->>A: auth_request /auth/verify (signature, expiration, audience)
  A-->>G: 200 + X-User-Id, X-User-Role
  G->>S: requête + X-Correlation-Id
  S->>S: revérifie le JWT, puis règle métier (« un patient ne voit que ses données »)
  S-->>U: 200 (ou 403 problem+json)
```

### Workflow A : urgence vitale (alerte ROUGE)

```mermaid
sequenceDiagram
  autonumber
  participant C as Capteur
  participant S4 as S4 gRPC
  participant O as Orchestrateur
  participant S1 as S1 SOAP
  participant S2 as S2 REST
  participant S3 as S3 GraphQL
  actor M as Médecin (navigateur)
  C->>S4: EnvoyerMesures (client-stream) : FC 165, TAS 82
  S4->>S4: NEWS2 = 12 → ROUGE, seuil CRISE_CARDIAQUE
  S4-)O: SurveillerAlertes (server-stream)
  par contexte assurance
    O->>S1: consulterHistorique (actes + ALD)
  and
    O->>S1: verifierDroitsCNAM (TS-SMUR) → 100 % (ALD)
  end
  O->>S2: POST /api/ambulances/dispatch (P1, Idempotency-Key)
  O->>S2: POST /api/rendez-vous {URGENCE}
  O->>S3: mutation ajouterAlerte(fiche d'intervention)
  S3-)M: subscription nouvelleAlerte (WebSocket)
  O->>S1: emettreFeuilleDeSoins (referenceExterne = WF-A-…)
  Note over O: WF-A TERMINE en ≈ 0,2 s : 7 étapes visibles en direct (SSE) côté admin
```

### Workflow B : pré-alerte et téléconsultation (alerte ORANGE)

```mermaid
sequenceDiagram
  autonumber
  participant S4 as S4 gRPC
  participant O as Orchestrateur
  participant S1 as S1 SOAP
  participant S2 as S2 REST
  participant S5 as S5 Téléconsultation
  actor M as Médecin
  actor P as Patient
  S4-)O: alerte ORANGE (NEWS2 = 5, P002)
  O->>S1: verifierDroitsCNAM (TLC) → couvert
  O->>S2: POST /api/rendez-vous {TELECONSULTATION}
  O->>S5: POST /api/teleconsultations {workflowId}
  S5-)M: notification « teleconsultation-planifiee » (SignalR)
  S5-)P: notification + lien vers la salle
  Note over O: WF-B EN_ATTENTE
  M->>S5: join (salle)
  P->>S5: join (salle)
  M-->>P: WebRTC offer / answer / ICE (relayés par SignalR)
  Note over M,P: vidéo pair à pair + constantes en direct (gRPC → SignalR « vitals »)
  M->>S5: brouillon de compte rendu (IA locale Ollama), relu par le médecin
  M->>S5: POST /terminer {décision}
  S5-)O: webhook teleconsultation-terminee
  alt AMBULANCE
    O->>O: sous-workflow A (même corrélation)
  else CONSULTATION_PRESENTIELLE
    O->>S2: POST /api/rendez-vous {PRESENTIEL}
  end
  O->>S1: emettreFeuilleDeSoins (TLC)
  O->>S3: mutation ajouterCompteRendu
```

Les étapes en cas d'échec (retry, poursuite dégradée, **compensation** : annulation du rendez-vous si la téléconsultation ne peut pas être créée) sont décrites dans [`docs/CONCEPTION.md` § 8](docs/CONCEPTION.md#8-workflows-orchestrés).

### Temps réel vers le navigateur

| Besoin | Chemin |
|---|---|
| Alertes du médecin | S4 → orchestrateur → mutation GraphQL → **subscription** `nouvelleAlerte` (graphql-ws) |
| Courbes des constantes | S4 `SuivreConstantes` → orchestrateur (**pont gRPC → SSE**) → `EventSource` |
| Constantes pendant l'appel | S4 → S5 → événement SignalR `vitals` |
| Avancement des workflows | orchestrateur → **SSE** `/orchestrator/workflows/flux` |
| Invitation à une téléconsultation | S5 → hub SignalR `/notifications` |

---

## 5. Sécurité

| Mesure | Mise en œuvre |
|---|---|
| Authentification | JWT HS256 signé par le service `auth` (8 h). Rôles `PATIENT`, `MEDECIN`, `ADMIN`, plus `SYSTEME` pour les appels entre services (jetons de 5 min signés localement) |
| Deux niveaux de contrôle | la Gateway (`auth_request`) rejette tout jeton invalide ; **chaque service revérifie** le jeton et applique ses règles (un patient ne voit que ses données, un médecin ses téléconsultations…) |
| Protocoles sans en-tête | WebSocket et EventSource : jeton en `?token=`, **jamais journalisé** (le journal de la Gateway omet la query string) |
| Mots de passe | bcrypt, réponse identique pour un compte inconnu et un mauvais mot de passe, anti-force brute (429) |
| Isolation des données | base par service, utilisateur PostgreSQL dédié sans droit sur les autres bases |
| IA | modèle **local** : les données médicales ne quittent jamais la plateforme ; le brouillon n'est jamais enregistré sans validation, et **la décision reste au médecin** |

Le secret JWT de développement a une valeur par défaut. En production, il faut le fixer dans `.env` (`JWT_SECRET`, 32 caractères minimum).

---

## 6. Données de démonstration

Elles sont chargées **automatiquement** au premier démarrage, quand les bases sont vides. Elles sont **cohérentes entre services** (mêmes identifiants `P001…P010` et `M001…M005`), mais chaque service n'en garde que sa propre vue.

| Patient | Situation | Rôle dans la démonstration |
|---|---|---|
| P001 Mohamed Ben Salah, 67 ans | post-infarctus, ALD | **workflow A** : crise cardiaque, prise en charge CNAM à 100 % |
| P002 Fatma Trabelsi, 72 ans | BPCO, ALD | **workflow B** : désaturation, téléconsultation |
| P003 Ali Gharbi | droits CNAM **fermés** | SOAP Fault `DROITS_FERMES` |
| P004 Amel Jlassi | plafond annuel presque atteint | calcul du plafond (filière privée) |
| P005 Karim Mansouri | filière remboursement | `ACTE_NON_COUVERT` : la téléconsultation est réorientée vers un rendez-vous présentiel |
| P006 Sonia Hamdi | grossesse suivie | cas nominal à 80 % |
| P007 Habib Chaabane, 81 ans | risque de chute | scénario `chute` |
| P008 à P010 | droits suspendus, insuffisance cardiaque, ayant droit mineur | cas particuliers CNAM |

Médecins : M001 Dr Mejri (cardiologie), M002 Dr Kooli (pneumologie), M003 Dr Saidi (médecine générale), M004 Dr Zouari (urgences), M005 Dr Ferchichi (gériatrie). Les créneaux sont générés sur les jours à venir.

---

## 7. Tests

| Niveau | Outil | Volume | Commande |
|---|---|---|---|
| Unitaires et intégration, par service | pytest, Vitest, JUnit 5, xUnit | **370 tests** | `./scripts/tester-tout.sh` (Docker seul) |
| API de bout en bout, via la Gateway | Postman / newman | **54 requêtes, 87 assertions** | voir ci-dessous |
| Parcours navigateur (dont un **appel WebRTC réel**) | Playwright, Chromium | **29 vérifications** | `./scripts/tester-tout.sh --e2e` |
| **Workflows A et B avec les vrais services** (capteur réel, appel SignalR, décisions, faute SOAP) | Node, contre la plateforme démarrée | **4 scénarios** | `./scripts/tester-tout.sh --e2e` |
| Manuels | fichiers `.http`, enveloppes SOAP, grpcurl | toutes les opérations | [`tests/`](tests/) |
| **Contrats** (validité + conformité du code) | protoc, lxml, openapi-spec-validator, graphql-js, parser AsyncAPI | les 7 contrats | `./scripts/valider-contrats.sh` ; méthode complète : [`docs/TESTER-LES-CONTRATS.md`](docs/TESTER-LES-CONTRATS.md) |

| Service | Tests | Ce qui est couvert, par exemple |
|---|---|---|
| auth | 16 | jetons falsifiés ou expirés, `alg: none` rejeté, anti-force brute, jeton SignalR `access_token` |
| telemetrie-grpc | 125 | barème NEWS2 aux bornes, seuils critiques, anti-rafale, hystérésis, streaming |
| dpi-soap | 43 | calcul de remboursement (80/50/100 %, plafond, ALD, arrondis), faults typées, idempotence, sécurité |
| portail-rest | 70 | réservation atomique, chevauchements, idempotence, isolation des patients, conformité OpenAPI |
| dashboard-graphql | 30 | DataLoader (1 appel par lot), disjoncteur, dégradation, conformité au SDL, droits |
| teleconsultation | 42 | machine à états, salle (2 participants, 1 par rôle), signalisation SignalR, JWT, IA avec repli (xUnit, C#) |
| orchestrateur | 44 | workflows A et B : nominal, retry, compensation, escalade B → A, reprise au redémarrage |

### Tout lancer

```bash
./scripts/tester-tout.sh                    # 7 services, chacun dans l'image de son langage
./scripts/tester-tout.sh portail-rest auth  # un sous-ensemble
./scripts/tester-tout.sh --e2e              # + parcours navigateur (plateforme démarrée)
GATEWAY_PORT=8088 ./scripts/tester-tout.sh --e2e auth   # si la Gateway n'est pas sur 8080
```

Le parcours navigateur tourne lui aussi dans un conteneur (image officielle Playwright). Un relais TCP lui fait visiter `http://localhost`, seul contexte HTTP où la caméra est autorisée : l'appel WebRTC entre le médecin et le patient est donc réellement établi.

Sous Windows, le script se lance depuis Git Bash.

### Collection Postman

Fichier : [`tests/postman/smart-healthcare.postman_collection.json`](tests/postman/smart-healthcare.postman_collection.json).
- Le dossier 0 obtient les jetons (médecin, patient, admin) ; les requêtes suivantes les réutilisent.
- Chaque requête vérifie son résultat : statut HTTP, faults SOAP, isolation des patients, DataLoader, etc.

```bash
npx newman run tests/postman/smart-healthcare.postman_collection.json --env-var gateway=http://localhost:8080
```

gRPC n'entre pas dans une collection Postman exportable : ses commandes `grpcurl` sont dans [`tests/grpc/grpcurl.md`](tests/grpc/grpcurl.md). La réflexion serveur est activée, et grpcurl tourne dans un conteneur (`docker compose run --rm grpcurl …`).

---

## 8. Arborescence

```
.
├── docker-compose.yml          # toute la plateforme : 12 conteneurs + initialisation du modèle IA (+ grpcurl en outil)
├── .env.example                # ports, secrets, patients simulés
├── contracts/                  # SOURCE UNIQUE DE VÉRITÉ : WSDL/XSD, OpenAPI, SDL, .proto, AsyncAPI
├── services/
│   ├── dpi-soap/               # S1 SOAP (Java)
│   ├── portail-rest/           # S2 REST (Python)
│   ├── dashboard-graphql/      # S3 GraphQL (Node)
│   ├── telemetrie-grpc/        # S4 gRPC (Python) + capteur/ virtuel
│   ├── teleconsultation/       # S5 WebRTC, SignalR, REST, IA (C# / .NET 10)
│   ├── orchestrateur/          # workflows A et B (Python)
│   └── auth/                   # JWT (Python)
├── gateway/                    # Nginx : routes, JWT, CORS, WS, SSE
├── client-web/                 # React + Vite + TypeScript, tests Playwright
├── infra/postgres/init/        # création des 7 bases et utilisateurs
├── scripts/tester-tout.sh      # tous les tests, avec Docker seul
├── tests/                      # .http, enveloppes SOAP, Postman, grpcurl
└── docs/                       # CONCEPTION.md, DEMO.md (soutenance), TESTER-LES-CONTRATS.md
```

Chaque service contient un `Dockerfile` multi-étapes, un `README.md`, ses tests et son jeu de données de démonstration.

---

## 9. Choix et limites assumées

| Sujet | Choix | En production |
|---|---|---|
| gRPC dans le navigateur | pas de gRPC-Web : l'orchestrateur **adapte gRPC → SSE** (un proxy Envoy de moins) | idem, ou gRPC-Web via Envoy |
| WebRTC | serveur STUN public ; sur un même réseau ou en local, la connexion directe suffit | serveur TURN (coturn) pour les réseaux restrictifs |
| JWT | HS256, secret partagé | RS256 : clé privée dans `auth` seulement, clé publique distribuée |
| Orchestration | **codée** (déterministe, testable, traçable) ; l'IA n'intervient que pour **rédiger** un brouillon, jamais pour décider | idem |
| Capteurs | simulés (scénarios cliniques reproductibles) | vrais objets connectés via le même contrat gRPC |
| HTTPS | non (démonstration locale ; `localhost` est un contexte sécurisé pour la caméra) | TLS terminé à la Gateway |
