# Service d'authentification (JWT)

Ce service connecte les utilisateurs, émet les **JWT**, et assure le contrôle d'accès de la Gateway (`/auth/verify`).
**Stack** : Python 3.12, FastAPI, PyJWT, bcrypt, PostgreSQL (`auth_db`).

## Rôles

| Rôle | Qui | Accès |
|---|---|---|
| `PATIENT` | patient (`patientId` dans le jeton) | **uniquement ses données** : profil, rendez-vous, ordonnances, son dossier GraphQL, ses téléconsultations |
| `MEDECIN` | médecin (`medecinId`) | dossiers, tableau de bord, téléconsultations **qui lui sont attribuées**, SOAP, workflows |
| `ADMIN` | administrateur | tout en lecture, coordonnées, workflows, santé de la plateforme |
| `SYSTEME` | **services** entre eux (orchestrateur, tableau de bord, téléconsultation, capteur) | appels internes, webhook, gRPC |

## Endpoints

| Méthode | Chemin | Rôle |
|---|---|---|
| POST | `/auth/login` | `{ username, password }` → `{ accessToken, tokenType, expireDans, utilisateur }` (8 h) |
| GET | `/auth/verify` | **Gateway** (`auth_request`) : 200 avec `X-User-Id` et `X-User-Role`, ou 401. Le jeton vient de l'en-tête Authorization, ou de `?token=` dans `X-Original-URI` |
| GET | `/auth/me` | identité du porteur du jeton |
| POST | `/auth/jeton-service` | identifiants client → jeton SYSTEME de 5 min (outillage : grpcurl, scripts) |
| GET | `/auth/comptes-demo` | comptes de démonstration (page de connexion) |
| GET | `/auth/health` | santé |

## Le jeton

```json
{ "iss": "smart-healthcare-auth", "aud": "smart-healthcare", "sub": "patient.p001", "role": "PATIENT",
  "patientId": "P001", "nom": "Mohamed Ben Salah", "iat": …, "exp": … (+8 h), "jti": "…" }
```

- **HS256**, avec un secret partagé (`JWT_SECRET`, 32 caractères minimum, vérifié au démarrage) entre ce service et
  les services qui vérifient. En production, on passerait à **RS256** : clé privée ici seulement, clé publique distribuée.
- **Jetons de service** (`iss: smart-healthcare-service`, rôle SYSTEME, 5 min) : chaque service les signe
  localement pour ses appels sortants, sans dépendre du service d'authentification.

## Sécurité (testée)

| Mesure | Détail |
|---|---|
| Mots de passe | **bcrypt** (coût 10), jamais stockés en clair |
| Énumération des comptes | même réponse et même temps de calcul (hachage leurre) pour un compte inconnu et un mauvais mot de passe |
| Force brute | 5 échecs par minute et par identifiant → **429** avec `Retry-After` |
| Jeton falsifié | signature, audience, émetteur et expiration vérifiés ; **`alg: none` rejeté** |
| En-têtes HTTP | `WWW-Authenticate` conforme RFC 6750, en ASCII |

## Comptes de démonstration (mot de passe : `demo1234`)

| Identifiant | Rôle | Rattachement |
|---|---|---|
| `patient.p001` … `patient.p007` | PATIENT | P001 … P007 |
| `dr.mejri`, `dr.kooli`, `dr.saidi`, `dr.zouari`, `dr.ferchichi` | MEDECIN | M001 … M005 |
| `admin` | ADMIN | — |

## Variables d'environnement

| Variable | Défaut | Rôle |
|---|---|---|
| `JWT_SECRET` | *(obligatoire, ≥ 32 caractères)* | secret de signature partagé |
| `DATABASE_URL` | `sqlite://` | `auth_db` |
| `CLIENTS_SERVICE` | `outil-demo:demo-secret-outillage` | clients autorisés à obtenir un jeton SYSTEME |

## Lancement

```bash
# Docker (depuis la racine)
docker compose up --build -d postgres auth
# → via la Gateway : http://localhost:8080/auth/docs

# Isolé (base SQLite en mémoire, comptes de démo créés au démarrage)
cd services/auth
python -m venv .venv && .venv/Scripts/pip install -r requirements-dev.txt
JWT_SECRET=un-secret-local-d-au-moins-32-caracteres .venv/Scripts/uvicorn --factory app.main:creer_application --port 8001
# → http://localhost:8001/auth/health, puis POST /auth/login
```

## Tests

```bash
.venv/Scripts/python -m pytest -q      # 16 tests
```

Sans rien installer (Docker seul), depuis la racine du dépôt : `./scripts/tester-tout.sh auth`.

Les tests couvrent :
- la connexion des 3 rôles et le contenu du jeton ;
- la réponse identique pour un compte inconnu et un mauvais mot de passe ;
- l'anti-force brute (429, sans effet sur les autres comptes) ;
- `/auth/verify` avec l'en-tête Authorization ou le jeton dans l'URI d'origine (WebSocket) ;
- le refus des jetons absents, mal formés, signés avec un autre secret, expirés, ou en **`alg: none`** ;
- le jeton de service, les comptes de démo et le secret trop court refusé.
