# Service 2 : Portail Patient et Rendez-vous (REST)

Ce service gère les ressources simples du parcours patient : les **créneaux** des médecins, les
**rendez-vous** (réserver, modifier, annuler), le **profil** et les coordonnées, l'historique
des **ordonnances** et le **déclenchement d'ambulance**.

**Stack** : Python 3.12, FastAPI, SQLAlchemy 2.1 (psycopg 3), Pydantic 2, PostgreSQL.

## Pourquoi REST ?

Ce sont des ressources CRUD bien identifiées. REST s'appuie sur la sémantique HTTP :
- **verbes** : `GET` lit, `POST` crée, `PATCH` modifie, `DELETE` annule ;
- **codes de statut** : `200`, `201` + `Location`, `204`, `400`, `404`, `409` ;
- **en-têtes** : `Idempotency-Key`, `X-Correlation-Id`, `Location`.

N'importe quel client (navigateur, mobile, orchestrateur) le consomme sans outillage
particulier, et la documentation **OpenAPI est générée automatiquement** (`/docs`).

## Contrat

[`contracts/rest/portail-rdv.openapi.yaml`](../../contracts/rest/portail-rdv.openapi.yaml), OpenAPI 3.1.
La conformité est **testée** de deux façons (`tests/test_contrat_openapi.py`) :
1. l'ensemble des opérations implémentées (chemin × méthode) est **identique** à celui du contrat ;
2. les réponses réelles sont validées contre les **schémas JSON du contrat**, et non contre ceux que
   génère FastAPI. Ce test a d'ailleurs détecté un écart : `"motif": null` au lieu d'un champ absent.

| Méthode | Chemin | Rôle |
|---|---|---|
| GET | `/api/medecins` | médecins, filtres `specialite` et `teleconsultation` |
| GET | `/api/creneaux` | créneaux **libres et futurs**, filtres `medecinId`, `specialite`, `date`, `type` ; paginé |
| GET | `/api/rendez-vous` | filtres `patientId`, `patientIds` (lot CSV, pour le DataLoader GraphQL), `medecinId`, `statut`, `aVenir` ; paginé |
| POST | `/api/rendez-vous` | réserver (201 + `Location`) ; `Idempotency-Key` |
| GET | `/api/rendez-vous/{rdvId}` | consulter |
| PATCH | `/api/rendez-vous/{rdvId}` | changer de créneau et/ou de motif |
| DELETE | `/api/rendez-vous/{rdvId}` | annuler (204) |
| GET / PATCH | `/api/patients/{patientId}/profil` | profil ; seules les **coordonnées** sont modifiables |
| GET | `/api/patients/{patientId}/ordonnances` | historique, les plus récentes d'abord ; paginé |
| GET | `/api/ordonnances/{ordonnanceId}` | une ordonnance |
| POST | `/api/ambulances/dispatch` | déclencher une ambulance (201) ; `Idempotency-Key` |
| GET | `/api/ambulances/{missionId}` | suivre la mission |
| GET | `/health` | santé (base incluse) |

## Règles métier

### Réservation (`app/metier/reservation.py`)

Les contrôles s'appliquent dans cet ordre ; le premier échec l'emporte.

| # | Contrôle | Erreur |
|---|---|---|
| 1 | patient connu | 404 `patient-introuvable` |
| 2 | créneau existant (`creneauId` obligatoire, sauf pour URGENCE) | 404 `creneau-introuvable` / 400 |
| 3 | TELECONSULTATION seulement avec un médecin qui la pratique | 400 `teleconsultation-non-proposee` |
| 4 | créneau dans le futur | 409 `creneau-passe` |
| 5 | pas de chevauchement avec un autre RDV du patient (sauf URGENCE, qui prime) | 409 `chevauchement` |
| 6 | **réservation atomique** du créneau | 409 `creneau-indisponible` |

**Concurrence.** L'étape 6 est un `UPDATE creneau SET statut='RESERVE' WHERE id=? AND statut='LIBRE'`.
La base garantit qu'une seule requête modifie la ligne ; les autres voient « 0 ligne » et reçoivent
un 409. Vérifié sur PostgreSQL avec **20 requêtes simultanées sur le même créneau : 1 × 201 et
19 × 409**, et un seul rendez-vous enregistré.

**URGENCE sans créneau** : le service attribue le premier créneau libre d'un urgentiste dans
les 2 h. À défaut, il crée un créneau **hors planning**, qui n'est jamais proposé dans le planning public.

**Modification** : seulement sur un RDV confirmé et futur. Le nouveau créneau est réservé
atomiquement, puis l'ancien est libéré.
**Annulation** : annulation logique (statut ANNULE). Le créneau redevient réservable. Elle est
impossible si le rendez-vous est passé ou déjà annulé (409).

**Statut HONORE** : il n'est pas stocké, il est **déduit** (rendez-vous confirmé dont la fin est
passée). Il n'y a donc aucune tâche planifiée à maintenir.

### Ambulance (`app/metier/ambulances.py`)

Le statut est calculé à la lecture à partir de l'âge de la mission. Il n'y a ni tâche de fond ni
minuterie, et le résultat est déterministe. Le temps est **accéléré pour la démo** :

| Âge | 0–20 s | 20–60 s | 1–3 min | 3–6 min | > 6 min |
|---|---|---|---|---|---|
| Statut | DEMANDEE | ENGAGEE | SUR_PLACE | EN_TRANSPORT | ARRIVEE_HOPITAL |

- **Priorité P1** : SMUR, délai initial 8 min.
- **Priorité P2** : 15 min.
- **Priorité P3** : 30 min.

Les véhicules sont attribués à tour de rôle dans la flotte. Le délai estimé décroît jusqu'à l'arrivée
sur place. Sans adresse fournie, c'est celle du profil qui est utilisée.

### Conventions transverses

- **Erreurs RFC 9457** (`application/problem+json`) pour **toutes** les erreurs : métier, validation
  (400 et non 422, avec le détail des champs), route inconnue, corps illisible, erreur interne.
- **Idempotence** : `Idempotency-Key` sur les créations. Rejouer la même clé renvoie la ressource
  existante, sans doublon. L'orchestrateur peut donc réessayer sans risque.
- **Corrélation** : `X-Correlation-Id` repris, ou généré, renvoyé dans la réponse et présent dans chaque log JSON.
- **Dates** en ISO 8601 avec décalage explicite, dans le fuseau de l'hôpital (Africa/Tunis) ;
  stockées en UTC.
- **Identifiants lisibles** : `RDV-000042`, `CR-000123`, `ORD-000007`, `AMB-000003`.
- **Pagination** : `page` à partir de 1, `taille` de 100 au maximum ; la réponse contient
  `elements`, `page`, `taille`, `total` et `pages`.

## Données de démo

Elles sont générées au premier démarrage si la base est vide, avec des dates relatives à aujourd'hui :
- 5 médecins (M001 à M005) et 10 profils (P001 à P010), cohérents avec le service SOAP ;
- un **planning de 14 jours** : créneaux de 30 min, en jours ouvrés de 8 h à 12 h et de 13 h à 17 h, et 7 j / 7 de 8 h à 20 h pour l'urgentiste M004 ;
- 5 rendez-vous : un honoré il y a 10 jours, trois à venir dont une téléconsultation, un annulé ;
- 6 ordonnances.

## Variables d'environnement

| Variable | Défaut | Rôle |
|---|---|---|
| `DATABASE_URL` | `postgresql://portail_user:portail_pwd@localhost:5432/portail_db` | base dédiée |
| `DEMO_DONNEES` | `true` | charge les données de démo si la base est vide |
| `LOG_LEVEL` | `INFO` | logs JSON |

## Lancement

```bash
# Docker (depuis la racine)
docker compose up --build -d postgres portail-rest
# → http://localhost:8082/docs

# Isolé
cd services/portail-rest
python -m venv .venv && .venv/Scripts/pip install -r requirements-dev.txt
.venv/Scripts/uvicorn --factory app.main:creer_application --port 8082
```

## Tests

```bash
.venv/Scripts/python -m pytest -q      # 70 tests
```

Sans rien installer (Docker seul), depuis la racine du dépôt : `./scripts/tester-tout.sh portail-rest`.

Les tests s'exécutent sur l'application complète (SQLite en mémoire), avec une **horloge fixe**
(lundi 23/11/2026 à 7 h, heure de Tunis). Tout est donc déterministe : créneaux passés, statut
HONORE, progression de l'ambulance, urgences hors planning.

| Fichier | Contenu |
|---|---|
| `test_creneaux.py` | filtres, pagination, exclusion des créneaux passés ou réservés, week-end, validation |
| `test_rendez_vous.py` | les 6 règles de réservation, urgences (créneau existant, hors planning, priorité sur le chevauchement), idempotence, modification, annulation, statut HONORE, corrélation |
| `test_patients_ambulances.py` | profil (lecture, mise à jour, état civil non modifiable), ordonnances, progression de l'ambulance dans le temps, flotte, erreurs |
| `test_contrat_openapi.py` | opérations identiques au contrat ; réponses validées contre les schémas du contrat |

Requêtes manuelles : [tests/http/portail-rest.http](../../tests/http/portail-rest.http).

## Sécurité

L'authentification JWT et la règle « un patient ne voit que ses données » (403) arrivent en
phase 8 (Gateway et dépendance FastAPI sur les routes `/api/patients/{patientId}/…` et `/api/rendez-vous`).
