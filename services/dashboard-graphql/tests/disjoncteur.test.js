// Disjoncteur : une source en panne est court-circuitée, puis retentée après la pause.
import { describe, expect, it } from 'vitest';
import { avecDisjoncteur } from '../src/disjoncteur.js';

function sourceInstable() {
  const etat = { panne: true, appels: 0 };
  return {
    etat,
    source: {
      nom: 'test',
      async lire() {
        etat.appels += 1;
        if (etat.panne) throw new Error('délai dépassé');
        return 'ok';
      },
    },
  };
}

describe('Disjoncteur', () => {
  it('s\'ouvre après un échec et répond immédiatement sans appeler la source', async () => {
    let t = 0;
    const { source, etat } = sourceInstable();
    const s = avecDisjoncteur(source, { pauseMs: 30_000, horloge: () => t });
    await expect(s.lire()).rejects.toThrow('délai dépassé');
    expect(s.etatCircuit()).toBe('OUVERT');
    t = 10_000;
    await expect(s.lire()).rejects.toThrow('circuit ouvert, nouvel essai dans 20 s');
    expect(etat.appels).toBe(1);                                           // la source n'a pas été rappelée
  });

  it('retente après la pause : un succès referme, un échec rouvre', async () => {
    let t = 0;
    const { source, etat } = sourceInstable();
    const s = avecDisjoncteur(source, { pauseMs: 30_000, horloge: () => t });
    await expect(s.lire()).rejects.toThrow();
    t = 31_000;
    await expect(s.lire()).rejects.toThrow('délai dépassé');              // essai, toujours en panne
    expect(s.etatCircuit()).toBe('OUVERT');
    t = 62_000;
    etat.panne = false;
    await expect(s.lire()).resolves.toBe('ok');                           // rétablie
    expect(s.etatCircuit()).toBe('FERME');
    expect(s.nom).toBe('test');                                           // propriétés non fonctions conservées
  });
});
