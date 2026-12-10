// Cycle de vie d'une téléconsultation : logique pure, sans base ni réseau (testée unitairement).
//
//   PLANIFIEE ──(2e participant entre dans la salle)──► EN_COURS ──(/terminer)──► TERMINEE
//       └───────────────────────(/terminer, patient jamais venu : durée 0)──────────┘
//
// Toute autre transition est un conflit (409).
import { conflit, requeteInvalide } from '../erreurs.js';

export const STATUTS = Object.freeze({ PLANIFIEE: 'PLANIFIEE', EN_COURS: 'EN_COURS', TERMINEE: 'TERMINEE' });
export const DECISIONS = Object.freeze(['RAS', 'CONSULTATION_PRESENTIELLE', 'AMBULANCE']);
export const NOTES_MAX = 5000;

/** Passage en EN_COURS : sans effet si la téléconsultation est déjà en cours. */
export function demarrer(tlc, maintenant) {
  if (tlc.statut === STATUTS.EN_COURS) return tlc;
  if (tlc.statut !== STATUTS.PLANIFIEE) {
    throw conflit('TELECONSULTATION_TERMINEE', `La téléconsultation ${tlc.id} est terminée`);
  }
  return { ...tlc, statut: STATUTS.EN_COURS, debut: maintenant };
}

/** Fin de l'appel : la durée est calculée depuis le passage en EN_COURS (0 si l'appel n'a jamais eu lieu). */
export function terminer(tlc, { notes, decision, notesAssisteesIa = false }, maintenant) {
  if (tlc.statut === STATUTS.TERMINEE) {
    throw conflit('TELECONSULTATION_TERMINEE', `La téléconsultation ${tlc.id} est déjà terminée`);
  }
  if (!DECISIONS.includes(decision)) {
    throw requeteInvalide(`decision doit valoir ${DECISIONS.join(', ')}`);
  }
  if (notes != null && (typeof notes !== 'string' || notes.length > NOTES_MAX)) {
    throw requeteInvalide(`notes : texte de ${NOTES_MAX} caractères maximum`);
  }
  const dureeSecondes = tlc.debut ? Math.max(0, Math.round((maintenant - tlc.debut) / 1000)) : 0;
  return {
    ...tlc, statut: STATUTS.TERMINEE, fin: maintenant, dureeSecondes, notes: notes ?? null, decision,
    notesAssisteesIa: Boolean(notesAssisteesIa),
  };
}
