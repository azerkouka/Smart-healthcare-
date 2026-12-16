# Orchestrateur : workflows A et B (mode codé)

L'orchestrateur est le **chef d'orchestre** des processus métier. Il écoute en permanence les alertes
de la télémétrie (gRPC). Selon leur gravité, il enchaîne des appels **SOAP, REST, GraphQL et
WebSocket/REST** vers les 5 services, chacun dans son protocole, en traçant chaque étape.

**Stack** : Python 3.12, FastAPI, zeep (SOAP), httpx (REST/GraphQL), grpcio (gRPC), asyncpg (PostgreSQL).

## Principe : orchestration centralisée, en mode codé

```
                       ┌──────────────────────┐
     alertes gRPC ───► │    ORCHESTRATEUR     │ ◄─── webhook fin d'appel (S5)
     (SurveillerAlertes)│  workflows A et B    │ ───► SSE : suivi en direct (admin)
                       └───┬────┬────┬────┬───┘
              SOAP (zeep)  │    │    │    │ REST (httpx)
                ┌──────────┘    │    │    └──────────┐
                ▼        REST   ▼    ▼ GraphQL       ▼
          S1 DPI/CNAM    S2 Portail  S3 Dashboard   S5 Téléconsultation
```

- **Les services ne se connaissent pas entre eux.** Seul l'orchestrateur connaît l'enchaînement :
  on peut faire évoluer un processus sans toucher aux services.
- **Le mode codé est le mode de référence.** Une urgence médicale exige un comportement prévisible,
  testable et traçable. L'IA est employée ailleurs, là où elle apporte un gain sans risque : le brouillon de compte rendu du service 5.

## Déclenchement

| Événement | Action |
|---|---|
| Alerte **ROUGE** (gRPC `SurveillerAlertes`) | **workflow A** |
| Alerte **ORANGE** | **workflow B** |
| Alerte répétée pour un patient qui a déjà un workflow actif | ignorée (déduplication) |
| Alerte **ROUGE** pendant un workflow B actif | B → **ESCALADE**, A démarre (rattaché à B, même corrélation) |
| Webhook « téléconsultation terminée » | reprise du workflow B en attente (idempotente) |
| `POST /orchestrator/workflows` | déclenchement manuel (démonstration) |

Le flux gRPC est **rétabli automatiquement** (délai croissant de 1 s à 15 s) si le service 4 redémarre.

## Workflow A : alerte d'urgence à domicile

| # | Étape | Protocole | Si l'étape échoue |
|---|---|---|---|
| 1 | `ALERTE_RECUE` | gRPC | — |
| 2 | `HISTORIQUE_CNAM` : historique certifié sur 12 mois (ALD, derniers actes) | SOAP | on continue sans antécédents |
| 2 | `DROITS_CNAM` : droits pour le transport SMUR | SOAP | `DROITS_FERMES` : **on continue, l'urgence vitale prime** ; facturation différée |
| 3 | `AMBULANCE` : priorité P1 | REST | **étape critique** : workflow en ÉCHEC, et `ALERTE_ECHEC_AMBULANCE` prévient le médecin (« appeler le SAMU 190 ») |
| 3 | `RDV_URGENCE` | REST | on continue : l'ambulance n'est jamais annulée pour un RDV |
| 4 | `ALERTE_DASHBOARD` : fiche d'intervention enrichie (ambulance, droits, taux, ALD, derniers actes) | GraphQL | on continue |
| 5 | `FEUILLE_DE_SOINS` : SMUR + ECG, médecin urgentiste | SOAP | « à régulariser » ; **ignorée** si les droits sont fermés |

## Workflow B : pré-alerte et téléconsultation

| # | Étape | Protocole | Si l'étape échoue |
|---|---|---|---|
| 1 | `ALERTE_RECUE` | gRPC | — |
| 1 bis | `ALERTE_DASHBOARD` : la pré-alerte apparaît dans le flux temps réel du médecin | GraphQL | on continue |
| — | `CHOIX_MEDECIN` : le médecin traitant s'il pratique la téléconsultation, sinon un généraliste | REST | ÉCHEC |
| 2 | `DROITS_TELECONSULTATION` : couverture de l'acte TLC | SOAP | `ACTE_NON_COUVERT` ou droits fermés : `REORIENTATION_PRESENTIEL` |
| 3 | `RDV_TELECONSULTATION` : premier créneau libre (créneau pris : le suivant) | REST | ÉCHEC |
| 4 | `CREATION_TELECONSULTATION` : S5 envoie leurs liens au médecin et au patient | REST | **COMPENSATION** : `COMPENSATION_RDV` annule le RDV de l'étape 3, statut COMPENSE |
| 5 | `ATTENTE_FIN_APPEL` : le workflow passe en **EN_ATTENTE** jusqu'au webhook de S5 | WebSocket | délai de 2 h dépassé : ÉCHEC |
| 5' | `SUITE_DECISION` : RAS : rien ; CONSULTATION_PRESENTIELLE : RDV ; **AMBULANCE : sous-workflow A à partir de l'étape 3** | REST / interne | on continue |
| 6 | `FEUILLE_DE_SOINS` : acte TLC (ignorée si l'appel n'a pas eu lieu) | SOAP | « à régulariser » |
| 7 | `COMPTE_RENDU` : notes, durée, décision | GraphQL | on continue |

## Fiabilité

| Mécanisme | Mise en œuvre |
|---|---|
| **Classification des erreurs** (`app/erreurs.py`) | *transitoire* (réseau, délai, 5xx, gRPC UNAVAILABLE, Fault Server) ou *métier* (Fault Client typé, 4xx RFC 9457, erreur GraphQL typée) |
| **Nouvelles tentatives** (`moteur/execution.py`) | erreurs transitoires seulement : 1 essai et 3 nouvelles tentatives (0,5 s, 1 s, 2 s) |
| **Idempotence** | clé dérivée du workflow (`WF-A-000001:ambulance`) : `Idempotency-Key` en REST, `referenceExterne` en SOAP. Réessayer ne crée jamais deux ambulances ni deux feuilles |
| **Compensation** | workflow B, étape 4 : annulation du RDV ; une compensation rejouée reste sans effet |
| **Corrélation** | l'identifiant du workflow est propagé dans l'**en-tête SOAP** `dpi:Correlation`, l'en-tête HTTP `X-Correlation-Id` et la **métadonnée gRPC**. Vérifié : il apparaît dans les logs des 5 services |
| **Persistance** | chaque étape est enregistrée **avant** son exécution (`orchestrateur_db`) : statut, tentatives, résumé de la requête et de la réponse, erreur |
| **Reprise** | un workflow EN_COURS au redémarrage est marqué ÉCHEC (« interrompu ») ; un workflow EN_ATTENTE reste valide |
| **Contract-first** | le client SOAP est construit depuis le **WSDL du contrat** : l'orchestrateur démarre même si le service SOAP n'est pas prêt |

## API (`/orchestrator`)

| Méthode | Chemin | Rôle |
|---|---|---|
| POST | `/workflows` | déclenchement manuel `{ type: A\|B, patientId, typeAlerte?, message? }` → 202 (409 si un workflow est déjà actif) |
| GET | `/workflows` | liste (filtres `statut`, `type`, `patientId`, `limite`) |
| GET | `/workflows/{id}` | détail et étapes |
| GET | `/workflows/flux` | **SSE** : chaque changement de workflow en temps réel |
| POST | `/callbacks/teleconsultation-terminee` | webhook du service 5 |
| GET | `/flux/constantes/{patientId}` | **pont gRPC → SSE** : constantes en direct pour les courbes du navigateur |
| GET | `/sante` | santé agrégée des 8 composants : HTTP `/health`, plus `grpc.health.v1` pour la télémétrie |
| GET | `/health` | santé de l'orchestrateur et état de l'écoute des alertes |
| GET | `/docs` | Swagger UI |

## Variables d'environnement

| Variable | Défaut | Rôle |
|---|---|---|
| `DATABASE_URL` | *(absente : mémoire)* | `orchestrateur_db` |
| `TELEMETRIE_ADDR` | `localhost:50051` | S4 gRPC |
| `DPI_URL` / `WSDL_DPI` | `http://localhost:8081/soap/dpi` / contrat | S1 SOAP |
| `PORTAIL_URL`, `DASHBOARD_URL`, `TELECONSULTATION_URL` | localhost | S2, S3, S5 |
| `ECOUTE_ALERTES` | `true` | abonnement gRPC aux alertes |
| `DELAI_ATTENTE_APPEL_S` | `7200` | attente maximale de la fin d'appel (workflow B) |
| `FENETRE_EPISODE_S` | `150` | alertes ROUGE espacées de moins de ce délai = **même crise** : une seule intervention (les rappels du capteur toutes les 60 s ne renvoient pas d'ambulance) |
| `DELAI_REARMEMENT_A_S` | `1800` | plafond : au-delà, une crise qui dure peut relancer une intervention |
| `MEDECIN_URGENTISTE` | `M004` | médecin des feuilles d'intervention |

## Démonstration (vérifiée en conditions réelles)

```bash
# Workflow A : une crise cardiaque injectée dans le capteur suffit (environ 1 s jusqu'à TERMINE)
curl -X POST localhost:8090/scenarios -H 'Content-Type: application/json' -d '{"patientId":"P001","scenario":"crise_cardiaque"}'
curl localhost:8000/orchestrator/workflows?patientId=P001

# Workflow B : désaturation → ORANGE → téléconsultation créée → (appel) → fin avec décision
curl -X POST localhost:8090/scenarios -H 'Content-Type: application/json' -d '{"patientId":"P002","scenario":"desaturation","spo2Cible":92}'

# Suivi en direct
curl -N localhost:8000/orchestrator/workflows/flux
```

## Lancement

```bash
# Docker (depuis la racine) : l'orchestrateur a besoin des 5 services pour exécuter les workflows
docker compose up --build -d
# → http://localhost:8000/orchestrator/docs (Swagger)

# Isolé (dépôt en mémoire). Il démarre et répond, mais sans les autres services, les workflows
# échouent proprement, et l'écoute des alertes gRPC se reconnecte en boucle (« connectee: false »)
cd services/orchestrateur
python -m venv .venv && .venv/Scripts/pip install -r requirements-dev.txt
.venv/Scripts/python generer_stubs.py          # stubs gRPC depuis contracts/grpc/telemetrie.proto
JWT_SECRET=un-secret-local-d-au-moins-32-caracteres .venv/Scripts/uvicorn --factory app.main:creer_application --port 8000
# → http://localhost:8000/orchestrator/health
```

## Tests

```bash
.venv/Scripts/python -m pytest -q      # 44 tests
```

Sans rien installer (Docker seul), depuis la racine du dépôt : `./scripts/tester-tout.sh orchestrateur`.

| Fichier | Contenu |
|---|---|
| `test_workflow_a.py` | nominal (4 protocoles, ordre des étapes), corrélation et idempotence propagées, fiche d'intervention, **droits fermés : l'urgence prime**, **erreur transitoire retentée** (3 essais, même clé), **erreur métier non retentée**, **ambulance impossible : ÉCHEC et alerte SAMU**, étapes non critiques en panne |
| `test_workflow_b.py` | jusqu'à l'attente, décisions CONSULTATION / RAS / **AMBULANCE → sous-workflow A étape 3**, **webhook idempotent**, **réorientation (acte non couvert)**, **compensation**, créneau pris → suivant |
| `test_orchestrateur.py` | déduplication, **escalade B → A**, patients en parallèle, délai d'attente expiré, reprise au redémarrage, publication sur le bus |
| `test_clients_api.py` | classification des erreurs REST et GraphQL, en-têtes de corrélation et d'idempotence, compensation idempotente ; API (déclenchement, consultation, validation, webhook) |

Les clients de test simulent les services, avec injection de pannes et de refus. Les vrais clients ont
été vérifiés contre les services Docker. Le client SOAP zeep a été testé directement contre le service Java :
Faults typés, idempotence, corrélation visible dans les logs Java.
