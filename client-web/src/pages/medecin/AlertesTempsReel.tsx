// Fil d'alertes en temps réel : liste initiale (query) puis poussée par la subscription GraphQL
// `nouvelleAlerte` (WebSocket graphql-ws, via la Gateway). Acquittement par mutation.
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { creerClientAbonnements, requeteGraphQL } from '../../api/graphql';
import { messageErreur } from '../../api/http';
import { fHeure } from '../../api/format';
import { BandeauErreur, IndicateurDirect } from '../../composants/Etats';
import { PastillePriorite, PastilleRisque } from '../../composants/Pastilles';

export interface Alerte {
  id: string; type: string; priorite: string; niveauRisque: string; scoreNews2?: number | null; message: string;
  source: string; horodatage: string; acquittee: boolean; workflowId?: string | null;
  patient: { id: string; nom: string; prenom: string };
  ficheIntervention?: { ambulanceId?: string | null; statutAmbulance?: string | null; delaiEstimeMinutes?: number | null; droitsCNAMOuverts?: boolean | null; tauxRemboursement?: number | null } | null;
}

const CHAMPS_ALERTE = `id type priorite niveauRisque scoreNews2 message source horodatage acquittee workflowId
  patient { id nom prenom }
  ficheIntervention { ambulanceId statutAmbulance delaiEstimeMinutes droitsCNAMOuverts tauxRemboursement }`;

export const LIBELLES_TYPE: Record<string, string> = {
  CRISE_CARDIAQUE: 'Crise cardiaque', DETRESSE_RESPIRATOIRE: 'Détresse respiratoire', CHUTE: 'Chute',
  SCORE_NEWS2_ELEVE: 'Score NEWS2 élevé', MANUELLE: 'Alerte manuelle',
};

export function AlertesTempsReel({ surNouvelleAlerte }: { surNouvelleAlerte?: (a: Alerte) => void }) {
  const [alertes, setAlertes] = useState<Alerte[]>([]);
  const [nouvelles, setNouvelles] = useState<Set<string>>(new Set());
  const [etat, setEtat] = useState<'connexion' | 'ouvert' | 'erreur'>('connexion');
  const [erreur, setErreur] = useState<string | null>(null);
  const [masquerAcquittees, setMasquer] = useState(false);

  useEffect(() => {
    let actif = true;
    requeteGraphQL<{ alertes: Alerte[] }>(`query { alertes(limite: 30) { ${CHAMPS_ALERTE} } }`)
      .then((r) => actif && setAlertes(r.data.alertes))
      .catch((e) => actif && setErreur(messageErreur(e)));

    const client = creerClientAbonnements((e) => actif && setEtat(e === 'connecte' ? 'ouvert' : 'connexion'));
    const desabonner = client.subscribe<{ nouvelleAlerte: Alerte }>(
      { query: `subscription { nouvelleAlerte(niveauMinimum: ORANGE) { ${CHAMPS_ALERTE} } }` },
      {
        next: (r) => {
          const a = r.data?.nouvelleAlerte;
          if (!a || !actif) return;
          setAlertes((l) => [a, ...l.filter((x) => x.id !== a.id)].slice(0, 100));
          setNouvelles((s) => new Set(s).add(a.id));
          surNouvelleAlerte?.(a);
        },
        error: (e) => { if (actif) { setEtat('erreur'); setErreur(`Abonnement interrompu : ${messageErreur(e)}`); } },
        complete: () => {},
      },
    );
    return () => { actif = false; desabonner(); void client.dispose(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function acquitter(id: string) {
    try {
      await requeteGraphQL(`mutation($id: ID!) { acquitterAlerte(id: $id) { id acquittee } }`, { id });
      setAlertes((l) => l.map((a) => (a.id === id ? { ...a, acquittee: true } : a)));
    } catch (e) {
      setErreur(messageErreur(e));
    }
  }

  const visibles = masquerAcquittees ? alertes.filter((a) => !a.acquittee) : alertes;
  const nonAcquittees = alertes.filter((a) => !a.acquittee).length;

  return (
    <section className="carte" aria-labelledby="t-alertes">
      <div className="carte-entete">
        <h2 id="t-alertes">Alertes <span className="etiquette">{nonAcquittees} à traiter</span></h2>
        <IndicateurDirect etat={etat} libelle={etat === 'ouvert' ? 'Temps réel' : undefined} />
      </div>
      <label className="ligne discret" style={{ marginBottom: '0.6rem' }}>
        <input type="checkbox" style={{ width: 'auto', minHeight: 0 }} checked={masquerAcquittees} onChange={(e) => setMasquer(e.target.checked)} />
        Masquer les alertes acquittées
      </label>
      <BandeauErreur message={erreur} />
      <div className="flux-alertes" aria-live="polite">
        {visibles.length === 0 && <p className="vide">Aucune alerte.</p>}
        {visibles.map((a) => (
          <article key={a.id} className={`alerte lisere ${a.niveauRisque} ${nouvelles.has(a.id) ? 'nouvelle' : ''} ${a.acquittee ? 'acquittee' : ''}`}>
            <div className="ligne-entre">
              <strong>{LIBELLES_TYPE[a.type] ?? a.type}</strong>
              <span className="discret mono">{fHeure(a.horodatage)}</span>
            </div>
            <div className="ligne" style={{ margin: '0.3rem 0' }}>
              <PastilleRisque niveau={a.niveauRisque} score={a.scoreNews2} />
              <PastillePriorite priorite={a.priorite} />
            </div>
            <Link to={`/medecin/patients/${a.patient.id}`}>{a.patient.prenom} {a.patient.nom} ({a.patient.id})</Link>
            <p className="secondaire" style={{ fontSize: '0.8125rem' }}>{a.message}</p>
            {a.ficheIntervention?.ambulanceId && (
              <p className="discret">
                Ambulance {a.ficheIntervention.ambulanceId} · {a.ficheIntervention.statutAmbulance}
                {a.ficheIntervention.delaiEstimeMinutes != null && ` · ${a.ficheIntervention.delaiEstimeMinutes} min`}
                {a.ficheIntervention.droitsCNAMOuverts != null && ` · CNAM ${a.ficheIntervention.droitsCNAMOuverts ? 'ouverte' : 'fermée'}`}
              </p>
            )}
            <div className="ligne-entre" style={{ marginTop: '0.35rem' }}>
              <span className="discret">{a.source}{a.workflowId ? ` · ${a.workflowId}` : ''}</span>
              {!a.acquittee
                ? <button className="bouton petit" onClick={() => void acquitter(a.id)}>Acquitter</button>
                : <span className="discret">Acquittée</span>}
            </div>
          </article>
        ))}
      </div>
    </section>
  );
}
