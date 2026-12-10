// Chargement asynchrone générique : données, erreur, indicateur et rechargement.
import { useCallback, useEffect, useRef, useState } from 'react';
import { messageErreur } from '../api/http';

export interface Chargement<T> {
  donnees: T | null;
  erreur: string | null;
  enCours: boolean;
  recharger: () => Promise<void>;
  definir: (f: (ancien: T | null) => T | null) => void;
}

export function useChargement<T>(charger: () => Promise<T>, dependances: unknown[] = [], intervalleMs?: number): Chargement<T> {
  const [donnees, setDonnees] = useState<T | null>(null);
  const [erreur, setErreur] = useState<string | null>(null);
  const [enCours, setEnCours] = useState(true);
  const fonction = useRef(charger);
  fonction.current = charger;
  const actif = useRef(true);

  const recharger = useCallback(async () => {
    try {
      const d = await fonction.current();
      if (actif.current) { setDonnees(d); setErreur(null); }
    } catch (e) {
      if (actif.current) setErreur(messageErreur(e));
    } finally {
      if (actif.current) setEnCours(false);
    }
  }, []);

  useEffect(() => {
    actif.current = true;
    setEnCours(true);
    void recharger();
    const minuteur = intervalleMs ? window.setInterval(() => void recharger(), intervalleMs) : undefined;
    return () => { actif.current = false; if (minuteur) window.clearInterval(minuteur); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...dependances, intervalleMs]);

  return { donnees, erreur, enCours, recharger, definir: setDonnees };
}
