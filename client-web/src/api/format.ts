// Formatage français des dates, heures et durées (fuseau du navigateur).

const dateHeure = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'medium', timeStyle: 'short' });
const dateSeule = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'long' });
const heure = new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const jourCourt = new Intl.DateTimeFormat('fr-FR', { weekday: 'short', day: 'numeric', month: 'short' });
const heureCourte = new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit' });

const sur = (f: Intl.DateTimeFormat) => (v?: string | null) => (v ? f.format(new Date(v)) : '—');
export const fDateHeure = sur(dateHeure);
export const fDate = sur(dateSeule);
export const fHeure = sur(heure);
export const fJour = sur(jourCourt);
export const fHeureCourte = sur(heureCourte);

export function fDuree(secondes?: number | null): string {
  if (secondes == null) return '—';
  const m = Math.floor(secondes / 60);
  const s = Math.round(secondes % 60);
  return m ? `${m} min ${String(s).padStart(2, '0')} s` : `${s} s`;
}

/** Durée écoulée entre deux instants, en texte court (ex. « 1,2 s »). */
export function fEcart(debut?: string | null, fin?: string | null): string {
  if (!debut) return '—';
  const ms = (fin ? new Date(fin).getTime() : Date.now()) - new Date(debut).getTime();
  if (ms < 1000) return `${ms} ms`;
  if (ms < 60_000) return `${(ms / 1000).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} s`;
  return fDuree(ms / 1000);
}

/** Date du jour au format AAAA-MM-JJ, dans le fuseau local. */
export function aujourdhui(decalageJours = 0): string {
  const d = new Date();
  d.setDate(d.getDate() + decalageJours);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export const LIBELLES_DECISION: Record<string, string> = {
  RAS: 'Rien à signaler',
  CONSULTATION_PRESENTIELLE: 'Consultation en présentiel',
  AMBULANCE: 'Ambulance',
};

export const LIBELLES_TYPE_RDV: Record<string, string> = {
  PRESENTIEL: 'Présentiel',
  TELECONSULTATION: 'Téléconsultation',
  URGENCE: 'Urgence',
};
