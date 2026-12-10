// Salle de téléconsultation (médecin et patient) : vidéo WebRTC, constantes en direct pendant l'appel.
// Côté médecin : notes, brouillon de compte rendu par l'IA locale (à relire), décision et clôture.
import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router';
import { appeler, messageErreur } from '../api/http';
import { useSession } from '../api/session';
import { LIBELLES_DECISION, fDateHeure, fDuree } from '../api/format';
import type { BrouillonCompteRendu, Decision, Teleconsultation } from '../api/types';
import { PanneauConstantes } from '../composants/Constantes';
import { BandeauErreur, Chargement } from '../composants/Etats';
import { PastilleStatut } from '../composants/Pastilles';
import { useChargement } from '../hooks/useChargement';
import { useSalle, type EtatSalle } from '../hooks/useSalle';

function Video({ flux, muet, className, libelle }: { flux: MediaStream | null; muet?: boolean; className?: string; libelle: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => { if (ref.current) ref.current.srcObject = flux; }, [flux]);
  return <video ref={ref} className={className} autoPlay playsInline muted={muet} aria-label={libelle} />;
}

const MESSAGES_ETAT: Record<EtatSalle, string> = {
  media: 'Accès à la caméra et au micro…',
  connexion: 'Connexion à la salle…',
  'attente-pair': 'En attente de votre interlocuteur…',
  negociation: 'Établissement de la connexion vidéo…',
  connecte: '',
  terminee: 'Téléconsultation terminée',
  erreur: 'Accès à la salle impossible',
};

function PanneauMedecin({ tlc, surFin }: { tlc: Teleconsultation; surFin: (t: Teleconsultation) => void }) {
  const [notes, setNotes] = useState('');
  const [decision, setDecision] = useState<Decision | ''>('');
  const [brouillon, setBrouillon] = useState<BrouillonCompteRendu | null>(null);
  const [assisteIa, setAssisteIa] = useState(false);
  const [generation, setGeneration] = useState(false);
  const [envoi, setEnvoi] = useState(false);
  const [confirmer, setConfirmer] = useState(false);
  const [erreur, setErreur] = useState<string | null>(null);

  async function genererBrouillon() {
    setGeneration(true);
    setErreur(null);
    try {
      setBrouillon(await appeler<BrouillonCompteRendu>(`/teleconsultation/api/teleconsultations/${tlc.id}/brouillon-compte-rendu`, { methode: 'POST', corps: { notes } }));
    } catch (e) {
      setErreur(messageErreur(e));
    } finally {
      setGeneration(false);
    }
  }

  function insererBrouillon() {
    if (!brouillon) return;
    setNotes(`Motif : ${brouillon.motif}\n\nConstatations : ${brouillon.constatations}\n\nConduite à tenir : ${brouillon.conduiteATenir}`);
    setAssisteIa(true);                         // traçabilité : notes issues d'un brouillon IA relu
    setBrouillon(null);
  }

  async function terminer() {
    if (!decision) return;
    setEnvoi(true);
    setErreur(null);
    try {
      surFin(await appeler<Teleconsultation>(`/teleconsultation/api/teleconsultations/${tlc.id}/terminer`, {
        methode: 'POST', corps: { decision, notes: notes.trim() || undefined, notesAssisteesIa: assisteIa },
      }));
    } catch (e) {
      setErreur(messageErreur(e));
      setConfirmer(false);
    } finally {
      setEnvoi(false);
    }
  }

  return (
    <section className="carte pile" aria-labelledby="t-cr">
      <h2 id="t-cr">Compte rendu</h2>
      <label className="champ">
        <span>Notes de consultation</span>
        <textarea value={notes} maxLength={5000} onChange={(e) => setNotes(e.target.value)}
                  placeholder="Notes rapides : symptômes, examen, conduite à tenir…" rows={7} />
      </label>
      <div className="ligne">
        <button className="bouton" onClick={genererBrouillon} disabled={generation || notes.trim().length < 3}
                title="Un modèle de langage local structure vos notes et les constantes de l'appel">
          {generation ? 'Rédaction par l\'IA locale…' : 'Brouillon par IA locale'}
        </button>
        {assisteIa && <span className="etiquette">Notes assistées par IA</span>}
      </div>
      {generation && <p className="discret">Le modèle tourne sur la plateforme (aucune donnée ne sort) : 10 à 45 s selon la machine.</p>}
      {brouillon && (
        <div className="brouillon">
          <div className="ligne-entre">
            <strong>Brouillon proposé</strong>
            <span className="discret">{brouillon.source === 'IA_LOCALE' ? `IA locale (${brouillon.modele})` : 'Modèle de texte (IA indisponible)'} · {(brouillon.dureeMs / 1000).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} s</span>
          </div>
          <dl style={{ margin: 0 }}>
            <dt>Motif</dt><dd>{brouillon.motif}</dd>
            <dt>Constatations</dt><dd>{brouillon.constatations}</dd>
            <dt>Conduite à tenir</dt><dd>{brouillon.conduiteATenir}</dd>
          </dl>
          <p className="discret" style={{ marginTop: '0.5rem' }}>{brouillon.avertissement}</p>
          <div className="ligne" style={{ marginTop: '0.5rem' }}>
            <button className="bouton principal petit" onClick={insererBrouillon}>Reprendre dans les notes</button>
            <button className="bouton petit" onClick={() => setBrouillon(null)}>Ignorer</button>
          </div>
        </div>
      )}

      <fieldset className="pile" style={{ border: 0, padding: 0, margin: 0, gap: '0.4rem' }}>
        <legend className="discret" style={{ marginBottom: '0.4rem' }}>Décision (choisie par le médecin, jamais par l'IA)</legend>
        {(['RAS', 'CONSULTATION_PRESENTIELLE', 'AMBULANCE'] as Decision[]).map((d) => (
          <label key={d} className="ligne" style={{ cursor: 'pointer' }}>
            <input type="radio" name="decision" value={d} checked={decision === d} onChange={() => { setDecision(d); setConfirmer(false); }} style={{ width: 'auto', minHeight: 0 }} />
            {LIBELLES_DECISION[d]}
            {d === 'AMBULANCE' && <span className="discret">· déclenche le workflow d'urgence</span>}
          </label>
        ))}
      </fieldset>
      <BandeauErreur message={erreur} />
      {!confirmer ? (
        <button className="bouton principal" disabled={!decision} onClick={() => setConfirmer(true)}>Terminer la téléconsultation</button>
      ) : (
        <div className="bandeau attention pile" style={{ margin: 0 }}>
          <span>Terminer avec la décision « {LIBELLES_DECISION[decision]} » ? L'appel prendra fin pour le patient.</span>
          <div className="ligne">
            <button className={`bouton ${decision === 'AMBULANCE' ? 'danger plein' : 'principal'}`} onClick={terminer} disabled={envoi}>{envoi ? 'Clôture…' : 'Confirmer'}</button>
            <button className="bouton" onClick={() => setConfirmer(false)}>Revenir</button>
          </div>
        </div>
      )}
    </section>
  );
}

export default function SalleTeleconsultation() {
  const { id } = useParams();
  const { utilisateur } = useSession();
  const estMedecin = utilisateur?.role === 'MEDECIN';
  const tlc = useChargement(() => appeler<Teleconsultation>(`/teleconsultation/api/teleconsultations/${id}`), [id]);
  const terminee = tlc.donnees?.statut === 'TERMINEE';
  // On n'entre en salle que si la téléconsultation existe et n'est pas terminée
  const salle = useSalle(tlc.donnees && !terminee ? id : undefined);
  const retour = estMedecin ? '/medecin/teleconsultations' : '/patient';

  if (tlc.enCours && !tlc.donnees) return <Chargement texte="Ouverture de la salle…" />;
  if (!tlc.donnees) return <><BandeauErreur message={tlc.erreur} /><Link to={retour}>← Retour</Link></>;
  const t = tlc.donnees;

  const fin = salle.fin ?? (terminee ? { decision: t.decision ?? '', dureeSecondes: t.dureeSecondes ?? 0 } : null);
  if (fin) {
    return (
      <div className="carte" style={{ maxWidth: 640, margin: '2rem auto' }}>
        <div className="ligne"><h1>Téléconsultation terminée</h1><PastilleStatut statut="TERMINEE" /></div>
        <p className="secondaire" style={{ margin: '0.5rem 0 1rem' }}>{t.id} · {t.motif}</p>
        <dl className="formulaire" style={{ margin: 0 }}>
          <div><dt className="discret">Décision</dt><dd style={{ margin: 0, fontWeight: 600 }}>{LIBELLES_DECISION[fin.decision] ?? fin.decision}</dd></div>
          <div><dt className="discret">Durée</dt><dd style={{ margin: 0, fontWeight: 600 }}>{fDuree(fin.dureeSecondes)}</dd></div>
        </dl>
        {!estMedecin && fin.decision === 'AMBULANCE' && <div className="bandeau erreur" style={{ marginTop: '1rem' }}>Une ambulance a été demandée. Restez joignable.</div>}
        {!estMedecin && fin.decision === 'CONSULTATION_PRESENTIELLE' && <div className="bandeau info" style={{ marginTop: '1rem' }}>Votre médecin souhaite vous voir en consultation : un rendez-vous vous sera proposé.</div>}
        <Link className="bouton principal" style={{ marginTop: '1rem' }} to={retour}>Retour</Link>
      </div>
    );
  }

  const message = salle.etat === 'connecte' && !salle.fluxDistant ? 'Connexion établie, en attente de la vidéo…' : MESSAGES_ETAT[salle.etat];

  return (
    <>
      <div className="titre-page">
        <div>
          <div className="ligne"><h1>Téléconsultation {t.id}</h1><PastilleStatut statut={salle.etat === 'connecte' ? 'EN_COURS' : t.statut} /></div>
          <p>{t.motif} · {estMedecin ? <Link to={`/medecin/patients/${t.patientId}`}>patient {t.patientId}</Link> : `médecin ${t.medecinId}`} · créée le {fDateHeure(t.creeLe)}
            {t.workflowId && <> · <span className="etiquette mono">{t.workflowId}</span></>}</p>
        </div>
        <Link className="bouton" to={retour}>Quitter la salle</Link>
      </div>
      <BandeauErreur message={salle.erreur} />
      {salle.avertissementMedia && <div className="bandeau attention" role="status">{salle.avertissementMedia}</div>}

      <div className="salle">
        <div className="pile">
          <div className="videos">
            <Video flux={salle.fluxDistant} libelle={estMedecin ? 'Vidéo du patient' : 'Vidéo du médecin'} />
            {salle.fluxLocal && salle.aCamera && <Video flux={salle.fluxLocal} muet className="video-locale" libelle="Votre vidéo" />}
            {message && <div className="etat-appel"><span role="status">{message}</span></div>}
          </div>
          <div className="commandes-appel">
            <button className={`bouton ${salle.micro ? '' : 'actif'}`} onClick={salle.basculerMicro} disabled={!salle.aMicro} aria-pressed={!salle.micro}>
              {salle.micro ? 'Couper le micro' : 'Micro coupé'}
            </button>
            <button className={`bouton ${salle.camera ? '' : 'actif'}`} onClick={salle.basculerCamera} disabled={!salle.aCamera} aria-pressed={!salle.camera}>
              {salle.camera ? 'Couper la caméra' : 'Caméra coupée'}
            </button>
            <span className="discret" style={{ alignSelf: 'center' }}>
              {salle.pairPresent ? `${estMedecin ? 'Patient' : 'Médecin'} présent dans la salle` : `${estMedecin ? 'Patient' : 'Médecin'} absent`} · vidéo pair à pair (WebRTC)
            </span>
          </div>
          <section className="carte" aria-labelledby="t-cst-salle">
            <div className="carte-entete">
              <h2 id="t-cst-salle">Constantes pendant l'appel</h2>
              <span className="discret">{salle.mesures.length} mesures reçues</span>
            </div>
            <PanneauConstantes mesures={salle.mesures} fenetreSecondes={120} />
          </section>
        </div>

        {estMedecin ? (
          <PanneauMedecin tlc={t} surFin={(maj) => tlc.definir(() => maj)} />
        ) : (
          <section className="carte pile">
            <h2>Votre consultation</h2>
            <p>Votre médecin voit en direct les mesures de votre capteur pendant l'appel.</p>
            <ul style={{ margin: 0, paddingLeft: '1.1rem' }} className="secondaire">
              <li>Installez-vous au calme, face à la lumière.</li>
              <li>Gardez votre capteur en place.</li>
              <li>Le médecin mettra fin à l'appel et vous indiquera la suite.</li>
            </ul>
          </section>
        )}
      </div>
    </>
  );
}
