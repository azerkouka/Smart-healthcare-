// Ordre de gravité des niveaux de risque (ROUGE > ORANGE > VERT > INCONNU).
export const RANG_RISQUE = { INCONNU: 0, VERT: 1, ORANGE: 2, ROUGE: 3 };

export const plusGrave = (a, b) => (RANG_RISQUE[a] ?? 0) > (RANG_RISQUE[b] ?? 0);

/** Tri du tableau de bord : les patients les plus à risque d'abord, puis par nom. */
export const comparerPatients = (p, q) =>
  (RANG_RISQUE[q.niveauRisque] - RANG_RISQUE[p.niveauRisque]) || p.nom.localeCompare(q.nom, 'fr');
