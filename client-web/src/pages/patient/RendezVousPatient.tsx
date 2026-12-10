// Rendez-vous du patient : réservation d'un créneau libre (réservation atomique côté serveur),
// liste et annulation (le créneau est libéré).
import { useState } from 'react';
import { appeler, messageErreur, nouvelIdCorrelation } from '../../api/http';
import { useSession } from '../../api/session';
import { LIBELLES_TYPE_RDV, aujourdhui, fDateHeure, fHeureCourte, fJour } from '../../api/format';
import type { Creneau, Medecin, Page, RendezVous, TypeRendezVous } from '../../api/types';
import { BandeauErreur, Chargement, Vide } from '../../composants/Etats';
import { PastilleStatut } from '../../composants/Pastilles';
import { useChargement } from '../../hooks/useChargement';

function Reservation({ surReservation }: { surReservation: (r: RendezVous) => void }) {
  const { utilisateur } = useSession();
  const [type, setType] = useState<TypeRendezVous>('PRESENTIEL');
  const [medecinId, setMedecinId] = useState('');
  const [date, setDate] = useState(aujourdhui(1));
  const [creneau, setCreneau] = useState<Creneau | null>(null);
  const [motif, setMotif] = useState('');
  const [message, setMessage] = useState<{ type: 'succes' | 'erreur'; texte: string } | null>(null);
  const [envoi, setEnvoi] = useState(false);

  const medecins = useChargement(
    () => appeler<Medecin[]>(`/api/medecins${type === 'TELECONSULTATION' ? '?teleconsultation=true' : ''}`), [type],
  );
  const parametres = new URLSearchParams({ date, taille: '50', ...(medecinId ? { medecinId } : {}), ...(type === 'TELECONSULTATION' ? { type } : {}) });
  const creneaux = useChargement(() => appeler<Page<Creneau>>(`/api/creneaux?${parametres}`), [parametres.toString()]);

  async function reserver() {
    if (!creneau || !utilisateur?.patientId) return;
    setEnvoi(true);
    setMessage(null);
    try {
      const r = await appeler<RendezVous>('/api/rendez-vous', {
        methode: 'POST',
        entetes: { 'Idempotency-Key': nouvelIdCorrelation() },           // un double clic ne crée pas deux rendez-vous
        corps: { patientId: utilisateur.patientId, creneauId: creneau.id, type, ...(motif.trim() ? { motif: motif.trim() } : {}) },
      });
      setMessage({ type: 'succes', texte: `Rendez-vous ${r.id} confirmé le ${fDateHeure(r.debut)} avec ${r.medecinNom ?? r.medecinId}.` });
      setCreneau(null);
      setMotif('');
      surReservation(r);
      void creneaux.recharger();
    } catch (e) {
      setMessage({ type: 'erreur', texte: messageErreur(e) });
      void creneaux.recharger();                                          // le créneau a pu être pris entre-temps
    } finally {
      setEnvoi(false);
    }
  }

  return (
    <section className="carte" aria-labelledby="t-resa">
      <h2 id="t-resa">Prendre rendez-vous</h2>
      <div className="formulaire">
        <div className="champ">
          <span>Type de consultation</span>
          <div className="segment" role="group" aria-label="Type de consultation">
            {(['PRESENTIEL', 'TELECONSULTATION'] as TypeRendezVous[]).map((t) => (
              <button type="button" key={t} aria-pressed={type === t} onClick={() => { setType(t); setMedecinId(''); setCreneau(null); }}>{LIBELLES_TYPE_RDV[t]}</button>
            ))}
          </div>
        </div>
        <label className="champ">
          <span>Médecin</span>
          <select value={medecinId} onChange={(e) => { setMedecinId(e.target.value); setCreneau(null); }}>
            <option value="">Tous les médecins</option>
            {(medecins.donnees ?? []).map((m) => <option key={m.id} value={m.id}>Dr {m.prenom} {m.nom} ({m.specialite.toLowerCase()})</option>)}
          </select>
        </label>
        <label className="champ">
          <span>Jour</span>
          <input type="date" value={date} min={aujourdhui()} onChange={(e) => { setDate(e.target.value); setCreneau(null); }} />
        </label>
      </div>

      <h3 style={{ margin: '1rem 0 0.5rem' }}>Créneaux libres du {fJour(`${date}T12:00:00`)}</h3>
      <BandeauErreur message={creneaux.erreur} />
      {creneaux.enCours && !creneaux.donnees ? <Chargement /> : !creneaux.donnees?.elements.length ? (
        <Vide>Aucun créneau libre ce jour-là. Essayez un autre jour ou un autre médecin.</Vide>
      ) : (
        <div className="ligne" role="listbox" aria-label="Créneaux libres">
          {creneaux.donnees.elements.map((c) => (
            <button key={c.id} type="button" role="option" aria-selected={creneau?.id === c.id}
                    className={`bouton petit ${creneau?.id === c.id ? 'actif' : ''}`} onClick={() => setCreneau(c)}
                    title={`${c.medecinNom ?? c.medecinId} · ${c.specialite ?? ''}`}>
              {fHeureCourte(c.debut)} · {c.medecinNom ?? c.medecinId}
            </button>
          ))}
        </div>
      )}

      {creneau && (
        <div className="tuile pile" style={{ marginTop: '1rem', gap: '0.6rem' }}>
          <div><strong>{fDateHeure(creneau.debut)}</strong> · {creneau.medecinNom ?? creneau.medecinId} · {creneau.specialite}</div>
          <label className="champ">
            <span>Motif (facultatif)</span>
            <input value={motif} maxLength={500} onChange={(e) => setMotif(e.target.value)} placeholder="Ex. contrôle tensionnel" />
          </label>
          <div><button className="bouton principal" onClick={reserver} disabled={envoi}>{envoi ? 'Réservation…' : 'Confirmer le rendez-vous'}</button></div>
        </div>
      )}
      {message && <div className={`bandeau ${message.type}`} role="status" style={{ margin: '1rem 0 0' }}>{message.texte}</div>}
    </section>
  );
}

export default function RendezVousPatient() {
  const [aVenir, setAVenir] = useState(true);
  const [aConfirmer, setAConfirmer] = useState<string | null>(null);
  const [erreurAction, setErreurAction] = useState<string | null>(null);
  const liste = useChargement(() => appeler<Page<RendezVous>>(`/api/rendez-vous?taille=50${aVenir ? '&aVenir=true' : ''}`), [aVenir]);

  async function annuler(id: string) {
    setErreurAction(null);
    try {
      await appeler<void>(`/api/rendez-vous/${id}`, { methode: 'DELETE' });
      setAConfirmer(null);
      await liste.recharger();
    } catch (e) {
      setErreurAction(messageErreur(e));
    }
  }

  return (
    <>
      <div className="titre-page"><div><h1>Mes rendez-vous</h1><p>Réservez, consultez ou annulez vos consultations</p></div></div>
      <div className="pile">
        <Reservation surReservation={() => void liste.recharger()} />
        <section className="carte" aria-labelledby="t-liste">
          <div className="carte-entete">
            <h2 id="t-liste">Mes rendez-vous</h2>
            <div className="segment" role="group" aria-label="Période">
              <button aria-pressed={aVenir} onClick={() => setAVenir(true)}>À venir</button>
              <button aria-pressed={!aVenir} onClick={() => setAVenir(false)}>Tous</button>
            </div>
          </div>
          <BandeauErreur message={liste.erreur ?? erreurAction} />
          {liste.enCours && !liste.donnees ? <Chargement /> : !liste.donnees?.elements.length ? <Vide>Aucun rendez-vous.</Vide> : (
            <div className="defilement">
              <table>
                <thead><tr><th>Date</th><th>Médecin</th><th>Type</th><th>Motif</th><th>Statut</th><th /></tr></thead>
                <tbody>
                  {liste.donnees.elements.map((r) => {
                    const annulable = r.statut === 'CONFIRME' && new Date(r.debut) > new Date();
                    return (
                      <tr key={r.id}>
                        <td><strong>{fDateHeure(r.debut)}</strong><div className="discret mono">{r.id}</div></td>
                        <td>{r.medecinNom ?? r.medecinId}<div className="discret">{r.specialite}</div></td>
                        <td><span className="etiquette">{LIBELLES_TYPE_RDV[r.type]}</span></td>
                        <td>{r.motif ?? '—'}</td>
                        <td>{r.statut === 'CONFIRME' ? <PastilleStatut statut="SUCCES" libelle="Confirmé" /> : r.statut === 'ANNULE' ? <PastilleStatut statut="IGNOREE" libelle="Annulé" /> : <PastilleStatut statut="TERMINE" libelle="Honoré" />}</td>
                        <td className="nombre">
                          {annulable && (aConfirmer === r.id ? (
                            <span className="ligne" style={{ justifyContent: 'flex-end' }}>
                              <button className="bouton petit danger plein" onClick={() => void annuler(r.id)}>Confirmer l'annulation</button>
                              <button className="bouton petit" onClick={() => setAConfirmer(null)}>Garder</button>
                            </span>
                          ) : <button className="bouton petit danger" onClick={() => setAConfirmer(r.id)}>Annuler</button>)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </>
  );
}
