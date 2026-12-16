// =============================================================================
// Tests d'intégration des workflows A et B avec les VRAIS services (plateforme démarrée).
// Complète les tests de l'orchestrateur, qui utilisent des services simulés (mocks).
//
//   node e2e/workflows.mjs                        # Gateway sur http://localhost:8080
//   BASE_URL=http://localhost:8088 node e2e/workflows.mjs
//
// Scénarios :
//   1. Workflow A déclenché par le CAPTEUR (chute de P007) : 7 étapes, 4 protocoles,
//      fiche d'intervention publiée en GraphQL
//   2. Workflow B déclenché par le CAPTEUR (désaturation de P002) : téléconsultation créée,
//      médecin et patient rejoignent la salle (SignalR), décision CONSULTATION_PRESENTIELLE
//   3. Workflow B, décision AMBULANCE (P006) : bascule vers un sous-workflow A
//   4. Workflow B, erreur métier SOAP ACTE_NON_COUVERT (P005) : réorientation en présentiel
//
// Prérequis : aucun workflow en attente (sinon « .\scripts\demo.ps1 nettoyer »).
// Ces tests créent de vraies données (workflows, rendez-vous, alertes) : les lancer AVANT
// « .\scripts\demo.ps1 preparer », qui repart d'une base neuve.
// =============================================================================
import { HttpTransportType, HubConnectionBuilder, LogLevel } from '@microsoft/signalr';

const BASE = process.env.BASE_URL ?? 'http://localhost:8080';
const CAPTEUR = process.env.CAPTEUR_URL ?? 'http://localhost:8090';
const COMPTES_MEDECINS = { M001: 'dr.mejri', M002: 'dr.kooli', M003: 'dr.saidi', M004: 'dr.zouari', M005: 'dr.ferchichi' };

let reussis = 0, echoues = 0;
const pause = (ms) => new Promise((ok) => setTimeout(ok, ms));
function verifier(condition, message) { if (!condition) throw new Error(message); }
async function scenario(nom, fonction) {
  const debut = Date.now();
  try {
    await fonction();
    reussis++;
    console.log(`  ✔ ${nom} (${((Date.now() - debut) / 1000).toFixed(1)} s)`);
  } catch (e) {
    echoues++;
    console.log(`  ✘ ${nom}\n      ${e.message}`);
  }
}

async function appel(methode, chemin, { jeton, corps, base = BASE } = {}) {
  const r = await fetch(`${base}${chemin}`, {
    method: methode,
    headers: { 'Content-Type': 'application/json', ...(jeton ? { Authorization: `Bearer ${jeton}` } : {}) },
    body: corps !== undefined ? JSON.stringify(corps) : undefined,
  });
  const texte = await r.text();
  const donnees = texte ? JSON.parse(texte) : null;
  if (!r.ok) throw new Error(`${methode} ${chemin} → ${r.status} ${texte.slice(0, 200)}`);
  return donnees;
}
const jeton = async (compte) => (await appel('POST', '/auth/login', { corps: { username: compte, password: 'demo1234' } })).accessToken;
const graphql = (j, query, variables = {}) => appel('POST', '/graphql', { jeton: j, corps: { query, variables } });

const ADMIN = await jeton('admin');
const workflows = (filtre = '') => appel('GET', `/orchestrator/workflows?limite=50${filtre}`, { jeton: ADMIN });
const workflow = (id) => appel('GET', `/orchestrator/workflows/${id}`, { jeton: ADMIN });

/** Attend un nouveau workflow (absent de « avant ») pour ce patient, puis un statut attendu. */
async function attendreWorkflow(patientId, avant, statuts, delaiMs = 60_000) {
  const fin = Date.now() + delaiMs;
  while (Date.now() < fin) {
    const nouveau = (await workflows(`&patientId=${patientId}`)).find((w) => !avant.has(w.id) && !w.parentId);
    if (nouveau && statuts.includes(nouveau.statut)) return nouveau;
    await pause(500);
  }
  throw new Error(`aucun nouveau workflow ${statuts.join('/')} pour ${patientId} en ${delaiMs / 1000} s`);
}
async function attendreStatut(id, statuts, delaiMs = 20_000) {
  const fin = Date.now() + delaiMs;
  while (Date.now() < fin) {
    const w = await workflow(id);
    if (statuts.includes(w.statut)) return w;
    await pause(500);
  }
  throw new Error(`${id} n'a pas atteint ${statuts.join('/')} (statut : ${(await workflow(id)).statut})`);
}
const ids = async (patientId) => new Set((await workflows(`&patientId=${patientId}`)).map((w) => w.id));
const etape = (w, code) => w.etapes.filter((e) => e.code === code).at(-1);

/** Connexion SignalR au hub de la salle, à travers la Gateway (JWT en access_token), comme le client web. */
function connexionSalle(base, jeton) {
  return new HubConnectionBuilder()
    .withUrl(`${base}/teleconsultation/hubs/salle`, { accessTokenFactory: () => jeton, transport: HttpTransportType.WebSockets })
    .configureLogging(LogLevel.Warning)
    .build();
}

/** Médecin et patient rejoignent la salle par SignalR, comme le client web : la téléconsultation passe EN_COURS. */
async function rejoindreSalle(tlc, jetonMedecin, jetonPatient) {
  const connexions = [];
  for (const j of [jetonMedecin, jetonPatient]) {
    const c = connexionSalle(BASE, j);
    connexions.push(c);
    const reponse = await Promise.race([
      c.start().then(() => c.invoke('join', { teleconsultationId: tlc.id })),
      pause(8000).then(() => ({ ok: false, erreur: { message: 'pas de réponse à join' } })),
    ]);
    verifier(reponse.ok, `join refusé : ${reponse.erreur?.message}`);
  }
  return () => connexions.forEach((c) => void c.stop());
}

async function teleconsultationDuWorkflow(w) {
  const liste = await appel('GET', '/teleconsultation/api/teleconsultations', { jeton: ADMIN });
  const tlc = liste.find((t) => t.workflowId === w.id);
  verifier(tlc, `aucune téléconsultation rattachée à ${w.id}`);
  return tlc;
}

/** Termine les téléconsultations restées ouvertes (en cas d'échec d'un scénario). */
async function nettoyer() {
  const actifs = (await workflows()).filter((w) => ['EN_COURS', 'EN_ATTENTE'].includes(w.statut));
  const liste = await appel('GET', '/teleconsultation/api/teleconsultations', { jeton: ADMIN });
  for (const w of actifs) {
    for (const t of liste.filter((x) => x.workflowId === w.id && x.statut !== 'TERMINEE')) {
      await appel('POST', `/teleconsultation/api/teleconsultations/${t.id}/terminer`, {
        jeton: await jeton(COMPTES_MEDECINS[t.medecinId]), corps: { decision: 'RAS', notes: 'Nettoyage après test' },
      }).catch(() => {});
    }
  }
}

console.log(`\nTests d'intégration des workflows avec les vrais services (${BASE})`);
const actifs = (await workflows()).filter((w) => ['EN_COURS', 'EN_ATTENTE'].includes(w.statut));
if (actifs.length) {
  console.log(`  Workflows en attente : ${actifs.map((w) => `${w.id} (${w.patientId})`).join(', ')}`);
  console.log('  → lancer « .\\scripts\\demo.ps1 nettoyer », puis relancer ce test.');
  process.exit(2);
}

try {
  // ---------------------------------------------------------------------------
  await scenario('workflow A déclenché par le capteur (chute de P007) : 7 étapes réussies, 4 protocoles', async () => {
    const avant = await ids('P007');
    await appel('POST', '/scenarios', { base: CAPTEUR, corps: { patientId: 'P007', scenario: 'chute' } });
    const w = await attendreWorkflow('P007', avant, ['TERMINE', 'TERMINE_AVEC_AVERTISSEMENTS', 'ECHEC'], 30_000);
    verifier(w.type === 'A' && w.statut === 'TERMINE', `${w.id} : type ${w.type}, statut ${w.statut}`);
    const ko = w.etapes.filter((e) => e.statut !== 'SUCCES');
    verifier(ko.length === 0, `étapes non réussies : ${ko.map((e) => `${e.code}=${e.statut}`).join(', ')}`);
    const protocoles = new Set(w.etapes.map((e) => e.protocole));
    for (const p of ['gRPC', 'SOAP', 'REST', 'GraphQL']) verifier(protocoles.has(p), `protocole ${p} absent`);
    // La fiche d'intervention est visible sur le tableau de bord (GraphQL), rattachée au workflow
    const r = await graphql(ADMIN, '{ alertes(limite: 20) { workflowId patient { id } ficheIntervention { ambulanceId tauxRemboursement } } }');
    const alerte = r.data.alertes.find((a) => a.workflowId === w.id);
    verifier(alerte?.ficheIntervention?.ambulanceId, `alerte du workflow ${w.id} sans fiche d'intervention`);
    console.log(`      ${w.id} : ${w.etapes.length} étapes, ambulance ${alerte.ficheIntervention.ambulanceId}, taux CNAM ${alerte.ficheIntervention.tauxRemboursement} %`);
  });

  // ---------------------------------------------------------------------------
  await scenario('workflow B déclenché par le capteur (désaturation de P002), appel réel, décision CONSULTATION_PRESENTIELLE', async () => {
    const avant = await ids('P002');
    await appel('POST', '/scenarios', { base: CAPTEUR, corps: { patientId: 'P002', scenario: 'desaturation', spo2Cible: 92 } });
    const w = await attendreWorkflow('P002', avant, ['EN_ATTENTE'], 60_000);
    verifier(w.type === 'B', `type ${w.type}`);
    const tlc = await teleconsultationDuWorkflow(w);
    verifier(tlc.lienPatient.includes(`/patient/teleconsultations/${tlc.id}`) && tlc.lienMedecin.includes(`/medecin/teleconsultations/${tlc.id}`), 'liens absents');
    const jm = await jeton(COMPTES_MEDECINS[tlc.medecinId]);
    const fermer = await rejoindreSalle(tlc, jm, await jeton('patient.p002'));
    const enCours = await appel('GET', `/teleconsultation/api/teleconsultations/${tlc.id}`, { jeton: jm });
    verifier(enCours.statut === 'EN_COURS', `statut après l'entrée des deux participants : ${enCours.statut}`);
    await pause(2000);                                         // un appel d'au moins 1 s : la feuille de soins sera émise
    await appel('POST', `/teleconsultation/api/teleconsultations/${tlc.id}/terminer`, {
      jeton: jm, corps: { decision: 'CONSULTATION_PRESENTIELLE', notes: 'Désaturation modérée : consultation sous 48 h (test intégration).' },
    });
    fermer();
    const fini = await attendreStatut(w.id, ['TERMINE', 'TERMINE_AVEC_AVERTISSEMENTS', 'ECHEC']);
    verifier(fini.statut === 'TERMINE', `${w.id} : ${fini.statut}`);
    for (const code of ['DROITS_TELECONSULTATION', 'RDV_TELECONSULTATION', 'CREATION_TELECONSULTATION', 'ATTENTE_FIN_APPEL', 'SUITE_DECISION', 'FEUILLE_DE_SOINS', 'COMPTE_RENDU']) {
      verifier(etape(fini, code)?.statut === 'SUCCES', `étape ${code} : ${etape(fini, code)?.statut ?? 'absente'}`);
    }
    const r = await graphql(jm, '{ patient(id: "P002") { comptesRendus { teleconsultationId decision } } }');
    verifier(r.data.patient.comptesRendus.some((c) => c.teleconsultationId === tlc.id && c.decision === 'CONSULTATION_PRESENTIELLE'), 'compte rendu absent du tableau de bord');
    console.log(`      ${w.id} : ${tlc.id} avec ${tlc.medecinId}, ${fini.etapes.length} étapes réussies, RDV présentiel et compte rendu publiés`);
  });

  // ---------------------------------------------------------------------------
  await scenario('workflow B, décision AMBULANCE (P006) : bascule vers un sous-workflow A', async () => {
    const r = await appel('POST', '/orchestrator/workflows', { jeton: ADMIN, corps: { type: 'B', patientId: 'P006' } });
    const w = await attendreStatut(r.workflowId, ['EN_ATTENTE'], 30_000);
    const tlc = await teleconsultationDuWorkflow(w);
    const jm = await jeton(COMPTES_MEDECINS[tlc.medecinId]);
    const fermer = await rejoindreSalle(tlc, jm, await jeton('patient.p006'));
    await pause(1500);
    await appel('POST', `/teleconsultation/api/teleconsultations/${tlc.id}/terminer`, { jeton: jm, corps: { decision: 'AMBULANCE', notes: 'Dégradation : transfert (test intégration).' } });
    fermer();
    const fini = await attendreStatut(w.id, ['TERMINE', 'TERMINE_AVEC_AVERTISSEMENTS', 'ECHEC']);
    verifier(fini.statut === 'TERMINE', `${w.id} : ${fini.statut}`);
    const enfant = (await workflows('&patientId=P006')).find((x) => x.parentId === w.id);
    verifier(enfant, 'aucun sous-workflow A créé');
    const enfantFini = await attendreStatut(enfant.id, ['TERMINE', 'TERMINE_AVEC_AVERTISSEMENTS', 'ECHEC']);
    verifier(enfantFini.type === 'A' && enfantFini.statut === 'TERMINE', `${enfant.id} : ${enfantFini.type} ${enfantFini.statut}`);
    verifier(etape(enfantFini, 'AMBULANCE')?.statut === 'SUCCES', 'ambulance non engagée dans le sous-workflow');
    console.log(`      ${w.id} → sous-workflow ${enfant.id} (${enfantFini.etapes.length} étapes, ambulance engagée)`);
  });

  // ---------------------------------------------------------------------------
  await scenario('workflow B, erreur métier SOAP ACTE_NON_COUVERT (P005) : réorientation en présentiel', async () => {
    const r = await appel('POST', '/orchestrator/workflows', { jeton: ADMIN, corps: { type: 'B', patientId: 'P005' } });
    const w = await attendreStatut(r.workflowId, ['TERMINE', 'TERMINE_AVEC_AVERTISSEMENTS', 'ECHEC'], 30_000);
    const droits = etape(w, 'DROITS_TELECONSULTATION');
    verifier(droits?.statut === 'ECHEC' && /ACTE_NON_COUVERT/.test(droits.erreur ?? ''), `étape SOAP : ${droits?.statut} ${droits?.erreur}`);
    verifier(etape(w, 'REORIENTATION_PRESENTIEL')?.statut === 'SUCCES', 'pas de réorientation en présentiel');
    verifier(!etape(w, 'CREATION_TELECONSULTATION'), 'une téléconsultation a été créée malgré le refus de prise en charge');
    verifier(w.statut === 'TERMINE_AVEC_AVERTISSEMENTS', `statut ${w.statut}`);
    console.log(`      ${w.id} : faute SOAP « ${droits.erreur.slice(0, 60)}… », rendez-vous présentiel réservé`);
  });
} finally {
  await nettoyer().catch(() => {});
  await appel('POST', '/scenarios/reinitialiser', { base: CAPTEUR }).catch(() => {});
}

console.log(`\n${reussis} vérifications réussies, ${echoues} échouée(s) (workflows).`);
process.exit(echoues ? 1 : 0);
