// Webhook de fin de téléconsultation vers l'orchestrateur (workflow B, étape 5).
// L'envoi est asynchrone et n'est jamais bloquant pour le médecin. Il est retenté 3 fois
// (0,5 s, 1 s, 2 s) en cas d'échec. L'orchestrateur reconnaît un doublon grâce au teleconsultationId.
import { journal } from './journal.js';

export function creerWebhook({ url, tentatives = 3, delaiBaseMs = 500, delaiRequeteMs = 5000, jeton = () => null }) {
  if (!url) return { notifier: async () => ({ envoye: false, raison: 'non configuré' }) };
  return {
    async notifier(evenement, correlationId) {
      for (let essai = 1; essai <= tentatives; essai += 1) {
        try {
          const r = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...(correlationId ? { 'X-Correlation-Id': correlationId } : {}),
              ...(jeton() ? { Authorization: `Bearer ${jeton()}` } : {}) },
            body: JSON.stringify(evenement),
            signal: AbortSignal.timeout(delaiRequeteMs),
          });
          if (r.ok) {
            journal.info('Orchestrateur notifié de la fin de téléconsultation', { teleconsultationId: evenement.teleconsultationId, correlationId });
            return { envoye: true, essais: essai };
          }
          throw new Error(`HTTP ${r.status}`);
        } catch (e) {
          journal.warn(`Webhook orchestrateur en échec (essai ${essai}/${tentatives})`, { erreur: e.message, correlationId });
          if (essai < tentatives) await new Promise((ok) => setTimeout(ok, delaiBaseMs * 2 ** (essai - 1)));
        }
      }
      return { envoye: false, raison: 'échec après toutes les tentatives' };
    },
  };
}
