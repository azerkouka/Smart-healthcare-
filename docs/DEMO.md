# Démonstration de soutenance (10 min)

Ce document est le déroulé pas à pas : **ce qu'on fait**, **ce qu'on dit**, **ce qu'on doit voir**, et **que faire si ça rate**.
Toutes les commandes et durées ont été vérifiées sur la plateforme.

## Le déroulé en un coup d'œil

Le cahier des charges demande un script de **10 minutes** qui montre **chaque protocole** et **les 2 workflows** :

| Minute | Scène | Protocoles montrés à l'écran |
|---|---|---|
| 0:00 → 1:00 | 0. Présentation de l'architecture | les 5 protocoles (schéma) |
| 1:00 → 4:00 | 1. Urgence vitale : **workflow A** | **gRPC** (capteur → alerte, courbes), **SOAP** (droits CNAM, feuille de soins), **REST** (ambulance, RDV d'urgence), **GraphQL** (subscription, tableau de bord) |
| 4:00 → 8:30 | 2. Pré-alerte et téléconsultation : **workflow B** | **WebSocket** (SignalR : notifications, signalisation), **WebRTC** (vidéo P2P), **REST** (RDV, téléconsultation), **SOAP** (couverture de l'acte), **GraphQL** (compte rendu) |
| 8:30 → 9:30 | 3. Contrats et qualité | WSDL/XSD, OpenAPI, SDL, `.proto`, AsyncAPI |
| 9:30 → 10:00 | Conclusion | — |
| bonus | 4. Résilience (si le jury le demande ou s'il reste du temps) | disjoncteur, santé des services |

Commandes de pilotage (PowerShell, dossier du projet) : `.\scripts\demo.ps1 <action>`

| Action | Effet |
|---|---|
| `preparer` | base neuve, 12 services démarrés, IA préchauffée, contrôle de santé |
| `crise` | crise cardiaque de P001 → alerte ROUGE → **workflow A** (≈ 1 s) |
| `desaturation` | désaturation de P002 → alerte ORANGE → **workflow B** (≈ 13 s) |
| `chute` | chute de P007 → workflow A |
| `tachycardie` | tachycardie de P005 (montée progressive de la fréquence cardiaque) |
| `… -Patient P005` | vise un autre patient, par exemple `crise -Patient P005` ou `normal -Patient P001`. Le capteur simule **P001, P002, P005 et P007** (en ajouter : `CAPTEUR_PATIENTS` dans `.env`, puis `docker compose up -d capteur-simule`) |
| `panne` / `reparer` | arrête / redémarre le service de téléconsultation (résilience) |
| `normal` | tous les patients reviennent à la normale |
| `etat` | derniers workflows et santé, dans le terminal (secours) |
| `nettoyer` | termine les téléconsultations de répétition restées ouvertes (sinon elles bloquent les alertes du patient) |
| `soap`, `rest`, `graphql`, `grpc`, `teleconsultation` | interroge un seul service et affiche la requête et la réponse (voir « Tester chaque service séparément ») |

---

## 1. Avant la soutenance

### La veille
1. Faire **une répétition complète** de ce document.
2. Repartir ensuite d'une base neuve, pour que les identifiants recommencent à `WF-A-000001` :
   ```powershell
   .\scripts\demo.ps1 preparer
   ```
   Le script demande de confirmer l'effacement de la base de démonstration (données régénérées automatiquement).

### 30 minutes avant
```powershell
.\scripts\demo.ps1 preparer -GarderDonnees
```

Ce mode, sans effacer la base :
- démarre Docker s'il est arrêté (cela arrive souvent sur ce PC) ;
- attend les 12 services ;
- **préchauffe l'IA** : elle reste chargée 2 h, et le brouillon sort alors en 10 à 15 s au lieu de 45 s ;
- **termine les téléconsultations de répétition restées ouvertes**, qui bloqueraient sinon les alertes du patient (un seul workflow actif par patient).

Le script doit finir par **« PRÊT »** et **« tous les services sont UP »**.

### Mise en place de l'écran

Un **seul navigateur** (Chrome ou Edge), **3 onglets** sur `http://localhost:8088`. Chaque onglet garde sa propre session.

| Onglet | Compte (mot de passe `demo1234`) | Page |
|---|---|---|
| 1 | `admin` | **Workflows** |
| 2 | `dr.kooli` | **Tableau de bord** (c'est le médecin traitant de P002 : il recevra la téléconsultation) |
| 3 | `patient.p002` | **Accueil** |

Également ouverts :
- un **terminal PowerShell** dans le dossier du projet ;
- **VS Code** sur le dossier `contracts/`.

À vérifier :
- le zoom du navigateur est à 100 % ou 90 % ;
- les notifications de Windows sont coupées ;
- la **caméra** est autorisée pour `localhost`. Pour le vérifier, faire un essai de téléconsultation la veille.

---

## 2. Déroulé

### Scène 0 : présentation (1 min)

**Montrer** le schéma d'architecture du `README.md`.

**Dire** :
> « Smart Healthcare relie un hôpital et des patients suivis à domicile. Des capteurs envoient les constantes ; le score NEWS2 classe chaque mesure ; une alerte déclenche automatiquement un workflow. La plateforme comprend 5 services, chacun avec un protocole différent, choisi pour son usage : SOAP pour le dossier et l'assurance CNAM, REST pour le portail patient, GraphQL pour le tableau de bord, gRPC pour la télémétrie, WebRTC pour la téléconsultation. Un orchestrateur coordonne le tout, derrière une API Gateway avec authentification JWT. »

### Scène 1 : urgence vitale, workflow A (3 min)

1. **Onglet 2** (dr.kooli, tableau de bord) : montrer la liste triée par gravité, les couleurs et icônes de risque, et la colonne **Alertes** avec la mention « Temps réel ».
2. **Terminal** :
   ```powershell
   .\scripts\demo.ps1 crise
   ```
3. **Ce qu'on voit, en 1 à 2 s et sans recharger** : l'alerte **« Crise cardiaque »** arrive en haut de la colonne Alertes (critique, NEWS2 12, ambulance AMB-…, CNAM ouverte), et P001 passe en **rouge** dans la liste.

   > « Le capteur a envoyé ses mesures en **gRPC** ; le service de télémétrie a calculé un score NEWS2 de 12 et détecté une crise cardiaque ; l'alerte a été poussée à l'orchestrateur par un flux gRPC, et jusqu'au navigateur par une **subscription GraphQL** sur WebSocket. »

4. Cliquer sur **P001** : les courbes montrent la FC à 165 et la SpO₂ qui baisse. Survoler une courbe pour afficher l'infobulle.
   > « Les courbes sont alimentées en direct : l'orchestrateur traduit le flux gRPC en Server-Sent Events, car un navigateur ne parle pas gRPC. »
5. **Onglet 1** (admin) : le workflow **WF-A** est **Terminé**, avec 7 étapes cochées. Lire les étiquettes de protocole : gRPC, SOAP, REST, GraphQL.
   > « En 0,2 seconde, l'orchestrateur a vérifié les droits CNAM en SOAP (100 % grâce à l'affection longue durée), déclenché une ambulance et réservé un rendez-vous d'urgence en REST, publié la fiche d'intervention en GraphQL et émis la feuille de soins en SOAP. »
6. Cliquer sur **« Détail des étapes »**, puis sur **« Échanges »** sous l'étape **SOAP** « Vérification des droits CNAM » : on voit la requête (`identifiantPatient`, `codeActe`) et la réponse du service SOAP (`taux: 100`, `filiere: PUBLIQUE`, `motifTaux: ALD`).
   > « C'est le contrat WSDL qui a permis à l'orchestrateur, écrit en Python, d'appeler ce service Java sans partager une ligne de code. »

**Si l'alerte n'apparaît pas** : `.\scripts\demo.ps1 etat`. Le même scénario rejoué en moins de 60 s est **filtré exprès** (anti-rafale, pour éviter d'envoyer deux ambulances). Utiliser `chute` à la place.

### Scène 2 : pré-alerte et téléconsultation, workflow B (4 min 30)

1. **Terminal** :
   ```powershell
   .\scripts\demo.ps1 desaturation
   ```
2. **Pendant les ≈ 13 s de dégradation progressive**, dire :
   > « Cette fois, la saturation baisse progressivement. Le niveau de risque est ORANGE : pas d'ambulance, mais une téléconsultation. »
3. **Ce qu'on voit** :
   - **onglet 2** : la pré-alerte ORANGE arrive, puis une **notification** « Téléconsultation planifiée » avec le bouton **Rejoindre la salle** ;
   - **onglet 1** : WF-B est **En attente** à l'étape 7, « En attente de la fin de la téléconsultation » (WebSocket) ;
   - **onglet 3** (patient) : la même notification ; la téléconsultation apparaît dans « Mes téléconsultations », et le rendez-vous réservé en **REST** dans « Prochains rendez-vous ».

   > « L'orchestrateur a choisi le médecin traitant, vérifié en SOAP que la téléconsultation est remboursée, réservé un créneau en REST, créé la téléconsultation ; le service 5 a prévenu le médecin et le patient par SignalR (service écrit en C#). Le workflow attend maintenant la fin de l'appel. »
4. **Onglet 2** : cliquer sur **Rejoindre la salle**. **Onglet 3** : cliquer aussi sur **Rejoindre la salle** (ou **Rejoindre** dans la liste). La vidéo s'établit, et les **constantes du patient** défilent pendant l'appel (SpO₂ autour de 92 %).
   > « La vidéo passe directement d'un navigateur à l'autre en WebRTC ; le serveur ne sert qu'à la signalisation. Les constantes arrivent en direct, relayées depuis le flux gRPC. »
5. **Onglet 2** : écrire des notes rapides, par exemple :
   `dyspnée depuis 2 jours, toux, SpO2 92 %, pas de fièvre, BPCO connue`
   Cliquer sur **Brouillon par IA locale** (10 à 15 s), puis sur **Reprendre dans les notes**.
   > « Un modèle de langage **local**, Ollama : aucune donnée médicale ne sort de la plateforme. L'IA rédige un brouillon, mais **ne décide jamais** : la décision reste au médecin. »
6. Choisir la décision **Ambulance**, puis **Terminer la téléconsultation** et **Confirmer**.
7. **Ce qu'on voit** :
   - **onglet 3** : « Téléconsultation terminée », avec « Une ambulance a été demandée » ;
   - **onglet 1** : WF-B **Terminé**, et un **nouveau WF-A**, sous-workflow de WF-B, avec le même identifiant de corrélation.

   > « Le service 5 a notifié l'orchestrateur par webhook ; le workflow B a repris, et la décision « ambulance » l'a escaladé vers le workflow d'urgence. »

**Si la vidéo ne s'établit pas** (caméra occupée) : continuer. L'appel fonctionne en audio seul ou en réception seule, et les constantes, notes et décision ne dépendent pas de la vidéo.

**Si l'IA est lente ou indisponible** : un brouillon « Modèle de texte » est produit automatiquement. C'est le repli prévu, à présenter comme tel.

### Scène 3 : contrats et qualité (1 min)

1. **VS Code**, dossier `contracts/` : montrer un fichier par protocole (WSDL, OpenAPI, `.graphql`, `.proto`, AsyncAPI).
   > « Les contrats sont écrits d'abord, et sont la source unique de vérité : le code Java est généré depuis l'XSD, les stubs gRPC depuis le `.proto`, et les tests vérifient que chaque service expose exactement son contrat. »
2. Annoncer les chiffres :
   > « 370 tests unitaires ; les 2 workflows testés avec des mocks, puis avec les vrais services, branches d'erreur comprises ; 54 requêtes Postman avec 87 assertions ; 29 vérifications dans un vrai navigateur, dont un appel vidéo réel. Tout se lance avec Docker seul, et la plateforme démarre avec une seule commande : `docker compose up --build`. »

### Conclusion (30 s)

> « En résumé : 5 protocoles, chacun choisi pour son usage, coordonnés par une orchestration traçable de bout en bout, sécurisée par JWT, résiliente aux pannes, et une IA locale qui assiste sans décider. »

### Scène 4 (bonus) : résilience (2 min)

1. **Terminal** :
   ```powershell
   .\scripts\demo.ps1 panne
   ```
2. **Onglet 2** : ouvrir le dossier de **P002**. Il s'affiche quand même, avec le bandeau **« Affichage partiel : Source téléconsultation indisponible »**.
3. **Onglet 1** → **Santé des services** : `teleconsultation` est **Indisponible** et la plateforme est « dégradée ».
   > « Un disjoncteur isole la source en panne : le tableau de bord reste utilisable et signale précisément ce qui manque, au lieu de tomber entièrement. »
4. **Terminal** :
   ```powershell
   .\scripts\demo.ps1 reparer
   ```
   Après environ 7 s, la page Santé repasse **tout UP**.

---

## 3. Adapter la durée

- **Moins de 10 min** : scène 1, puis scène 2 sans le brouillon IA. Citer les contrats et les tests à l'oral.
- **15 min** : ajouter la scène 4 (résilience), et montrer une query dans Apollo Sandbox (`tests/graphql/requetes.graphql`, query 9 : une requête, trois services).

---

## Tester chaque service séparément

Si le jury demande de voir un service précis, une commande l'interroge et affiche la **requête** et la **réponse** :

| Service | Commande | Ce qui s'affiche | Équivalent dans le navigateur |
|---|---|---|---|
| **S1 SOAP** | `.\scripts\demo.ps1 soap` | `verifierDroitsCNAM(P001)` → taux 100 % (ALD) ; puis P003 → **SOAP Fault** HTTP 500, code `DROITS_FERMES` | http://localhost:8088/soap/dpi.wsdl (contrat public) |
| **S2 REST** | `.\scripts\demo.ps1 rest` | créneaux paginés, profil de P001, **403** (un patient lit un autre dossier), **401** (sans jeton) | http://localhost:8082/docs (Swagger) |
| **S3 GraphQL** | `.\scripts\demo.ps1 graphql` | la fiche de P001 en **une requête** qui assemble 4 sources, et les compteurs DataLoader | http://localhost:4000/graphql (Apollo Sandbox) |
| **S4 gRPC** | `.\scripts\demo.ps1 grpc` | dernières mesures de 4 patients (unaire), puis **5 s de flux** `SuivreConstantes` | — (grpcurl : `tests/grpc/grpcurl.md`) |
| **S5 Téléconsultation** | `.\scripts\demo.ps1 teleconsultation` | santé (source des constantes gRPC, IA locale), téléconsultations du médecin | la salle vidéo (scène 2) |

Durée : 2 à 6 s par commande (la commande gRPC lance un conteneur grpcurl).

---

### Swagger (service REST et orchestrateur)

1. Copier un jeton **sans** le mot « Bearer » :
   ```powershell
   (Invoke-RestMethod -Method Post -Uri http://localhost:8088/auth/login -ContentType "application/json" -Body '{"username":"patient.p001","password":"demo1234"}').accessToken | Set-Clipboard
   ```
2. Ouvrir **http://localhost:8082/docs** (portail REST) ou **http://localhost:8000/orchestrator/docs** (orchestrateur).
3. Cliquer sur **Authorize** (en haut à droite), coller (Ctrl+V), puis **Authorize** et **Close**. Les cadenas se ferment.
4. Ouvrir une opération, par exemple `GET /api/patients/{patientId}/profil`, puis **Try it out**, `P001` et **Execute** → **200** et le profil.
5. Refaire avec `P002` → **403 Accès refusé** : un patient ne voit que ses propres données.

---

## 4. Questions probables du jury

| Question | Réponse courte |
|---|---|
| Pourquoi SOAP pour le dossier et la CNAM ? | Échange institutionnel : contrat strict validé par XSD, erreurs typées (SOAP Faults), standard des organismes d'assurance |
| Pourquoi gRPC pour la télémétrie ? | Flux continus et compacts sur HTTP/2, les 3 types de streaming, un contrat `.proto` partagé par Python, Node et C# |
| Pourquoi GraphQL pour le tableau de bord ? | Le médecin choisit ses champs ; une seule requête agrège 4 sources ; DataLoader évite le problème N+1 ; subscriptions pour le temps réel |
| Pourquoi pas l'IA pour orchestrer ? | Un workflow médical doit être **déterministe, testable et traçable**. L'IA ne fait que rédiger un brouillon, relu par le médecin |
| Que se passe-t-il si un service tombe pendant un workflow ? | Les erreurs passagères sont rejouées (3 tentatives) ; les erreurs métier suivent la règle de l'étape (continuer, compenser, échouer) ; chaque étape est enregistrée avant d'être exécutée, ce qui permet la reprise après redémarrage |
| Une ambulance peut-elle partir deux fois ? | Non : **une seule intervention par épisode de crise** (les rappels du capteur toutes les 60 s sont reconnus comme la même crise), un seul workflow actif par patient, et des clés d'idempotence sur les appels. Si l'intervention a échoué, le rappel suivant la relance |
| Comment est gérée la sécurité ? | JWT à 3 rôles ; contrôle par la Gateway **et** par chaque service ; un patient ne voit que ses données ; une base par service |
| Est-ce prêt pour la production ? | Pas encore : HTTPS, secrets imposés, ports internes fermés, serveur TURN, sauvegardes et supervision manquent. C'est listé dans le README, § 9 |
| Comment testez-vous les contrats ? | `./scripts/valider-contrats.sh` valide les 7 fichiers ; les tests de chaque service comparent le code au contrat (`docs/TESTER-LES-CONTRATS.md`) |

---

## 5. Si quelque chose ne va pas

| Problème | Solution |
|---|---|
| Page inaccessible, `docker` ne répond pas | `.\scripts\demo.ps1 preparer -GarderDonnees` (≈ 2 min) |
| Une alerte ne déclenche rien | `.\scripts\demo.ps1 etat`. Un workflow **« EN_ATTENTE »** d'une répétition bloque le patient : `.\scripts\demo.ps1 nettoyer`. Sinon, attendre 2 min 30 entre deux crises du même patient (au-delà, c'est une nouvelle crise) ou utiliser un autre patient (`chute`) |
| La notification de téléconsultation n'apparaît pas | onglet 3 → **Accueil** : la téléconsultation est dans la liste, avec **Rejoindre** |
| Caméra refusée ou occupée | continuer en audio ou en réception seule (prévu par l'application) |
| Une page affiche « session expirée » | se reconnecter : le jeton dure 8 h |
| Pas d'Internet | **tout fonctionne en local** ; seul l'éditeur Apollo Sandbox demande Internet (utiliser PowerShell ou Postman à la place) |
