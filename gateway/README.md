# API Gateway (Nginx) : point d'entrée unique de la plateforme

La Gateway est le **seul point d'entrée** de la plateforme (port **8080**). Elle :
- route chaque préfixe vers son service, **sans réécriture d'URL** ;
- vérifie le **JWT** avant de transmettre la requête ;
- centralise le **CORS** ;
- relaie les **WebSocket** (SignalR, subscriptions GraphQL) et les **Server-Sent Events**.

**Image** : `nginx:1.30.8-alpine` (branche stable). **Configuration** : [`nginx.conf`](nginx.conf) et [`snippets/`](snippets/).

## Routes

| Préfixe | Service | Accès | Particularités |
|---|---|---|---|
| `/auth/` | auth:8001 | public | connexion, comptes de démo |
| `/soap/*.wsdl`, `/soap/*.xsd` | dpi-soap:8081 | **public** | un consommateur lit le contrat avant de s'authentifier |
| `/soap/` | dpi-soap:8081 | JWT | |
| `/api/` | portail-rest:8082 | JWT | |
| `/graphql` | dashboard-graphql:4000 | JWT | WebSocket (subscriptions), jeton en `?token=` |
| `/teleconsultation/` | teleconsultation:3000 | JWT | SignalR (WebSocket), jeton en `Authorization` (négociation) puis `?access_token=` |
| `/orchestrator/health` | orchestrateur:8000 | public | supervision |
| `/orchestrator/` | orchestrateur:8000 | JWT | **SSE** : `proxy_buffering off`, jeton en `?token=` |
| `/health` | (Gateway) | public | santé de la Gateway |
| `/` | client-web:80 | public | client React (fichiers statiques, repli SPA). Page d'accueil JSON si le conteneur est arrêté |

## Authentification : deux niveaux de contrôle

```
Navigateur ──► Gateway ──auth_request──► auth /auth/verify ──► 200 (+ X-User-Id, X-User-Role) ou 401
                  │
                  └──► service ── revérifie la signature du JWT, puis applique SES règles d'accès
```

1. **La Gateway** (`auth_request`) rejette tout jeton absent, falsifié ou expiré **avant** qu'il
   n'atteigne un service : 401 au format RFC 9457.
2. **Chaque service revérifie le JWT** (secret partagé HS256), puis applique ses règles métier, par exemple
   « un patient ne voit que ses données ». Un appel qui **contournerait** la Gateway (port direct)
   est donc refusé lui aussi. Vérifié sur les ports 8082, 4000, 3000 et 8000.
3. Les en-têtes `X-User-Id` et `X-User-Role` envoyés par un client sont **toujours écrasés** par la
   Gateway (anti-usurpation). Ils servent à la traçabilité, pas à l'autorisation.

**WebSocket et EventSource** ne peuvent pas envoyer d'en-tête `Authorization` : le jeton passe en
paramètre `?token=`. La Gateway transmet l'URI d'origine (`X-Original-URI`) au contrôle d'accès, et
**le journal n'enregistre jamais la query string** : le jeton n'apparaît pas dans les logs (vérifié).

## Autres fonctions

| Fonction | Mise en œuvre |
|---|---|
| **CORS centralisé** | seules les origines `localhost` ou `127.0.0.1` (ex. Vite sur `:5173`) sont autorisées. Les pré-vérifications `OPTIONS` reçoivent 204 avant tout contrôle d'accès. En production, le client est servi par la Gateway (même origine) |
| **Corrélation** | `X-Correlation-Id` repris du client, ou généré (`$request_id`), transmis aux services et renvoyé |
| **Erreurs** | 401 et 503 au format `application/problem+json`, au lieu des pages HTML de Nginx |
| **Résilience** | DNS Docker résolu à la demande (`resolver 127.0.0.11`) : la Gateway démarre même si un service est arrêté, et répond 503 pour ce seul service |
| **Journal** | JSON : méthode, URI (sans query string), statut, durée, amont, corrélation, **utilisateur et rôle** |
| **Durcissement** | `server_tokens off`, `X-Content-Type-Options: nosniff`, corps limité à 2 Mo |

## Port

8080 par défaut. Si ce port est déjà pris sur la machine (Oracle Database l'utilise, par exemple), on le change
dans `.env` :

```bash
GATEWAY_PORT=8088
URL_PUBLIQUE=http://localhost:8088      # liens envoyés au médecin et au patient
```

## Vérification

```bash
docker run --rm -v "$PWD/gateway/nginx.conf:/etc/nginx/nginx.conf:ro" \
  -v "$PWD/gateway/snippets:/etc/nginx/snippets:ro" --add-host auth:127.0.0.1 nginx:1.30.8-alpine nginx -t

curl -i localhost:8080/api/medecins                         # 401 (Gateway)
TOKEN=$(curl -s localhost:8080/auth/login -H 'Content-Type: application/json' \
  -d '{"username":"dr.mejri","password":"demo1234"}' | jq -r .accessToken)
curl -H "Authorization: Bearer $TOKEN" localhost:8080/api/medecins
```

Un scénario de **33 vérifications** a été exécuté à travers la Gateway, avec **33 réussites**. Il couvre :
- la connexion avec les 3 rôles ;
- les refus 401 et 403 ;
- l'isolation des patients en REST, SOAP et GraphQL ;
- les WebSocket GraphQL et SignalR ;
- les flux SSE (premier événement reçu en 15 ms, preuve de l'absence de mise en tampon) ;
- le CORS ;
- le contournement de la Gateway ;
- un workflow A complet authentifié de bout en bout.
