# Service 5 : Téléconsultation vidéo (WebRTC + SignalR) et brouillon de compte rendu par IA locale

Le service gère la ressource **téléconsultation** (REST) et la **signalisation WebRTC** (SignalR)
qui permet au médecin et au patient d'établir un appel vidéo **pair-à-pair**. Pendant l'appel, il
pousse les **constantes vitales du patient** issues du service 4 (gRPC). À la fin de l'appel, un
**modèle de langage local** propose un **brouillon de compte rendu**, que le médecin relit et valide.

**Stack** : **C# 14 / .NET 10 LTS**, ASP.NET Core (minimal API), **SignalR**, Grpc.Net.Client (client généré
du `.proto` au build), Npgsql (PostgreSQL) ; Ollama (modèle `qwen2.5:3b`). Tests : xUnit v3.

> **Pourquoi C# ?** Le cahier des charges proposait Node.js « sauf justification ». Ce service est écrit en
> C# pour ajouter un **quatrième écosystème** à la plateforme (Java, Python, Node.js, .NET) : c'est la
> démonstration la plus directe de l'interopérabilité promise par la SOA. Le service parle les mêmes contrats
> que la version Node.js d'origine (même OpenAPI, mêmes messages AsyncAPI, même schéma de base) : la Gateway,
> l'orchestrateur, le tableau de bord GraphQL et le client web n'ont vu qu'un changement de transport temps réel
> (Socket.IO → SignalR). La version Node.js reste consultable dans l'historique git (premier commit).

## Pourquoi WebRTC + SignalR ?

| Besoin | Réponse |
|---|---|
| Vidéo et audio temps réel, à faible latence | **WebRTC pair-à-pair** : le flux média circule directement entre les deux navigateurs, **jamais par le serveur**. C'est moins de latence, aucune charge serveur, et la confidentialité des images médicales |
| Mise en relation des deux navigateurs (échange SDP et ICE) | **SignalR sur WebSocket** : canal bidirectionnel persistant ; le serveur ne fait que **relayer** la signalisation |
| Constantes poussées pendant l'appel | le même hub : événement `vitals` environ 1 fois par seconde |
| Cycle de vie de la ressource (créer, consulter, terminer) | **REST**, avec un contrat OpenAPI |

SignalR est la bibliothèque temps réel d'ASP.NET Core : **hubs** (méthodes appelées par le client, avec valeur de
retour), **groupes** (une salle = un groupe `tlc:<id>`, un utilisateur = un groupe `user:<id>`), reconnexion
automatique côté client, protocole de hub JSON documenté. Client navigateur : `@microsoft/signalr`.

```
 Navigateur médecin ◄══════ audio / vidéo P2P (WebRTC, SRTP) ══════► Navigateur patient
        │  ▲                                                               │  ▲
 offre  │  │ réponse / ICE / vitals                           réponse/ICE  │  │ offre / vitals
        ▼  │                                                               ▼  │
   ┌──────────────── Service 5 (hub SignalR /teleconsultation/hubs/salle) ─────┐
   │  relais de signalisation  ·  2 participants max (1 par rôle)  ·  vitals    │
   └──────────────┬───────────────────────────────────────────────┬────────────┘
                  │ gRPC SuivreConstantes (server streaming)       │ webhook fin d'appel
                  ▼                                                ▼
          Service 4 Télémétrie                               Orchestrateur (workflow B)
```

- **Traversée de NAT** : STUN public par défaut (`stun:stun.l.google.com:19302`). Un TURN (coturn) est
  optionnel, via `TURN_URL`, `TURN_USERNAME` et `TURN_CREDENTIAL`, pour les réseaux très restrictifs.

## Contrats

- REST : [`contracts/rest/teleconsultation.openapi.yaml`](../../contracts/rest/teleconsultation.openapi.yaml)
- Événements : [`contracts/asyncapi/teleconsultation.asyncapi.yaml`](../../contracts/asyncapi/teleconsultation.asyncapi.yaml) (AsyncAPI 3.0, version 2.0.0 : SignalR)
- gRPC : [`contracts/grpc/telemetrie.proto`](../../contracts/grpc/telemetrie.proto) : le client C# est **généré au build** (Grpc.Tools), depuis le même fichier que le serveur Python

Les tests valident les réponses REST **et chaque événement SignalR reçu** contre les schémas de ces
contrats (petit validateur JSON Schema dans `tests/Contrats.cs`, qui lit les YAML).

### REST (sous `/teleconsultation`, sans réécriture par la Gateway)

| Méthode | Chemin | Rôle |
|---|---|---|
| POST | `/api/teleconsultations` | créer, statut PLANIFIEE ; renvoie `lienPatient` et `lienMedecin` ; `Idempotency-Key` |
| GET | `/api/teleconsultations` | filtres `patientId`, `patientIds` (lot CSV, pour le DataLoader GraphQL), `medecinId`, `statut` |
| GET | `/api/teleconsultations/{id}` | consulter |
| POST | `/api/teleconsultations/{id}/terminer` | `{ notes, decision, notesAssisteesIa }` : TERMINEE, durée calculée, `call-ended`, webhook |
| POST | `/api/teleconsultations/{id}/brouillon-compte-rendu` | `{ notes }` : brouillon proposé par l'IA locale |
| GET | `/health` | base, source des constantes, IA, salles actives |

Erreurs au format **RFC 9457** (`application/problem+json`, avec `correlationId`).

### SignalR (hubs sous `/teleconsultation/hubs`)

| Hub | Client → serveur (`invoke`) | Serveur → client (`on`) |
|---|---|---|
| `/salle` | `join({ teleconsultationId })` → accusé `{ ok, … }`, `signal({ type: offer\|answer\|ice, sdp?, candidate? })`, `leave()`, `identite()` | `joined`, `peer-joined`, `signal { …, de }`, `peer-left`, `call-ended`, `vitals`, `erreur` |
| `/notifications` | `identite()` | `teleconsultation-planifiee { lien }`, `teleconsultation-terminee` |

```ts
// Navigateur (client-web/src/hooks/useSalle.ts)
const c = new HubConnectionBuilder()
  .withUrl('/teleconsultation/hubs/salle', { accessTokenFactory: () => jeton, transport: HttpTransportType.WebSockets })
  .withAutomaticReconnect().build();
c.on('vitals', (m) => …);
await c.start();
const accuse = await c.invoke('join', { teleconsultationId: 'TLC-000012' });
```

**Authentification** : le client SignalR envoie le JWT en `Authorization: Bearer` à la négociation
(`POST …/negotiate`) puis dans `?access_token=` à l'ouverture du WebSocket (un navigateur ne peut pas ajouter
d'en-tête à un WebSocket). La Gateway le contrôle (`auth_request`), puis le service le **revérifie** : 401 sans
jeton valide, 403 pour un rôle autre que MEDECIN ou PATIENT, **dès la négociation**. Le rôle et l'identifiant
viennent uniquement du JWT, jamais du message.

## Règles métier

- **Cycle de vie** (`src/Domaine/Teleconsultation.cs`, logique pure) :
  - `PLANIFIEE → EN_COURS` dès que le 2e participant entre dans la salle ;
  - `EN_COURS → TERMINEE` par `/terminer`. La durée est calculée depuis l'entrée en EN_COURS ; elle vaut 0 si le patient n'est jamais venu ;
  - toute autre transition donne 409.
- **Salle** (`src/TempsReel/RegistreSalles.cs`) : 2 participants au maximum, **un par rôle** (`ROLE_DEJA_PRIS`).
  Un participant ne peut entrer que dans **sa** téléconsultation (`NON_AUTORISE`). Si le même utilisateur se
  reconnecte (page rechargée), l'ancienne connexion est évincée.
- **Le médecin est l'initiateur** : lui seul peut émettre l'offre SDP (`SIGNAL_INVALIDE` sinon).
- **Constantes** (`src/Constantes/`) :
  - abonnement gRPC `SuivreConstantes` au patient dès l'ouverture de la salle (jeton de service SYSTEME et corrélation en métadonnées) ;
  - si le service 4 tombe, **bascule automatique sur le simulateur** (`source: "simulator"`, à afficher comme données simulées), puis **retour au gRPC** dès qu'il revient (nouvel essai toutes les 15 s) ;
  - un **résumé** de l'appel (min/max, NEWS2 maximal) est enregistré (colonne JSONB).
- **Webhook** vers l'orchestrateur à la fin d'une téléconsultation rattachée à un workflow : asynchrone
  (le médecin n'attend pas), 3 tentatives (0,5 s, 1 s, 2 s), corrélation propagée.

## Sécurité

- **JWT HS256** vérifiés avec la cryptographie de la bibliothèque standard .NET (`src/Identite.cs`) :
  HMAC-SHA256, comparaison **en temps constant**, algorithme imposé (refus de `alg: none`), émetteur, audience et
  expiration contrôlés (30 s de tolérance d'horloge). Aucune dépendance externe : la bibliothèque IdentityModel
  a été écartée car sa dépendance `Microsoft.Bcl.Cryptography` portait une vulnérabilité connue (avis
  GHSA-jhxf-6qff-p2jg) dont le correctif avait moins de deux semaines.
- **Droits** : un patient ne voit que ses téléconsultations, un médecin celles qui lui sont attribuées ; seul le
  médecin attribué (ou un service, ou l'administrateur) termine l'appel ou demande un brouillon.
- **Image Docker** : runtime ASP.NET seul (sans SDK), utilisateur non privilégié ; la sonde de santé est le
  binaire lui-même (`--sonde`), l'image n'embarquant pas curl.

## Brouillon de compte rendu par IA locale

**Principe : l'IA assiste la rédaction, elle ne décide rien.**

```
notes rapides du médecin + résumé des constantes de l'appel
        │
        ▼
Ollama (modèle local qwen2.5:3b), sortie JSON imposée par schéma
        │   { motif, constatations, conduiteATenir }
        ▼
le médecin relit, corrige, CHOISIT lui-même la décision, puis valide (/terminer)
```

| Garde-fou | Mise en œuvre |
|---|---|
| Confidentialité | modèle **local** : les données de santé ne quittent jamais la plateforme. Le prompt ne contient **aucune identité nominative** (vérifié par un test) |
| Pas d'invention | consignes explicites : n'inventer aucun symptôme, antécédent ni traitement ; pas de diagnostic définitif |
| Sortie exploitable | « structured outputs » d'Ollama : la réponse doit respecter un **schéma JSON**, sinon elle est rejetée |
| Pas de décision automatique | l'IA ne propose pas RAS / CONSULTATION / AMBULANCE : ce choix déclenche un workflow et revient au médecin |
| Rien n'est enregistré automatiquement | le brouillon n'est qu'une proposition ; seul `/terminer` enregistre le texte validé |
| Traçabilité | `notesAssisteesIa: true` si le texte final vient d'un brouillon IA relu |
| Disponibilité | IA absente, trop lente (> 90 s) ou réponse hors schéma : **brouillon de secours** par modèle de texte (`source: MODELE_TEXTE`), sans erreur pour le médecin |
| Données simulées | si une partie des constantes vient du simulateur, le brouillon le signale |

**Mesures réelles** (processeur seul, VM Docker de 8 Go, modèle `qwen2.5:3b`) :

| Situation | Durée |
|---|---|
| 1er brouillon (chargement du modèle en mémoire) | ≈ 45 s |
| brouillons suivants (modèle gardé en mémoire 30 min) | **11 à 15 s** |
| Mémoire utilisée par Ollama, modèle chargé | 2,3 Go |

## Variables d'environnement

| Variable | Défaut | Rôle |
|---|---|---|
| `PORT` | `3000` | HTTP et WebSocket |
| `DATABASE_URL` | *(absente)* | `teleconsultation_db` (`postgresql://…`) ; si elle est absente, le dépôt est en mémoire |
| `DEMO_DONNEES` | `true` | crée 2 téléconsultations de démo si la base est vide |
| `URL_PUBLIQUE` | `http://localhost:8080` | base des liens patient et médecin (Gateway) |
| `VITALS_SOURCE` | `grpc` | `grpc` ou `simulator` |
| `TELEMETRIE_ADDR` | `localhost:50051` | service 4 |
| `OLLAMA_URL` | *(absente)* | IA locale ; si elle est absente, brouillon par modèle de texte |
| `OLLAMA_MODELE` | `qwen2.5:3b` | modèle Ollama (ex. `llama3.2:3b`, `qwen3:4b`) |
| `OLLAMA_DELAI_MS` | `90000` | délai maximal de génération |
| `ORCHESTRATEUR_CALLBACK_URL` | *(absente)* | webhook de fin d'appel |
| `STUN_URL`, `TURN_URL`, `TURN_USERNAME`, `TURN_CREDENTIAL` | STUN Google | serveurs ICE |
| `JWT_SECRET` | *(absente)* | secret partagé ; absent : authentification désactivée (développement) |
| `LOG_LEVEL` | `info` | journaux JSON (`debug`, `info`, `warn`, `error`) |

**Mode développement** (sans `JWT_SECRET`) : le client se déclare dans l'URL du hub,
`/teleconsultation/hubs/salle?role=MEDECIN&utilisateur=M002` (pas `id`, réservé par SignalR).

## Organisation du code

```
services/teleconsultation/
├── global.json                    # SDK .NET 10 + exécuteur de tests Microsoft.Testing.Platform
├── Dockerfile                     # sdk:10.0.404 → aspnet:10.0.15, utilisateur non privilégié
├── src/
│   ├── Program.cs                 # point d'entrée (et --sonde pour le HEALTHCHECK)
│   ├── Application.cs             # assemblage : DI, Kestrel, SignalR, intergiciels
│   ├── Api/Routes.cs              # API REST, corrélation, journal d'accès, RFC 9457, contrôle JWT
│   ├── TempsReel/                 # hubs SignalR (salle, notifications), registre des salles
│   ├── Domaine/Teleconsultation.cs # modèle et cycle de vie (logique pure)
│   ├── ServiceTeleconsultations.cs # règles applicatives (création, fin, brouillon, webhook)
│   ├── Constantes/                # source gRPC, simulateur, gestionnaire de flux avec repli
│   ├── Brouillon/Redaction.cs     # IA locale (Ollama) et modèle de texte de secours
│   ├── Depot/Depots.cs            # PostgreSQL (Npgsql) et mémoire
│   ├── Identite.cs                # JWT HS256, droits, jeton de service
│   └── Webhook.cs, Journal.cs, Json.cs, Config.cs, Erreurs.cs
└── tests/                         # xUnit v3 (42 tests)
```

## Lancement

```bash
docker compose up --build -d teleconsultation ollama ollama-init
# Le premier démarrage télécharge le modèle (~2 Go), une seule fois (volume modeles-ollama).
```

Sans Docker (SDK .NET 10 installé) : `dotnet run --project src` (dépôt en mémoire, authentification désactivée).

## Tests

```bash
dotnet test --project tests/Teleconsultation.Tests.csproj     # 42 tests (xUnit v3)
```

Sans rien installer (Docker seul), depuis la racine du dépôt : `./scripts/tester-tout.sh teleconsultation`.

| Fichier | Contenu |
|---|---|
| `CycleDeVieTests.cs` | transitions, durée, durée nulle, transitions interdites, traçabilité IA |
| `ApiTests.cs` | création, liens, idempotence, validation, lot de patients, fin (200 puis 409), **webhook avec nouvelle tentative**, toutes les opérations du contrat exposées, réponses conformes à l'OpenAPI |
| `SignalisationTests.cs` | vrais clients SignalR (WebSocket) : entrée en salle, passage EN_COURS, refus (identité, intrus, rôle pris, inconnue, terminée), éviction de l'ancienne connexion, **relais offre/réponse/ICE**, offre du patient refusée, **vitals**, **bascule vers le simulateur puis retour au gRPC**, `peer-left` (déconnexion et départ), `call-ended` et résumé enregistré, notifications. **Chaque événement est validé contre l'AsyncAPI** |
| `SecuriteTests.cs` | 401 / 403 en REST et dès la négociation SignalR ; jetons expirés, falsifiés, d'un autre émetteur ou `alg: none` refusés ; droits patient / médecin ; jeton de service SYSTEME accepté |
| `BrouillonTests.cs` | Ollama factice : schéma imposé, consignes, constantes transmises, **aucune identité nominative envoyée** ; réponse hors schéma ou IA injoignable : brouillon de secours ; règles d'accès |
| `GrpcTests.cs` | client `SuivreConstantes` contre un **vrai serveur gRPC** ASP.NET Core (flux, conversion, corrélation, jeton de service, indisponibilité) |
