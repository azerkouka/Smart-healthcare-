# Phase 1 : Conception — Smart Healthcare

> Plateforme d'hôpital connecté et de suivi de santé à domicile. Projet du cours
> *Service Oriented Computing*.
> Statut : **en attente de validation**. Aucun service n'est codé.

---

## 1. Vue d'ensemble

```mermaid
flowchart LR
  subgraph Navigateur
    WEB[Client web React<br/>patient · médecin · admin]
  end

  subgraph Edge
    GW[API Gateway Nginx :8080<br/>routage · CORS · upgrade WS<br/>auth_request JWT]
  end

  WEB -- HTTPS/WS --> GW
  WEB -. "WebRTC P2P : média entre navigateurs" .-> WEB

  GW -- /auth --> AUTH[Auth<br/>FastAPI :8001]
  GW -- /orchestrator --> ORCH[Orchestrateur<br/>FastAPI :8000]
  GW -- /soap --> S1[S1 DPI & CNAM<br/>SOAP · Spring-WS :8081]
  GW -- /api --> S2[S2 Portail & RDV<br/>REST · FastAPI :8082]
  GW -- /graphql HTTP+WS --> S3[S3 Dashboard<br/>GraphQL · Apollo :4000]
  GW -- /teleconsultation HTTP+WS --> S5[S5 Téléconsultation<br/>REST + SignalR :3000]

  CAP[Capteur IoT virtuel<br/>Python :8090] -- gRPC client-stream --> S4[S4 Télémétrie<br/>gRPC :50051]

  ORCH -- zeep SOAP --> S1
  ORCH -- httpx REST --> S2
  ORCH -- httpx GraphQL --> S3
  ORCH -- gRPC SurveillerAlertes / SuivreConstantes --> S4
  ORCH -- httpx REST --> S5
  S5 -- webhook fin d'appel --> ORCH
  S5 -- gRPC SuivreConstantes --> S4
  S3 -- gRPC ObtenirDernieresMesures --> S4
  S3 -- REST (DataLoader) --> S2
  S3 -- REST (DataLoader) --> S5

  subgraph PostgreSQL["PostgreSQL 16 (une base logique par service)"]
    D1[(dpi_db)]
    D2[(portail_db)]
    D3[(dashboard_db)]
    D4[(telemetrie_db)]
    D5[(teleconsultation_db)]
    D6[(orchestrateur_db)]
    D7[(auth_db)]
  end
  S1 --- D1
  S2 --- D2
  S3 --- D3
  S4 --- D4
  S5 --- D5
  ORCH --- D6
  AUTH --- D7
```

**Principes**
- **Database per service** : une instance PostgreSQL héberge 7 bases logiques, chacune
  avec son propre utilisateur. Chaque utilisateur n'a les droits que sur sa base. Aucun service ne lit
  la base d'un autre : toute donnée externe passe par l'API publique du service propriétaire.
- **Identifiants partagés** : la plateforme utilise un *identifiant unique patient* (IUP) `P001…P010`
  et un identifiant médecin `M001…M005`. Chaque service garde **sa propre vue** du patient :
  administrative (S1), contacts (S2), clinique (S3).
- **Corrélation** : un `correlationId` (UUID) est créé au début de chaque workflow puis propagé :
  - HTTP : en-tête `X-Correlation-Id` ;
  - SOAP : en-tête `dpi:Correlation` ;
  - gRPC : métadonnée `x-correlation-id`.

  Chaque service le journalise.
- **Contrats d'abord** : les contrats de `contracts/` sont la source unique de vérité.
  Les stubs (JAXB, grpcio, grpc-js) sont générés à partir d'eux au moment du build.

---

## 2. Choix des protocoles

| Service | Protocole | Pourquoi ce protocole |
|---|---|---|
| S1 DPI & facturation CNAM | **SOAP** (WSDL 1.1, document/literal, XSD) | Le système simule un SI institutionnel *legacy* : il lui faut un **contrat strict et typé**. Les nomenclatures sont validées par l'XSD (patterns IUP, n° d'affilié, lettres-clés). Les erreurs typées passent par les **SOAP Faults**, avec un en-tête extensible (corrélation, WS-Security possible). C'est le standard des échanges inter-organismes : assurance, santé, banque. |
| S2 Portail & RDV | **REST** (JSON, OpenAPI 3.1) | Ce sont des ressources CRUD simples : créneaux, RDV, profil, ordonnances. REST utilise la sémantique HTTP : verbes, codes 200/201/204/400/404/409, cache, idempotence. Il se consomme depuis n'importe quel client, et sa documentation OpenAPI est générée automatiquement. |
| S3 Dashboard médical | **GraphQL** (SDL, Apollo) | Le dashboard veut des **requêtes à la carte**. La fiche patient combine 5 sources en **un seul aller-retour**, sans sur- ni sous-récupération. Le schéma est typé et introspectable. Les subscriptions servent au temps réel, et le **DataLoader** évite le problème N+1. |
| S4 Télémétrie | **gRPC** (Protocol Buffers, HTTP/2) | C'est un **streaming bidirectionnel performant** : client-stream depuis les capteurs, server-stream vers les consommateurs. Les messages binaires sont compacts, la latence est faible, et le contrat `.proto` génère des stubs pour Python et Node. |
| S5 Téléconsultation | **WebRTC + WebSocket** (SignalR, AsyncAPI) + REST | Le média temps réel passe en **P2P** pour minimiser la latence et éviter de faire transiter des flux médicaux par le serveur. Le WebSocket sert uniquement à la signalisation (SDP/ICE) et à pousser les constantes. REST gère le cycle de vie de la ressource. |
| Orchestrateur | REST (FastAPI) + SSE | Il est le chef d'orchestre des workflows. Il sert aussi de **pont gRPC → navigateur** : il relaie les flux gRPC en *Server-Sent Events*, car un navigateur ne parle pas gRPC natif. |

---

## 3. Arborescence du monorepo

```
smart-healthcare/
├── README.md                       # présentation, architecture, lancement, comptes de démo
├── docker-compose.yml              # toute la plateforme : docker compose up --build
├── .env.example
├── contracts/                      # SOURCE UNIQUE DE VÉRITÉ des interfaces
│   ├── soap/dpi-cnam.xsd           #   S1 : types (contract-first)
│   ├── soap/dpi-cnam.wsdl          #   S1 : WSDL statique servi par Spring-WS
│   ├── rest/portail-rdv.openapi.yaml
│   ├── rest/teleconsultation.openapi.yaml
│   ├── graphql/dashboard.graphql   #   S3 : SDL versionné
│   ├── grpc/telemetrie.proto       #   S4
│   └── asyncapi/teleconsultation.asyncapi.yaml
├── services/
│   ├── dpi-soap/                   # S1 Java 17 · Spring Boot 4.1 · Spring-WS · JPA
│   ├── portail-rest/               # S2 Python · FastAPI · SQLAlchemy 2
│   ├── dashboard-graphql/          # S3 Node · Apollo Server 5 · graphql-ws · DataLoader
│   ├── telemetrie-grpc/            # S4 Python · grpcio · asyncio
│   │   └── capteur/                #    capteur IoT virtuel (conteneur séparé)
│   ├── teleconsultation/           # S5 C# · .NET 10 · ASP.NET Core · SignalR
│   ├── orchestrateur/              # Python · FastAPI · zeep · grpcio · httpx
│   └── auth/                       # Python · FastAPI · PyJWT · bcrypt
├── gateway/nginx.conf
├── client-web/                     # React 19 + Vite + TypeScript (+ tests Playwright)
├── scripts/tester-tout.sh          # tous les tests, avec Docker seul
├── infra/postgres/init/            # création des 7 bases et des 7 utilisateurs
├── tests/
│   ├── http/                       # fichiers .http (REST, SOAP, GraphQL)
│   ├── postman/                    # collection Postman
│   └── grpc/grpcurl.md             # commandes grpcurl documentées
└── docs/
    ├── CONCEPTION.md               # ce document
    └── DEMO.md                     # scénario de soutenance (phase 11)
```

Chaque service contient : `Dockerfile` (multi-stage), `README.md`, `src/` ou `app/`, `tests/`,
et un `seed` (données de démo chargées automatiquement au démarrage si la base est vide).

Le **build context Docker est la racine du dépôt**, pour que chaque service copie
`contracts/` et génère ses stubs au build. Il n'y a ainsi aucune copie de contrat à maintenir.

---

## 4. Plan des ports et des routes

### 4.1 Ports

| Composant | Techno | Port interne | Exposé sur l'hôte | Remarque |
|---|---|---|---|---|
| **API Gateway** | Nginx | 80 | **8080** | seul point d'entrée en usage normal |
| Client web | Nginx (build Vite) | 80 | — | servi derrière la Gateway (`/`) ; `5173` en dev |
| Auth | FastAPI | 8001 | 8001* | |
| Orchestrateur | FastAPI | 8000 | 8000* | |
| S1 DPI SOAP | Spring Boot | 8081 | 8081* | WSDL : `/soap/dpi.wsdl` |
| S2 Portail REST | FastAPI | 8082 | 8082* | Swagger : `/docs` |
| S3 Dashboard GraphQL | Apollo | 4000 | 4000* | Apollo Sandbox |
| S4 Télémétrie gRPC | grpcio | 50051 (gRPC) + 8084 (HTTP `/health`) | 50051*, 8084* | réflexion gRPC activée pour grpcurl |
| Capteur virtuel | Python | 8090 | 8090 | API de pilotage des scénarios (démo) |
| S5 Téléconsultation | ASP.NET Core (.NET 10) + SignalR | 3000 | 3000* | |
| PostgreSQL | 16-alpine | 5432 | 5432* | |
| coturn (optionnel) | coturn | 3478/udp | 3478 | profil compose `turn` |

\* Ces ports sont exposés pour la **démonstration et le débogage** : SoapUI, grpcurl, Swagger.
Le client web, lui, ne passe que par la Gateway.

### 4.2 Routes de la Gateway

| Préfixe | Cible | WebSocket | Authentification |
|---|---|---|---|
| `/` | client-web | — | publique |
| `/auth/` | auth:8001 | — | publique (`/auth/login`) |
| `/soap/` | dpi-soap:8081 | — | JWT (`/soap/dpi.wsdl` publique) |
| `/api/` | portail-rest:8082 | — | JWT |
| `/graphql` | dashboard-graphql:4000 | ✅ graphql-ws | JWT (en-tête, ou `?token=` pour le WS) |
| `/teleconsultation/` | teleconsultation:3000 | ✅ SignalR | JWT (`Authorization` à la négociation, puis `?access_token=` à l'ouverture du WebSocket) |
| `/orchestrator/` | orchestrateur:8000 | SSE (buffering désactivé) | JWT (`?token=` pour l'EventSource) |

Les services exposent eux-mêmes ces préfixes. La Gateway **ne réécrit aucune URL**, donc
une même URL fonctionne en accès direct et via la Gateway. Le CORS est géré **uniquement à la
Gateway**.

---

## 5. Sécurité (JWT, 3 rôles)

```mermaid
sequenceDiagram
  participant B as Navigateur
  participant G as Gateway Nginx
  participant A as Auth
  participant S as Service
  B->>G: POST /auth/login {username, password}
  G->>A: proxy
  A-->>B: 200 {accessToken (JWT HS256, 8 h), role, patientId|medecinId}
  B->>G: GET /api/rendez-vous  (Authorization: Bearer …)
  G->>A: auth_request GET /auth/verify
  A-->>G: 200 (+ X-User-Id, X-User-Role) ou 401
  G->>S: requête + Authorization + X-User-*
  S->>S: vérifie la signature du JWT et applique la règle de propriété
  S-->>B: 200 ou 403
```

- **Rôles utilisateur** : `PATIENT`, `MEDECIN`, `ADMIN`. Un rôle technique `SYSTEME` sert au
  compte de service de l'orchestrateur. Ce JWT est obtenu auprès d'Auth par *client credentials*.
- **Double contrôle** :
  - la Gateway rejette tout jeton invalide (401) avant d'atteindre les services ;
  - chaque service **revérifie la signature**, avec le secret partagé par variable d'environnement, puis applique
    les règles d'autorisation métier.

  Un appel interne sans JWT valide est donc refusé (*zero trust*).
- **Règle de propriété** : un `PATIENT` dont le claim vaut `patientId=P001` reçoit 403 sur toute
  ressource d'un autre patient : REST, GraphQL, salle de téléconsultation, flux SSE.
  Pour GraphQL, `patients(filtre)` est réservé à `MEDECIN` et `ADMIN`.
- **SOAP** : il est appelé par l'orchestrateur et par l'outillage de démo (SoapUI ou `.http`), avec
  `Authorization: Bearer`. Le client web n'appelle pas SOAP directement : il passe par des façades de l'orchestrateur.

**Mise en œuvre (phase 8)** :
- Gateway Nginx avec `auth_request` (voir `gateway/README.md`) ;
- JWT HS256 avec secret partagé ;
- **chaque service revérifie le jeton** : filtre de servlet (SOAP), dépendance FastAPI (REST, orchestrateur), contexte Apollo et `onConnect` du WebSocket (GraphQL), intergiciel ASP.NET Core avant les hubs SignalR (téléconsultation), **intercepteur serveur gRPC** (télémétrie) ;
- les appels entre services portent un **jeton de service SYSTEME** de 5 min, signé localement ;
- le port public de la Gateway est configurable (`GATEWAY_PORT`, 8080 par défaut).

---

## 6. Données de démo partagées

### 6.1 Patients (cohérents entre S1, S2, S3)

| IUP | Patient | Filière CNAM | Droits | Situation clinique | Intérêt pour la démo |
|---|---|---|---|---|---|
| P001 | Ben Salah Mohamed, 67 ans | PUBLIQUE | ouverts, **ALD** cardiopathie ischémique | CARDIO, post-infarctus | **Workflow A** : crise cardiaque, prise en charge à 100 % |
| P002 | Trabelsi Fatma, 72 ans | PRIVEE | ouverts, **ALD** insuffisance respiratoire (BPCO) | PNEUMO | **Workflow B** : désaturation progressive |
| P003 | Gharbi Ali, 45 ans | PUBLIQUE | **FERMES** (cotisations impayées) | diabète type 2 | SOAP Fault `DROITS_FERMES` |
| P004 | Jlassi Amel, 38 ans | PRIVEE | ouverts, plafond **presque atteint** | asthme | plafond annuel qui limite la part CNAM |
| P005 | Mansouri Karim, 54 ans | REMBOURSEMENT | ouverts | HTA | `ACTE_NON_COUVERT` sur la téléconsultation : compensation dans le workflow B |
| P006 | Hamdi Sonia, 29 ans | PUBLIQUE | ouverts | grossesse suivie | cas nominal 80 % |
| P007 | Chaabane Habib, 81 ans | PUBLIQUE | ouverts, ALD | GERIATRIE, risque de **chute** | scénario chute |
| P008 | Bouazizi Nour, 34 ans | PRIVEE | **SUSPENDUS** | migraine | droits suspendus |
| P009 | Khelifi Youssef, 61 ans | REMBOURSEMENT | ouverts | insuffisance cardiaque | comparerGaranties |
| P010 | Ayari Lina, 8 ans (ayant droit `/02` de P006) | PUBLIQUE | ouverts | asthme pédiatrique | numéro d'affilié d'un ayant droit |

### 6.2 Médecins

| ID | Médecin | Spécialité | Téléconsultation |
|---|---|---|---|
| M001 | Dr Leila Mejri | CARDIOLOGIE | oui |
| M002 | Dr Sami Kooli | PNEUMOLOGIE | oui |
| M003 | Dr Rim Saidi | MEDECINE_GENERALE | oui |
| M004 | Dr Hatem Zouari | URGENCES | non |
| M005 | Dr Ines Ferchichi | GERIATRIE | oui |

### 6.3 Comptes de démo (mot de passe commun : `demo1234`)

| Identifiant | Rôle | Rattachement |
|---|---|---|
| `patient.p001` … `patient.p007` | PATIENT | P001 … P007 |
| `dr.mejri`, `dr.kooli`, `dr.saidi`, `dr.zouari`, `dr.ferchichi` | MEDECIN | M001 … M005 |
| `admin` | ADMIN | — |

*(Mis à jour en phase 8 : 13 comptes au lieu des 7 prévus initialement.)*

---

## 7. Modèles de données par service

### S1 — `dpi_db` (JPA)

| Table | Colonnes principales |
|---|---|
| `patient` | `identifiant` PK (P001), `nom`, `prenom`, `date_naissance`, `sexe` |
| `affiliation` | `id`, `patient_id` FK, `numero_affilie` (12345678/01), `filiere`, `code_prise_en_charge` FK, `statut_droits`, `date_fin_droits`, `plafond_consomme_annee` |
| `affection_longue_duree` | `id`, `patient_id`, `code` (ALD-05), `libelle`, `date_debut`, `date_fin` |
| `prise_en_charge` | `code` PK (PEC-PUB, PEC-PRIV, PEC-REMB), `libelle`, `filiere`, `tiers_payant`, `plafond_annuel` (NULL = sans plafond) |
| `taux_prise_en_charge` | `code_prise_en_charge`, `lettre_cle`, `couvert`, `taux` |
| `acte_nomenclature` | `code` PK, `libelle`, `lettre_cle`, `coefficient`, `valeur_lettre` |
| `medecin` | `identifiant` PK, `nom`, `specialite`, `conventionne` |
| `feuille_de_soins` | `numero` PK (FS-2026-000001), `patient_id`, `medecin_id`, `date_emission`, `date_soins`, `filiere`, `montant_total`, `part_cnam`, `part_patient`, `reference_externe` UNIQUE (idempotence), `empreinte` |
| `ligne_feuille` | `id`, `numero_feuille` FK, `code_acte`, `quantite`, `montant`, `taux`, `motif_taux`, `part_cnam`, `part_patient` |

**Catalogue d'actes** (valeurs **simulées**, inspirées de la nomenclature) :

| Code | Libellé | Lettre-clé × coeff | Valeur lettre | Tarif |
|---|---|---|---|---|
| `C` | Consultation de médecine générale | C × 1 | 45,000 TND | 45,000 |
| `CS` | Consultation de spécialiste | CS × 1 | 60,000 | 60,000 |
| `TLC` | Téléconsultation | TLC × 1 | 40,000 | 40,000 |
| `K-ECG` | Électrocardiogramme | K × 8 | 2,500 | 20,000 |
| `B-TROPO` | Dosage de troponine | B × 120 | 0,270 | 32,400 |
| `Z-THORAX` | Radiographie thoracique | Z × 20 | 1,500 | 30,000 |
| `TS-SMUR` | Transport sanitaire médicalisé | TS × 1 | 150,000 | 150,000 |

**Règles de remboursement** (le cœur des tests unitaires) :

| Prise en charge | Taux | Plafond annuel | Tiers payant |
|---|---|---|---|
| `PEC-PUB` (publique) | 80 % sur tous les actes | aucun | oui |
| `PEC-PRIV` (privée, médecin de famille) | 80 % sur C, CS, TLC ; 50 % sur K, B, Z, TS | 600 TND | oui |
| `PEC-REMB` (remboursement) | 50 % sur C, CS, K, B, Z, TS ; **TLC non couverte** | 600 TND | non |

1. `montant = coefficient × valeurLettre × quantité`.
2. Patient **ALD** : taux de **100 %**, montant **hors plafond** (simplification : l'ALD couvre tous les actes).
3. Sinon : `partCNAM = min(montant × taux, plafondRestant)`, et `partPatient = montant − partCNAM`
   (ticket modérateur).
4. Les arrondis se font au millime, en `BigDecimal` avec `HALF_UP`.
5. SOAP Faults :
   - `PATIENT_INCONNU` ;
   - `DROITS_FERMES` (FERMES ou SUSPENDUS) ;
   - `ACTE_INCONNU` ;
   - `ACTE_NON_COUVERT` ;
   - `PRISE_EN_CHARGE_INCONNUE` ;
   - `PERIODE_INVALIDE` (début > fin) ;
   - `REQUETE_INVALIDE` (violation XSD).
6. `emettreFeuilleDeSoins` est **idempotente** sur `referenceExterne` : un retry de l'orchestrateur ne
   crée pas de doublon.
7. *(Ajusté en phase 3)* `verifierDroitsCNAM` ne répond normalement que si les droits sont ouverts
   **et** l'acte couvert. Un refus est un Fault typé. Les champs `droitsOuverts`, `acteCouvert` et
   `statutDroits`, qui auraient toujours valu vrai / OUVERTS, ont donc été retirés de la réponse.
   Ont été ajoutés : `libelleActe` et `tarifConventionnel` dans la réponse, `statutDroits` dans le
   détail du Fault.

### S2 — `portail_db` (SQLAlchemy)

| Table | Colonnes principales |
|---|---|
| `medecin` | `id` PK, `nom`, `prenom`, `specialite`, `teleconsultation` |
| `profil_patient` | `patient_id` PK, état civil (lecture seule), `telephone`, `email`, `adresse`, `ville`, `contact_urgence_*`, `medecin_traitant_id` |
| `creneau` | `id` PK, `medecin_id` FK, `debut`, `fin`, `statut` (LIBRE/RESERVE), `hors_planning` · index unique (`medecin_id`, `debut`) |
| `rendez_vous` | `id` PK, `patient_id`, `medecin_id`, `creneau_id` FK, `type`, `statut`, `motif`, `origine`, `workflow_id`, `idempotency_key` UNIQUE, `cree_le`, `modifie_le` |
| `ordonnance` / `ligne_ordonnance` | `id`, `patient_id`, `medecin_id`, `date`, `renouvelable` / `medicament`, `posologie`, `duree_jours` |
| `mission_ambulance` | `id` PK, `patient_id`, `motif`, `priorite`, `adresse`, `vehicule`, `cree_le`, `workflow_id`, `idempotency_key` UNIQUE |

**Règles de réservation** (testées unitairement) :
- un créneau doit être LIBRE et futur, sinon 409 ;
- en cas de réservation concurrente, le verrou `SELECT … FOR UPDATE` garantit qu'un seul gagnant, l'autre reçoit 409 ;
- un même patient ne peut pas avoir deux RDV qui se chevauchent (409) ;
- TELECONSULTATION exige un médecin avec `teleconsultation = true` (400) ;
- URGENCE : premier créneau libre d'un urgentiste dans les 2 h, sinon créneau `hors_planning` ;
- impossible d'annuler ou de modifier un RDV passé (409).

Le seed crée les créneaux des **14 prochains jours** (30 min, 8 h–17 h, jours ouvrés) au démarrage.
**Statut de l'ambulance** : il est calculé à la lecture à partir de l'âge de la mission (0–20 s DEMANDEE,
20–60 s ENGAGEE, 1–3 min SUR_PLACE, 3–6 min EN_TRANSPORT, puis ARRIVEE_HOPITAL). Ce calcul est
déterministe et ne nécessite aucun job de fond.

### S3 — `dashboard_db`

| Table | Colonnes principales |
|---|---|
| `service_hospitalier` | `id`, `code` (CARDIO, PNEUMO, GERIATRIE, URGENCES, MED_INTERNE), `nom`, `etage`, `capacite_lits` |
| `patient_clinique` | `id` PK (IUP), `nom`, `prenom`, `date_naissance`, `sexe`, `service_id`, `pathologies` TEXT[], `niveau_risque`, `medecin_referent_id` |
| `alerte` | `id` UUID, `patient_id`, `type`, `priorite`, `niveau_risque`, `score_news2`, `message`, `source`, `horodatage`, `acquittee`, `workflow_id`, `fiche_intervention` JSONB |
| `traitement` | `id`, `patient_id`, `medicament`, `posologie`, `date_debut`, `date_fin`, `prescripteur_id` |
| `compte_rendu` | `id`, `patient_id`, `teleconsultation_id`, `auteur_id`, `notes`, `decision`, `duree_secondes`, `date` |
| `historique_niveau_risque` | `id`, `patient_id`, `ancien`, `nouveau`, `motif`, `date` |

**DataLoaders**, un par requête GraphQL :
- `patientParId` et `alertesParPatient` (SQL `WHERE patient_id = ANY($1)`) ;
- `constantesParPatient` : **un** appel gRPC `ObtenirDernieresMesures` pour tout le lot ;
- `rdvParPatient` : **un** `GET /api/rendez-vous?patientIds=…` ;
- `tlcParPatient` : **un** `GET …/teleconsultations?patientIds=…`.

Une liste de 10 patients avec constantes, RDV et téléconsultations coûte ainsi 4 appels sortants au lieu de 31.
Si une source est indisponible, son champ renvoie `null` et une entrée `errors` partielle :
la réponse reste exploitable (*graceful degradation*).

### S4 — `telemetrie_db`

| Table | Colonnes principales |
|---|---|
| `mesure` | `id` BIGSERIAL, `patient_id`, `capteur_id`, `horodatage`, les 9 constantes, `score_news2`, `niveau_risque` · index (`patient_id`, `horodatage DESC`) |
| `alerte` | `id` UUID, `patient_id`, `type`, `priorite`, `niveau_risque`, `score_news2`, `message`, `horodatage` |

En mémoire : un **bus pub/sub asyncio** (une file par abonné) alimente `SuivreConstantes` et
`SurveillerAlertes`. La dernière mesure de chaque patient est gardée en cache.

**NEWS2 simplifié** (barème officiel du Royal College of Physicians, échelle SpO₂ n°1) :

| Paramètre | 3 | 2 | 1 | 0 | 1 | 2 | 3 |
|---|---|---|---|---|---|---|---|
| FR (/min) | ≤ 8 | | 9–11 | 12–20 | | 21–24 | ≥ 25 |
| SpO₂ (%) | ≤ 91 | 92–93 | 94–95 | ≥ 96 | | | |
| O₂ supplémentaire | | oui = 2 | | non | | | |
| TAS (mmHg) | ≤ 90 | 91–100 | 101–110 | 111–219 | | | ≥ 220 |
| FC (/min) | ≤ 40 | | 41–50 | 51–90 | 91–110 | 111–130 | ≥ 131 |
| Conscience | | | | A | | | C/V/P/U = 3 |
| Température (°C) | ≤ 35,0 | | 35,1–36,0 | 36,1–38,0 | 38,1–39,0 | ≥ 39,1 | |

- **Niveaux** : VERT (0–4), **ORANGE (≥ 5)**, **ROUGE (≥ 7)**.
- **Seuils critiques**, détection immédiate et indépendante du score (le niveau passe à ROUGE, priorité CRITIQUE) :
  - **CRISE_CARDIAQUE** : FC ≥ 150 ou ≤ 40, ou TAS ≤ 80 avec FC ≥ 130 ;
  - **DETRESSE_RESPIRATOIRE** : SpO₂ ≤ 85 ou FR ≥ 30 ;
  - **CHUTE** : drapeau de l'accéléromètre (pic ≥ 2,5 g).
- **Anti-rafale** :
  - une alerte de score n'est émise que sur un **changement de niveau à la hausse** (VERT→ORANGE, ORANGE→ROUGE) ;
  - une alerte critique est émise au plus une fois par minute, par patient et par type.

**Capteur virtuel** : 1 mesure/s par patient suivi (P001, P002, P005, P007 par défaut), avec du
bruit gaussien. Ses scénarios se pilotent par HTTP : `POST :8090/scenarios {patientId, scenario}`.
- `normal`
- `tachycardie` : FC qui monte à 125–135 → ORANGE
- `desaturation` : SpO₂ qui baisse de 1 point toutes les 4 s, de 97 à 84 → ORANGE puis ROUGE
- `crise_cardiaque` : FC 165, TAS 85, SpO₂ 90 → ROUGE et CRITIQUE immédiatement
- `chute` : pic d'accélération, puis FC élevée

### S5 — `teleconsultation_db`

| Table | Colonnes principales |
|---|---|
| `teleconsultation` | `id` PK (TLC-000001), `patient_id`, `medecin_id`, `rdv_id`, `motif`, `statut`, `cree_le`, `debut`, `fin`, `duree_secondes`, `notes`, `decision`, `workflow_id`, `idempotency_key` UNIQUE |

**Machine à états** (testée unitairement) :
- `PLANIFIEE → EN_COURS` : quand le 2ᵉ participant rejoint la salle ;
- `EN_COURS → TERMINEE` : par `/terminer` ;
- `PLANIFIEE → TERMINEE` : par `/terminer`, durée = 0 ;
- toute autre transition renvoie 409.

L'état des salles (participants par rôle) est gardé **en mémoire**, car il est éphémère par nature.
**Constantes** : `VITALS_SOURCE=grpc|simulator`. En mode `grpc`, si le stream gRPC tombe, le service
**bascule automatiquement sur le simulateur** et l'événement le signale (`source`).

### IA locale : brouillon de compte rendu (ajout de la phase 6)

À la fin d'une téléconsultation, un modèle de langage **local** (Ollama, `qwen2.5:3b`, dans le
compose) structure les notes rapides du médecin et le résumé des constantes de l'appel en
**brouillon** de compte rendu : motif, constatations, conduite à tenir.
- **L'IA assiste, elle ne décide pas** : la décision (RAS, consultation, ambulance) reste un choix explicite du médecin.
- **Confidentialité** : modèle local, donc aucune donnée de santé ne sort de la plateforme, et aucune identité nominative n'est placée dans le prompt.
- **Sortie JSON imposée par schéma** ; si le modèle est indisponible ou que sa réponse sort du schéma, un brouillon de secours est produit par un modèle de texte.
- **Traçabilité** : `notesAssisteesIa` indique si le compte rendu final vient d'un brouillon IA relu.
- **Choix du mode codé pour l'orchestration** : un workflow d'urgence doit être prévisible, testable
  et traçable. L'IA est employée là où elle apporte un gain sans risque : la rédaction assistée.

### Orchestrateur — `orchestrateur_db`

| Table | Colonnes principales |
|---|---|
| `workflow` | `id` (WF-A-…, WF-B-…), `type` (A/B), `correlation_id`, `patient_id`, `statut` (EN_COURS, EN_ATTENTE, TERMINE, TERMINE_AVEC_AVERTISSEMENTS, ECHEC, COMPENSE), `declencheur` JSONB (alerte gRPC), `contexte` JSONB (résultats intermédiaires), `debut`, `fin` |
| `etape_workflow` | `id`, `workflow_id`, `ordre`, `code`, `libelle`, `protocole` (GRPC/SOAP/REST/GRAPHQL/WS), `statut` (EN_ATTENTE, EN_COURS, SUCCES, ECHEC, IGNOREE, COMPENSEE), `tentatives`, `debut`, `fin`, `requete_resume`, `reponse_resume`, `erreur` |

Le client web suit l'avancement par **SSE** (`/orchestrator/workflows/flux`) et peut aussi
interroger `GET /orchestrator/workflows`.

### Auth — `auth_db`

`utilisateur` (`id`, `username` UNIQUE, `password_hash` bcrypt, `role`, `patient_id`, `medecin_id`,
`nom_affiche`, `actif`) et `client_service` (`client_id`, `secret_hash`, `role` = SYSTEME).

---

## 8. Workflows orchestrés

### Politique d'erreur commune

| Type d'erreur | Exemples | Réaction |
|---|---|---|
| **Transitoire** | timeout, connexion refusée, HTTP 5xx, gRPC `UNAVAILABLE` | **retry** : 3 tentatives, backoff exponentiel 0,5 s → 1 s → 2 s. Les clés d'idempotence (`Idempotency-Key`, `referenceExterne`) rendent ces retries sans danger. |
| **Métier** | SOAP Fault, HTTP 4xx | pas de retry ; la règle de l'étape s'applique : bloquer, continuer en mode dégradé, ou compenser |

Chaque étape est **persistée** avec son statut, ses tentatives et un extrait de la requête et
de la réponse, puis **journalisée en JSON** :
`{"correlationId":…, "workflowId":…, "etape":…, "statut":…, "dureeMs":…}`.

**Déclenchement** : l'orchestrateur garde un abonnement gRPC `SurveillerAlertes(niveau_minimum = ORANGE)`
et se reconnecte automatiquement en backoff si S4 redémarre.
- **ROUGE → workflow A**.
- **ORANGE → workflow B**.
- **Déduplication** : un patient a au plus **un workflow actif**. Si une alerte ROUGE arrive alors
  qu'un workflow B est en cours, le workflow B est **escaladé** vers le workflow A, qui reprend à son étape 3.

Les workflows peuvent aussi être lancés **manuellement** par `POST /orchestrator/workflows`
(ADMIN ou MEDECIN), ce qui aide pour la démo et les tests.

### Workflow A : alerte d'urgence à domicile

```mermaid
sequenceDiagram
  autonumber
  participant S4 as S4 Télémétrie (gRPC)
  participant O as Orchestrateur
  participant S1 as S1 DPI/CNAM (SOAP)
  participant S2 as S2 Portail (REST)
  participant S3 as S3 Dashboard (GraphQL)
  S4-)O: stream Alerte ROUGE (CRISE_CARDIAQUE, P001)
  O->>O: crée WF-A, correlationId
  par Contexte assurance
    O->>S1: consulterHistorique(P001, J-365, J)
    S1-->>O: actes certifiés + ALD
  and
    O->>S1: verifierDroitsCNAM(P001, TS-SMUR)
    S1-->>O: droits ouverts, taux 100 % (ALD)
  end
  O->>S2: POST /api/ambulances/dispatch (P1)
  S2-->>O: 201 AMB-000003, ENGAGEE
  O->>S2: POST /api/rendez-vous {type: URGENCE}
  S2-->>O: 201 RDV urgentiste
  O->>S3: mutation ajouterAlerte(fiche d'intervention enrichie)
  S3-->>O: Alerte
  S3-)S3: subscription nouvelleAlerte → dashboard médecin
  O->>S1: emettreFeuilleDeSoins(P001, [TS-SMUR, K-ECG], M004, ref=WF-A-…)
  S1-->>O: FS-2026-000042
  O->>O: WF-A TERMINE
```

| # | Étape | Si l'étape échoue |
|---|---|---|
| 1 | Réception alerte gRPC | — (c'est le déclencheur) |
| 2a | `consulterHistorique` | retry, puis on **continue** sans antécédents (avertissement) |
| 2b | `verifierDroitsCNAM` | Fault `DROITS_FERMES` : on **continue**, car l'**urgence vitale prime**. La prise en charge est notée « non garantie » et l'étape 5 est sautée (régularisation administrative). |
| 3a | Dispatch ambulance | retry, puis **ÉCHEC CRITIQUE** : le workflow s'arrête en ECHEC, une alerte « ambulance non engagée, appeler le SAMU 190 » est poussée sur le dashboard, et l'admin est alerté |
| 3b | RDV URGENCE | retry, puis on **continue** : l'ambulance n'est **jamais annulée** à cause d'un RDV |
| 4 | `ajouterAlerte` | retry, puis on continue (l'alerte brute est déjà dans S4) |
| 5 | `emettreFeuilleDeSoins` | retry (idempotent), puis la feuille est **« à régulariser »** (avertissement) |

### Workflow B : pré-alerte et téléconsultation

```mermaid
sequenceDiagram
  autonumber
  participant S4 as S4 Télémétrie (gRPC)
  participant O as Orchestrateur
  participant S1 as S1 DPI/CNAM (SOAP)
  participant S2 as S2 Portail (REST)
  participant S5 as S5 Téléconsultation
  participant S3 as S3 Dashboard (GraphQL)
  actor M as Médecin
  actor P as Patient
  S4-)O: stream Alerte ORANGE (NEWS2 = 5, P002)
  O->>S1: verifierDroitsCNAM(P002, TLC)
  S1-->>O: couvert, 80 %
  O->>S2: POST /api/rendez-vous {type: TELECONSULTATION, médecin référent}
  S2-->>O: 201 RDV
  O->>S5: POST /teleconsultation/api/teleconsultations {rdvId, workflowId}
  S5-->>O: 201 TLC-000012 + liens
  S5-)M: notification teleconsultation-planifiee (lien médecin)
  S5-)P: notification teleconsultation-planifiee (lien patient)
  Note over O: WF-B EN_ATTENTE (fin de l'appel)
  M->>S5: join (SignalR)
  P->>S5: join (SignalR) → EN_COURS
  Note over M,P: WebRTC P2P + événements vitals (gRPC SuivreConstantes)
  M->>S5: POST /terminer {notes, decision}
  S5-)O: webhook teleconsultation-terminee
  alt decision = CONSULTATION_PRESENTIELLE
    O->>S2: POST /api/rendez-vous {PRESENTIEL}
  else decision = AMBULANCE
    O->>O: bascule sur le workflow A à partir de l'étape 3
  else RAS
    O->>O: rien
  end
  O->>S1: emettreFeuilleDeSoins(P002, [TLC], M002)
  O->>S3: mutation ajouterCompteRendu(notes, durée, décision)
  O->>O: WF-B TERMINE
```

| # | Étape | Si l'étape échoue |
|---|---|---|
| 1 | Réception alerte ORANGE | — |
| 1 bis | *(ajout phase 7)* `ajouterAlerte` ORANGE (GraphQL) : la pré-alerte apparaît dans le flux temps réel du médecin, et le médecin traitant est choisi s'il pratique la téléconsultation (REST) | on continue |
| 2 | `verifierDroitsCNAM(TLC)` | Fault `ACTE_NON_COUVERT` (P005) ou `DROITS_FERMES` : la téléconsultation n'est pas prise en charge, donc on **réoriente vers un RDV PRESENTIEL** et le workflow s'arrête (TERMINE_AVEC_AVERTISSEMENTS) |
| 3 | RDV TELECONSULTATION | 409 : on essaie le créneau libre suivant (3 essais) ; sinon ÉCHEC |
| 4 | Création de la téléconsultation | retry, puis **COMPENSATION** : annulation du RDV de l'étape 3 (`DELETE`), statut COMPENSE |
| 5 | Attente de la fin de l'appel | timeout de 2 h : workflow ÉCHEC (« appel non réalisé »), RDV conservé |
| 5' | Suite selon la décision | PRESENTIEL : retry, sinon avertissement. AMBULANCE : un sous-workflow A est créé (lié, même correlationId). |
| 6 | `emettreFeuilleDeSoins(TLC)` | sautée si durée = 0 (aucun acte réalisé) ; retry, sinon « à régulariser » |
| 7 | `ajouterCompteRendu` | retry, puis avertissement |

---

## 9. Flux temps réel vers le navigateur

| Besoin | Chemin |
|---|---|
| Alertes en direct (médecin) | S4 → orchestrateur → **GraphQL `ajouterAlerte`** → subscription `nouvelleAlerte` (graphql-ws) → dashboard |
| Courbes des constantes (médecin) | S4 `SuivreConstantes` → orchestrateur → **SSE** `/orchestrator/flux/constantes/{patientId}` |
| Constantes pendant l'appel | S4 `SuivreConstantes` → S5 → événement SignalR `vitals` |
| Avancement des workflows (admin) | orchestrateur → SSE `/orchestrator/workflows/flux` |
| Santé des services (admin) | `GET /orchestrator/sante`, qui agrège les `/health` des 7 composants et le health-check gRPC standard |

Le gRPC n'est pas exposé en gRPC-Web : ce serait un proxy Envoy de plus, pour un gain pédagogique faible.
L'orchestrateur joue le rôle d'**adaptateur de protocole** (gRPC → SSE). C'est un pattern SOA classique, et
il est défendable devant le jury.

---

## 10. Stratégie de tests

| Niveau | Outil | Contenu |
|---|---|---|
| Unitaires S1 | JUnit 5 | calcul de remboursement : 80/50/100 %, plafond, ALD, arrondis ; faults ; idempotence |
| Unitaires S2 | pytest | règles de réservation : conflit, chevauchement, passé, URGENCE ; pagination ; statut ambulance |
| Unitaires S3 | Vitest | résolveurs, filtres, DataLoader (vérifie 1 appel par lot) |
| Unitaires S4 | pytest | barème NEWS2 (cas limites), seuils critiques, anti-rafale |
| Unitaires S5 | Vitest | machine à états, durée, salle (2 max, 1 par rôle) |
| Intégration orchestrateur | pytest + mocks (respx, zeep transport mocké, faux serveur gRPC) | workflows A et B : nominal, retry, compensation, escalade B → A |
| Intégration réelle (API) | collection Postman exécutée par newman, à travers la Gateway | 54 requêtes, 87 assertions : JWT, isolation, SOAP Faults, 409, DataLoader, workflows |
| Intégration réelle (navigateur) | Playwright (Chromium) sur `docker compose` | 29 vérifications : workflow A déclenché par le capteur, alertes temps réel, courbes SSE, **appel WebRTC réel** entre deux navigateurs, rendez-vous |
| Contrats | ce document (§ 11) et tests de conformité de chaque service | proto compile, XSD et WSDL cohérents, OpenAPI, SDL et AsyncAPI valides |
| Manuels | `.http`, Postman, grpcurl | toutes les opérations |

*(Phase 10 : l'intégration réelle prévue en pytest a été réalisée avec newman et Playwright, qui testent la
plateforme telle que l'utilisent un client API et un navigateur. Tous les tests unitaires se lancent
avec Docker seul : `scripts/tester-tout.sh`.)*

---

## 11. Validation des contrats (exécutée en phase 1)

| Contrat | Outil | Résultat |
|---|---|---|
| `telemetrie.proto` | `protoc` (grpcio-tools) | compilé, stubs Python générés, 5 RPC (1 client-stream, 2 server-stream, 2 unaires) |
| `dpi-cnam.xsd` | lxml `XMLSchema` | compilé ; 4 requêtes d'exemple valides ; 2 requêtes invalides correctement rejetées |
| `dpi-cnam.wsdl` | lxml + contrôle des références | 10 messages, 4 opérations, binding complet, toutes les parts résolues dans l'XSD |
| `portail-rdv.openapi.yaml` | openapi-spec-validator | OpenAPI 3.1 valide, 10 chemins, 14 opérations |
| `teleconsultation.openapi.yaml` | openapi-spec-validator | OpenAPI 3.1 valide, 4 chemins, 5 opérations |
| `dashboard.graphql` | graphql-js `buildSchema` + `validateSchema` | 0 erreur ; la requête « fiche patient complète » est valide |
| `teleconsultation.asyncapi.yaml` | @asyncapi/parser 3 | AsyncAPI 3.0.0 : 0 erreur, 0 avertissement, 2 canaux, 11 opérations |
