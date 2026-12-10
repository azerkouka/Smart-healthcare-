// Accueil patient : téléconsultations à rejoindre, prochains rendez-vous, constantes du capteur à domicile.
import { useState } from 'react';
import { Link } from 'react-router';
import { appeler } from '../../api/http';
import { useSession } from '../../api/session';
import { LIBELLES_DECISION, LIBELLES_TYPE_RDV, fDateHeure, fDuree } from '../../api/format';
import type { Mesure, Page, RendezVous, Teleconsultation } from '../../api/types';
import { PanneauConstantes, ajouterMesure } from '../../composants/Constantes';
import { BandeauErreur, Chargement, IndicateurDirect, Vide } from '../../composants/Etats';
import { useNotifications } from '../../composants/Notifications';
import { PastilleStatut } from '../../composants/Pastilles';
import { useChargement } from '../../hooks/useChargement';
import { useFluxSse } from '../../hooks/useFluxSse';

export default function AccueilPatient() {
  const { utilisateur } = useSession();
  const patientId = utilisateur?.patientId ?? '';
  const { derniereNotification } = useNotifications();

  // Rechargées à chaque notification (une téléconsultation planifiée par le workflow B apparaît aussitôt)
  const tlc = useChargement(() => appeler<Teleconsultation[]>('/teleconsultation/api/teleconsultations'), [derniereNotification], 30_000);
  const rdv = useChargement(
    () => appeler<Page<RendezVous>>(`/api/rendez-vous?aVenir=true&statut=CONFIRME&taille=5`), [derniereNotification],
  );

  const [mesures, setMesures] = useState<Mesure[]>([]);
  const etatFlux = useFluxSse<Mesure>(patientId ? `/orchestrator/flux/constantes/${patientId}` : null, 'vitals',
    (m) => setMesures((s) => ajouterMesure(s, m)));

  const actives = (tlc.donnees ?? []).filter((t) => t.statut !== 'TERMINEE');
  const passees = (tlc.donnees ?? []).filter((t) => t.statut === 'TERMINEE').slice(0, 5);

  return (
    <>
      <div className="titre-page">
        <div>
          <h1>Bonjour {utilisateur?.nom}</h1>
          <p>Dossier {patientId} · suivi à domicile</p>
        </div>
        <Link className="bouton principal" to="/patient/rendez-vous">Prendre rendez-vous</Link>
      </div>

      <div className="grille-2">
        <section className="carte" aria-labelledby="t-tlc">
          <div className="carte-entete"><h2 id="t-tlc">Mes téléconsultations</h2></div>
          <BandeauErreur message={tlc.erreur} />
          {tlc.enCours && !tlc.donnees ? <Chargement /> : actives.length === 0 ? (
            <Vide>Aucune téléconsultation prévue. Votre médecin vous enverra une invitation si nécessaire.</Vide>
          ) : (
            <div className="pile" style={{ gap: '0.6rem' }}>
              {actives.map((t) => (
                <div key={t.id} className="tuile ligne-entre">
                  <div>
                    <div className="ligne"><strong>{t.motif}</strong><PastilleStatut statut={t.statut} /></div>
                    <div className="discret">{t.id} · médecin {t.medecinId} · créée le {fDateHeure(t.creeLe)}</div>
                  </div>
                  <Link className="bouton principal" to={`/patient/teleconsultations/${t.id}`}>Rejoindre</Link>
                </div>
              ))}
            </div>
          )}
          {passees.length > 0 && (
            <>
              <h3 style={{ margin: '1rem 0 0.5rem' }}>Historique</h3>
              <ul className="pile" style={{ gap: '0.3rem', margin: 0, paddingLeft: '1.1rem' }}>
                {passees.map((t) => (
                  <li key={t.id}>
                    {fDateHeure(t.debut ?? t.creeLe)} : {t.motif} · <span className="secondaire">{LIBELLES_DECISION[t.decision ?? ''] ?? '—'} · {fDuree(t.dureeSecondes)}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>

        <section className="carte" aria-labelledby="t-rdv">
          <div className="carte-entete">
            <h2 id="t-rdv">Prochains rendez-vous</h2>
            <Link to="/patient/rendez-vous">Tout voir</Link>
          </div>
          <BandeauErreur message={rdv.erreur} />
          {rdv.enCours && !rdv.donnees ? <Chargement /> : !rdv.donnees?.elements.length ? <Vide>Aucun rendez-vous à venir.</Vide> : (
            <div className="pile" style={{ gap: '0.5rem' }}>
              {rdv.donnees.elements.map((r) => (
                <div key={r.id} className="tuile">
                  <div className="ligne-entre">
                    <strong>{fDateHeure(r.debut)}</strong>
                    <span className="etiquette">{LIBELLES_TYPE_RDV[r.type]}</span>
                  </div>
                  <div className="secondaire">{r.medecinNom ?? r.medecinId} · {r.specialite}</div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      <section className="carte" style={{ marginTop: '1rem' }} aria-labelledby="t-cst">
        <div className="carte-entete">
          <h2 id="t-cst">Mes constantes (capteur à domicile)</h2>
          <IndicateurDirect etat={etatFlux} />
        </div>
        <PanneauConstantes mesures={mesures} compact />
      </section>
    </>
  );
}
