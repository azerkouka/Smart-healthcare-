// Notifications temps réel du service 5 (namespace Socket.IO /notifications) : un patient ou un médecin
// est prévenu dès qu'une téléconsultation le concernant est planifiée (par exemple par le workflow B).
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router';
import { io } from 'socket.io-client';
import { jetonCourant } from '../api/jeton';
import { useSession } from '../api/session';
import { LIBELLES_DECISION } from '../api/format';

interface Toast { id: number; titre: string; texte: string; lien?: string }
interface Contexte { notifier: (t: Omit<Toast, 'id'>) => void; derniereNotification: number }

const ContexteNotif = createContext<Contexte>({ notifier: () => {}, derniereNotification: 0 });
export const useNotifications = () => useContext(ContexteNotif);

/** Le lien reçu est absolu (URL_PUBLIQUE) : on garde le chemin pour rester sur l'origine courante. */
function cheminLocal(lien: string): string {
  try { return new URL(lien, window.location.origin).pathname; } catch { return lien; }
}

export function FournisseurNotifications({ children }: { children: ReactNode }) {
  const { utilisateur } = useSession();
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [derniereNotification, setDerniere] = useState(0);
  // Inutile d'inviter à rejoindre la salle où l'on se trouve déjà (le médecin qui vient de la créer)
  const emplacement = useLocation();

  const notifier = useCallback((t: Omit<Toast, 'id'>) => {
    const id = Date.now() + Math.random();
    setToasts((l) => [...l.slice(-3), { ...t, id }]);
    setDerniere(Date.now());
    window.setTimeout(() => setToasts((l) => l.filter((x) => x.id !== id)), 15_000);
  }, []);

  useEffect(() => {
    if (!utilisateur || utilisateur.role === 'ADMIN') return;
    const jeton = jetonCourant() ?? '';
    const socket = io('/notifications', {
      path: '/teleconsultation/socket.io', transports: ['websocket'], auth: { token: jeton }, query: { token: jeton },
    });
    socket.on('teleconsultation-planifiee', (n: { teleconsultationId: string; motif: string; lien: string }) => {
      notifier({ titre: 'Téléconsultation planifiée', texte: `${n.teleconsultationId} : ${n.motif}`, lien: cheminLocal(n.lien) });
    });
    socket.on('teleconsultation-terminee', (n: { teleconsultationId: string; decision: string }) => {
      notifier({ titre: 'Téléconsultation terminée', texte: `${n.teleconsultationId} : ${LIBELLES_DECISION[n.decision] ?? n.decision}` });
    });
    return () => { socket.close(); };
  }, [utilisateur, notifier]);

  const valeur = useMemo(() => ({ notifier, derniereNotification }), [notifier, derniereNotification]);
  return (
    <ContexteNotif.Provider value={valeur}>
      {children}
      <div className="notifications" aria-live="polite">
        {toasts.filter((t) => t.lien !== emplacement.pathname).map((t) => (
          <div className="toast" key={t.id} role="status">
            <div className="ligne-entre">
              <strong>{t.titre}</strong>
              <button className="bouton petit" onClick={() => setToasts((l) => l.filter((x) => x.id !== t.id))} aria-label="Fermer">×</button>
            </div>
            <p className="secondaire" style={{ marginTop: '0.25rem' }}>{t.texte}</p>
            {t.lien && (
              <Link className="bouton principal petit" style={{ marginTop: '0.5rem' }} to={t.lien}
                    onClick={() => setToasts((l) => l.filter((x) => x.id !== t.id))}>
                Rejoindre la salle
              </Link>
            )}
          </div>
        ))}
      </div>
    </ContexteNotif.Provider>
  );
}
