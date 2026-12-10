# Tester les contrats

Les 7 contrats de [`contracts/`](../contracts/) sont la source unique de vérité des interfaces. On les teste à trois niveaux :

| Niveau | Question | Outil | Plateforme démarrée ? |
|---|---|---|---|
| **1. Le contrat lui-même** | le fichier est-il valide ? | `scripts/valider-contrats.sh` | non |
| **2. Le code face au contrat** | chaque service implémente-t-il exactement son contrat ? | tests des services (`scripts/tester-tout.sh`) | non |
| **3. La plateforme en marche** | ce qui est exposé correspond-il au contrat ? | curl, grpcurl, Postman | oui |

Tous les outils tournent dans des conteneurs : **seul Docker est nécessaire**. Sous Windows, les scripts `.sh` se lancent depuis **Git Bash**.

---

## Niveau 1 : valider les contrats (≈ 1 min)

```bash
./scripts/valider-contrats.sh
```

| Contrat | Vérification |
|---|---|
| `grpc/telemetrie.proto` | compilation réelle par `protoc`, 5 RPC (1 flux client, 2 flux serveur, 2 unaires) |
| `soap/dpi-cnam.xsd` | compilation du schéma ; 2 requêtes mal formées **rejetées** ; les 8 enveloppes de `tests/soap/` vérifiées (la 08 doit être non conforme, c'est voulu) |
| `soap/dpi-cnam.wsdl` | chaque message pointe vers un élément de l'XSD ; le binding couvre les 4 opérations |
| `rest/*.openapi.yaml` | validation OpenAPI 3.1 (portail : 14 opérations ; téléconsultation : 6) |
| `graphql/dashboard.graphql` | schéma valide ; les requêtes réellement envoyées par le client web et l'orchestrateur sont valides ; une requête sur un champ inexistant est rejetée |
| `asyncapi/teleconsultation.asyncapi.yaml` | document AsyncAPI 3.0 valide (canaux `/salle` et `/notifications`, 11 opérations) |

Résultat attendu, en dernière ligne : `=> Les 7 contrats sont valides.` Chaque vérification affiche `[OK]` ou `[KO]`.

Le code des validateurs est dans [`scripts/contrats/`](../scripts/contrats/) : Python pour proto, SOAP et OpenAPI ; Node pour GraphQL et AsyncAPI.

---

## Niveau 2 : vérifier que le code respecte les contrats (≈ 2 min)

```bash
./scripts/tester-tout.sh dpi-soap portail-rest dashboard-graphql teleconsultation telemetrie-grpc orchestrateur
```

| Service | Comment la conformité est garantie | Où |
|---|---|---|
| S1 SOAP | code Java **généré** depuis l'XSD (JAXB) ; le WSDL est servi **tel quel** ; chaque réponse et chaque fault des tests est **revalidée contre l'XSD** | `DossierPatientSoapTest`, `ClientSoap.validerContreLeXsd()` |
| S2 REST | l'OpenAPI générée par FastAPI a **exactement les mêmes opérations** que le contrat ; chaque type de réponse et d'erreur est validé contre les schémas du contrat | `tests/test_contrat_openapi.py` |
| S3 GraphQL | le SDL est chargé tel quel ; le schéma **exposé par introspection** est comparé **à l'identique** au fichier du contrat | `tests/dashboard.test.js` (« Contrat et transport ») |
| S4 gRPC | stubs **générés** depuis le `.proto` au build ; les tests passent par un vrai serveur gRPC | `tests/test_serveur_grpc.py` |
| S5 Téléconsultation | toutes les opérations OpenAPI existent ; les messages Socket.IO sont validés contre les schémas AsyncAPI | `tests/api.test.js`, `tests/aides.js` (`conformeAsyncApi`) |
| Orchestrateur | client SOAP **construit depuis le WSDL du contrat** (zeep) ; stubs gRPC générés depuis le `.proto` | `app/clients/dpi_soap.py` |

**Pour montrer qu'un test détecte un écart** : modifier temporairement un contrat, puis relancer les tests du service. Cette expérience a été faite :
1. renommer `pathologies` en `pathologiesRenomme` dans `dashboard.graphql` ;
2. lancer `./scripts/tester-tout.sh dashboard-graphql` ;
3. résultat : **1 test échoue** (« fiche complète en une seule requête », erreur `GRAPHQL_VALIDATION_FAILED`). La requête qu'envoie le tableau de bord ne correspond plus au contrat.

Le test de comparaison par introspection, lui, reste vert : le service charge le SDL tel quel, donc le schéma exposé suit le fichier. Il protège contre l'autre écart, un schéma modifié dans le code sans que le contrat le soit.

Annuler ensuite la modification : les 30 tests repassent.

---

## Niveau 3 : vérifier la plateforme en marche

Ces commandes supposent la plateforme démarrée (`docker compose up -d`). Remplacer `8080` par `8088` si `GATEWAY_PORT=8088`.

### SOAP : le WSDL servi

Le WSDL et l'XSD sont publics, comme pour tout consommateur SOAP :

```bash
curl http://localhost:8080/soap/dpi.wsdl
curl http://localhost:8080/soap/dpi-cnam.xsd
```

On peut aussi importer `http://localhost:8080/soap/dpi.wsdl` dans **SoapUI**, qui génère les 4 requêtes depuis le contrat.

### REST : l'OpenAPI publiée

Ouvrir les interfaces Swagger :
- portail : **http://localhost:8082/docs** ;
- orchestrateur : **http://localhost:8000/orchestrator/docs**.

Le contrat brut est à `http://localhost:8082/openapi.json`.

### GraphQL : introspection

Dans **Apollo Sandbox**, http://localhost:4000/graphql, il faut un en-tête `Authorization: Bearer <jeton>` :

```bash
curl http://localhost:8080/graphql -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"query":"{ __schema { queryType { fields { name } } } }"}'
```

### gRPC : réflexion du serveur

Le `.proto` n'est pas nécessaire : voir [`tests/grpc/grpcurl.md`](../tests/grpc/grpcurl.md).

```bash
docker compose run --rm grpcurl -plaintext -H "authorization: Bearer $TOKEN" \
  telemetrie-grpc:50051 describe smarthealthcare.telemetrie.v1.TelemetrieMedicale
```

### Tous les protocoles en une fois : la collection Postman

54 requêtes et 87 assertions, faults SOAP et erreurs RFC 9457 compris :

```bash
npx newman run tests/postman/smart-healthcare.postman_collection.json --env-var gateway=http://localhost:8080
```

### Obtenir un jeton (PowerShell)

```powershell
$TOKEN = (Invoke-RestMethod -Method Post -Uri http://localhost:8080/auth/login -ContentType "application/json" `
          -Body '{"username":"dr.mejri","password":"demo1234"}').accessToken
```

Pour grpcurl, utiliser un jeton de service (rôle SYSTEME), comme indiqué dans `tests/grpc/grpcurl.md`.
