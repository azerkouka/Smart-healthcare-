// =============================================================================
// Tests de bout en bout du client web, dans un vrai navigateur (Chromium headless, Playwright),
// contre la plateforme complète démarrée par docker compose (aucun bouchon).
//
//   node e2e/parcours.mjs                       # Gateway sur http://localhost:8080
//   BASE_URL=http://localhost:8088 node e2e/parcours.mjs
//
// Caméra et micro sont simulés par Chromium (--use-fake-device-for-media-stream) :
// deux contextes de navigation, médecin et patient, établissent un vrai appel WebRTC.
// Des captures d'écran sont enregistrées dans e2e/captures/.
// =============================================================================
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const BASE = process.env.BASE_URL ?? 'http://localhost:8080';
const CAPTEUR = process.env.CAPTEUR_URL ?? 'http://localhost:8090';
const CAPTURES = fileURLToPath(new URL('./captures/', import.meta.url));      // chemin décodé (espaces)
mkdirSync(CAPTURES, { recursive: true });

let reussis = 0, echoues = 0;
async function verifier(nom, fonction) {
  const debut = Date.now();
  try {
    await fonction();
    reussis++;
    console.log(`  ✔ ${nom} (${Date.now() - debut} ms)`);
  } catch (e) {
    echoues++;
    console.log(`  ✘ ${nom}\n      ${String(e.message ?? e).split('\n').slice(0, 4).join('\n      ')}`);
  }
}
const capture = (page, nom) => page.screenshot({ path: `${CAPTURES}${nom}.png`, fullPage: true });

async function scenarioCapteur(patientId, scenario, extra = {}) {
  const r = await fetch(`${CAPTEUR}/scenarios`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ patientId, scenario, ...extra }),
  });
  if (!r.ok) throw new Error(`capteur ${r.status} ${await r.text()}`);
}

async function connecter(page, role, compte) {
  await page.goto(`${BASE}/connexion`);
  await page.getByRole('button', { name: role, exact: true }).click();
  await page.locator('.compte', { hasText: compte }).click();
  await page.getByRole('button', { name: 'Se connecter' }).click();
}

const navigateur = await chromium.launch({
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'],
});
const nouveauContexte = () => navigateur.newContext({ viewport: { width: 1360, height: 900 }, locale: 'fr-FR', permissions: ['camera', 'microphone'] });

try {
  // ---------------------------------------------------------------------------
  console.log('\nConnexion et contrôle d\'accès');
  const ctxAnonyme = await nouveauContexte();
  const anonyme = await ctxAnonyme.newPage();
  await verifier('une page protégée redirige vers la connexion', async () => {
    await anonyme.goto(`${BASE}/medecin`);
    await anonyme.waitForURL('**/connexion');
  });
  await verifier('les comptes de démonstration sont proposés par rôle', async () => {
    await anonyme.getByRole('button', { name: 'Patient', exact: true }).click();
    await anonyme.locator('.compte', { hasText: 'patient.p001' }).waitFor();
    await capture(anonyme, '01-connexion');
  });
  await verifier('un mauvais mot de passe est refusé', async () => {
    await anonyme.getByLabel('Identifiant').fill('dr.mejri');
    await anonyme.getByLabel('Mot de passe').fill('faux-mot-de-passe');
    await anonyme.getByRole('button', { name: 'Se connecter' }).click();
    await anonyme.getByRole('alert').filter({ hasText: /Identifiants|invalide|incorrect/i }).waitFor({ timeout: 5000 });
  });
  await ctxAnonyme.close();

  // ---------------------------------------------------------------------------
  console.log('\nEspace médecin : tableau de bord GraphQL et alertes temps réel');
  const ctxMedecin = await nouveauContexte();
  const medecin = await ctxMedecin.newPage();
  await verifier('connexion médecin → tableau de bord', async () => {
    await connecter(medecin, 'Médecin', 'dr.mejri');
    await medecin.waitForURL('**/medecin');
    await medecin.getByRole('heading', { name: 'Tableau de bord médical' }).waitFor();
  });
  await verifier('la liste des patients est chargée (GraphQL)', async () => {
    await medecin.locator('tbody tr.cliquable').first().waitFor({ timeout: 10_000 });
    const n = await medecin.locator('tbody tr.cliquable').count();
    if (n < 5) throw new Error(`seulement ${n} patients`);
  });
  await verifier('l\'abonnement aux alertes est actif (WebSocket graphql-ws)', async () => {
    await medecin.getByText('Temps réel').waitFor({ timeout: 10_000 });
  });
  await verifier('le filtre par niveau de risque interroge le serveur', async () => {
    await medecin.getByRole('button', { name: /Stables/ }).click();
    await medecin.waitForTimeout(800);
    const niveaux = await medecin.locator('tbody tr.cliquable').evaluateAll((l) => l.map((tr) => [...tr.classList].find((c) => ['VERT', 'ORANGE', 'ROUGE'].includes(c))));
    if (!niveaux.length || niveaux.some((n) => n !== 'VERT')) throw new Error(`niveaux affichés : ${niveaux.join(',')}`);
    await medecin.getByRole('button', { name: /Stables/ }).click();
  });

  // Crise cardiaque injectée dans le capteur de P001 : l'alerte doit arriver SANS recharger la page
  const nbAlertesAvant = await medecin.locator('.flux-alertes .alerte').count();
  const injection = Date.now();
  await scenarioCapteur('P001', 'crise_cardiaque');
  await verifier('crise cardiaque de P001 : l\'alerte arrive en temps réel', async () => {
    await medecin.locator('.flux-alertes .alerte.nouvelle', { hasText: 'Crise cardiaque' }).first().waitFor({ timeout: 20_000 });
    console.log(`      alerte affichée ${Date.now() - injection} ms après l'injection (${nbAlertesAvant} alertes avant)`);
    await medecin.waitForTimeout(1500);
    await capture(medecin, '02-tableau-de-bord-alerte');
  });
  await verifier('P001 passe en ROUGE dans la liste', async () => {
    await medecin.locator('tbody tr.cliquable.ROUGE', { hasText: 'P001' }).waitFor({ timeout: 15_000 });
  });

  await verifier('dossier P001 : courbes alimentées en direct (pont gRPC → SSE)', async () => {
    await medecin.locator('tbody tr.cliquable', { hasText: 'P001' }).click();
    await medecin.waitForURL('**/medecin/patients/P001');
    await medecin.getByText('En direct').first().waitFor({ timeout: 10_000 });
    const avant = await medecin.locator('.tuile .valeur').first().textContent();
    await medecin.waitForTimeout(4000);
    const traces = await medecin.locator('.mini-graphique path').evaluateAll((p) => p.map((x) => (x.getAttribute('d') ?? '').length));
    if (traces.filter((l) => l > 50).length < 5) throw new Error(`courbes vides : ${traces}`);
    console.log(`      ${traces.length} séries tracées, FC affichée ${avant}`);
  });
  await verifier('infobulle au survol d\'une courbe', async () => {
    const svg = medecin.locator('.mini-graphique svg').first();
    const b = await svg.boundingBox();
    await medecin.mouse.move(b.x + b.width * 0.6, b.y + b.height * 0.5);
    await medecin.locator('.infobulle').first().waitFor({ timeout: 3000 });
    await capture(medecin, '03-dossier-patient-courbes');
  });
  await verifier('vue tableau des mesures', async () => {
    await medecin.getByRole('button', { name: 'Tableau', exact: true }).first().click();
    await medecin.locator('table >> text=NEWS2').first().waitFor();
    await medecin.getByRole('button', { name: 'Courbes', exact: true }).first().click();
  });
  await verifier('le médecin réévalue le niveau du dossier de P005 (mutation GraphQL)', async () => {
    await medecin.goto(`${BASE}/medecin/patients/P005`);
    await medecin.getByRole('button', { name: 'Réévaluer le niveau' }).click();
    await medecin.getByLabel('Nouveau niveau').selectOption('VERT');
    await medecin.getByLabel('Motif de la réévaluation').fill('Constantes normalisées (test de bout en bout)');
    await medecin.getByRole('button', { name: 'Valider' }).click();
    await medecin.locator('.carte.lisere.VERT h1').waitFor({ timeout: 10_000 });
  });

  // ---------------------------------------------------------------------------
  console.log('\nEspace administrateur : workflows et santé');
  const ctxAdmin = await nouveauContexte();
  const admin = await ctxAdmin.newPage();
  await verifier('connexion admin → workflows', async () => {
    await connecter(admin, 'Administrateur', 'admin');
    await admin.waitForURL('**/admin');
    await admin.getByText('En direct').waitFor({ timeout: 10_000 });
  });
  await verifier('le workflow A de P001 est affiché avec ses étapes', async () => {
    const carte = admin.locator('article.workflow', { hasText: 'P001' }).filter({ hasText: 'A · urgence' }).first();
    await carte.waitFor({ timeout: 15_000 });
    await carte.locator('.pastille', { hasText: /^Terminé/ }).first().waitFor({ timeout: 20_000 });
    const etapes = await carte.locator('.etape').count();
    const reussies = await carte.locator('.etape .pastille.SUCCES').count();
    console.log(`      ${await carte.locator('strong.mono').textContent()} : ${reussies}/${etapes} étapes réussies`);
    if (etapes < 4) throw new Error(`${etapes} étapes`);
    await capture(admin, '04-workflows');
  });
  await verifier('déclenchement manuel : le nouveau workflow apparaît en direct (SSE)', async () => {
    await admin.getByLabel('Type de workflow').selectOption('A');
    await admin.getByLabel('Patient concerné').selectOption('P007');
    await admin.getByLabel("Type d'alerte").selectOption('CHUTE');
    await admin.getByRole('button', { name: 'Déclencher' }).click();
    const statut = admin.getByRole('status').filter({ hasText: /Workflow WF-A-|niveau|déjà|IGNOREE|actif/ });
    await statut.first().waitFor({ timeout: 10_000 });
    console.log(`      réponse : ${(await statut.first().textContent()).trim()}`);
  });
  await verifier('santé : tous les services sont disponibles', async () => {
    await admin.getByRole('link', { name: 'Santé des services' }).click();
    await admin.locator('tbody tr').nth(3).waitFor({ timeout: 15_000 });
    const lignes = await admin.locator('tbody tr').count();
    const indisponibles = await admin.locator('tbody .pastille.DOWN').count();
    console.log(`      ${lignes} composants vérifiés, ${indisponibles} indisponible(s)`);
    await capture(admin, '05-sante');
    if (indisponibles) throw new Error(`${indisponibles} services DOWN`);
  });
  await ctxAdmin.close();

  // ---------------------------------------------------------------------------
  console.log('\nEspace patient : rendez-vous, ordonnances, profil');
  const ctxPatient = await nouveauContexte();
  const patient = await ctxPatient.newPage();
  await verifier('connexion patient → accueil', async () => {
    await connecter(patient, 'Patient', 'patient.p005');
    await patient.waitForURL('**/patient');
    await patient.getByRole('heading', { name: /Bonjour/ }).waitFor();
  });
  await verifier('un patient ne peut pas ouvrir l\'espace médecin', async () => {
    await patient.goto(`${BASE}/medecin`);
    await patient.waitForURL('**/patient');
  });
  let rdvReserve = null;
  await verifier('réservation d\'un créneau libre', async () => {
    await patient.getByRole('link', { name: 'Rendez-vous', exact: true }).click();
    const creneaux = patient.getByRole('listbox', { name: 'Créneaux libres' }).getByRole('option');
    // On cherche un jour avec des créneaux libres dans les 7 prochains jours
    for (let j = 1; j <= 7; j++) {
      const d = new Date(); d.setDate(d.getDate() + j);
      const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      await patient.getByLabel('Jour').fill(iso);
      await patient.waitForTimeout(700);
      if (await creneaux.count()) break;
    }
    await creneaux.first().click();
    await patient.getByLabel('Motif (facultatif)').fill('Contrôle (test de bout en bout)');
    await patient.getByRole('button', { name: 'Confirmer le rendez-vous' }).click();
    const ok = patient.locator('.bandeau.succes', { hasText: 'confirmé' });
    await ok.waitFor({ timeout: 10_000 });
    rdvReserve = (await ok.textContent()).match(/RDV-\d+/)?.[0];
    console.log(`      ${(await ok.textContent()).trim()}`);
    await capture(patient, '06-rendez-vous');
  });
  await verifier('annulation du rendez-vous réservé', async () => {
    const ligne = patient.locator('tbody tr', { hasText: rdvReserve });
    await ligne.getByRole('button', { name: 'Annuler' }).click();
    await ligne.getByRole('button', { name: 'Confirmer l\'annulation' }).click();
    await patient.locator('tbody tr', { hasText: rdvReserve }).locator('.pastille', { hasText: 'Annulé' }).waitFor({ timeout: 10_000 });
  });
  await verifier('ordonnances affichées', async () => {
    await patient.getByRole('link', { name: 'Ordonnances' }).click();
    await patient.locator('article.carte, .vide').first().waitFor({ timeout: 10_000 });
    console.log(`      ${await patient.locator('article.carte').count()} ordonnance(s)`);
  });
  await verifier('profil : modification des coordonnées', async () => {
    await patient.getByRole('link', { name: 'Mon profil' }).click();
    const ville = patient.getByLabel('Ville');
    await ville.waitFor();
    const ancienne = await ville.inputValue();
    await ville.fill(ancienne === 'Sfax' ? 'Sousse' : 'Sfax');
    await patient.getByRole('button', { name: 'Enregistrer' }).click();
    await patient.locator('.bandeau.succes', { hasText: 'enregistrées' }).waitFor({ timeout: 10_000 });
    await ville.fill(ancienne);
    await patient.getByRole('button', { name: 'Enregistrer' }).click();
    await patient.locator('.bandeau.succes').waitFor();
  });

  // ---------------------------------------------------------------------------
  console.log('\nTéléconsultation : appel WebRTC réel entre deux navigateurs');
  await patient.getByRole('link', { name: 'Accueil' }).click();
  await patient.getByRole('heading', { name: 'Mes téléconsultations' }).waitFor();
  await medecin.goto(`${BASE}/medecin/patients/P005`);
  let tlcId = null;
  await verifier('le médecin crée la téléconsultation depuis le dossier', async () => {
    await medecin.getByRole('button', { name: 'Démarrer une téléconsultation' }).click();
    await medecin.getByRole('button', { name: 'Créer et ouvrir la salle' }).click();
    await medecin.waitForURL('**/medecin/teleconsultations/TLC-*');
    tlcId = medecin.url().split('/').pop();
    console.log(`      ${tlcId}`);
  });
  await verifier('le patient reçoit la notification temps réel et rejoint', async () => {
    const lien = patient.locator('.toast').getByRole('link', { name: 'Rejoindre la salle' });
    await lien.waitFor({ timeout: 10_000 });
    await lien.click();
    await patient.waitForURL(`**/patient/teleconsultations/${tlcId}`);
  });
  await verifier('la vidéo circule dans les deux sens (WebRTC connecté)', async () => {
    const videoRecue = (p) => p.waitForFunction(() => {
      const v = document.querySelector('.videos video:not(.video-locale)');
      return v && v.videoWidth > 0 && v.readyState >= 2;
    }, null, { timeout: 25_000 });
    await Promise.all([videoRecue(medecin), videoRecue(patient)]);
    const etat = await medecin.evaluate(() => document.querySelector('.videos video:not(.video-locale)').videoWidth);
    console.log(`      vidéo reçue par le médecin : ${etat} px de large`);
  });
  await verifier('les constantes du patient arrivent pendant l\'appel', async () => {
    await medecin.waitForFunction(() => /([1-9]\d*) mesures reçues/.test(document.body.innerText), null, { timeout: 15_000 });
    await medecin.waitForTimeout(3000);
    await capture(medecin, '07-salle-medecin');
    await capture(patient, '08-salle-patient');
  });
  await verifier('le médecin rédige, décide et termine ; l\'appel se ferme chez le patient', async () => {
    await medecin.getByLabel('Notes de consultation').fill('Patient asymptomatique, constantes stables. Poursuite du traitement.');
    await medecin.getByLabel('Rien à signaler').check();
    await medecin.getByRole('button', { name: 'Terminer la téléconsultation' }).click();
    await medecin.getByRole('button', { name: 'Confirmer' }).click();
    await medecin.getByRole('heading', { name: 'Téléconsultation terminée' }).waitFor({ timeout: 10_000 });
    await patient.getByRole('heading', { name: 'Téléconsultation terminée' }).waitFor({ timeout: 10_000 });
  });

  // ---------------------------------------------------------------------------
  console.log('\nAffichage mobile (400 px)');
  await verifier('tableau de bord sans défilement horizontal de la page', async () => {
    await medecin.setViewportSize({ width: 400, height: 860 });
    await medecin.goto(`${BASE}/medecin`);
    await medecin.locator('tbody tr.cliquable').first().waitFor({ timeout: 10_000 });
    const deborde = await medecin.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    await capture(medecin, '09-mobile');
    if (deborde) throw new Error('la page défile horizontalement');
  });
  await ctxPatient.close();
  await ctxMedecin.close();
} finally {
  await scenarioCapteur('P001', 'normal').catch(() => {});
  await navigateur.close();
}

console.log(`\n${reussis} vérifications réussies, ${echoues} échouée(s). Captures : e2e/captures/`);
process.exit(echoues ? 1 : 0);
