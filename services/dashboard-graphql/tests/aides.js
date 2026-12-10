// Outils de test : sources factices qui comptent leurs appels, serveur complet en mémoire.
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { creerDepotMemoire } from '../src/depot/memoire.js';
import { creerServeur } from '../src/serveur.js';

const ici = path.dirname(fileURLToPath(import.meta.url));
export const CHEMIN_SDL = path.resolve(ici, '..', '..', '..', 'contracts', 'graphql', 'dashboard.graphql');
export const CHEMIN_PROTO = path.resolve(ici, '..', '..', '..', 'contracts', 'grpc', 'telemetrie.proto');

// Lundi 23 novembre 2026, 06:00 UTC (07:00 à Tunis)
export const MAINTENANT = new Date('2026-11-23T06:00:00Z');
const jours = (n) => new Date(MAINTENANT.getTime() + n * 86_400_000);

const constantes = (scoreNews2, niveauRisque) => ({
  horodatage: MAINTENANT, frequenceCardiaque: 80, spo2: 96, frequenceRespiratoire: 16, temperature: 36.8,
  tensionSystolique: 125, tensionDiastolique: 80, oxygeneSupplementaire: false, conscience: 'ALERTE', scoreNews2, niveauRisque,
});

export function sourcesFactices({ telemetrieKO = false, teleconsultationKO = false } = {}) {
  const appels = { dernieresMesures: [], historique: [], rendezVous: [], teleconsultations: [] };
  const panne = (nom) => Object.assign(new Error(`${nom} injoignable`), { details: 'connexion refusée' });
  const sources = {
    telemetrie: {
      async dernieresMesures(ids) {
        appels.dernieresMesures.push(ids);
        if (telemetrieKO) throw panne('télémétrie');
        // P010 n'a pas de capteur : absent de la réponse
        return new Map(ids.filter((id) => id !== 'P010').map((id) => [id, constantes(id === 'P002' ? 5 : 1, id === 'P002' ? 'ORANGE' : 'VERT')]));
      },
      async historique(patientId) {
        appels.historique.push(patientId);
        if (telemetrieKO) throw panne('télémétrie');
        return [constantes(2, 'VERT'), constantes(5, 'ORANGE'), constantes(7, 'ROUGE')];
      },
    },
    portail: {
      async rendezVousParPatients(ids) {
        appels.rendezVous.push(ids);
        const tous = [
          { id: 'RDV-000001', patientId: 'P001', debut: jours(-10), fin: jours(-10), type: 'PRESENTIEL', statut: 'HONORE', medecinId: 'M001', medecinNom: 'Dr Leila Mejri' },
          { id: 'RDV-000002', patientId: 'P001', debut: jours(3), fin: jours(3), type: 'PRESENTIEL', statut: 'CONFIRME', medecinId: 'M001', medecinNom: 'Dr Leila Mejri' },
          { id: 'RDV-000003', patientId: 'P002', debut: jours(2), fin: jours(2), type: 'TELECONSULTATION', statut: 'CONFIRME', medecinId: 'M002', medecinNom: 'Dr Sami Kooli' },
        ];
        return new Map(ids.map((id) => [id, tous.filter((r) => r.patientId === id)]));
      },
    },
    teleconsultation: {
      async teleconsultationsParPatients(ids) {
        appels.teleconsultations.push(ids);
        if (teleconsultationKO) throw panne('téléconsultation');
        const toutes = [{ id: 'TLC-000001', patientId: 'P002', statut: 'TERMINEE', motif: 'Suivi BPCO', medecinId: 'M002',
          debut: jours(-9), fin: jours(-9), creeLe: jours(-9), dureeSecondes: 840, decision: 'RAS' }];
        return new Map(ids.map((id) => [id, toutes.filter((t) => t.patientId === id)]));
      },
    },
  };
  return { sources, appels };
}

/** Démarre un serveur complet (HTTP + WebSocket) sur un port libre. */
export async function demarrerServeur(options = {}) {
  const depot = creerDepotMemoire();
  await depot.initialiser({ donneesDemo: true, maintenant: MAINTENANT });
  const { sources, appels } = sourcesFactices(options);
  const serveur = await creerServeur({ depot, sources, cheminSchema: CHEMIN_SDL, horloge: () => MAINTENANT });
  const port = await serveur.demarrer(0);
  const url = `http://127.0.0.1:${port}/graphql`;

  async function gql(query, variables = {}, entetes = {}) {
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...entetes }, body: JSON.stringify({ query, variables }) });
    return { statut: r.status, entetes: r.headers, ...(await r.json()) };
  }
  return { serveur, port, url, gql, appels, depot };
}
