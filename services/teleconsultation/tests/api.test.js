// API REST : création, idempotence, liste par lot, fin d'appel, webhook, conformité au contrat OpenAPI.
import { afterEach, describe, expect, it } from 'vitest';
import { conformeOpenApi, demarrer, OPENAPI, serveurFactice } from './aides.js';

let env, factice;
afterEach(async () => { await env?.arreter(); await factice?.fermer(); env = factice = null; });

const CREATION = { patientId: 'P001', medecinId: 'M001', motif: 'Pré-alerte NEWS2 ORANGE', rdvId: 'RDV-000042', workflowId: 'WF-B-1' };

describe('REST /teleconsultation/api/teleconsultations', () => {
  it('crée une téléconsultation PLANIFIEE avec les liens patient et médecin', async () => {
    env = await demarrer();
    const r = await env.api('POST', '/api/teleconsultations', CREATION);
    expect(r.statut).toBe(201);
    expect(r.entetes.get('location')).toBe(`/teleconsultation/api/teleconsultations/${r.corps.id}`);
    expect(r.corps).toMatchObject({ statut: 'PLANIFIEE', patientId: 'P001', rdvId: 'RDV-000042', workflowId: 'WF-B-1',
      lienPatient: `http://localhost:8080/patient/teleconsultations/${r.corps.id}`,
      lienMedecin: `http://localhost:8080/medecin/teleconsultations/${r.corps.id}` });
    conformeOpenApi('Teleconsultation', r.corps);
  });

  it('idempotence : la même clé renvoie la même téléconsultation', async () => {
    env = await demarrer();
    const a = await env.api('POST', '/api/teleconsultations', CREATION, { 'Idempotency-Key': 'WF-B-1:etape-4' });
    const b = await env.api('POST', '/api/teleconsultations', CREATION, { 'Idempotency-Key': 'WF-B-1:etape-4' });
    expect(b.corps.id).toBe(a.corps.id);
    expect(b.entetes.get('x-idempotence')).toBe('rejouee');
  });

  it('valide les entrées (400 au format RFC 9457)', async () => {
    env = await demarrer();
    for (const corps of [{ ...CREATION, patientId: 'X1' }, { ...CREATION, medecinId: '' }, { ...CREATION, motif: 'a' }]) {
      const r = await env.api('POST', '/api/teleconsultations', corps);
      expect(r.statut).toBe(400);
      expect(r.entetes.get('content-type')).toMatch(/application\/problem\+json/);
      conformeOpenApi('Probleme', r.corps);
    }
    expect((await env.api('GET', '/api/teleconsultations?statut=FINIE')).statut).toBe(400);
  });

  it('liste par lot de patients (utilisé par le DataLoader GraphQL), filtre par statut', async () => {
    env = await demarrer();
    await env.api('POST', '/api/teleconsultations', CREATION);
    const r = await env.api('GET', '/api/teleconsultations?patientIds=P001,P002');
    expect(new Set(r.corps.map((t) => t.patientId))).toEqual(new Set(['P001', 'P002']));
    r.corps.forEach((t) => conformeOpenApi('Teleconsultation', t));
    const terminees = await env.api('GET', '/api/teleconsultations?patientId=P002&statut=TERMINEE');
    expect(terminees.corps).toHaveLength(1);
    expect(terminees.corps[0]).toMatchObject({ decision: 'RAS', dureeSecondes: 840 });
  });

  it('consulter une téléconsultation inconnue : 404', async () => {
    env = await demarrer();
    const r = await env.api('GET', '/api/teleconsultations/TLC-999999');
    expect(r.statut).toBe(404);
    expect(r.corps.type).toMatch(/teleconsultation-inconnue$/);
  });

  it('terminer : 200, puis 409 si on recommence ; décision invalide 400', async () => {
    env = await demarrer();
    const { corps: tlc } = await env.api('POST', '/api/teleconsultations', CREATION);
    expect((await env.api('POST', `/api/teleconsultations/${tlc.id}/terminer`, { decision: 'HOSPITALISER' })).statut).toBe(400);
    const r = await env.api('POST', `/api/teleconsultations/${tlc.id}/terminer`, { decision: 'CONSULTATION_PRESENTIELLE', notes: 'À revoir au cabinet', notesAssisteesIa: true });
    expect(r.statut).toBe(200);
    expect(r.corps).toMatchObject({ statut: 'TERMINEE', dureeSecondes: 0, decision: 'CONSULTATION_PRESENTIELLE', notesAssisteesIa: true });
    conformeOpenApi('Teleconsultation', r.corps);
    expect((await env.api('POST', `/api/teleconsultations/${tlc.id}/terminer`, { decision: 'RAS' })).statut).toBe(409);
  });

  it('webhook vers l\'orchestrateur à la fin, avec corrélation et nouvelle tentative après un échec', async () => {
    factice = await serveurFactice((_req, n) => ({ statut: n === 1 ? 503 : 200 }));
    env = await demarrer({ urlWebhook: `${factice.url}/orchestrator/callbacks/teleconsultation` });
    const { corps: tlc } = await env.api('POST', '/api/teleconsultations', CREATION);
    await env.api('POST', `/api/teleconsultations/${tlc.id}/terminer`, { decision: 'AMBULANCE', notes: 'Détresse' }, { 'X-Correlation-Id': 'WF-B-1' });
    await new Promise((ok) => setTimeout(ok, 200));
    expect(factice.requetes).toHaveLength(2);                              // 1 échec (503) puis 1 succès
    expect(factice.requetes[1].entetes['x-correlation-id']).toBe('WF-B-1');
    expect(factice.requetes[1].corps).toMatchObject({ evenement: 'teleconsultation-terminee', teleconsultationId: tlc.id,
      workflowId: 'WF-B-1', decision: 'AMBULANCE', patientId: 'P001', rdvId: 'RDV-000042' });
  });

  it('pas de webhook pour une téléconsultation hors workflow', async () => {
    factice = await serveurFactice(() => ({ statut: 200 }));
    env = await demarrer({ urlWebhook: factice.url });
    const { corps: tlc } = await env.api('POST', '/api/teleconsultations', { ...CREATION, workflowId: undefined });
    await env.api('POST', `/api/teleconsultations/${tlc.id}/terminer`, { decision: 'RAS' });
    await new Promise((ok) => setTimeout(ok, 100));
    expect(factice.requetes).toHaveLength(0);
  });

  it('corps JSON mal formé et route inconnue : problèmes RFC 9457', async () => {
    env = await demarrer();
    const r = await fetch(`${env.base}/teleconsultation/api/teleconsultations`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{oups' });
    expect(r.status).toBe(400);
    expect((await env.api('GET', '/api/nimporte')).statut).toBe(404);
  });

  it('/health renvoie l\'état du service', async () => {
    env = await demarrer();
    const r = await env.api('GET', '/health');
    expect(r.corps).toMatchObject({ statut: 'UP', service: 'teleconsultation', sourceConstantes: 'grpc', iaLocale: 'NON_CONFIGUREE' });
  });
});

describe('Conformité au contrat OpenAPI', () => {
  it('toutes les opérations du contrat sont exposées', async () => {
    env = await demarrer();
    const tlc = (await env.api('POST', '/api/teleconsultations', CREATION)).corps;
    for (const [chemin, ops] of Object.entries(OPENAPI.paths)) {
      for (const methode of Object.keys(ops).filter((m) => ['get', 'post'].includes(m))) {
        const url = chemin.replace('/teleconsultation', '').replace('{id}', tlc.id);
        const corps = url.endsWith('/terminer') ? { decision: 'RAS' } : url.endsWith('/brouillon-compte-rendu') ? { notes: 'notes' } : CREATION;
        const r = await env.api(methode.toUpperCase(), url, methode === 'post' ? corps : undefined);
        expect(r.statut, `${methode.toUpperCase()} ${chemin}`).not.toBe(404);
      }
    }
  });
});
