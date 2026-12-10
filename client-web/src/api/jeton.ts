// Stockage de la session dans sessionStorage : elle disparaît à la fermeture de l'onglet,
// et deux onglets peuvent être connectés avec deux rôles différents (pratique pour la démonstration).
import type { Utilisateur } from './types';

export interface Session {
  jeton: string;
  expireLe: number;          // horodatage en ms
  utilisateur: Utilisateur;
}

const CLE = 'smart-healthcare.session';
let surNonAuthentifie: () => void = () => {};

export function lireSession(): Session | null {
  try {
    const brut = sessionStorage.getItem(CLE);
    if (!brut) return null;
    const s = JSON.parse(brut) as Session;
    return s.expireLe > Date.now() ? s : null;
  } catch {
    return null;
  }
}

export function ecrireSession(s: Session | null): void {
  try {
    if (s) sessionStorage.setItem(CLE, JSON.stringify(s));
    else sessionStorage.removeItem(CLE);
  } catch {
    /* stockage indisponible (navigation privée stricte) : la session reste en mémoire seulement */
  }
}

export function jetonCourant(): string | null {
  return lireSession()?.jeton ?? null;
}

export function definirGestionNonAuthentifie(f: () => void): void {
  surNonAuthentifie = f;
}

export function signalerNonAuthentifie(): void {
  surNonAuthentifie();
}
