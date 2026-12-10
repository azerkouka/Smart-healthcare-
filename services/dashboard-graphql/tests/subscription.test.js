// Subscription nouvelleAlerte sur un vrai WebSocket (protocole graphql-transport-ws).
import { afterEach, describe, expect, it } from 'vitest';
import { createClient } from 'graphql-ws';
import WebSocket from 'ws';
import { demarrerServeur } from './aides.js';

let env, client;
afterEach(async () => { await client?.dispose(); await env?.serveur.arreter(); });

const ALERTE = (patientId, niveauRisque) => ({ input: {
  patientId, type: niveauRisque === 'ROUGE' ? 'CRISE_CARDIAQUE' : 'SCORE_NEWS2_ELEVE',
  priorite: niveauRisque === 'ROUGE' ? 'CRITIQUE' : 'MOYENNE', niveauRisque, message: `alerte ${niveauRisque}`,
} });
const MUTATION = 'mutation($input: AjouterAlerteInput!) { ajouterAlerte(input: $input) { id } }';

describe('Subscription nouvelleAlerte', () => {
  it('pousse en temps réel les alertes au-dessus du niveau demandé, avec le patient résolu', async () => {
    env = await demarrerServeur();
    client = createClient({ url: env.url.replace('http', 'ws'), webSocketImpl: WebSocket });
    const recues = [];
    const abonnement = client.iterate({
      query: 'subscription { nouvelleAlerte(niveauMinimum: ROUGE) { type niveauRisque message patient { id nom } } }',
    });
    const premiere = abonnement.next();                                   // abonnement actif
    await new Promise((r) => setTimeout(r, 200));

    await env.gql(MUTATION, ALERTE('P002', 'ORANGE'));                    // filtrée (ORANGE < ROUGE)
    await env.gql(MUTATION, ALERTE('P001', 'ROUGE'));                     // attendue
    recues.push((await premiere).value);
    await abonnement.return();

    expect(recues).toHaveLength(1);
    expect(recues[0].data.nouvelleAlerte).toEqual({
      type: 'CRISE_CARDIAQUE', niveauRisque: 'ROUGE', message: 'alerte ROUGE', patient: { id: 'P001', nom: 'Ben Salah' },
    });
  });

  it('filtre par service hospitalier', async () => {
    env = await demarrerServeur();
    client = createClient({ url: env.url.replace('http', 'ws'), webSocketImpl: WebSocket });
    const abonnement = client.iterate({ query: 'subscription { nouvelleAlerte(service: "PNEUMO") { patient { id } } }' });
    const premiere = abonnement.next();
    await new Promise((r) => setTimeout(r, 200));
    await env.gql(MUTATION, ALERTE('P001', 'ROUGE'));                     // CARDIO : filtrée
    await env.gql(MUTATION, ALERTE('P002', 'ORANGE'));                    // PNEUMO : attendue
    expect((await premiere).value.data.nouvelleAlerte.patient.id).toBe('P002');
    await abonnement.return();
  });
});
