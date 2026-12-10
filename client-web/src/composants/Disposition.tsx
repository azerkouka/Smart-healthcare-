// Disposition commune : en-tête, navigation selon le rôle, garde d'accès.
import { NavLink, Navigate, Outlet, useLocation } from 'react-router';
import { LIBELLES_ROLES, accueilDuRole, useSession } from '../api/session';
import type { Role } from '../api/types';
import { FournisseurNotifications } from './Notifications';

const MENUS: Record<Role, { vers: string; libelle: string; fin?: boolean }[]> = {
  PATIENT: [
    { vers: '/patient', libelle: 'Accueil', fin: true },
    { vers: '/patient/rendez-vous', libelle: 'Rendez-vous' },
    { vers: '/patient/ordonnances', libelle: 'Ordonnances' },
    { vers: '/patient/profil', libelle: 'Mon profil' },
  ],
  MEDECIN: [
    { vers: '/medecin', libelle: 'Tableau de bord', fin: true },
    { vers: '/medecin/teleconsultations', libelle: 'Téléconsultations' },
  ],
  ADMIN: [
    { vers: '/admin', libelle: 'Workflows', fin: true },
    { vers: '/admin/sante', libelle: 'Santé des services' },
    { vers: '/medecin', libelle: 'Tableau de bord', fin: true },
  ],
};

export function Logo() {
  return (
    <svg viewBox="0 0 32 32" aria-hidden>
      <rect width="32" height="32" rx="7" fill="#1c5cab" />
      <path d="M13 7h6v6h6v6h-6v6h-6v-6H7v-6h6z" fill="#fff" />
    </svg>
  );
}

/** Protège un groupe de routes : connexion obligatoire et rôle autorisé. */
export function Garde({ roles }: { roles: Role[] }) {
  const { utilisateur } = useSession();
  const emplacement = useLocation();
  if (!utilisateur) return <Navigate to="/connexion" replace state={{ retour: emplacement.pathname }} />;
  if (!roles.includes(utilisateur.role)) return <Navigate to={accueilDuRole(utilisateur.role)} replace />;
  return <Outlet />;
}

export function Disposition() {
  const { utilisateur, deconnecter } = useSession();
  const emplacement = useLocation();
  // Un lien de téléconsultation ouvert sans session : on y revient après la connexion
  if (!utilisateur) return <Navigate to="/connexion" replace state={{ retour: emplacement.pathname }} />;
  return (
    <FournisseurNotifications>
      <header className="entete">
        <NavLink to={accueilDuRole(utilisateur.role)} className="marque"><Logo /> Smart Healthcare</NavLink>
        <nav className="navigation" aria-label="Navigation principale">
          {MENUS[utilisateur.role].map((m) => (
            <NavLink key={m.vers + m.libelle} to={m.vers} end={m.fin}>{m.libelle}</NavLink>
          ))}
        </nav>
        <div className="utilisateur">
          <span className="nom-role"><strong>{utilisateur.nom}</strong> · {LIBELLES_ROLES[utilisateur.role]}</span>
          <button className="bouton petit" onClick={() => deconnecter()}>Déconnexion</button>
        </div>
      </header>
      <main className="contenu">
        <Outlet />
      </main>
    </FournisseurNotifications>
  );
}
