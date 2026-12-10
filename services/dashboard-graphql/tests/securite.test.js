// Sécurité du tableau de bord : JWT revérifié, rôles, isolation du dossier d'un patient, WebSocket authentifié.
import { afterEach, describe, expect, it } from 'vitest';
import jwt from 'jsonwebtoken';
import { createClient } from 'graphql-ws';
import WebSocket from 'ws';
import { CHEMIN_SDL, MAINTENANT, sourcesFactices } from './aides.js';
import { creerDepotMemoire } from '../src/depot/memoire.js';
import { creerServeur } from '../src/serveur.js';

const SECRET = 'secret-de-test-suffisamment-long-pour-hs256';
const jeton = (role, claims = {}, secret = SECRET) => jwt.sign({ role, ...claims }, secret,
  { algorithm: 'HS256', audience: 'smart-healthcare', issuer: 'smart-healthcare-auth', subject: 'u', expiresIn: '1h' });
const PATIENT_2 = jeton('PATIENT', { patientId: 'P002' });
const MEDECIN = jeton('MEDECIN', { medecinId: 'M002' });

let serveur, url, client;
afterEach(async () => { await client?.dispose(); client = null; await serveur?.arreter(); });

async function demarrer() {
  const depot = creerDepotMemoire();
  await depot.initialiser({ donneesDemo: true, maintenant: MAINTENANT });
  serveur = await creerServeur({ depot, sources: sourcesFactices().sources, cheminSchema: CHEMIN_SDL, horloge: () => MAINTENANT, secret: SECRET });
  url = `http://127.0.0.1:${await serveur.demarrer(0)}/graphql`;
}

const gql = async (query, jetonPorteur) => {
  const r = await fetch(url, { method: 'POST', body: JSON.stringify({ query }),
    headers: { 'Content-Type': 'application/json', ...(jetonPorteur ? { Authorization: `Bearer ${jetonPorteur}` } : {}) } });
  return { statut: r.status, ...(await r.json()) };
};

describe('Authentification et autorisation GraphQL', () => {
  it('sans jeton ou avec un jeton falsifié : 401 UNAUTHENTICATED', async () => {
    await demarrer();
    for (const j of [null, jeton('ADMIN', {}, 'un-autre-secret-assez-long-pour-hs256-xxx')]) {
      const r = await gql('{ servicesHospitaliers { code } }', j);
      expect(r.statut).toBe(401);
      expect(r.errors[0].extensions.code).toBe('UNAUTHENTICATED');
    }
  });

  it('un patient lit SON dossier, pas celui d\'un autre', async () => {
    await demarrer();
    expect((await gql('{ patient(id: "P002") { nom } }', PATIENT_2)).data.patient.nom).toBe('Trabelsi');
    const autre = await gql('{ patient(id: "P001") { nom } }', PATIENT_2);
    expect(autre.errors[0].extensions.code).toBe('FORBIDDEN');
    expect(autre.data.patient).toBeNull();
    const historique = await gql('{ historiqueSoins(patientId: "P001", periode: { debut: "2026-01-01T00:00:00Z", fin: "2026-12-01T00:00:00Z" }) { nombreAlertes } }', PATIENT_2);
    expect(historique.errors[0].extensions.code).toBe('FORBIDDEN');
  });

  it('la liste des patients et les mutations sont réservées aux soignants', async () => {
    await demarrer();
    expect((await gql('{ patients { id } }', PATIENT_2)).errors[0].extensions.code).toBe('FORBIDDEN');
    expect((await gql('{ patients { id } }', MEDECIN)).data.patients).toHaveLength(10);
    const mutation = 'mutation { mettreAJourNiveauRisque(patientId: "P002", niveau: VERT) { niveauRisque } }';
    expect((await gql(mutation, PATIENT_2)).errors[0].extensions.code).toBe('FORBIDDEN');
    expect((await gql(mutation, MEDECIN)).data.mettreAJourNiveauRisque.niveauRisque).toBe('VERT');
  });

  it('l\'auteur d\'un compte rendu est le médecin authentifié', async () => {
    await demarrer();
    const r = await gql('mutation { ajouterCompteRendu(input: { patientId: "P002", notes: "RAS", decision: RAS }) { auteurId } }', MEDECIN);
    expect(r.data.ajouterCompteRendu.auteurId).toBe('M002');
  });

  it('subscription : WebSocket refusé sans jeton, accepté pour un médecin (jeton dans l\'URL)', async () => {
    await demarrer();
    const ws = url.replace('http', 'ws');
    const refuse = createClient({ url: ws, webSocketImpl: WebSocket, retryAttempts: 0 });
    const erreur = await new Promise((ok) => refuse.subscribe({ query: 'subscription { nouvelleAlerte { id } }' }, { next: () => {}, error: ok, complete: () => ok(null) }));
    expect(erreur?.code).toBe(4403);
    await refuse.dispose();

    client = createClient({ url: `${ws}?token=${MEDECIN}`, webSocketImpl: WebSocket });
    const iterateur = client.iterate({ query: 'subscription { nouvelleAlerte(niveauMinimum: ROUGE) { type patient { id } } }' });
    const premiere = iterateur.next();
    await new Promise((ok) => setTimeout(ok, 200));
    await gql('mutation { ajouterAlerte(input: { patientId: "P001", type: CHUTE, priorite: CRITIQUE, niveauRisque: ROUGE, message: "x" }) { id } }', MEDECIN);
    expect((await premiere).value.data.nouvelleAlerte).toEqual({ type: 'CHUTE', patient: { id: 'P001' } });
    await iterateur.return();
  });
});
