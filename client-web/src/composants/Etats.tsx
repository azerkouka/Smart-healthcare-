// Petits composants d'état : chargement, erreur, liste vide, indicateur « en direct ».
import type { ReactNode } from 'react';
import type { EtatFlux } from '../hooks/useFluxSse';

export function Chargement({ texte = 'Chargement…' }: { texte?: string }) {
  return <p className="vide" role="status">{texte}</p>;
}

export function BandeauErreur({ message, action }: { message: string | null; action?: ReactNode }) {
  if (!message) return null;
  return (
    <div className="bandeau erreur" role="alert">
      <div style={{ flex: 1 }}>{message}</div>
      {action}
    </div>
  );
}

export function Avertissements({ liste }: { liste: string[] }) {
  if (!liste.length) return null;
  return (
    <div className="bandeau attention" role="status">
      <div>
        <strong>Affichage partiel.</strong> Certaines sources sont indisponibles, le reste du dossier est à jour :
        <ul style={{ margin: '0.25rem 0 0', paddingLeft: '1.1rem' }}>{liste.map((a) => <li key={a}>{a}</li>)}</ul>
      </div>
    </div>
  );
}

export function Vide({ children }: { children: ReactNode }) {
  return <p className="vide">{children}</p>;
}

const LIBELLES_FLUX: Record<EtatFlux, string> = {
  ouvert: 'En direct', connexion: 'Connexion…', erreur: 'Flux interrompu', inactif: 'Hors ligne',
};
export function IndicateurDirect({ etat, libelle }: { etat: EtatFlux; libelle?: string }) {
  return (
    <span className="ligne discret" role="status" aria-live="polite">
      <span className={`point-direct ${etat}`} aria-hidden />
      {libelle ?? LIBELLES_FLUX[etat]}
    </span>
  );
}
