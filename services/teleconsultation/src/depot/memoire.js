// Dépôt en mémoire (tests, lancement isolé) : même interface que le dépôt PostgreSQL.
import { teleconsultationsDemo } from './donnees-demo.js';

const copie = (x) => (x ? structuredClone(x) : x);

export function creerDepotMemoire() {
  const lignes = new Map();
  let compteur = 0;

  const depot = {
    nom: 'memoire',
    async initialiser({ donneesDemo, maintenant }) {
      if (!donneesDemo || lignes.size) return false;
      for (const t of teleconsultationsDemo(maintenant)) await depot.creer(t);
      return true;
    },
    async disponible() { return true; },
    async fermer() {},

    async creer(tlc) {
      compteur += 1;
      const id = `TLC-${String(compteur).padStart(6, '0')}`;
      lignes.set(id, { ...copie(tlc), id });
      return copie(lignes.get(id));
    },
    async parId(id) { return copie(lignes.get(id)) ?? null; },
    async parCleIdempotence(cle) { return copie([...lignes.values()].find((t) => t.idempotencyKey === cle)) ?? null; },
    async lister({ patientIds, medecinId, statut } = {}) {
      return [...lignes.values()]
        .filter((t) => (!patientIds?.length || patientIds.includes(t.patientId))
          && (!medecinId || t.medecinId === medecinId) && (!statut || t.statut === statut))
        .sort((a, b) => b.creeLe - a.creeLe || b.id.localeCompare(a.id))
        .map(copie);
    },
    async enregistrer(tlc) {
      lignes.set(tlc.id, copie(tlc));
      return copie(tlc);
    },
  };
  return depot;
}
