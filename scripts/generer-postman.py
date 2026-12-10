"""Génère tests/postman/smart-healthcare.postman_collection.json (format Postman v2.1).

Usage (depuis la racine du dépôt) : python scripts/generer-postman.py .

Chaque requête porte des assertions (pm.test) ; les jetons et identifiants sont chaînés par
variables de collection : la collection s'exécute entière avec newman, dans l'ordre.
"""
import json
import sys
from pathlib import Path

RACINE = Path(sys.argv[1])
SOAP = RACINE / "tests" / "soap"


def script(*lignes):
    return [{"listen": "test", "script": {"type": "text/javascript", "exec": list(lignes)}}]


def statut(*codes):
    if len(codes) == 1:
        return f"pm.test('HTTP {codes[0]}', () => pm.response.to.have.status({codes[0]}));"
    return f"pm.test('HTTP {' ou '.join(map(str, codes))}', () => pm.expect(pm.response.code).to.be.oneOf({list(codes)}));"


def requete(nom, methode, chemin, *, jeton="tokenMedecin", corps=None, brut=None, type_brut="json",
            entetes=None, tests=(), description=None, base="{{gateway}}"):
    h = [{"key": k, "value": v} for k, v in (entetes or {}).items()]
    if jeton:
        h.insert(0, {"key": "Authorization", "value": f"Bearer {{{{{jeton}}}}}"})
    r = {"method": methode, "header": h, "url": f"{base}{chemin}"}
    if corps is not None:
        r["body"] = {"mode": "raw", "raw": json.dumps(corps, ensure_ascii=False, indent=2),
                     "options": {"raw": {"language": "json"}}}
        h.append({"key": "Content-Type", "value": "application/json"})
    if brut is not None:
        r["body"] = {"mode": "raw", "raw": brut, "options": {"raw": {"language": type_brut}}}
        h.append({"key": "Content-Type", "value": "text/xml; charset=utf-8"})
    if description:
        r["description"] = description
    return {"name": nom, "request": r, "event": script(*tests) if tests else []}


def graphql(nom, query, variables=None, *, jeton="tokenMedecin", tests=()):
    r = requete(nom, "POST", "/graphql", jeton=jeton, tests=tests)
    r["request"]["header"].append({"key": "Content-Type", "value": "application/json"})
    r["request"]["body"] = {"mode": "graphql", "graphql": {"query": query, "variables": json.dumps(variables or {}, ensure_ascii=False)}}
    return r


def soap(nom, fichier, *tests):
    return requete(nom, "POST", "/soap/dpi", brut=(SOAP / fichier).read_text(encoding="utf-8"), type_brut="xml", tests=tests)


def connexion(nom, utilisateur, variable, role):
    return requete(nom, "POST", "/auth/login", jeton=None, corps={"username": utilisateur, "password": "demo1234"}, tests=(
        statut(200),
        "const r = pm.response.json();",
        f"pm.test('rôle {role}', () => pm.expect(r.utilisateur.role).to.eql('{role}'));",
        f"pm.collectionVariables.set('{variable}', r.accessToken);",
    ))


dossiers = [
    {"name": "0. Authentification (JWT)", "item": [
        connexion("Connexion médecin (dr.mejri)", "dr.mejri", "tokenMedecin", "MEDECIN"),
        connexion("Connexion patient (patient.p001)", "patient.p001", "tokenPatient", "PATIENT"),
        connexion("Connexion administrateur", "admin", "tokenAdmin", "ADMIN"),
        requete("Mauvais mot de passe → 401", "POST", "/auth/login", jeton=None, corps={"username": "dr.mejri", "password": "faux"},
                tests=(statut(401), "pm.test('problem+json', () => pm.expect(pm.response.json().title).to.eql('Identifiants invalides'));")),
        requete("Identité du porteur du jeton", "GET", "/auth/me",
                tests=(statut(200), "pm.test('médecin M001', () => pm.expect(pm.response.json().medecinId).to.eql('M001'));")),
        requete("Jeton de service SYSTEME (outillage : grpcurl, scripts)", "POST", "/auth/jeton-service", jeton=None,
                corps={"clientId": "outil-demo", "clientSecret": "demo-secret-outillage"},
                tests=(statut(200), "pm.test('jeton présent', () => pm.expect(pm.response.json().accessToken).to.be.a('string'));")),
        requete("Comptes de démonstration (public)", "GET", "/auth/comptes-demo", jeton=None,
                tests=(statut(200), "pm.test('13 comptes', () => pm.expect(pm.response.json().comptes).to.have.length(13));")),
    ]},
    {"name": "1. Gateway", "item": [
        requete("Santé de la Gateway (public)", "GET", "/health", jeton=None, tests=(statut(200),)),
        requete("Sans jeton → 401 (refusé par la Gateway)", "GET", "/api/medecins", jeton=None,
                tests=(statut(401), "pm.test('corrélation renvoyée', () => pm.expect(pm.response.headers.get('X-Correlation-Id')).to.be.ok);")),
        requete("Jeton falsifié → 401", "GET", "/api/medecins", jeton=None, entetes={"Authorization": "Bearer eyJhbGciOiJub25lIn0.eyJzdWIiOiJ4In0."},
                tests=(statut(401),)),
    ]},
    {"name": "2. S1 DPI et CNAM (SOAP)", "item": [
        requete("WSDL (contrat public)", "GET", "/soap/dpi.wsdl", jeton=None,
                tests=(statut(200), "pm.test('4 opérations', () => ['verifierDroitsCNAM','emettreFeuilleDeSoins','consulterHistorique','comparerGaranties'].forEach(o => pm.expect(pm.response.text()).to.include(o)));")),
        soap("verifierDroitsCNAM : P001 en ALD → 100 %", "01-verifier-droits-P001-ald.xml", statut(200),
             "pm.test('taux 100', () => pm.expect(pm.response.text()).to.include('<ns2:tauxRemboursement>100.00'));"),
        soap("verifierDroitsCNAM : P004, plafond presque atteint", "02-verifier-droits-P004-plafond.xml", statut(200),
             "pm.test('filière privée', () => pm.expect(pm.response.text()).to.include('PRIVEE'));"),
        soap("SOAP Fault DROITS_FERMES (P003)", "03-fault-droits-fermes-P003.xml", statut(500),
             "pm.test('code métier', () => pm.expect(pm.response.text()).to.include('<ns2:code>DROITS_FERMES'));"),
        soap("SOAP Fault ACTE_NON_COUVERT (P005, téléconsultation)", "04-fault-acte-non-couvert-P005.xml", statut(500),
             "pm.test('code métier', () => pm.expect(pm.response.text()).to.include('<ns2:code>ACTE_NON_COUVERT'));"),
        soap("emettreFeuilleDeSoins (idempotente)", "05-emettre-feuille-P006.xml", statut(200),
             "pm.test('numéro de feuille', () => pm.expect(pm.response.text()).to.match(/FS-\\d{4}-\\d{6}/));"),
        soap("consulterHistorique certifié (P002)", "06-consulter-historique-P002.xml", statut(200),
             "pm.test('ALD-14', () => pm.expect(pm.response.text()).to.include('ALD-14'));"),
        soap("comparerGaranties : publique / privée", "07-comparer-garanties-PUB-PRIV.xml", statut(200),
             "pm.test('deux filières', () => { pm.expect(pm.response.text()).to.include('PEC-PUB'); pm.expect(pm.response.text()).to.include('PEC-PRIV'); });"),
        soap("SOAP Fault REQUETE_INVALIDE (validation XSD)", "08-fault-requete-invalide-xsd.xml", statut(500),
             "pm.test('rejet XSD', () => pm.expect(pm.response.text()).to.include('REQUETE_INVALIDE'));"),
    ]},
    {"name": "3. S2 Portail patient (REST)", "item": [
        requete("Médecins pratiquant la téléconsultation", "GET", "/api/medecins?teleconsultation=true",
                tests=(statut(200), "pm.test('tous en téléconsultation', () => pm.response.json().forEach(m => pm.expect(m.teleconsultation).to.be.true));")),
        requete("Rendez-vous à venir de P003 (pour éviter un chevauchement)", "GET", "/api/rendez-vous?patientId=P003&aVenir=true&statut=CONFIRME&taille=100",
                jeton="tokenAdmin", tests=(
            statut(200),
            "pm.collectionVariables.set('occupesP003', JSON.stringify(pm.response.json().elements.map(r => [r.debut, r.fin])));")),
        requete("Créneaux libres (le premier compatible avec l'agenda de P003 est mémorisé)", "GET", "/api/creneaux?taille=100", tests=(
            statut(200), "const p = pm.response.json();",
            "pm.test('pagination', () => pm.expect(p).to.include.keys('page','taille','total','pages','elements'));",
            "const occupes = JSON.parse(pm.collectionVariables.get('occupesP003') || '[]').map(([d, f]) => [Date.parse(d), Date.parse(f)]);",
            "const libre = p.elements.find(c => occupes.every(([d, f]) => Date.parse(c.fin) <= d || Date.parse(c.debut) >= f));",
            "pm.test('un créneau compatible existe', () => pm.expect(libre).to.be.ok);",
            "pm.collectionVariables.set('creneauId', libre.id);")),
        requete("Réserver ce créneau pour P003 → 201", "POST", "/api/rendez-vous", jeton="tokenAdmin",
                entetes={"Idempotency-Key": "{{$guid}}"},
                corps={"patientId": "P003", "creneauId": "{{creneauId}}", "type": "PRESENTIEL", "motif": "Bilan diabète (Postman)"},
                tests=(statut(201), "pm.collectionVariables.set('rdvId', pm.response.json().id);",
                       "pm.test('confirmé', () => pm.expect(pm.response.json().statut).to.eql('CONFIRME'));")),
        requete("Même créneau pour un autre patient → 409 (réservation atomique)", "POST", "/api/rendez-vous", jeton="tokenAdmin",
                corps={"patientId": "P005", "creneauId": "{{creneauId}}", "type": "PRESENTIEL"},
                tests=(statut(409), "pm.test('RFC 9457', () => pm.expect(pm.response.headers.get('Content-Type')).to.include('problem+json'));")),
        requete("Modifier le motif", "PATCH", "/api/rendez-vous/{{rdvId}}", jeton="tokenAdmin", corps={"motif": "Bilan diabète + renouvellement"},
                tests=(statut(200),)),
        requete("Annuler → 204 (créneau libéré)", "DELETE", "/api/rendez-vous/{{rdvId}}", jeton="tokenAdmin", tests=(statut(204),)),
        requete("Annuler à nouveau → 409", "DELETE", "/api/rendez-vous/{{rdvId}}", jeton="tokenAdmin", tests=(statut(409),)),
        requete("Profil de P001 (par P001)", "GET", "/api/patients/P001/profil", jeton="tokenPatient", tests=(statut(200),)),
        requete("Profil de P002 par P001 → 403 (isolation des patients)", "GET", "/api/patients/P002/profil", jeton="tokenPatient", tests=(statut(403),)),
        requete("Téléphone invalide → 400 avec le détail des champs", "PATCH", "/api/patients/P001/profil", jeton="tokenPatient",
                corps={"telephone": "abc"}, tests=(statut(400), "pm.test('champ en erreur', () => pm.expect(JSON.stringify(pm.response.json())).to.include('telephone'));")),
        requete("Ordonnances de P001", "GET", "/api/patients/P001/ordonnances", jeton="tokenPatient", tests=(statut(200),)),
        requete("Déclencher une ambulance (idempotent)", "POST", "/api/ambulances/dispatch", entetes={"Idempotency-Key": "{{$guid}}"},
                corps={"patientId": "P001", "motif": "Crise cardiaque (Postman)", "priorite": "P1"},
                tests=(statut(201), "pm.collectionVariables.set('missionId', pm.response.json().id);")),
        requete("Suivre la mission", "GET", "/api/ambulances/{{missionId}}",
                tests=(statut(200), "pm.test('statut simulé', () => pm.expect(pm.response.json().statut).to.be.oneOf(['DEMANDEE','ENGAGEE','SUR_PLACE','EN_TRANSPORT','ARRIVEE_HOPITAL']));")),
    ]},
    {"name": "4. S3 Tableau de bord (GraphQL)", "item": [
        graphql("Fiche patient complète en une requête (4 sources)", """query FichePatient($id: ID!) {
  patient(id: $id) {
    id nom prenom age niveauRisque pathologies
    service { code nom }
    dernieresConstantes { horodatage frequenceCardiaque spo2 scoreNews2 niveauRisque }
    alertesRecentes(limite: 3) { type priorite message horodatage }
    traitementEnCours { medicament posologie }
    rendezVous(aVenir: true) { debut type medecinNom }
    teleconsultations { statut decision }
  }
}""", {"id": "P001"}, tests=(statut(200), "const r = pm.response.json();",
                             "pm.test('pas d\\'erreur', () => pm.expect(r.errors).to.be.undefined);",
                             "pm.test('DataLoader : compteurs d\\'appels exposés', () => pm.expect(r.extensions.appelsSources).to.include.keys('sql','grpc'));")),
        graphql("Liste filtrée par risque (N+1 évité)", """query Tableau($filtre: FiltrePatients) {
  patients(filtre: $filtre, limite: 20) { id nom niveauRisque dernieresConstantes { scoreNews2 } alertesRecentes(limite: 1) { type } }
}""", {"filtre": {"niveauRisque": ["ROUGE", "ORANGE"]}}, tests=(statut(200),
            "pm.test('seulement ROUGE/ORANGE', () => pm.response.json().data.patients.forEach(p => pm.expect(p.niveauRisque).to.be.oneOf(['ROUGE','ORANGE'])));",
            "pm.test('appels gRPC regroupés (≤ 1)', () => pm.expect(pm.response.json().extensions.appelsSources.grpc).to.be.at.most(1));")),
        graphql("Historique de soins agrégé", """query Historique($p: PeriodeInput!) {
  historiqueSoins(patientId: "P002", periode: $p) { nombreAlertes alertesParType { type nombre } scoreNews2Max nombreRendezVous evenements { date categorie libelle } }
}""", {"p": {"debut": "2026-01-01T00:00:00Z", "fin": "2027-12-31T00:00:00Z"}}, tests=(statut(200),
            "pm.test('agrégats', () => pm.expect(pm.response.json().data.historiqueSoins).to.have.property('nombreAlertes'));")),
        graphql("Patient P001 lisant le dossier de P002 → refus", "{ patient(id: \"P002\") { id nom } }", jeton="tokenPatient", tests=(
            "pm.test('erreur FORBIDDEN', () => pm.expect(pm.response.json().errors[0].extensions.code).to.eql('FORBIDDEN'));",)),
        graphql("Alertes non acquittées", "{ alertes(nonAcquitteesSeulement: true, limite: 5) { id type niveauRisque patient { id } } }",
                tests=(statut(200),)),
    ]},
    {"name": "5. S5 Téléconsultation (REST)", "item": [
        requete("Santé (source des constantes, IA locale)", "GET", "/teleconsultation/health", tests=(statut(200),)),
        requete("Créer une téléconsultation (M001 / P002)", "POST", "/teleconsultation/api/teleconsultations",
                entetes={"Idempotency-Key": "{{$guid}}"},
                corps={"patientId": "P002", "medecinId": "M001", "motif": "Suivi de la désaturation (Postman)"},
                tests=(statut(201), "const t = pm.response.json(); pm.collectionVariables.set('tlcId', t.id);",
                       "pm.test('planifiée, avec liens', () => { pm.expect(t.statut).to.eql('PLANIFIEE'); pm.expect(t.lienPatient).to.include('/patient/teleconsultations/'); });")),
        requete("Consulter", "GET", "/teleconsultation/api/teleconsultations/{{tlcId}}", tests=(statut(200),)),
        requete("Patient P001 → 403 (pas sa téléconsultation)", "GET", "/teleconsultation/api/teleconsultations/{{tlcId}}", jeton="tokenPatient",
                tests=(statut(403),)),
        requete("Brouillon IA avant le début de l'appel → 409", "POST", "/teleconsultation/api/teleconsultations/{{tlcId}}/brouillon-compte-rendu",
                corps={"notes": "dyspnée modérée, pas de fièvre"}, tests=(statut(409),)),
        requete("Terminer (décision du médecin)", "POST", "/teleconsultation/api/teleconsultations/{{tlcId}}/terminer",
                corps={"decision": "RAS", "notes": "Constantes stables, pas de suite."},
                tests=(statut(200), "pm.test('TERMINEE', () => pm.expect(pm.response.json().statut).to.eql('TERMINEE'));")),
        requete("Terminer à nouveau → 409", "POST", "/teleconsultation/api/teleconsultations/{{tlcId}}/terminer",
                corps={"decision": "RAS"}, tests=(statut(409),)),
    ]},
    {"name": "6. Orchestrateur (workflows A et B)", "item": [
        requete("Santé agrégée de la plateforme", "GET", "/orchestrator/sante", jeton="tokenAdmin", tests=(
            statut(200), "const s = pm.response.json();",
            "pm.test('tous les services UP', () => pm.expect(s.services.filter(x => x.statut !== 'UP').map(x => x.service)).to.eql([]));")),
        requete("Déclenchement manuel : workflow A, chute de P007", "POST", "/orchestrator/workflows", jeton="tokenAdmin",
                corps={"type": "A", "patientId": "P007", "typeAlerte": "CHUTE", "message": "Chute (Postman)"},
                description="202 si le workflow démarre, 409 s'il y en a déjà un actif pour ce patient (déduplication).",
                tests=(statut(202, 409),
                       "if (pm.response.code === 202) pm.collectionVariables.set('workflowId', pm.response.json().workflowId);")),
        requete("Détail du workflow (étapes, protocole, tentatives)", "GET", "/orchestrator/workflows/{{workflowId}}", jeton="tokenAdmin",
                tests=(statut(200, 404),
                       "if (pm.response.code === 200) pm.test('étapes tracées', () => pm.expect(pm.response.json().etapes.length).to.be.above(0));")),
        requete("Workflows récents", "GET", "/orchestrator/workflows?limite=5", jeton="tokenAdmin", tests=(statut(200),)),
        requete("Un patient ne voit pas les workflows → 403", "GET", "/orchestrator/workflows", jeton="tokenPatient", tests=(statut(403),)),
    ]},
    {"name": "7. Démonstration : capteur virtuel (déclencheurs réels)",
     "description": "Le capteur IoT simulé (port 8090, hors Gateway) injecte des scénarios cliniques. "
                    "L'alerte gRPC qui en résulte déclenche automatiquement le workflow correspondant.",
     "item": [
         requete("Crise cardiaque de P001 → workflow A", "POST", "/scenarios", jeton=None, base="{{capteur}}",
                 corps={"patientId": "P001", "scenario": "crise_cardiaque"}, tests=(statut(200),)),
         requete("Désaturation de P002 (SpO₂ 92 %) → workflow B", "POST", "/scenarios", jeton=None, base="{{capteur}}",
                 corps={"patientId": "P002", "scenario": "desaturation", "spo2Cible": 92}, tests=(statut(200),)),
         requete("État des scénarios", "GET", "/scenarios", jeton=None, base="{{capteur}}", tests=(statut(200),)),
         requete("Remettre tous les patients en scénario normal", "POST", "/scenarios/reinitialiser", jeton=None, base="{{capteur}}",
                 tests=(statut(200),)),
     ]},
]

collection = {
    "info": {
        "name": "Smart Healthcare",
        "_postman_id": "6b1f3c52-8d1e-4c0a-9a57-5e0c1b7d2a10",
        "description": (
            "Plateforme Smart Healthcare : toutes les requêtes passent par la Gateway (variable `gateway`, "
            "port 8080 par défaut ; 8088 si GATEWAY_PORT=8088).\n\n"
            "Exécuter les dossiers 0 à 6 dans l'ordre : le dossier 0 obtient les jetons (médecin, patient, admin) "
            "réutilisés ensuite. Chaque requête contient des tests automatiques.\n\n"
            "gRPC (service 4) : voir tests/grpc/grpcurl.md. WebSocket et WebRTC : client web.\n\n"
            "En ligne de commande : npx newman run tests/postman/smart-healthcare.postman_collection.json "
            "--env-var gateway=http://localhost:8080"),
        "schema": "https://schema.getpostman.com/json/collection/v2.1.0/collection.json",
    },
    "variable": [
        {"key": "gateway", "value": "http://localhost:8080"},
        {"key": "capteur", "value": "http://localhost:8090"},
        {"key": "tokenMedecin", "value": ""}, {"key": "tokenPatient", "value": ""}, {"key": "tokenAdmin", "value": ""},
        {"key": "creneauId", "value": ""}, {"key": "occupesP003", "value": "[]"}, {"key": "rdvId", "value": ""}, {"key": "missionId", "value": ""},
        {"key": "tlcId", "value": ""}, {"key": "workflowId", "value": "WF-A-000001"},
    ],
    "item": dossiers,
}

sortie = RACINE / "tests" / "postman" / "smart-healthcare.postman_collection.json"
sortie.parent.mkdir(parents=True, exist_ok=True)
sortie.write_text(json.dumps(collection, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
print(f"{sortie} : {sum(len(d['item']) for d in dossiers)} requêtes dans {len(dossiers)} dossiers")
