// Connexion : choix du rôle, puis d'un compte de démonstration (ou saisie libre).
import { useEffect, useState, type FormEvent } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router';
import { appeler, messageErreur } from '../api/http';
import { LIBELLES_ROLES, accueilDuRole, useSession } from '../api/session';
import type { Role } from '../api/types';
import { Logo } from '../composants/Disposition';

interface CompteDemo { username: string; role: Role; nom: string }

const DESCRIPTIONS: Record<Role, string> = {
  PATIENT: 'Rendez-vous, ordonnances, profil et téléconsultations',
  MEDECIN: 'Tableau de bord temps réel, dossiers et téléconsultations',
  ADMIN: 'Workflows d\'orchestration et santé de la plateforme',
};

export default function Connexion() {
  const { utilisateur, connecter, raisonDeconnexion } = useSession();
  const navigation = useNavigate();
  const emplacement = useLocation();
  const retour = (emplacement.state as { retour?: string } | null)?.retour;

  const [role, setRole] = useState<Role>('MEDECIN');
  const [comptes, setComptes] = useState<CompteDemo[]>([]);
  const [motDePasseDemo, setMotDePasseDemo] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [erreur, setErreur] = useState<string | null>(null);
  const [envoi, setEnvoi] = useState(false);

  useEffect(() => {
    appeler<{ motDePasse: string; comptes: CompteDemo[] }>('/auth/comptes-demo')
      .then((r) => { setComptes(r.comptes); setMotDePasseDemo(r.motDePasse); })
      .catch((e) => setErreur(`Comptes de démonstration indisponibles : ${messageErreur(e)}`));
  }, []);

  if (utilisateur) return <Navigate to={retour ?? accueilDuRole(utilisateur.role)} replace />;

  function choisir(c: CompteDemo) {
    setUsername(c.username);
    setPassword(motDePasseDemo);
  }

  async function soumettre(e: FormEvent) {
    e.preventDefault();
    setEnvoi(true);
    setErreur(null);
    try {
      const u = await connecter(username.trim(), password);
      // Un lien de téléconsultation reçu avant connexion est conservé, s'il correspond au rôle
      const cible = retour && retour.startsWith(accueilDuRole(u.role)) ? retour : accueilDuRole(u.role);
      navigation(cible, { replace: true });
    } catch (e2) {
      setErreur(messageErreur(e2));
    } finally {
      setEnvoi(false);
    }
  }

  const comptesDuRole = comptes.filter((c) => c.role === role);

  return (
    <div className="page-connexion">
      <div className="boite-connexion">
        <div className="ligne" style={{ justifyContent: 'center', marginBottom: '1.25rem', gap: '0.6rem' }}>
          <span style={{ width: 36, height: 36, display: 'inline-block' }}><Logo /></span>
          <div>
            <h1 style={{ fontSize: '1.35rem' }}>Smart Healthcare</h1>
            <p className="discret">Hôpital connecté et suivi de santé à domicile</p>
          </div>
        </div>
        <form className="carte pile" onSubmit={soumettre} aria-label="Connexion">
          <h2>Connexion</h2>
          {raisonDeconnexion && <div className="bandeau info" style={{ margin: 0 }}>{raisonDeconnexion}</div>}

          <div className="pile" style={{ gap: '0.4rem' }}>
            <span className="discret" id="libelle-role">Je suis…</span>
            <div className="segment" role="group" aria-labelledby="libelle-role" style={{ alignSelf: 'flex-start' }}>
              {(['PATIENT', 'MEDECIN', 'ADMIN'] as Role[]).map((r) => (
                <button type="button" key={r} aria-pressed={role === r}
                        onClick={() => { setRole(r); setUsername(''); setPassword(''); }}>
                  {LIBELLES_ROLES[r]}
                </button>
              ))}
            </div>
            <span className="discret">{DESCRIPTIONS[role]}</span>
          </div>

          {comptesDuRole.length > 0 && (
            <div className="pile" style={{ gap: '0.4rem' }}>
              <span className="discret">Comptes de démonstration (mot de passe : <code>{motDePasseDemo}</code>)</span>
              <div className="comptes">
                {comptesDuRole.map((c) => (
                  <button type="button" className="compte" key={c.username} aria-pressed={username === c.username} onClick={() => choisir(c)}>
                    {c.nom}<small>{c.username}</small>
                  </button>
                ))}
              </div>
            </div>
          )}

          <label className="champ">
            <span>Identifiant</span>
            <input name="username" autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} required />
          </label>
          <label className="champ">
            <span>Mot de passe</span>
            <input name="password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
          </label>
          {erreur && <div className="bandeau erreur" role="alert" style={{ margin: 0 }}>{erreur}</div>}
          <button className="bouton principal" type="submit" disabled={envoi || !username || !password}>
            {envoi ? 'Connexion…' : 'Se connecter'}
          </button>
        </form>
        <p className="discret" style={{ textAlign: 'center', marginTop: '1rem' }}>
          Jeton JWT de 8 h, vérifié par la Gateway puis par chaque service.
        </p>
      </div>
    </div>
  );
}
