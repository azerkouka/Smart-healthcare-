// Journalisation JSON (une ligne par événement), avec le correlationId quand il est connu.
const NIVEAUX = { debug: 10, info: 20, warn: 30, error: 40 };
let seuil = NIVEAUX.info;

export function configurerJournal(niveau = 'info') {
  seuil = NIVEAUX[niveau.toLowerCase()] ?? NIVEAUX.info;
}

function ecrire(niveau, message, champs = {}) {
  if (NIVEAUX[niveau] < seuil) return;
  const ligne = { horodatage: new Date().toISOString(), niveau: niveau.toUpperCase(), service: 'dashboard-graphql', message, ...champs };
  (niveau === 'error' ? process.stderr : process.stdout).write(JSON.stringify(ligne) + '\n');
}

export const journal = {
  debug: (m, c) => ecrire('debug', m, c),
  info: (m, c) => ecrire('info', m, c),
  warn: (m, c) => ecrire('warn', m, c),
  error: (m, c) => ecrire('error', m, c),
};
