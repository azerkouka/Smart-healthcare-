// Téléconsultations attribuées au médecin connecté (le service 5 filtre selon le jeton).
import { useState } from 'react';
import { Link } from 'react-router';
import { appeler } from '../../api/http';
import { LIBELLES_DECISION, fDateHeure, fDuree } from '../../api/format';
import type { StatutTeleconsultation, Teleconsultation } from '../../api/types';
import { BandeauErreur, Chargement, Vide } from '../../composants/Etats';
import { useNotifications } from '../../composants/Notifications';
import { PastilleStatut } from '../../composants/Pastilles';
import { useChargement } from '../../hooks/useChargement';

export default function TeleconsultationsMedecin() {
  const [statut, setStatut] = useState<StatutTeleconsultation | ''>('');
  const { derniereNotification } = useNotifications();
  const liste = useChargement(
    () => appeler<Teleconsultation[]>(`/teleconsultation/api/teleconsultations${statut ? `?statut=${statut}` : ''}`),
    [statut, derniereNotification], 15_000,
  );

  return (
    <>
      <div className="titre-page">
        <div><h1>Mes téléconsultations</h1><p>Créées depuis un dossier patient ou par le workflow B de l'orchestrateur</p></div>
        <div className="segment" role="group" aria-label="Statut">
          {([['', 'Toutes'], ['PLANIFIEE', 'Planifiées'], ['EN_COURS', 'En cours'], ['TERMINEE', 'Terminées']] as const).map(([v, l]) => (
            <button key={v} aria-pressed={statut === v} onClick={() => setStatut(v)}>{l}</button>
          ))}
        </div>
      </div>
      <section className="carte">
        <BandeauErreur message={liste.erreur} />
        {liste.enCours && !liste.donnees ? <Chargement /> : !liste.donnees?.length ? <Vide>Aucune téléconsultation.</Vide> : (
          <div className="defilement">
            <table>
              <thead><tr><th>Téléconsultation</th><th>Patient</th><th>Motif</th><th>Statut</th><th>Décision</th><th>Origine</th><th /></tr></thead>
              <tbody>
                {liste.donnees.map((t) => (
                  <tr key={t.id}>
                    <td><span className="mono">{t.id}</span><div className="discret">{fDateHeure(t.creeLe)}</div></td>
                    <td><Link to={`/medecin/patients/${t.patientId}`}>{t.patientId}</Link></td>
                    <td>{t.motif}</td>
                    <td><PastilleStatut statut={t.statut} /></td>
                    <td>{t.decision ? LIBELLES_DECISION[t.decision] : '—'}{t.dureeSecondes != null && <div className="discret">{fDuree(t.dureeSecondes)}</div>}
                      {t.notesAssisteesIa && <div className="discret">Notes assistées par IA</div>}</td>
                    <td>{t.workflowId ? <span className="etiquette mono">{t.workflowId}</span> : <span className="discret">Manuelle</span>}</td>
                    <td className="nombre">{t.statut !== 'TERMINEE' && <Link className="bouton principal petit" to={`/medecin/teleconsultations/${t.id}`}>Ouvrir la salle</Link>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
