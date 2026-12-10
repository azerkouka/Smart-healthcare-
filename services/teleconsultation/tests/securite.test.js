// Sécurité de la téléconsultation : identité tirée du JWT (jamais déclarée), rôles, participants seulement.
import { afterEach, describe, expect, it } from 'vitest';
import jwt from 'jsonwebtoken';
import { demarrer, rejoindre } from './aides.js';

const SECRET = 'secret-de-test-suffisamment-long-pour-hs256';
const jeton = (role, claims = {}) => jwt.sign({ role, ...claims }, SECRET,
  { algorithm: 'HS256', audience: 'smart-healthcare', issuer: 'smart-healthcare-auth', subject: 'u', expiresIn: '1h' });
const J = {
  P002: jeton('PATIENT', { patientId: 'P002' }), P009: jeton('PATIENT', { patientId: 'P009' }),
  M002: jeton('MEDECIN', { medecinId: 'M002' }), M001: jeton('MEDECIN', { medecinId: 'M001' }), ADMIN: jeton('ADMIN'),
};
const bearer = (j) => ({ Authorization: `Bearer ${j}` });

let env;
afterEach(async () => { await env?.arreter(); env = null; });

async function creer() {
  return (await env.api('POST', '/api/teleconsultations', { patientId: 'P002', medecinId: 'M002', motif: 'Suivi BPCO' }, bearer(J.M002))).corps;
}

describe('REST protégé par JWT', () => {
  it('401 sans jeton, /health reste public', async () => {
    env = await demarrer({ secret: SECRET });
    expect((await env.api('GET', '/api/teleconsultations')).statut).toBe(401);
    expect((await env.api('GET', '/health')).statut).toBe(200);
  });

  it('seuls les soignants et les services créent une téléconsultation', async () => {
    env = await demarrer({ secret: SECRET });
    expect((await env.api('POST', '/api/teleconsultations', { patientId: 'P002', medecinId: 'M002', motif: 'x'.repeat(5) }, bearer(J.P002))).statut).toBe(403);
    expect((await creer()).statut).toBe('PLANIFIEE');
  });

  it('un patient ne voit que ses téléconsultations ; un médecin, celles qui lui sont attribuées', async () => {
    env = await demarrer({ secret: SECRET });
    const tlc = await creer();
    const miennes = (await env.api('GET', '/api/teleconsultations', null, bearer(J.P002))).corps;
    expect(miennes.length).toBeGreaterThan(0);
    expect(new Set(miennes.map((t) => t.patientId))).toEqual(new Set(['P002']));
    expect((await env.api('GET', '/api/teleconsultations?patientIds=P001', null, bearer(J.P002))).statut).toBe(403);
    expect((await env.api('GET', `/api/teleconsultations/${tlc.id}`, null, bearer(J.P009))).statut).toBe(403);
    expect((await env.api('GET', '/api/teleconsultations', null, bearer(J.M001))).corps).toEqual([]);   // aucune pour M001
    expect((await env.api('GET', '/api/teleconsultations?medecinId=M002', null, bearer(J.M001))).statut).toBe(403);
  });

  it('seul le médecin attribué termine l\'appel ou demande un brouillon', async () => {
    env = await demarrer({ secret: SECRET });
    const tlc = await creer();
    expect((await env.api('POST', `/api/teleconsultations/${tlc.id}/terminer`, { decision: 'RAS' }, bearer(J.M001))).statut).toBe(403);
    expect((await env.api('POST', `/api/teleconsultations/${tlc.id}/terminer`, { decision: 'RAS' }, bearer(J.P002))).statut).toBe(403);
    expect((await env.api('POST', `/api/teleconsultations/${tlc.id}/terminer`, { decision: 'RAS' }, bearer(J.M002))).statut).toBe(200);
  });
});

describe('Socket.IO : identité tirée du JWT', () => {
  it('connexion refusée sans jeton, même si le client « déclare » un rôle', async () => {
    env = await demarrer({ secret: SECRET });
    const s = env.connecter('/salle', 'MEDECIN', 'M002');                     // { role, id } déclarés : ignorés
    expect((await new Promise((ok) => s.on('connect_error', ok))).data.code).toBe('NON_AUTHENTIFIE');
  });

  it('un administrateur ne participe pas à un appel', async () => {
    env = await demarrer({ secret: SECRET });
    const s = env.connecter('/salle', null, null, { token: J.ADMIN });
    expect((await new Promise((ok) => s.on('connect_error', ok))).data.code).toBe('NON_AUTORISE');
  });

  it('médecin et patient authentifiés entrent dans LEUR salle ; un autre patient est refusé', async () => {
    env = await demarrer({ secret: SECRET });
    const tlc = await creer();
    expect((await rejoindre(env.connecter('/salle', null, null, { token: J.M002 }), tlc.id))).toMatchObject({ ok: true, role: 'MEDECIN' });
    expect((await rejoindre(env.connecter('/salle', null, null, { token: J.P009 }), tlc.id)).erreur.code).toBe('NON_AUTORISE');
    expect((await rejoindre(env.connecter('/salle', null, null, { token: J.P002 }), tlc.id))).toMatchObject({ ok: true, statut: 'EN_COURS' });
  });
});
