// Captures d'écran de la plateforme pour la présentation de soutenance (docs/presentation/captures/).
//   BASE_URL=http://localhost:8088 node e2e/captures-presentation.mjs
// Crée une vraie alerte (crise cardiaque de P001) et une téléconsultation P001 / dr.mejri, terminée à la fin.
import { chromium } from 'playwright';
import { HttpTransportType, HubConnectionBuilder, LogLevel } from '@microsoft/signalr';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const BASE = process.env.BASE_URL ?? 'http://localhost:8080';
const CAPTEUR = process.env.CAPTEUR_URL ?? 'http://localhost:8090';
const DOSSIER = fileURLToPath(new URL('../../docs/presentation/captures/', import.meta.url));
mkdirSync(DOSSIER, { recursive: true });
const pause = (ms) => new Promise((ok) => setTimeout(ok, ms));
const debut = Date.now();
const jetonDe = async (u) => (await (await fetch(`${BASE}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: u, password: 'demo1234' }) })).json()).accessToken;
const capteur = (corps) => fetch(`${CAPTEUR}/scenarios${corps ? '' : '/reinitialiser'}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: corps ? JSON.stringify(corps) : undefined });

const navigateur = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
const contexte = () => navigateur.newContext({ viewport: { width: 1440, height: 810 }, deviceScaleFactor: 1.5, locale: 'fr-FR', permissions: ['camera', 'microphone'] });
const photo = async (page, nom, options = {}) => { await page.screenshot({ path: `${DOSSIER}${nom}.png`, ...options }); console.log('  ✔', nom); };
/** Workflow B déclenché manuellement, appel rejoint par SignalR, terminé : ses 10 étapes réussissent. */
async function workflowBComplet(patientId, compteMedecin, comptePatient) {
  const adm = await jetonDe('admin'), jm = await jetonDe(compteMedecin), jp = await jetonDe(comptePatient);
  const api = async (m, chemin, jeton, corps) => (await fetch(`${BASE}${chemin}`, { method: m, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${jeton}` }, body: corps ? JSON.stringify(corps) : undefined })).json();
  const { workflowId } = await api('POST', '/orchestrator/workflows', adm, { type: 'B', patientId });
  let tlc;
  for (let i = 0; i < 40 && !tlc; i++) { await pause(500); tlc = (await api('GET', '/teleconsultation/api/teleconsultations', adm)).find((t) => t.workflowId === workflowId); }
  const connexions = [];
  for (const j of [jm, jp]) {
    const c = new HubConnectionBuilder()
      .withUrl(`${BASE}/teleconsultation/hubs/salle`, { accessTokenFactory: () => j, transport: HttpTransportType.WebSockets })
      .configureLogging(LogLevel.Warning)
      .build();
    connexions.push(c);
    await c.start();
    await c.invoke('join', { teleconsultationId: tlc.id });
  }
  await pause(3000);
  await api('POST', `/teleconsultation/api/teleconsultations/${tlc.id}/terminer`, jm, { decision: 'CONSULTATION_PRESENTIELLE', notes: 'Désaturation modérée : consultation sous 48 h.' });
  connexions.forEach((c) => void c.stop());
  for (let i = 0; i < 40; i++) { await pause(500); if ((await api('GET', `/orchestrator/workflows/${workflowId}`, adm)).statut === 'TERMINE') break; }
  return workflowId;
}

async function connecter(page, role, compte) {
  await page.goto(`${BASE}/connexion`);
  await page.getByRole('button', { name: role, exact: true }).click();
  await page.locator('.compte', { hasText: compte }).click();
  await page.getByRole('button', { name: 'Se connecter' }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/connexion'));
}

try {
  // ---------------------------------------------------------------- écrans fixes
  const ctxA = await contexte(); const p = await ctxA.newPage();
  await p.goto(`${BASE}/connexion`);
  await p.getByRole('button', { name: 'Médecin', exact: true }).click();
  await p.locator('.compte', { hasText: 'dr.mejri' }).click();
  await photo(p, '01-connexion');

  const ctxP = await contexte(); const patient = await ctxP.newPage();
  await connecter(patient, 'Patient', 'patient.p001');
  await patient.getByRole('link', { name: 'Rendez-vous', exact: true }).click();
  const creneaux = patient.getByRole('listbox', { name: 'Créneaux libres' }).getByRole('option');
  for (let j = 1; j <= 7; j++) {
    const d = new Date(); d.setDate(d.getDate() + j);
    await patient.getByLabel('Jour').fill(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`);
    await pause(700);
    if (await creneaux.count() > 4) break;
  }
  await creneaux.nth(1).click();
  await patient.getByLabel('Motif (facultatif)').fill('Contrôle tensionnel');
  await photo(patient, '02-patient-rendez-vous');

  await connecter(p, 'Administrateur', 'admin');
  await p.getByRole('link', { name: 'Santé des services' }).click();
  await p.locator('tbody tr').nth(6).waitFor({ timeout: 15_000 });
  await photo(p, '03-admin-sante');

  // Swagger (REST) avec le jeton de patient.p001
  const sw = await ctxA.newPage();
  await sw.goto('http://localhost:8082/docs'); await pause(2500);
  await sw.locator('.auth-wrapper .authorize').click();
  await sw.locator('.modal-ux input').first().fill(await jetonDe('patient.p001'));
  await sw.locator('.modal-ux .auth-btn-wrapper .authorize').click();
  await sw.locator('.modal-ux .btn-done').click();
  const bloc = sw.locator('.opblock-get', { has: sw.locator('[data-path="/api/patients/{patientId}/profil"]') }).first();
  await bloc.locator('.opblock-summary').click();
  await bloc.getByRole('button', { name: 'Try it out' }).click();
  await bloc.locator('input[placeholder="patientId"]').fill('P001');
  await bloc.getByRole('button', { name: 'Execute' }).click(); await pause(2000);
  await bloc.locator('.live-responses-table').scrollIntoViewIfNeeded();
  await sw.evaluate(() => window.scrollBy(0, -260));
  await photo(sw, '04-swagger-rest');

  // Apollo Sandbox (GraphQL) : une requête, quatre sources
  const sb = await ctxA.newPage();
  await sb.goto('http://localhost:4000/graphql'); await pause(8000);
  const f = sb.frames().find((x) => x.url().includes('sandbox.embed.apollographql.com'));
  await f.getByText('Headers', { exact: true }).first().click();
  await f.getByText('New header', { exact: true }).click();
  await f.locator('input[placeholder="header key"]').fill('Authorization', { force: true });
  await f.locator('input[placeholder="value"]').fill(`Bearer ${await jetonDe('dr.mejri')}`, { force: true });
  await pause(7000);
  await sb.mouse.click(760, 400); await sb.keyboard.press('Control+A'); await sb.keyboard.press('Delete');
  await sb.keyboard.type('query FichePatient {\npatient(id: "P001") {\nnom prenom niveauRisque\ndernieresConstantes { frequenceCardiaque spo2 scoreNews2 }\ntraitementEnCours { medicament }\nrendezVous { debut type }\n}\n}', { delay: 3 });
  await pause(1200); await sb.mouse.click(966, 153); await pause(4000);
  await photo(sb, '05-sandbox-graphql');

  // Workflow B complet et récent : P007 (médecin traitant M005), appel rejoint, décision CONSULTATION_PRESENTIELLE
  await p.getByRole('link', { name: 'Workflows', exact: true }).click(); await pause(1500);
  const wfB = await workflowBComplet('P007', 'dr.ferchichi', 'patient.p007');
  await pause(1500);
  const carteB = p.locator('article.workflow', { hasText: wfB }).first();
  if (!(await carteB.locator('.etapes:visible').count())) await carteB.getByRole('button', { name: 'Détail des étapes' }).click();
  await pause(500);
  await carteB.screenshot({ path: `${DOSSIER}06-workflow-b.png` }); console.log('  ✔ 06-workflow-b');

  // ---------------------------------------------------------------- alerte réelle (workflow A)
  const attente = 165_000 - (Date.now() - debut);                 // fenêtre d'épisode (150 s) depuis la dernière crise de P001
  if (attente > 0) { console.log(`  … attente de ${Math.round(attente / 1000)} s (fenêtre d'épisode)`); await pause(attente); }
  const ctxM = await contexte(); const m = await ctxM.newPage();
  await connecter(m, 'Médecin', 'dr.mejri');
  await m.getByText('Temps réel').waitFor({ timeout: 10_000 });
  await p.reload(); await pause(1500);
  await capteur({ patientId: 'P001', scenario: 'crise_cardiaque' });
  await m.locator('.flux-alertes .alerte.nouvelle', { hasText: 'Crise cardiaque' }).first().waitFor({ timeout: 20_000 });
  await pause(1200);
  await photo(m, '07-medecin-alerte');

  await m.locator('tbody tr.cliquable', { hasText: 'P001' }).click();
  await m.getByText('En direct').first().waitFor({ timeout: 10_000 }); await pause(9000);
  await m.evaluate(() => window.scrollTo(0, 230));
  const svg = m.locator('.mini-graphique svg').first(); const bb = await svg.boundingBox();
  await m.mouse.move(bb.x + bb.width * 0.88, bb.y + bb.height * 0.45); await pause(400);
  await photo(m, '08-dossier-courbes');

  const carteA = p.locator('article.workflow', { hasText: 'P001' }).filter({ hasText: 'A · urgence' }).first();
  await carteA.locator('.pastille', { hasText: /^Terminé/ }).first().waitFor({ timeout: 15_000 });
  if (!(await carteA.locator('.etapes:visible').count())) await carteA.getByRole('button', { name: 'Détail des étapes' }).click();
  const etapeSoap = carteA.locator('.etape', { hasText: 'Vérification des droits CNAM' });
  await etapeSoap.locator('summary').click(); await pause(400);
  await carteA.screenshot({ path: `${DOSSIER}09-workflow-a.png` }); console.log('  ✔ 09-workflow-a');

  // ---------------------------------------------------------------- téléconsultation (WebRTC)
  await m.evaluate(() => window.scrollTo(0, 0));
  await m.getByRole('button', { name: 'Démarrer une téléconsultation' }).click();
  await m.getByRole('button', { name: 'Créer et ouvrir la salle' }).click();
  await m.waitForURL('**/medecin/teleconsultations/TLC-*');
  const tlcId = m.url().split('/').pop();
  await patient.goto(`${BASE}/patient/teleconsultations/${tlcId}`);
  await m.waitForFunction(() => { const v = document.querySelector('.videos video:not(.video-locale)'); return v && v.videoWidth > 0; }, null, { timeout: 25_000 });
  await m.getByLabel('Notes de consultation').fill('Douleur thoracique depuis 20 min, FC 165, TAS 82, sueurs. Antécédent d\'infarctus.');
  await m.getByRole('button', { name: /Brouillon par IA locale/ }).click();
  await m.locator('.brouillon').waitFor({ timeout: 90_000 });
  await pause(800);
  await photo(m, '10-teleconsultation-medecin');
  await photo(patient, '11-teleconsultation-patient');
  await m.getByLabel('Rien à signaler').check();
  await m.getByRole('button', { name: 'Terminer la téléconsultation' }).click();
  await m.getByRole('button', { name: 'Confirmer' }).click();
  await m.getByRole('heading', { name: 'Téléconsultation terminée' }).waitFor({ timeout: 10_000 });
} finally {
  await capteur(null).catch(() => {});
  await navigateur.close();
}
console.log(`Captures dans ${DOSSIER}`);
