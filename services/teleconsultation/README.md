# Service 5 : Téléconsultation vidéo (WebRTC + WebSocket) et brouillon de compte rendu par IA locale

Le service gère la ressource **téléconsultation** (REST) et la **signalisation WebRTC** (Socket.IO)
qui permet au médecin et au patient d'établir un appel vidéo **pair-à-pair**. Pendant l'appel, il
pousse les **constantes vitales du patient** issues du service 4 (gRPC). À la fin de l'appel, un
**modèle de langage local** propose un **brouillon de compte rendu**, que le médecin relit et valide.

**Stack** : Node.js 22, Express 5, Socket.IO 4, @grpc/grpc-js, PostgreSQL ; Ollama (modèle `qwen2.5:3b`).

## Pourquoi WebRTC + WebSocket ?

| Besoin | Réponse |
|---|---|
| Vidéo et audio temps réel, à faible latence | **WebRTC pair-à-pair** : le flux média circule directement entre les deux navigateurs, **jamais par le serveur**. C'est moins de latence, aucune charge serveur, et la confidentialité des images médicales |
| Mise en relation des deux navigateurs (échange SDP et ICE) | **WebSocket (Socket.IO)** : canal bidirectionnel persistant ; le serveur ne fait que **relayer** la signalisation |
| Constantes poussées pendant l'appel | le même WebSocket : événement `vitals` environ 1 fois par seconde |
| Cycle de vie de la ressource (créer, consulter, terminer) | **REST**, avec un contrat OpenAPI |

```
 Navigateur médecin ◄══════ audio / vidéo P2P (WebRTC, SRTP) ══════► Navigateur patient
        │  ▲                                                               │  ▲
 offre  │  │ réponse / ICE / vitals                           réponse/ICE  │  │ offre / vitals
        ▼  │                                                               ▼  │
   ┌───────────────────── Service 5 (Socket.IO /salle) ────────────────────────┐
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
- Événements : [`contracts/asyncapi/teleconsultation.asyncapi.yaml`](../../contracts/asyncapi/teleconsultation.asyncapi.yaml) (AsyncAPI 3.0)

Les tests valident les réponses REST **et chaque événement Socket.IO reçu** contre les schémas de ces
contrats (ajv, JSON Schema 2020-12).

### REST (sous `/teleconsultation`, sans réécriture par la Gateway)

| Méthode | Chemin | Rôle |
|---|---|---|
| POST | `/api/teleconsultations` | créer, statut PLANIFIEE ; renvoie `lienPatient` et `lienMedecin` ; `Idempotency-Key` |
| GET | `/api/teleconsultations` | filtres `patientId`, `patientIds` (lot CSV, pour le DataLoader GraphQL), `medecinId`, `statut` |
| GET | `/api/teleconsultations/{id}` | consulter |
| POST | `/api/teleconsultations/{id}/terminer` | `{ notes, decision, notesAssisteesIa }` : TERMINEE, durée calculée, `call-ended`, webhook |
| POST | `/api/teleconsultations/{id}/brouillon-compte-rendu` | `{ notes }` : brouillon proposé par l'IA locale |
| GET | `/health` | base, source des constantes, IA, salles actives |

### Socket.IO (chemin `/teleconsultation/socket.io`)

| Namespace | Client → serveur | Serveur → client |
|---|---|---|
| `/salle` | `join { teleconsultationId }` (avec accusé de réception), `signal { type: offer\|answer\|ice, sdp?, candidate? }`, `leave` | `joined`, `peer-joined`, `signal { …, de }`, `peer-left`, `call-ended`, `vitals`, `erreur` |
| `/notifications` | — | `teleconsultation-planifiee { lien }`, `teleconsultation-terminee` |

## Règles métier

- **Cycle de vie** (`src/domaine/cycle-de-vie.js`, logique pure) :
  - `PLANIFIEE → EN_COURS` dès que le 2e participant entre dans la salle ;
  - `EN_COURS → TERMINEE` par `/terminer`. La durée est calculée depuis l'entrée en EN_COURS ; elle vaut 0 si le patient n'est jamais venu ;
  - toute autre transition donne 409.
- **Salle** : 2 participants au maximum, **un par rôle** (`ROLE_DEJA_PRIS`). Un participant ne peut entrer
  que dans **sa** téléconsultation (`NON_AUTORISE`). Si le même utilisateur se reconnecte (page rechargée),
  l'ancienne connexion est remplacée.
- **Le médecin est l'initiateur** : lui seul peut émettre l'offre SDP (`SIGNAL_INVALIDE` sinon).
- **Constantes** (`src/constantes/`) :
  - abonnement gRPC `SuivreConstantes` au patient dès l'ouverture de la salle ;
  - si le service 4 tombe, **bascule automatique sur le simulateur** (`source: "simulator"`, à afficher comme données simulées), puis **retour au gRPC** dès qu'il revient ;
  - un **résumé** de l'appel (min/max, NEWS2 maximal) est enregistré.
- **Webhook** vers l'orchestrateur à la fin d'une téléconsultation rattachée à un workflow : asynchrone
  (le médecin n'attend pas), 3 tentatives (0,5 s, 1 s, 2 s), corrélation propagée.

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

Exemple réel, à partir des notes « dyspnée modérée depuis 2 j, pas de fièvre, toux grasse, SpO2 un peu basse,
pas de douleur thoracique » et des constantes de l'appel :
> **Constatations** : La patiente présente une dyspnée modérée depuis 2 jours sans fièvre ni douleur thoracique.
> Les constantes mesurées incluent une fréquence cardiaque de 82 à 83 battements par minute, une SpO2 de 94 à 95 %, […]
> et un score NEWS2 maximal de 1 (niveau VERT).
> **Conduite à tenir** : Suivre la patiente de près et proposer un bilan pulmonaire si la dyspnée persiste ou s'aggrave. […]

## Variables d'environnement

| Variable | Défaut | Rôle |
|---|---|---|
| `PORT` | `3000` | HTTP et WebSocket |
| `DATABASE_URL` | *(absente)* | `teleconsultation_db` ; si elle est absente, le dépôt est en mémoire |
| `URL_PUBLIQUE` | `http://localhost:8080` | base des liens patient et médecin (Gateway) |
| `VITALS_SOURCE` | `grpc` | `grpc` ou `simulator` |
| `TELEMETRIE_ADDR` | `localhost:50051` | service 4 |
| `OLLAMA_URL` | *(absente)* | IA locale ; si elle est absente, brouillon par modèle de texte |
| `OLLAMA_MODELE` | `qwen2.5:3b` | modèle Ollama (ex. `llama3.2:3b`, `qwen3:4b`) |
| `OLLAMA_DELAI_MS` | `90000` | délai maximal de génération |
| `ORCHESTRATEUR_CALLBACK_URL` | *(absente)* | webhook de fin d'appel (phase 7) |
| `STUN_URL`, `TURN_URL`, `TURN_USERNAME`, `TURN_CREDENTIAL` | STUN Google | serveurs ICE |

**Identité (phase 6, développement)** : le client se déclare dans la poignée de main,
`io(url + '/salle', { path: '/teleconsultation/socket.io', auth: { role: 'MEDECIN', id: 'M002' } })`.
En phase 8, ces informations proviendront d'un JWT vérifié (`auth.token`). Seul `src/identite.js` changera.

## Lancement

```bash
docker compose up --build -d teleconsultation ollama ollama-init
# Le premier démarrage télécharge le modèle (~2 Go), une seule fois (volume modeles-ollama).
```

## Tests

```bash
npm test      # 41 tests (vitest)
```

Sans rien installer (Docker seul), depuis la racine du dépôt : `./scripts/tester-tout.sh teleconsultation`.

| Fichier | Contenu |
|---|---|
| `cycle-de-vie.test.js` | transitions, durée, durée nulle, transitions interdites, traçabilité IA |
| `api.test.js` | création, liens, idempotence, validation, lot de patients, fin (200 puis 409), **webhook avec nouvelle tentative**, toutes les opérations du contrat exposées, réponses conformes à l'OpenAPI |
| `signalisation.test.js` | vrais clients Socket.IO : entrée en salle, passage EN_COURS, refus (identité, intrus, rôle pris, inconnue, terminée), reconnexion, **relais offre/réponse/ICE**, offre du patient refusée, **vitals**, **bascule vers le simulateur puis retour au gRPC**, `peer-left`, `call-ended` et résumé enregistré, notifications. **Chaque événement est validé contre l'AsyncAPI** |
| `brouillon.test.js` | Ollama factice : schéma imposé, consignes, constantes transmises, **aucune identité nominative envoyée** ; réponse hors schéma ou IA injoignable : brouillon de secours ; règles d'accès |
| `grpc.test.js` | client `SuivreConstantes` contre un **vrai serveur gRPC** (flux, conversion, corrélation, indisponibilité) |
