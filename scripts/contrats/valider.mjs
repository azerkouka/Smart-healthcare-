// Validation statique des contrats : GraphQL (SDL) et AsyncAPI 3.0.
// Lancé par scripts/valider-contrats.sh (conteneur node:22-slim), ou directement :
//   cd scripts/contrats && npm ci && node valider.mjs ../..
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildSchema, validateSchema, parse, validate } from 'graphql';
import { Parser } from '@asyncapi/parser';

const C = join(process.argv[2] ?? '.', 'contracts');
let succes = true;
const resultat = (ok, texte) => { succes &&= ok; console.log(`  [${ok ? 'OK' : 'KO'}] ${texte}`); };

// --- GraphQL --------------------------------------------------------------------------------
console.log('\n=== GraphQL : contracts/graphql/dashboard.graphql ===');
const schema = buildSchema(readFileSync(join(C, 'graphql', 'dashboard.graphql'), 'utf8'));
const erreursSchema = validateSchema(schema);
resultat(erreursSchema.length === 0, `schéma valide (${erreursSchema.length} erreur)`);
for (const racine of ['Query', 'Mutation', 'Subscription']) {
  console.log(`       ${racine.padEnd(12)} : ${Object.keys(schema.getType(racine).getFields()).join(', ')}`);
}
// Les requêtes réellement envoyées par le client web et l'orchestrateur doivent être valides
const requetes = {
  'fiche patient complète (client web)': `query { patient(id: "P001") { nom prenom niveauRisque
    service { code nom } constantes(limite: 180) { horodatage frequenceCardiaque spo2 scoreNews2 niveauRisque }
    alertesRecentes(limite: 8) { type priorite message horodatage acquittee workflowId }
    traitementEnCours { medicament posologie } rendezVous(aVenir: true) { debut type }
    teleconsultations { statut decision dureeSecondes } comptesRendus { notes decision date } } }`,
  'liste filtrée + effectifs (alias)': `query($f: FiltrePatients) { patients(filtre: $f, limite: 200) { id niveauRisque }
    tous: patients(limite: 200) { niveauRisque } servicesHospitaliers { code nom } }`,
  'subscription nouvelleAlerte': `subscription { nouvelleAlerte(niveauMinimum: ORANGE) { id type patient { id } ficheIntervention { ambulanceId } } }`,
  'mutation ajouterAlerte (orchestrateur)': `mutation($i: AjouterAlerteInput!) { ajouterAlerte(input: $i) { id } }`,
  'mutation mettreAJourNiveauRisque': `mutation { mettreAJourNiveauRisque(patientId: "P005", niveau: VERT, motif: "test") { id niveauRisque } }`,
  'champ inexistant (doit être rejetée)': `query { patient(id: "P001") { numeroSecu } }`,
};
for (const [nom, texte] of Object.entries(requetes)) {
  const erreurs = validate(schema, parse(texte));
  const attendu = !nom.includes('rejetée');
  resultat((erreurs.length === 0) === attendu, `${nom}${erreurs.length ? ` → ${erreurs[0].message}` : ''}`);
}

// --- AsyncAPI -------------------------------------------------------------------------------
console.log('\n=== AsyncAPI : contracts/asyncapi/teleconsultation.asyncapi.yaml ===');
const { document, diagnostics } = await new Parser().parse(readFileSync(join(C, 'asyncapi', 'teleconsultation.asyncapi.yaml'), 'utf8'));
const erreurs = diagnostics.filter((d) => d.severity === 0);
const avertissements = diagnostics.filter((d) => d.severity === 1);
erreurs.forEach((d) => console.log(`       x ${d.message} (${d.path.join('.')})`));
avertissements.forEach((d) => console.log(`       ! ${d.message} (${d.path.join('.')})`));
resultat(erreurs.length === 0 && !!document, `document valide (${erreurs.length} erreur, ${avertissements.length} avertissement)`);
if (document) {
  console.log(`       version    : ${document.version()}`);
  console.log(`       canaux     : ${document.channels().all().map((c) => c.address()).join(', ')}`);
  console.log(`       opérations : ${document.operations().all().map((o) => o.id()).join(', ')}`);
}

console.log(`\nRÉSULTAT : ${succes ? 'TOUS LES CONTRATS SONT VALIDES' : 'ÉCHEC'}`);
process.exit(succes ? 0 : 1);
