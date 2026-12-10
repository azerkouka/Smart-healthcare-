// Contexte de session React : connexion, déconnexion et utilisateur courant.
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { appeler } from './http';
import { definirGestionNonAuthentifie, ecrireSession, lireSession, type Session } from './jeton';
import type { Role, Utilisateur } from './types';

interface ReponseConnexion {
  accessToken: string;
  tokenType: string;
  expireDans: number;        // secondes
  utilisateur: Utilisateur;
}

interface ContexteSession {
  session: Session | null;
  utilisateur: Utilisateur | null;
  connecter: (username: string, password: string) => Promise<Utilisateur>;
  deconnecter: (raison?: string) => void;
  raisonDeconnexion: string | null;
}

const Contexte = createContext<ContexteSession | null>(null);

export function FournisseurSession({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(() => lireSession());
  const [raisonDeconnexion, setRaison] = useState<string | null>(null);

  const deconnecter = useCallback((raison?: string) => {
    ecrireSession(null);
    setSession(null);
    setRaison(raison ?? null);
  }, []);

  // Un 401 renvoyé par la Gateway (jeton expiré) ramène à l'écran de connexion
  useEffect(() => {
    definirGestionNonAuthentifie(() => deconnecter('Votre session a expiré : reconnectez-vous.'));
  }, [deconnecter]);

  // Déconnexion automatique à l'expiration du jeton
  useEffect(() => {
    if (!session) return;
    const delai = session.expireLe - Date.now();
    const minuteur = window.setTimeout(() => deconnecter('Votre session a expiré : reconnectez-vous.'), Math.max(0, delai));
    return () => window.clearTimeout(minuteur);
  }, [session, deconnecter]);

  const connecter = useCallback(async (username: string, password: string) => {
    const r = await appeler<ReponseConnexion>('/auth/login', { methode: 'POST', corps: { username, password } });
    const nouvelle: Session = { jeton: r.accessToken, expireLe: Date.now() + r.expireDans * 1000, utilisateur: r.utilisateur };
    ecrireSession(nouvelle);
    setSession(nouvelle);
    setRaison(null);
    return r.utilisateur;
  }, []);

  const valeur = useMemo(
    () => ({ session, utilisateur: session?.utilisateur ?? null, connecter, deconnecter, raisonDeconnexion }),
    [session, connecter, deconnecter, raisonDeconnexion],
  );
  return <Contexte.Provider value={valeur}>{children}</Contexte.Provider>;
}

export function useSession(): ContexteSession {
  const c = useContext(Contexte);
  if (!c) throw new Error('useSession doit être utilisé dans <FournisseurSession>');
  return c;
}

/** Page d'accueil de chaque rôle. */
export function accueilDuRole(role: Role): string {
  return role === 'PATIENT' ? '/patient' : role === 'MEDECIN' ? '/medecin' : '/admin';
}

export const LIBELLES_ROLES: Record<Role, string> = { PATIENT: 'Patient', MEDECIN: 'Médecin', ADMIN: 'Administrateur' };
