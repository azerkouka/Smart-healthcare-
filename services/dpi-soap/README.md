# Service 1 : Dossier Patient Informatisé et facturation assurance (SOAP)

Ce service simule un **système institutionnel legacy** interfacé avec la CNAM (Caisse nationale
d'assurance maladie, Tunisie). Il vérifie les droits des assurés, émet des feuilles de soins
numérotées et certifiées, restitue un historique certifié des actes et compare les garanties
des différentes filières.

**Stack** : Java 17, Spring Boot 4.1, Spring Web Services 5 (contract-first), JAXB 4,
Spring Data JPA (Hibernate 7), Flyway, PostgreSQL.

## Pourquoi SOAP ?

| Besoin | Réponse de SOAP |
|---|---|
| Échange entre organismes (hôpital ↔ assurance), données certifiées | **Contrat strict** WSDL + XSD, versionné ; chaque requête est **validée contre le XSD** avant traitement |
| Nomenclatures normées (IUP, n° d'affilié, lettres-clés) | Types XSD contraints : `pattern`, `enumeration`, `fractionDigits` |
| Erreurs métier exploitables par la machine | **SOAP Faults** avec un détail typé `dpi:ErreurMetier` (code, statut, patient, acte) |
| Traçabilité de bout en bout | **En-tête SOAP** `dpi:Correlation`, lu, journalisé et renvoyé dans la réponse |
| Systèmes legacy (Java EE, .NET, SAP…) | Standard WS-I, outillage universel (SoapUI, zeep, JAX-WS) |

## Approche contract-first

```
contracts/soap/dpi-cnam.xsd ──(jaxb2-maven-plugin, au build)──► classes Java générées
contracts/soap/dpi-cnam.wsdl ─(copié tel quel)─────────────────► GET /soap/dpi.wsdl
```

Le WSDL n'est **pas** généré depuis le code : c'est le code qui se conforme au contrat.
Le même XSD sert trois fois : à la génération des classes, à la validation des requêtes et des
réponses (`PayloadValidatingInterceptor`), et dans les tests, qui revalident chaque réponse.

## Opérations

| Opération | Rôle | SOAP Faults possibles |
|---|---|---|
| `verifierDroitsCNAM(identifiantPatient, codeActe)` | droits ouverts et acte couvert → taux (80 / 50 / 100 %), tarif, plafond annuel, consommé, restant | `PATIENT_INCONNU`, `ACTE_INCONNU`, `DROITS_FERMES`, `ACTE_NON_COUVERT` |
| `emettreFeuilleDeSoins(identifiantPatient, medecinId, actes[], dateSoins?, referenceExterne?)` | feuille numérotée `FS-AAAA-NNNNNN` : lignes, part CNAM, ticket modérateur, plafond restant, empreinte SHA-256. **Idempotente** sur `referenceExterne`. | idem + `MEDECIN_INCONNU`, `REQUETE_INVALIDE` (date future, référence réutilisée pour un autre assuré) |
| `consulterHistorique(identifiantPatient, dateDebut, dateFin)` | actes de la période, ALD, totaux et certificat (empreinte du document) | `PATIENT_INCONNU`, `PERIODE_INVALIDE` |
| `comparerGaranties(priseEnChargeA, priseEnChargeB)` | différences de tiers payant, de plafond, de couverture et de taux par lettre-clé, avec le régime avantagé | `PRISE_EN_CHARGE_INCONNUE` |

Toute requête non conforme au XSD donne un Fault `REQUETE_INVALIDE` (faultcode `Client`),
avant même d'atteindre l'endpoint. Une erreur inattendue donne un faultcode `Server`, sans
trace Java.

**Un refus est un Fault, pas une réponse.** `verifierDroitsCNAM` répond normalement uniquement si
les droits sont ouverts **et** l'acte couvert. Sinon, le Fault porte le motif typé. Le consommateur
(l'orchestrateur) distingue ainsi sans ambiguïté « OK, à tel taux » de « refusé, pour tel motif ».

## Règles de remboursement (valeurs simulées)

`montant = coefficient × valeur de la lettre-clé × quantité`, arrondi au millime (`HALF_UP`).

| Prise en charge | Filière | Taux | Plafond annuel | Tiers payant |
|---|---|---|---|---|
| `PEC-PUB` | publique | 80 % sur tous les actes | aucun | oui |
| `PEC-PRIV` | privée (médecin de famille) | 80 % sur C, CS, TLC ; 50 % sur K, B, Z, TS | 600 TND | oui |
| `PEC-REMB` | remboursement | 50 % ; **TLC non couverte** | 600 TND | non |

- **ALD active** à la date des soins : **100 %, hors plafond**. C'est la simplification retenue : l'ALD couvre
  tous les actes ; en Tunisie, on parle d'APCI.
- **Plafond** : `part CNAM = min(montant × taux, plafond restant)`, consommé ligne par ligne. Le
  consommé est la somme des parts CNAM au taux STANDARD sur l'**année civile** (fuseau Africa/Tunis).
- **Ticket modérateur** = montant − part CNAM.
- Les **droits** s'apprécient à la date des soins : statut OUVERTS et date de fin non dépassée.
- L'émission verrouille l'affiliation (`SELECT … FOR UPDATE`) : deux feuilles simultanées ne
  peuvent pas consommer deux fois le même reste de plafond.

Nomenclature : `C` 45 TND · `CS` 60 · `TLC` 40 · `K-ECG` (K8 × 2,500) 20 · `B-TROPO`
(B120 × 0,270) 32,400 · `Z-THORAX` (Z20 × 1,500) 30 · `TS-SMUR` 150.

## Données de démo

Les **patients, le référentiel et les médecins** sont créés par les migrations Flyway
(`V2__referentiel.sql`, `V3__patients_demo.sql`). L'**historique** (28 feuilles) est généré au
premier démarrage par le vrai service de facturation (`InitialisationDonneesDemo`), avec des dates
relatives à aujourd'hui.

| Patient | Situation | Démonstration |
|---|---|---|
| P001 | publique, ALD cardiaque | 100 % (workflow A) |
| P002 | privée, ALD BPCO | 100 %, historique (workflow B) |
| P003 | droits **FERMÉS** | Fault `DROITS_FERMES` |
| P004 | privée, **558,600 / 600 TND consommés** | CS plafonnée à 41,400 au lieu de 48 |
| P005 | remboursement | Fault `ACTE_NON_COUVERT` sur TLC |
| P008 | droits **SUSPENDUS** | Fault `DROITS_FERMES` (statut SUSPENDUS) |
| P009 | remboursement, ALD **expirée** | taux standard 50 % |
| P010 | ayant droit `10789012/02` de P006 | numéro d'affilié avec rang |

## Endpoints

| URL | Rôle |
|---|---|
| `POST /soap/dpi` | les 4 opérations (routage sur l'élément racine du Body) |
| `GET /soap/dpi.wsdl` | WSDL ; l'adresse est réécrite selon l'URL d'appel (`transformWsdlLocations`) |
| `GET /soap/dpi-cnam.xsd` | XSD importé par le WSDL |
| `GET /health` | santé (base de données incluse) |

## Variables d'environnement

| Variable | Défaut | Rôle |
|---|---|---|
| `PORT` | `8081` | port HTTP |
| `DATABASE_URL` | `jdbc:postgresql://localhost:5432/dpi_db` | base dédiée au service |
| `DB_USER` / `DB_PASSWORD` | `dpi_user` / `dpi_pwd` | identifiants |
| `DEMO_DONNEES` | `true` | génère l'historique de démo si la base est vide |
| `LOG_FORMAT` | `logstash` | logs JSON, avec le `correlationId` issu de l'en-tête SOAP |
| `SOAP_TRACE` | `INFO` | `TRACE` journalise les messages SOAP complets |

## Lancement

```bash
# Avec Docker (depuis la racine du dépôt)
docker compose up --build -d postgres dpi-soap

# Isolé (JDK 17 + Maven), avec le PostgreSQL du compose
cd services/dpi-soap
mvn spring-boot:run
```

## Tests

```bash
mvn test      # 43 tests
```

Sans rien installer (Docker seul), depuis la racine du dépôt : `./scripts/tester-tout.sh dpi-soap`.

| Classe | Contenu |
|---|---|
| `CalculRemboursementTest` (unitaire, sans Spring) | 80 / 50 / 100 %, tarif par lettre-clé, quantité, ALD hors plafond, plafond partiel et consommé ligne par ligne, plafond épuisé, arrondi `HALF_UP`, invariant `CNAM + patient = montant`, empreinte |
| `DossierPatientSoapTest` (intégration) | application démarrée sur un port aléatoire, H2 migrée par Flyway, **vraies requêtes SOAP sur HTTP** : WSDL, XSD, les 4 opérations, les 8 codes de Fault, corrélation, idempotence, plafond. **Chaque réponse est revalidée contre le XSD.** |

Requêtes manuelles : [tests/soap/](../../tests/soap/), avec SoapUI ou curl, et
[tests/http/dpi-soap.http](../../tests/http/dpi-soap.http).

```bash
curl -s -H 'Content-Type: text/xml; charset=utf-8' \
     --data-binary @tests/soap/01-verifier-droits-P001-ald.xml http://localhost:8081/soap/dpi
```

## Sécurité

L'authentification JWT (en-tête `Authorization: Bearer`, vérifié par la Gateway puis par un filtre
du service) arrive en phase 8. WS-Security (UsernameToken ou signature XML) est une extension
possible, que le contrat permet sans modification.
