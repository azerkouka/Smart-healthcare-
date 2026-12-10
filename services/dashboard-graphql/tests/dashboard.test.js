// Tests du service GraphQL : requêtes, DataLoader (N+1), mutations, erreurs, dégradation, contrat.
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { buildClientSchema, buildSchema, getIntrospectionQuery, lexicographicSortSchema, printSchema } from 'graphql';
import { CHEMIN_SDL, demarrerServeur } from './aides.js';

let env;
afterEach(async () => { await env?.serveur.arreter(); env = null; });

describe('Query patient : fiche complète en une seule requête', () => {
  it('agrège profil, service, constantes (gRPC), alertes, traitements, RDV (REST) et téléconsultations (REST)', async () => {
    env = await demarrerServeur();
    const r = await env.gql(`{
      patient(id: "P001") {
        id nom prenom age niveauRisque pathologies
        service { code nom }
        dernieresConstantes { scoreNews2 niveauRisque conscience horodatage }
        alertesRecentes(limite: 3) { id }
        traitementEnCours { medicament actif }
        rendezVous(aVenir: true) { id statut medecinNom }
        teleconsultations { id }
        comptesRendus { id }
      }
    }`);
    expect(r.errors).toBeUndefined();
    const p = r.data.patient;
    expect(p).toMatchObject({ id: 'P001', nom: 'Ben Salah', age: 67, niveauRisque: 'VERT', service: { code: 'CARDIO' } });
    expect(p.dernieresConstantes).toMatchObject({ scoreNews2: 1, niveauRisque: 'VERT', conscience: 'ALERTE', horodatage: '2026-11-23T06:00:00.000Z' });
    expect(p.traitementEnCours.map((t) => t.medicament)).toEqual(expect.arrayContaining(['Bisoprolol 5 mg', 'Atorvastatine 40 mg']));
    expect(p.traitementEnCours.every((t) => t.actif)).toBe(true);
    expect(p.rendezVous).toEqual([{ id: 'RDV-000002', statut: 'CONFIRME', medecinNom: 'Dr Leila Mejri' }]);   // le RDV passé est exclu
  });

  it('renvoie null pour un patient inconnu', async () => {
    env = await demarrerServeur();
    expect((await env.gql('{ patient(id: "P999") { id } }')).data.patient).toBeNull();
  });

  it('exclut les traitements terminés de traitementEnCours', async () => {
    env = await demarrerServeur();
    const r = await env.gql('{ patient(id: "P007") { traitementEnCours { medicament } traitements { medicament actif } } }');
    expect(r.data.patient.traitementEnCours.map((t) => t.medicament)).toEqual(['Périndopril 5 mg']);
    expect(r.data.patient.traitements).toHaveLength(2);
  });
});

describe('DataLoader : pas de problème N+1', () => {
  it('10 patients × 7 champs consolidés = 1 appel par source', async () => {
    env = await demarrerServeur();
    const r = await env.gql(`{
      patients(limite: 10) {
        id service { code } dernieresConstantes { scoreNews2 } rendezVous { id } teleconsultations { id }
        alertesRecentes { id } traitementEnCours { medicament } comptesRendus { id }
      }
    }`);
    expect(r.errors).toBeUndefined();
    expect(r.data.patients).toHaveLength(10);
    // Sans DataLoader : 1 + 10 × 7 = 71 appels. Avec : 5 SQL + 1 gRPC + 2 REST.
    expect(r.extensions.appelsSources).toEqual({ sql: 5, grpc: 1, restPortail: 1, restTeleconsultation: 1 });
    expect(env.appels.dernieresMesures).toHaveLength(1);
    expect(env.appels.dernieresMesures[0]).toHaveLength(10);              // un seul lot de 10 patients
    expect(env.appels.rendezVous).toHaveLength(1);
    expect(env.appels.teleconsultations).toHaveLength(1);
  });

  it('un patient sans capteur a dernieresConstantes = null', async () => {
    env = await demarrerServeur();
    const r = await env.gql('{ patient(id: "P010") { dernieresConstantes { scoreNews2 } } }');
    expect(r.data.patient.dernieresConstantes).toBeNull();
  });
});

describe('Query patients : filtrage dynamique', () => {
  const ids = async (filtre) => (await env.gql('query($f: FiltrePatients) { patients(filtre: $f) { id } }', { f: filtre }))
    .data.patients.map((p) => p.id);

  it('filtre par service, pathologie, niveau de risque et recherche textuelle', async () => {
    env = await demarrerServeur();
    expect((await ids({ service: 'cardio' })).sort()).toEqual(['P001', 'P005', 'P009']);
    expect((await ids({ pathologie: 'asthme' })).sort()).toEqual(['P004', 'P010']);
    expect(await ids({ niveauRisque: ['ORANGE', 'ROUGE'] })).toEqual(['P007']);
    expect(await ids({ recherche: 'ben s' })).toEqual(['P001']);
    expect(await ids({ service: 'PNEUMO', pathologie: 'bpco' })).toEqual(['P002']);
  });

  it('trie les patients les plus à risque en premier', async () => {
    env = await demarrerServeur();
    expect((await ids({}))[0]).toBe('P007');                              // seul patient ORANGE
  });

  it('servicesHospitaliers avec les patients filtrés par niveau', async () => {
    env = await demarrerServeur();
    const r = await env.gql('{ servicesHospitaliers { code patients(niveauRisque: ORANGE) { id } } }');
    expect(r.data.servicesHospitaliers.find((s) => s.code === 'GERIATRIE').patients).toEqual([{ id: 'P007' }]);
  });

  it('refuse une limite hors bornes', async () => {
    env = await demarrerServeur();
    const r = await env.gql('{ patients(limite: 0) { id } }');
    expect(r.errors[0].extensions.code).toBe('ENTREE_INVALIDE');
  });
});

describe('Mutations', () => {
  const AJOUTER = `mutation($input: AjouterAlerteInput!) {
    ajouterAlerte(input: $input) { id type priorite niveauRisque source workflowId acquittee
      patient { id niveauRisque }
      ficheIntervention { ambulanceId statutAmbulance droitsCNAMOuverts tauxRemboursement affectionsLongueDuree derniersActes } } }`;

  it('ajouterAlerte : fiche d\'intervention enrichie, et le niveau du patient monte', async () => {
    env = await demarrerServeur();
    const r = await env.gql(AJOUTER, { input: {
      patientId: 'P001', type: 'CRISE_CARDIAQUE', priorite: 'CRITIQUE', niveauRisque: 'ROUGE', scoreNews2: 12,
      message: 'FC 165 bpm, TAS 82 mmHg', source: 'ORCHESTRATEUR', workflowId: 'WF-A-1',
      ficheIntervention: { ambulanceId: 'AMB-000001', statutAmbulance: 'ENGAGEE', droitsCNAMOuverts: true,
        tauxRemboursement: 100, affectionsLongueDuree: ['ALD-05 Cardiopathie ischémique'] } } });
    expect(r.errors).toBeUndefined();
    expect(r.data.ajouterAlerte).toMatchObject({
      type: 'CRISE_CARDIAQUE', source: 'ORCHESTRATEUR', workflowId: 'WF-A-1', acquittee: false,
      patient: { id: 'P001', niveauRisque: 'ROUGE' },
      ficheIntervention: { ambulanceId: 'AMB-000001', tauxRemboursement: 100, affectionsLongueDuree: ['ALD-05 Cardiopathie ischémique'], derniersActes: [] },
    });
    const liste = await env.gql('{ alertes(nonAcquitteesSeulement: true) { id patient { id } } }');
    expect(liste.data.alertes[0].patient.id).toBe('P001');                // la plus récente d'abord
    expect(await env.depot.historiqueNiveauRisque('P001')).toMatchObject([{ ancien: 'VERT', nouveau: 'ROUGE' }]);
  });

  it('une alerte moins grave ne fait pas baisser le niveau', async () => {
    env = await demarrerServeur();
    await env.gql('mutation { mettreAJourNiveauRisque(patientId: "P003", niveau: ROUGE) { id } }');
    const r = await env.gql(AJOUTER, { input: { patientId: 'P003', type: 'SCORE_NEWS2_ELEVE', priorite: 'MOYENNE', niveauRisque: 'ORANGE', message: 'NEWS2 5' } });
    expect(r.data.ajouterAlerte.patient.niveauRisque).toBe('ROUGE');
    expect(r.data.ajouterAlerte.source).toBe('MANUELLE');                 // valeur par défaut du SDL
  });

  it('ajouterCompteRendu, mettreAJourNiveauRisque, acquitterAlerte', async () => {
    env = await demarrerServeur();
    const cr = await env.gql(`mutation { ajouterCompteRendu(input: { patientId: "P002", teleconsultationId: "TLC-000001",
      notes: "Désaturation modérée, pas de signe de gravité.", decision: CONSULTATION_PRESENTIELLE, dureeSecondes: 600 })
      { id decision dureeSecondes patient { id } } }`);
    expect(cr.data.ajouterCompteRendu).toMatchObject({ decision: 'CONSULTATION_PRESENTIELLE', dureeSecondes: 600, patient: { id: 'P002' } });
    const niv = await env.gql('mutation { mettreAJourNiveauRisque(patientId: "P007", niveau: VERT, motif: "Stabilisé") { niveauRisque } }');
    expect(niv.data.mettreAJourNiveauRisque.niveauRisque).toBe('VERT');
    const id = (await env.gql('{ alertes(nonAcquitteesSeulement: true) { id } }')).data.alertes[0].id;
    expect((await env.gql(`mutation { acquitterAlerte(id: "${id}") { acquittee } }`)).data.acquitterAlerte.acquittee).toBe(true);
  });

  it('erreurs typées : INTROUVABLE et validation GraphQL', async () => {
    env = await demarrerServeur();
    const r1 = await env.gql(AJOUTER, { input: { patientId: 'P999', type: 'CHUTE', priorite: 'CRITIQUE', niveauRisque: 'ROUGE', message: 'x' } });
    expect(r1.errors[0].extensions.code).toBe('INTROUVABLE');
    const r2 = await env.gql('mutation { acquitterAlerte(id: "inexistante") { id } }');
    expect(r2.errors[0].extensions.code).toBe('INTROUVABLE');
    const r3 = await env.gql(AJOUTER, { input: { patientId: 'P001', type: 'INCONNU', priorite: 'CRITIQUE', niveauRisque: 'ROUGE', message: 'x' } });
    expect(r3.errors[0].extensions.code).toBe('BAD_USER_INPUT');          // rejeté par le typage du schéma
  });
});

describe('historiqueSoins : agrégation à la demande', () => {
  it('agrège alertes, RDV, téléconsultations, comptes rendus, traitements et NEWS2', async () => {
    env = await demarrerServeur();
    const r = await env.gql(`{ historiqueSoins(patientId: "P002", periode: { debut: "2026-10-01T00:00:00Z", fin: "2026-11-30T00:00:00Z" }) {
      patient { id } nombreAlertes alertesParType { type nombre } scoreNews2Moyen scoreNews2Max
      nombreRendezVous nombreTeleconsultations comptesRendus { decision } traitements { medicament }
      evenements { date categorie libelle } } }`);
    expect(r.errors).toBeUndefined();
    const h = r.data.historiqueSoins;
    expect(h).toMatchObject({
      patient: { id: 'P002' }, nombreAlertes: 1, alertesParType: [{ type: 'SCORE_NEWS2_ELEVE', nombre: 1 }],
      scoreNews2Moyen: 4.67, scoreNews2Max: 7, nombreRendezVous: 1, nombreTeleconsultations: 1,
    });
    expect(h.traitements).toHaveLength(2);
    expect(new Set(h.evenements.map((e) => e.categorie))).toEqual(new Set(['ALERTE', 'RENDEZ_VOUS', 'TELECONSULTATION', 'COMPTE_RENDU', 'TRAITEMENT']));
    const dates = h.evenements.map((e) => e.date);
    expect(dates).toEqual([...dates].sort().reverse());                   // du plus récent au plus ancien
  });

  it('rejette une période inversée et un patient inconnu', async () => {
    env = await demarrerServeur();
    const q = (p, d, f) => env.gql(`{ historiqueSoins(patientId: "${p}", periode: { debut: "${d}", fin: "${f}" }) { nombreAlertes } }`);
    expect((await q('P002', '2026-12-01T00:00:00Z', '2026-01-01T00:00:00Z')).errors[0].extensions.code).toBe('ENTREE_INVALIDE');
    expect((await q('P999', '2026-01-01T00:00:00Z', '2026-12-01T00:00:00Z')).errors[0].extensions.code).toBe('INTROUVABLE');
  });
});

describe('Dégradation gracieuse', () => {
  it('sources gRPC et téléconsultation en panne : réponse partielle sans erreur, avec avertissements', async () => {
    env = await demarrerServeur({ telemetrieKO: true, teleconsultationKO: true });
    const r = await env.gql('{ patient(id: "P002") { nom dernieresConstantes { scoreNews2 } teleconsultations { id } rendezVous { id } } }');
    expect(r.errors).toBeUndefined();
    expect(r.data.patient).toEqual({ nom: 'Trabelsi', dernieresConstantes: null, teleconsultations: [], rendezVous: [{ id: 'RDV-000003' }] });
    expect(r.extensions.avertissements).toHaveLength(2);
    expect(r.extensions.avertissements.join(' ')).toMatch(/télémétrie.*téléconsultation|téléconsultation.*télémétrie/);
  });
});

describe('Contrat et transport', () => {
  it('le schéma exposé (introspection HTTP) est exactement le SDL versionné dans contracts/', async () => {
    env = await demarrerServeur();
    const { data } = await env.gql(getIntrospectionQuery());
    const expose = buildClientSchema(data);                               // ce que voit réellement un client
    const contrat = buildSchema(readFileSync(CHEMIN_SDL, 'utf8'));
    expect(printSchema(lexicographicSortSchema(expose))).toBe(printSchema(lexicographicSortSchema(contrat)));
  });

  it('X-Correlation-Id renvoyé, /health, introspection disponible', async () => {
    env = await demarrerServeur();
    const r = await env.gql('{ __schema { queryType { name } } }', {}, { 'X-Correlation-Id': 'WF-B-3' });
    expect(r.entetes.get('x-correlation-id')).toBe('WF-B-3');
    expect(r.data.__schema.queryType.name).toBe('Query');
    const sante = await (await fetch(`http://127.0.0.1:${env.port}/health`)).json();
    expect(sante).toMatchObject({ statut: 'UP', service: 'dashboard-graphql' });
  });
});
