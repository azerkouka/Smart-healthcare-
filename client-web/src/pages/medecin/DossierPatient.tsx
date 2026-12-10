// Dossier patient complet : une seule requête GraphQL agrège 4 sources (SQL, gRPC, REST portail,
// REST téléconsultation) ; les courbes continuent en direct par le pont gRPC → SSE de l'orchestrateur.
import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { requeteGraphQL } from '../../api/graphql';
import { appeler, messageErreur } from '../../api/http';
import { useSession } from '../../api/session';
import { LIBELLES_DECISION, LIBELLES_TYPE_RDV, fDate, fDateHeure, fDuree, fHeure } from '../../api/format';
import type { Mesure, NiveauRisque, Teleconsultation } from '../../api/types';
import { PanneauConstantes, ajouterMesure } from '../../composants/Constantes';
import { Avertissements, BandeauErreur, Chargement, IndicateurDirect, Vide } from '../../composants/Etats';
import { PastillePriorite, PastilleRisque, PastilleStatut } from '../../composants/Pastilles';
import { useChargement } from '../../hooks/useChargement';
import { LIBELLES_TYPE } from './AlertesTempsReel';
import { useFluxSse } from '../../hooks/useFluxSse';

interface Dossier {
  id: string; nom: string; prenom: string; dateNaissance: string; age: number; sexe: string; niveauRisque: NiveauRisque;
  pathologies: string[]; medecinReferentId?: string | null; service?: { code: string; nom: string; etage?: number | null } | null;
  constantes: Mesure[];
  alertesRecentes: { id: string; type: string; priorite: string; niveauRisque: string; scoreNews2?: number | null; message: string; horodatage: string; acquittee: boolean; workflowId?: string | null }[];
  traitementEnCours: { id: string; medicament: string; posologie: string; dateDebut: string; dateFin?: string | null }[];
  rendezVous: { id: string; debut: string; type: string; statut: string; motif?: string | null; medecinNom?: string | null; specialite?: string | null }[];
  teleconsultations: { id: string; statut: string; motif: string; medecinId: string; debut?: string | null; dureeSecondes?: number | null; decision?: string | null }[];
  comptesRendus: { id: string; auteurId: string; notes: string; decision?: string | null; date: string; teleconsultationId?: string | null }[];
}

const REQUETE = `query Dossier($id: ID!) {
  patient(id: $id) {
    id nom prenom dateNaissance age sexe niveauRisque pathologies medecinReferentId
    service { code nom etage }
    constantes(limite: 180) { horodatage frequenceCardiaque spo2 frequenceRespiratoire temperature tensionSystolique tensionDiastolique scoreNews2 niveauRisque }
    alertesRecentes(limite: 8) { id type priorite niveauRisque scoreNews2 message horodatage acquittee workflowId }
    traitementEnCours { id medicament posologie dateDebut dateFin }
    rendezVous(aVenir: true) { id debut type statut motif medecinNom specialite }
    teleconsultations { id statut motif medecinId debut dureeSecondes decision }
    comptesRendus { id auteurId notes decision date teleconsultationId }
  }
}`;

function DemarrerTeleconsultation({ patientId }: { patientId: string }) {
  const { utilisateur } = useSession();
  const navigation = useNavigate();
  const [ouvert, setOuvert] = useState(false);
  const [motif, setMotif] = useState('Suivi à distance des constantes');
  const [erreur, setErreur] = useState<string | null>(null);
  const [envoi, setEnvoi] = useState(false);
  if (utilisateur?.role !== 'MEDECIN') return null;

  async function creer(e: FormEvent) {
    e.preventDefault();
    setEnvoi(true);
    try {
      const t = await appeler<Teleconsultation>('/teleconsultation/api/teleconsultations', {
        methode: 'POST', corps: { patientId, medecinId: utilisateur!.medecinId, motif },
      });
      navigation(`/medecin/teleconsultations/${t.id}`);       // le patient est notifié en temps réel
    } catch (e2) {
      setErreur(messageErreur(e2));
      setEnvoi(false);
    }
  }

  if (!ouvert) return <button className="bouton principal" onClick={() => setOuvert(true)}>Démarrer une téléconsultation</button>;
  return (
    <form className="carte ligne" onSubmit={creer} style={{ padding: '0.6rem' }}>
      <input aria-label="Motif" value={motif} minLength={3} maxLength={500} onChange={(e) => setMotif(e.target.value)} style={{ width: 280 }} required />
      <button className="bouton principal" type="submit" disabled={envoi}>{envoi ? 'Création…' : 'Créer et ouvrir la salle'}</button>
      <button className="bouton" type="button" onClick={() => setOuvert(false)}>Annuler</button>
      {erreur && <span className="bandeau erreur" style={{ margin: 0 }}>{erreur}</span>}
    </form>
  );
}

/** Réévaluation du niveau du dossier par le médecin (mutation GraphQL, historisée avec son motif). */
function ReevaluerNiveau({ patientId, niveauActuel, surChangement }: { patientId: string; niveauActuel: NiveauRisque; surChangement: () => void }) {
  const [ouvert, setOuvert] = useState(false);
  const [niveau, setNiveau] = useState<NiveauRisque>('VERT');
  const [motif, setMotif] = useState('');
  const [erreur, setErreur] = useState<string | null>(null);

  async function valider(e: FormEvent) {
    e.preventDefault();
    try {
      await requeteGraphQL(`mutation($p: ID!, $n: NiveauRisque!, $m: String) { mettreAJourNiveauRisque(patientId: $p, niveau: $n, motif: $m) { id niveauRisque } }`,
        { p: patientId, n: niveau, m: motif.trim() || null });
      setOuvert(false);
      setMotif('');
      surChangement();
    } catch (e2) {
      setErreur(messageErreur(e2));
    }
  }

  if (!ouvert) return <button className="bouton petit" onClick={() => { setNiveau(niveauActuel === 'ROUGE' ? 'ORANGE' : 'VERT'); setOuvert(true); }}>Réévaluer le niveau</button>;
  return (
    <form className="carte ligne" onSubmit={valider} style={{ padding: '0.6rem' }} aria-label="Réévaluer le niveau du dossier">
      <select aria-label="Nouveau niveau" value={niveau} onChange={(e) => setNiveau(e.target.value as NiveauRisque)} style={{ width: 'auto' }}>
        <option value="VERT">Stable (VERT)</option>
        <option value="ORANGE">Surveillance (ORANGE)</option>
        <option value="ROUGE">Critique (ROUGE)</option>
      </select>
      <input aria-label="Motif de la réévaluation" placeholder="Motif (ex. constantes normalisées)" value={motif} maxLength={300}
             onChange={(e) => setMotif(e.target.value)} style={{ width: 240 }} required />
      <button className="bouton principal" type="submit">Valider</button>
      <button className="bouton" type="button" onClick={() => setOuvert(false)}>Annuler</button>
      {erreur && <span className="bandeau erreur" style={{ margin: 0 }}>{erreur}</span>}
    </form>
  );
}

export default function DossierPatient() {
  const { id = '' } = useParams();
  const dossier = useChargement(() => requeteGraphQL<{ patient: Dossier | null }>(REQUETE, { id }), [id], 30_000);
  const [mesures, setMesures] = useState<Mesure[]>([]);

  // Série initiale (historique gRPC via GraphQL), puis mesures en direct (SSE)
  useEffect(() => {
    const historique = dossier.donnees?.data.patient?.constantes;
    if (historique) setMesures((serie) => [...historique].reverse().concat(serie).reduce<Mesure[]>((acc, m) => ajouterMesure(acc, m), []));
  }, [dossier.donnees]);
  useEffect(() => setMesures([]), [id]);
  const etatFlux = useFluxSse<Mesure>(`/orchestrator/flux/constantes/${id}`, 'vitals', (m) => setMesures((s) => ajouterMesure(s, m)));

  const p = dossier.donnees?.data.patient;
  if (dossier.enCours && !dossier.donnees) return <Chargement />;
  if (!p) return <><BandeauErreur message={dossier.erreur ?? `Patient ${id} introuvable.`} /><Link to="/medecin">← Tableau de bord</Link></>;
  // Deux informations distinctes : le niveau du DOSSIER (monte avec les alertes, ne redescend que sur
  // décision du médecin) et le niveau de la DERNIÈRE MESURE (NEWS2 instantané du capteur)
  const derniere = mesures[mesures.length - 1];

  return (
    <>
      <p style={{ marginBottom: '0.5rem' }}><Link to="/medecin">← Tableau de bord</Link></p>
      <div className={`carte lisere ${p.niveauRisque}`} style={{ marginBottom: '1rem' }}>
        <div className="ligne-entre">
          <div>
            <div className="ligne">
              <h1>{p.prenom} {p.nom}</h1>
              <span className="discret">Dossier</span><PastilleRisque niveau={p.niveauRisque} />
              {derniere && <><span className="discret">Dernière mesure</span><PastilleRisque niveau={derniere.niveauRisque} score={derniere.scoreNews2} /></>}
            </div>
            <p className="secondaire" style={{ marginTop: '0.25rem' }}>
              {p.id} · {p.age} ans ({fDate(p.dateNaissance)}) · {p.sexe === 'F' ? 'Femme' : 'Homme'} · {p.service ? `${p.service.nom}${p.service.etage != null ? `, étage ${p.service.etage}` : ''}` : 'Suivi à domicile'}
              {p.medecinReferentId && ` · référent ${p.medecinReferentId}`}
            </p>
            <div className="ligne" style={{ marginTop: '0.4rem' }}>{p.pathologies.map((x) => <span className="etiquette" key={x}>{x}</span>)}</div>
          </div>
          <div className="pile" style={{ alignItems: 'flex-end', gap: '0.5rem' }}>
            <DemarrerTeleconsultation patientId={p.id} />
            <ReevaluerNiveau patientId={p.id} niveauActuel={p.niveauRisque} surChangement={() => void dossier.recharger()} />
          </div>
        </div>
      </div>
      <Avertissements liste={dossier.donnees?.avertissements ?? []} />
      <BandeauErreur message={dossier.erreur} />

      <section className="carte" aria-labelledby="t-cst" style={{ marginBottom: '1rem' }}>
        <div className="carte-entete"><h2 id="t-cst">Constantes vitales</h2><IndicateurDirect etat={etatFlux} /></div>
        <PanneauConstantes mesures={mesures} />
      </section>

      <div className="grille-2">
        <section className="carte">
          <h2>Alertes récentes</h2>
          {!p.alertesRecentes.length ? <Vide>Aucune alerte.</Vide> : (
            <div className="pile" style={{ gap: '0.5rem' }}>
              {p.alertesRecentes.map((a) => (
                <div key={a.id} className={`alerte lisere ${a.niveauRisque} ${a.acquittee ? 'acquittee' : ''}`}>
                  <div className="ligne-entre"><strong>{LIBELLES_TYPE[a.type] ?? a.type}</strong><span className="discret mono">{fDateHeure(a.horodatage)}</span></div>
                  <div className="ligne" style={{ margin: '0.25rem 0' }}><PastilleRisque niveau={a.niveauRisque} score={a.scoreNews2} /><PastillePriorite priorite={a.priorite} /></div>
                  <p className="secondaire" style={{ fontSize: '0.8125rem' }}>{a.message}{a.workflowId && ` · ${a.workflowId}`}</p>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="carte">
          <h2>Traitement en cours</h2>
          {!p.traitementEnCours.length ? <Vide>Aucun traitement actif.</Vide> : (
            <div className="defilement"><table>
              <thead><tr><th>Médicament</th><th>Posologie</th><th>Depuis</th></tr></thead>
              <tbody>{p.traitementEnCours.map((t) => <tr key={t.id}><td><strong>{t.medicament}</strong></td><td>{t.posologie}</td><td>{fDate(t.dateDebut)}</td></tr>)}</tbody>
            </table></div>
          )}
          <h2 style={{ margin: '1.25rem 0 0.75rem' }}>Rendez-vous à venir</h2>
          {!p.rendezVous.length ? <Vide>Aucun rendez-vous.</Vide> : (
            <ul style={{ margin: 0, paddingLeft: '1.1rem' }}>
              {p.rendezVous.map((r) => <li key={r.id}>{fDateHeure(r.debut)} · {LIBELLES_TYPE_RDV[r.type] ?? r.type} · {r.medecinNom ?? ''} <span className="discret">{r.motif ?? ''}</span></li>)}
            </ul>
          )}
        </section>

        <section className="carte">
          <h2>Téléconsultations</h2>
          {!p.teleconsultations.length ? <Vide>Aucune téléconsultation.</Vide> : (
            <div className="defilement"><table>
              <thead><tr><th>Date</th><th>Motif</th><th>Statut</th><th>Décision</th><th /></tr></thead>
              <tbody>{p.teleconsultations.map((t) => (
                <tr key={t.id}>
                  <td>{fDateHeure(t.debut)}<div className="discret mono">{t.id}</div></td>
                  <td>{t.motif}</td>
                  <td><PastilleStatut statut={t.statut} /></td>
                  <td>{t.decision ? LIBELLES_DECISION[t.decision] : '—'}{t.dureeSecondes ? <div className="discret">{fDuree(t.dureeSecondes)}</div> : null}</td>
                  <td>{t.statut !== 'TERMINEE' && <Link className="bouton petit" to={`/medecin/teleconsultations/${t.id}`}>Salle</Link>}</td>
                </tr>
              ))}</tbody>
            </table></div>
          )}
        </section>

        <section className="carte">
          <h2>Comptes rendus</h2>
          {!p.comptesRendus.length ? <Vide>Aucun compte rendu.</Vide> : (
            <div className="pile" style={{ gap: '0.6rem' }}>
              {p.comptesRendus.map((c) => (
                <article key={c.id} className="tuile">
                  <div className="ligne-entre"><strong>{fDateHeure(c.date)}</strong><span className="discret">{c.auteurId}{c.decision ? ` · ${LIBELLES_DECISION[c.decision]}` : ''}</span></div>
                  <p style={{ whiteSpace: 'pre-wrap', marginTop: '0.3rem' }}>{c.notes}</p>
                </article>
              ))}
            </div>
          )}
          <p className="discret" style={{ marginTop: '0.75rem' }}>Dernière actualisation du dossier : {fHeure(new Date().toISOString())}</p>
        </section>
      </div>
    </>
  );
}
