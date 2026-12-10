# Service 3 : Tableau de bord médical et consolidation (GraphQL)

C'est le tableau de bord des médecins. Il **consolide en une seule requête** :
- les données cliniques qui lui appartiennent (patients, services, alertes, traitements, comptes rendus) ;
- les **constantes vitales** du service 4 (gRPC) ;
- les **rendez-vous** du service 2 (REST) ;
- les **téléconsultations** du service 5 (REST).

Il pousse aussi les nouvelles alertes **en temps réel** (subscription WebSocket).

**Stack** : Node.js 22 (ESM), Apollo Server 5 + Express 5, graphql-ws, DataLoader, @grpc/grpc-js, PostgreSQL (pg).

## Pourquoi GraphQL ?

Un tableau de bord a besoin de **données à la carte** venant de plusieurs sources.
- **En REST**, la fiche d'un patient demanderait 5 appels côté navigateur (sous-récupération), ou un endpoint sur mesure qui renvoie trop de champs (sur-récupération).
- **En GraphQL**, le client décrit exactement ce qu'il veut, et le serveur assemble les données en **un aller-retour**. Le schéma est typé, introspectable et validé, et les **subscriptions** couvrent le temps réel.

## Contrat

[`contracts/graphql/dashboard.graphql`](../../contracts/graphql/dashboard.graphql) (SDL versionné).
Le serveur **charge ce fichier tel quel**. Un test compare le schéma *exposé par introspection HTTP* au
SDL du dépôt : ils doivent être identiques. Ce test a d'ailleurs trouvé une erreur dans le contrat
lui-même : le commentaire d'en-tête `"""…"""` était interprété comme la description du scalaire `DateTime`.

| Opération | Rôle |
|---|---|
| `patient(id)` | fiche complète : profil, service, dernières constantes, alertes récentes, traitement en cours, RDV, téléconsultations, comptes rendus |
| `patients(filtre: { service, pathologie, niveauRisque, recherche }, limite, decalage)` | liste filtrable, **triée par gravité** (ROUGE d'abord) |
| `historiqueSoins(patientId, periode)` | agrégation à la demande : nombre et types d'alertes, NEWS2 moyen et max, RDV, téléconsultations, chronologie fusionnée |
| `servicesHospitaliers`, `alertes(nonAcquitteesSeulement)` | vues globales |
| `ajouterAlerte(input)` | utilisée par l'orchestrateur (workflow A), avec une **fiche d'intervention** enrichie. Une alerte plus grave fait monter le niveau de risque du patient (avec historique) |
| `ajouterCompteRendu(input)` | fin de téléconsultation (workflow B) |
| `mettreAJourNiveauRisque`, `acquitterAlerte` | actions du médecin |
| `subscription nouvelleAlerte(niveauMinimum, service)` | poussée temps réel via WebSocket (`graphql-transport-ws`, sur `/graphql`) |

Les erreurs sont typées dans `extensions.code` : `INTROUVABLE`, `ENTREE_INVALIDE`, ou `BAD_USER_INPUT` (rejet par le typage).

## Problème N+1 et DataLoader

Afficher 10 patients avec 7 champs consolidés coûterait naïvement **71 appels** (1 + 10 × 7).
Chaque champ passe par un **DataLoader** (`src/contexte.js`), qui regroupe les clés demandées pendant
l'exécution et fait **un seul appel par lot**. Côté source, cela donne :
- SQL : `WHERE patient_id = ANY($1)` ;
- gRPC : `ObtenirDernieresMesures(patient_ids[])` ;
- REST : `?patientIds=P001,P002,…`.

**Preuve visible dans chaque réponse.** Le champ `extensions.appelsSources` en témoigne, par exemple avec 10 patients :

```json
"extensions": { "appelsSources": { "sql": 5, "grpc": 1, "restPortail": 1, "restTeleconsultation": 1 } }
```

## Résilience : dégradation gracieuse et disjoncteur

- **Dégradation gracieuse.** Si une source externe est indisponible, ses champs reviennent vides
  (`null` ou `[]`), le reste de la réponse est servi **sans erreur GraphQL**, et
  `extensions.avertissements` explique ce qui manque.
- **Disjoncteur** (`src/disjoncteur.js`). Après un échec, la source est court-circuitée pendant 30 s.
  Les requêtes suivantes se dégradent immédiatement au lieu d'attendre le délai d'expiration.
  Mesure réelle, alors que le service 5 n'est pas encore déployé :

  | Requête | Temps de réponse |
  |---|---|
  | 1 (attente du délai d'expiration) | 2,57 s |
  | 2 (circuit ouvert) | 0,046 s |
  | 3 (circuit ouvert) | 0,009 s |

  L'état des circuits est visible sur `GET /health`.

## Modèle de données (`dashboard_db`)

`service_hospitalier`, `patient_clinique` (pathologies `TEXT[]`, niveau de risque, médecin référent),
`alerte` (fiche d'intervention en `JSONB`), `traitement`, `compte_rendu`, `historique_niveau_risque`.
Les données de démo (P001 à P010, 5 services, traitements alignés sur les ordonnances du portail,
alertes et comptes rendus passés) sont créées au premier démarrage.

## Variables d'environnement

| Variable | Défaut | Rôle |
|---|---|---|
| `PORT` | `4000` | HTTP et WebSocket |
| `DATABASE_URL` | *(absente)* | `postgresql://…/dashboard_db` ; si elle est absente, le dépôt est en mémoire |
| `TELEMETRIE_ADDR` | `localhost:50051` | service 4 (gRPC) |
| `PORTAIL_URL` | `http://localhost:8082` | service 2 (REST) |
| `TELECONSULTATION_URL` | `http://localhost:3000` | service 5 (REST) |
| `DELAI_SOURCES_MS` | `2500` | délai maximal d'un appel externe |
| `PAUSE_DISJONCTEUR_MS` | `30000` | durée d'ouverture du disjoncteur |
| `SCHEMA_PATH` / `PROTO_PATH` | `contracts/…` | contrats partagés (montés sous `/contracts` en Docker) |
| `DEMO_DONNEES` | `true` | données de démo si la base est vide |

## Lancement

```bash
docker compose up --build -d postgres dashboard-graphql     # http://localhost:4000/graphql (Apollo Sandbox)

# Isolé (dépôt en mémoire, sources sur localhost)
cd services/dashboard-graphql && npm install && npm start
```

**Subscription dans Apollo Sandbox** (http://localhost:4000/graphql) :

```graphql
subscription { nouvelleAlerte(niveauMinimum: ORANGE) { type niveauRisque message patient { id nom } } }
```

Ensuite, exécuter la mutation n° 5 de [tests/http/dashboard-graphql.http](../../tests/http/dashboard-graphql.http)
dans un autre onglet : l'alerte s'affiche instantanément.

## Tests

```bash
npm test      # 30 tests (vitest)
```

Sans rien installer (Docker seul), depuis la racine du dépôt : `./scripts/tester-tout.sh dashboard-graphql`.

| Fichier | Contenu |
|---|---|
| `dashboard.test.js` | fiche complète, **N+1** (1 appel par source pour 10 patients), filtres, tri par gravité, mutations (montée du niveau de risque, fiche d'intervention), erreurs typées, historique agrégé, **dégradation gracieuse**, **schéma exposé = contrat** |
| `subscription.test.js` | vrai WebSocket : filtrage par niveau et par service, patient résolu dans l'événement |
| `sources.test.js` | client gRPC testé contre un **vrai serveur gRPC** généré depuis le même `.proto` (lot, corrélation, enums, Timestamp) ; client REST contre un serveur HTTP (pagination, corrélation) |
| `disjoncteur.test.js` | ouverture, court-circuit immédiat, nouvel essai après la pause, refermeture |

## Sécurité

Phase 8 : JWT vérifié à la Gateway puis dans le contexte GraphQL. `patients(…)` sera réservé à
MEDECIN et ADMIN, et un PATIENT ne pourra lire que `patient(id: <le sien>)`. L'auteur d'un compte
rendu sera le médecin authentifié.
