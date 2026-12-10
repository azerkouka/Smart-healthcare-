// Pastilles de statut : une icône de forme distincte + un libellé, la couleur ne porte jamais seule le sens
// (lisible par un daltonien, en impression et en mode contraste forcé).
import type { NiveauRisque } from '../api/types';

type Forme = 'coche' | 'triangle' | 'losange' | 'croix' | 'cercle' | 'roue' | 'retour' | 'tiret' | 'pause' | 'question';

const COULEURS: Record<Forme, string> = {
  coche: 'var(--statut-bon)',
  triangle: 'var(--statut-serieux)',
  losange: 'var(--statut-critique)',
  croix: 'var(--statut-critique)',
  cercle: 'var(--texte-3)',
  roue: 'var(--accent)',
  retour: 'var(--statut-attention)',
  tiret: 'var(--texte-3)',
  pause: 'var(--statut-serieux)',
  question: 'var(--texte-3)',
};

export function Icone({ forme, titre }: { forme: Forme; titre?: string }) {
  const c = COULEURS[forme];
  const blanc = 'var(--surface)';
  return (
    <svg viewBox="0 0 20 20" aria-hidden={titre ? undefined : true} role={titre ? 'img' : undefined} className={forme === 'roue' ? 'tourne' : undefined}>
      {titre && <title>{titre}</title>}
      {forme === 'coche' && (<><circle cx="10" cy="10" r="9" fill={c} /><path d="M5.5 10.3l3 3 6-6.3" stroke={blanc} strokeWidth="2.2" fill="none" strokeLinecap="round" strokeLinejoin="round" /></>)}
      {forme === 'triangle' && (<><path d="M10 1.8l8.6 15.4H1.4z" fill={c} strokeLinejoin="round" /><path d="M10 7.2v4.6" stroke={blanc} strokeWidth="2" strokeLinecap="round" /><circle cx="10" cy="14.4" r="1.15" fill={blanc} /></>)}
      {forme === 'losange' && (<><path d="M10 0.8l9.2 9.2-9.2 9.2L0.8 10z" fill={c} /><path d="M10 5.6v5.2" stroke={blanc} strokeWidth="2" strokeLinecap="round" /><circle cx="10" cy="13.8" r="1.15" fill={blanc} /></>)}
      {forme === 'croix' && (<><circle cx="10" cy="10" r="9" fill={c} /><path d="M6.6 6.6l6.8 6.8M13.4 6.6l-6.8 6.8" stroke={blanc} strokeWidth="2.2" strokeLinecap="round" /></>)}
      {forme === 'cercle' && <circle cx="10" cy="10" r="7.5" fill="none" stroke={c} strokeWidth="2" />}
      {forme === 'roue' && (<><circle cx="10" cy="10" r="7.5" fill="none" stroke="var(--bordure-forte)" strokeWidth="2.4" /><path d="M10 2.5a7.5 7.5 0 0 1 7.5 7.5" fill="none" stroke={c} strokeWidth="2.4" strokeLinecap="round" /></>)}
      {forme === 'retour' && (<><circle cx="10" cy="10" r="9" fill={c} /><path d="M6.5 8.5h5.5a3 3 0 0 1 0 6H9" stroke="#1a1a19" strokeWidth="1.9" fill="none" strokeLinecap="round" /><path d="M8.6 5.8L5.8 8.5l2.8 2.7" stroke="#1a1a19" strokeWidth="1.9" fill="none" strokeLinecap="round" strokeLinejoin="round" /></>)}
      {forme === 'tiret' && (<><circle cx="10" cy="10" r="8" fill="none" stroke={c} strokeWidth="1.8" strokeDasharray="3 2.4" /><path d="M6.5 10h7" stroke={c} strokeWidth="2" strokeLinecap="round" /></>)}
      {forme === 'pause' && (<><circle cx="10" cy="10" r="9" fill={c} /><path d="M7.8 6.5v7M12.2 6.5v7" stroke={blanc} strokeWidth="2.2" strokeLinecap="round" /></>)}
      {forme === 'question' && (<><circle cx="10" cy="10" r="8" fill="none" stroke={c} strokeWidth="1.8" /><path d="M7.8 7.8a2.3 2.3 0 1 1 3 2.2c-.6.3-.8.7-.8 1.3" stroke={c} strokeWidth="1.8" fill="none" strokeLinecap="round" /><circle cx="10" cy="14" r="1" fill={c} /></>)}
    </svg>
  );
}

const RISQUES: Record<NiveauRisque, { forme: Forme; libelle: string }> = {
  VERT: { forme: 'coche', libelle: 'Stable' },
  ORANGE: { forme: 'triangle', libelle: 'Surveillance' },
  ROUGE: { forme: 'losange', libelle: 'Critique' },
  INCONNU: { forme: 'question', libelle: 'Inconnu' },
};

/** Niveau de risque NEWS2 : VERT (0-4), ORANGE (≥ 5), ROUGE (≥ 7). */
export function PastilleRisque({ niveau, score }: { niveau: NiveauRisque | string; score?: number | null }) {
  const r = RISQUES[niveau as NiveauRisque] ?? RISQUES.INCONNU;
  return (
    <span className={`pastille ${niveau}`} title={`Niveau de risque ${niveau}`}>
      <Icone forme={r.forme} />
      {r.libelle}
      {score != null && <span className="secondaire" style={{ fontWeight: 500 }}>· NEWS2 {score}</span>}
    </span>
  );
}

const STATUTS: Record<string, { forme: Forme; libelle: string }> = {
  // Étapes de workflow
  SUCCES: { forme: 'coche', libelle: 'Réussie' },
  EN_COURS: { forme: 'roue', libelle: 'En cours' },
  ECHEC: { forme: 'croix', libelle: 'Échec' },
  IGNOREE: { forme: 'tiret', libelle: 'Ignorée' },
  COMPENSEE: { forme: 'retour', libelle: 'Compensée' },
  // Workflows
  EN_ATTENTE: { forme: 'pause', libelle: 'En attente' },
  TERMINE: { forme: 'coche', libelle: 'Terminé' },
  TERMINE_AVEC_AVERTISSEMENTS: { forme: 'triangle', libelle: 'Terminé avec avertissements' },
  COMPENSE: { forme: 'retour', libelle: 'Compensé' },
  // Santé des services
  UP: { forme: 'coche', libelle: 'Disponible' },
  DEGRADED: { forme: 'triangle', libelle: 'Dégradé' },
  DOWN: { forme: 'croix', libelle: 'Indisponible' },
  // Téléconsultations
  PLANIFIEE: { forme: 'cercle', libelle: 'Planifiée' },
  TERMINEE: { forme: 'coche', libelle: 'Terminée' },
};

export function PastilleStatut({ statut, libelle }: { statut: string; libelle?: string }) {
  const s = STATUTS[statut] ?? { forme: 'question' as Forme, libelle: statut };
  const classe = statut === 'TERMINEE' ? 'TERMINE' : statut === 'PLANIFIEE' ? '' : statut;
  return (
    <span className={`pastille ${classe}`}>
      <Icone forme={s.forme} />
      {libelle ?? s.libelle}
    </span>
  );
}

/** Icône seule (étapes de workflow, sur la ligne de temps), avec titre accessible. */
export function IconeStatut({ statut }: { statut: string }) {
  const s = STATUTS[statut] ?? { forme: 'question' as Forme, libelle: statut };
  return <Icone forme={s.forme} titre={s.libelle} />;
}

const PRIORITES: Record<string, Forme> = { CRITIQUE: 'losange', HAUTE: 'triangle', MOYENNE: 'cercle' };
export function PastillePriorite({ priorite }: { priorite: string }) {
  return (
    <span className={`pastille ${priorite === 'CRITIQUE' ? 'CRITIQUE' : priorite === 'HAUTE' ? 'ORANGE' : ''}`}>
      <Icone forme={PRIORITES[priorite] ?? 'cercle'} />
      {priorite === 'CRITIQUE' ? 'Priorité critique' : priorite === 'HAUTE' ? 'Priorité haute' : 'Priorité moyenne'}
    </span>
  );
}
