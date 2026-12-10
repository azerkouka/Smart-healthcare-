// Tests unitaires du cycle de vie (logique pure).
import { describe, expect, it } from 'vitest';
import { demarrer, terminer } from '../src/domaine/cycle-de-vie.js';

const T0 = new Date('2026-11-23T10:00:00Z');
const plus = (s) => new Date(T0.getTime() + s * 1000);
const planifiee = { id: 'TLC-000001', statut: 'PLANIFIEE', debut: null };

describe('Cycle de vie PLANIFIEE → EN_COURS → TERMINEE', () => {
  it('démarre en enregistrant l\'heure de début', () => {
    expect(demarrer(planifiee, T0)).toMatchObject({ statut: 'EN_COURS', debut: T0 });
  });

  it('démarrer une téléconsultation en cours est sans effet (2e connexion, rechargement)', () => {
    const enCours = demarrer(planifiee, T0);
    expect(demarrer(enCours, plus(60))).toBe(enCours);
  });

  it('calcule la durée de l\'appel à la fin', () => {
    const fin = terminer(demarrer(planifiee, T0), { notes: 'RAS', decision: 'RAS' }, plus(754.4));
    expect(fin).toMatchObject({ statut: 'TERMINEE', fin: plus(754.4), dureeSecondes: 754, decision: 'RAS', notesAssisteesIa: false });
  });

  it('PLANIFIEE → TERMINEE directement (patient jamais connecté) : durée 0', () => {
    expect(terminer(planifiee, { decision: 'CONSULTATION_PRESENTIELLE' }, plus(600)).dureeSecondes).toBe(0);
  });

  it('trace l\'usage d\'un brouillon IA', () => {
    expect(terminer(planifiee, { decision: 'RAS', notesAssisteesIa: true }, T0).notesAssisteesIa).toBe(true);
  });

  it('refuse les transitions interdites et les décisions inconnues', () => {
    const terminee = terminer(planifiee, { decision: 'RAS' }, T0);
    expect(() => terminer(terminee, { decision: 'RAS' }, T0)).toThrow(expect.objectContaining({ statut: 409, code: 'TELECONSULTATION_TERMINEE' }));
    expect(() => demarrer(terminee, T0)).toThrow(expect.objectContaining({ statut: 409 }));
    expect(() => terminer(planifiee, { decision: 'HOSPITALISER' }, T0)).toThrow(expect.objectContaining({ statut: 400 }));
    expect(() => terminer(planifiee, { decision: 'RAS', notes: 'x'.repeat(5001) }, T0)).toThrow(expect.objectContaining({ statut: 400 }));
  });
});
