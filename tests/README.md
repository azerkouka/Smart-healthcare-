# Tests manuels et d'intégration

Les tests automatisés de chaque service sont dans `services/<service>/tests/`. On les lance tous avec
`./scripts/tester-tout.sh`, qui ne demande que Docker.
Ce dossier contient les outils pour **interroger la plateforme démarrée**, à travers la Gateway.

| Dossier | Outil | Contenu |
|---|---|---|
| [`postman/`](postman/) | Postman ou newman | **54 requêtes, 87 assertions**, réparties en 8 dossiers : JWT, Gateway, SOAP (dont les faults), REST, GraphQL, téléconsultation, orchestrateur, capteur |
| [`http/`](http/) | VS Code « REST Client » ou client HTTP IntelliJ | une requête par opération, un fichier par service |
| [`graphql/requetes.graphql`](graphql/requetes.graphql) | Apollo Sandbox (http://localhost:4000/graphql) | 11 queries et mutations prêtes à copier, toutes vérifiées |
| [`soap/`](soap/) | curl, SoapUI, fichiers `.http` | 8 enveloppes SOAP : 4 opérations, 3 faults métier, 1 rejet par l'XSD |
| [`grpc/grpcurl.md`](grpc/grpcurl.md) | grpcurl (conteneur `docker compose run --rm grpcurl`) | les 5 RPC (dont 3 streams), santé gRPC, erreurs |

Le parcours **navigateur** (Playwright) se trouve dans [`client-web/e2e/`](../client-web/e2e/).

## Exécuter la collection Postman

**Dans Postman** : *Import*, puis le fichier `postman/smart-healthcare.postman_collection.json`. Ajuster la variable de collection `gateway` si le port n'est pas 8080, puis lancer les dossiers **0 à 6 dans l'ordre** : le dossier 0 obtient les jetons utilisés ensuite.

**En ligne de commande** (Node.js requis) :

```bash
npx newman run tests/postman/smart-healthcare.postman_collection.json --env-var gateway=http://localhost:8080
```

Résultat attendu :

```
│                requests │  53 │  0 │
│              assertions │  85 │  0 │
```

Le dossier 7 (« Démonstration : capteur virtuel ») déclenche de vrais workflows A et B par le capteur, puis remet les patients en scénario normal.

## Comptes

Tous les comptes utilisent le mot de passe `demo1234` :
- `dr.mejri` (médecin M001) ;
- `patient.p001` ;
- `admin`.

La liste complète est sur l'écran de connexion ou à `GET /auth/comptes-demo`.
