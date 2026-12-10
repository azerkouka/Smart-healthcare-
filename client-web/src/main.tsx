// Point d'entrée du client web : routage par rôle.
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router';
import { FournisseurSession, accueilDuRole, useSession } from './api/session';
import { Disposition, Garde } from './composants/Disposition';
import Connexion from './pages/Connexion';
import AccueilPatient from './pages/patient/AccueilPatient';
import ProfilPatient from './pages/patient/ProfilPatient';
import RendezVousPatient from './pages/patient/RendezVousPatient';
import OrdonnancesPatient from './pages/patient/OrdonnancesPatient';
import TableauDeBord from './pages/medecin/TableauDeBord';
import DossierPatient from './pages/medecin/DossierPatient';
import TeleconsultationsMedecin from './pages/medecin/TeleconsultationsMedecin';
import SalleTeleconsultation from './pages/SalleTeleconsultation';
import Workflows from './pages/admin/Workflows';
import SantePlateforme from './pages/admin/SantePlateforme';
import './styles.css';

function Accueil() {
  const { utilisateur } = useSession();
  return <Navigate to={utilisateur ? accueilDuRole(utilisateur.role) : '/connexion'} replace />;
}

function Introuvable() {
  return (
    <div className="carte" style={{ maxWidth: 520, margin: '3rem auto', textAlign: 'center' }}>
      <h1>Page introuvable</h1>
      <p className="secondaire" style={{ margin: '0.5rem 0 1rem' }}>L'adresse demandée n'existe pas.</p>
      <a className="bouton principal" href="/">Retour à l'accueil</a>
    </div>
  );
}

createRoot(document.getElementById('racine')!).render(
  <StrictMode>
    <BrowserRouter>
      <FournisseurSession>
        <Routes>
          <Route path="/" element={<Accueil />} />
          <Route path="/connexion" element={<Connexion />} />
          <Route element={<Disposition />}>
            <Route element={<Garde roles={['PATIENT']} />}>
              <Route path="/patient" element={<AccueilPatient />} />
              <Route path="/patient/profil" element={<ProfilPatient />} />
              <Route path="/patient/rendez-vous" element={<RendezVousPatient />} />
              <Route path="/patient/ordonnances" element={<OrdonnancesPatient />} />
              <Route path="/patient/teleconsultations/:id" element={<SalleTeleconsultation />} />
            </Route>
            <Route element={<Garde roles={['MEDECIN', 'ADMIN']} />}>
              <Route path="/medecin" element={<TableauDeBord />} />
              <Route path="/medecin/patients/:id" element={<DossierPatient />} />
            </Route>
            <Route element={<Garde roles={['MEDECIN']} />}>
              <Route path="/medecin/teleconsultations" element={<TeleconsultationsMedecin />} />
              <Route path="/medecin/teleconsultations/:id" element={<SalleTeleconsultation />} />
            </Route>
            <Route element={<Garde roles={['ADMIN']} />}>
              <Route path="/admin" element={<Workflows />} />
              <Route path="/admin/sante" element={<SantePlateforme />} />
            </Route>
            <Route path="*" element={<Introuvable />} />
          </Route>
        </Routes>
      </FournisseurSession>
    </BrowserRouter>
  </StrictMode>,
);
