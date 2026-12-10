// Abonnement à un flux Server-Sent Events de l'orchestrateur (constantes en direct, workflows).
// EventSource ne permet pas d'en-tête Authorization : le jeton passe en ?token= (jamais journalisé par la Gateway).
import { useEffect, useRef, useState } from 'react';
import { jetonCourant } from '../api/jeton';

export type EtatFlux = 'connexion' | 'ouvert' | 'erreur' | 'inactif';

export function useFluxSse<T>(chemin: string | null, evenement: string, surMessage: (donnee: T) => void): EtatFlux {
  const [etat, setEtat] = useState<EtatFlux>(chemin ? 'connexion' : 'inactif');
  const rappel = useRef(surMessage);
  rappel.current = surMessage;

  useEffect(() => {
    if (!chemin) { setEtat('inactif'); return; }
    const separateur = chemin.includes('?') ? '&' : '?';
    const source = new EventSource(`${chemin}${separateur}token=${encodeURIComponent(jetonCourant() ?? '')}`);
    setEtat('connexion');
    source.onopen = () => setEtat('ouvert');
    // EventSource se reconnecte seul après une coupure : on affiche simplement l'état
    source.onerror = () => setEtat(source.readyState === EventSource.CLOSED ? 'erreur' : 'connexion');
    const ecouteur = (e: MessageEvent) => {
      try { rappel.current(JSON.parse(e.data) as T); } catch { /* message illisible ignoré */ }
    };
    source.addEventListener(evenement, ecouteur);
    return () => { source.removeEventListener(evenement, ecouteur); source.close(); };
  }, [chemin, evenement]);

  return etat;
}
