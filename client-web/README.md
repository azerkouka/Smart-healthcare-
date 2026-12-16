# Client web (React + Vite)

C'est l'interface de la plateforme pour les trois rôles. Elle est servie **derrière la Gateway** (route `/`) : l'API, les WebSocket et les flux SSE partagent donc la même origine. Il n'y a pas de CORS en production et un seul port est exposé.

**Stack**
- React 19.3, react-router 8.5, TypeScript 5.9, Vite 8.3 ;
- @microsoft/signalr 10, pour la signalisation et les notifications (hubs SignalR du service 5, en C#) ;
- graphql-ws 6.4, pour les subscriptions.

Il n'y a ni framework CSS ni bibliothèque de graphiques : les courbes sont tracées en SVG à la main.

## Écrans

| Rôle | Écran | Sources (protocole) |
|---|---|---|
| tous | Connexion : choix du rôle, puis d'un compte de démonstration | auth (`/auth/comptes-demo`, `/auth/login`) |
| Patient | Accueil : téléconsultations à rejoindre, prochains rendez-vous, constantes du capteur en direct | S5 REST, S2 REST, orchestrateur SSE |
| Patient | Rendez-vous : réservation d'un créneau libre (`Idempotency-Key`), liste, annulation | S2 REST |
| Patient | Ordonnances, profil (coordonnées modifiables) | S2 REST |
| Patient, Médecin | **Salle de téléconsultation** : vidéo pair à pair, constantes pendant l'appel | S5 SignalR (hub `/salle`) + WebRTC |
| Médecin | Tableau de bord : effectifs par risque, liste filtrable (risque, service, recherche), **alertes en temps réel**, acquittement | S3 GraphQL (query, subscription, mutation) |
| Médecin | Dossier patient : toutes les sources en une requête, **courbes en direct** et démarrage d'une téléconsultation | S3 GraphQL, orchestrateur SSE (pont gRPC), S5 REST |
| Médecin | Salle : notes, **brouillon par IA locale** (à relire), décision, clôture | S5 REST |
| Admin | Workflows en direct : état de chaque étape (réussie, en cours, échec, ignorée, compensée), protocole, tentatives, échanges ; déclenchement manuel | orchestrateur REST + SSE |
| Admin | Santé : `/health` de chaque service, latence, détails | orchestrateur (`/orchestrator/sante`) |

Les **notifications temps réel** (hub SignalR `/notifications`) préviennent le patient et le médecin dès qu'une téléconsultation est planifiée, par exemple par le workflow B. La notification contient un bouton « Rejoindre la salle ».

## Authentification

- Le jeton JWT est conservé dans `sessionStorage`. Chaque onglet a donc sa propre session, ce qui permet d'ouvrir le médecin et le patient côte à côte pendant la démonstration.
- Il est envoyé :
  - en en-tête `Authorization` pour les appels HTTP ;
  - en `?token=` pour EventSource et les WebSocket, qui ne peuvent pas envoyer d'en-tête ;
  - par `accessTokenFactory` pour SignalR (en-tête à la négociation, `?access_token=` pour le WebSocket).
- Un 401 ou l'expiration du jeton ramène à la connexion.
- Un lien de téléconsultation ouvert sans session est conservé : on y revient après la connexion.
- Les routes sont gardées par rôle. Les services revérifient le jeton : la garde n'est qu'un confort d'interface.
- Chaque requête porte un `X-Correlation-Id` (`web-…`), retrouvable dans les journaux de tous les services.

## Visualisation des constantes

- **Petits multiples** : une courbe par constante, car FC, SpO₂, FR, température et TA n'ont pas la même échelle. Il n'y a jamais de double axe.
- Ligne de 2 px, grille fine discrète, fenêtre glissante. La **zone normale NEWS2** (score 0) apparaît en fond léger.
- Étiquette directe de la dernière valeur.
- **Réticule et infobulle** au survol, et une **vue tableau** comme alternative accessible.
- Palette validée par script pour le daltonisme, en clair comme en sombre :
  - série 1 : `#2a78d6` / `#3987e5` ;
  - série 2 (diastolique) : `#eb6834` / `#d95926`.
- **Le niveau de risque** utilise une palette de statut réservée (vert `#0ca30c`, orange `#ec835a`, rouge `#d03b3b`), toujours **avec une icône de forme distincte et un libellé** : losange « Critique », triangle « Surveillance », coche « Stable ». La couleur ne porte jamais seule l'information.
- Thème sombre automatique (`prefers-color-scheme`). L'interface s'adapte jusqu'à 400 px de large.

## WebRTC

Le protocole est décrit dans [`contracts/asyncapi/teleconsultation.asyncapi.yaml`](../contracts/asyncapi/teleconsultation.asyncapi.yaml) et mis en œuvre dans [`src/hooks/useSalle.ts`](src/hooks/useSalle.ts).

- Le **médecin crée l'offre** lorsque le patient est présent (`joined.pairPresent` ou `peer-joined`) ; le patient répond. Les candidats ICE arrivant avant la description distante sont mis en file.
- `peer-left` : nouvelle `RTCPeerConnection` et attente du retour du pair. SignalR se reconnecte seul (`withAutomaticReconnect`) et le client renvoie `join` (`onreconnected`).
- Sans caméra, l'appel passe en audio seul ; sans micro non plus, en réception seule. L'appel reste possible dans tous les cas.

## Lancer

```bash
# Avec toute la plateforme (recommandé) : http://localhost:8080 (ou GATEWAY_PORT)
docker compose up --build

# En développement (rechargement à chaud), Gateway déjà démarrée :
cd client-web
npm install
GATEWAY_URL=http://localhost:8080 npm run dev      # http://localhost:5173 (proxy Vite vers la Gateway)
npm run build                                      # vérification des types + build de production
```

## Tests de bout en bout

Ils se déroulent dans un vrai navigateur (Chromium headless, Playwright), contre la plateforme démarrée, sans bouchon. La caméra et le micro sont simulés par Chromium : deux contextes, médecin et patient, établissent **un vrai appel WebRTC**.

```bash
cd client-web
npx playwright install chromium        # une seule fois
BASE_URL=http://localhost:8080 npm run e2e
```

Le parcours vérifie dans l'ordre :
1. la redirection vers la connexion et le refus d'un mauvais mot de passe ;
2. le tableau de bord GraphQL et le filtre par risque ;
3. l'**injection d'une crise cardiaque** dans le capteur, puis l'alerte affichée en temps réel et P001 passé en ROUGE ;
4. les courbes alimentées en direct et l'infobulle ;
5. le workflow A et ses étapes, un déclenchement manuel, la santé de tous les services ;
6. la réservation puis l'annulation d'un rendez-vous, et la modification du profil ;
7. la téléconsultation : création, notification au patient, vidéo dans les deux sens, constantes pendant l'appel, décision et fin des deux côtés ;
8. l'absence de défilement horizontal à 400 px.

Des captures d'écran sont enregistrées dans `e2e/captures/`.
