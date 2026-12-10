// Workflows de l'orchestrateur en temps réel (SSE) : état de chaque étape (réussie, en cours, échec,
// ignorée, compensée), protocole utilisé, tentatives, durée et erreurs. Déclenchement manuel pour la démonstration.
import { useMemo, useState, type FormEvent } from 'react';
import { appeler, messageErreur } from '../../api/http';
import { fDateHeure, fEcart, fHeure } from '../../api/format';
import type { Workflow } from '../../api/types';
import { BandeauErreur, Chargement, IndicateurDirect, Vide } from '../../composants/Etats';
import { IconeStatut, PastilleStatut } from '../../composants/Pastilles';
import { useChargement } from '../../hooks/useChargement';
import { useFluxSse } from '../../hooks/useFluxSse';

type Filtre = 'actifs' | 'termines' | 'tous';
const ACTIFS = ['EN_COURS', 'EN_ATTENTE'];
const PATIENTS = ['P001', 'P002', 'P003', 'P004', 'P005', 'P006', 'P007'];

function CarteWorkflow({ wf, nouveau }: { wf: Workflow; nouveau: boolean }) {
  const reussies = wf.etapes.filter((e) => e.statut === 'SUCCES').length;
  const declencheur = wf.declencheur as { typeAlerte?: string; type?: string; message?: string; niveauRisque?: string } | null;
  // Un workflow actif ou arrivé pendant la session est déplié ; les autres sont résumés en une ligne d'icônes
  const actif = ACTIFS.includes(wf.statut);
  const [deplie, setDeplie] = useState<boolean | null>(null);
  const ouvert = deplie ?? (actif || nouveau);
  return (
    <article className={`carte workflow ${nouveau ? 'nouveau' : ''}`} aria-label={`Workflow ${wf.id}`}>
      <div className="ligne-entre">
        <div className="ligne">
          <strong className="mono">{wf.id}</strong>
          <span className="etiquette">{wf.type === 'A' ? 'A · urgence' : 'B · pré-alerte'}</span>
          <PastilleStatut statut={wf.statut} />
        </div>
        <span className="discret">{fDateHeure(wf.debut)} · durée {fEcart(wf.debut, wf.fin)}</span>
      </div>
      <p className="secondaire" style={{ marginTop: '0.3rem' }}>
        Patient <strong>{wf.patientId}</strong>
        {declencheur?.typeAlerte && <> · {declencheur.typeAlerte}</>}
        {declencheur?.message && <> · {declencheur.message}</>}
        {wf.parentId && <> · sous-workflow de <span className="mono">{wf.parentId}</span></>}
        {' · '}{reussies}/{wf.etapes.length} étapes réussies
      </p>
      <div className="ligne-entre" style={{ marginTop: '0.4rem' }}>
        <ol className="ligne" aria-label="Résumé des étapes" style={{ listStyle: 'none', margin: 0, padding: 0, gap: '0.2rem' }}>
          {wf.etapes.map((e) => (
            <li key={e.id} title={`${e.ordre}. ${e.libelle} (${e.protocole})`} style={{ width: 18, height: 18, display: 'inline-flex' }}>
              <IconeStatut statut={e.statut} />
            </li>
          ))}
        </ol>
        <button className="bouton petit" aria-expanded={ouvert} onClick={() => setDeplie(!ouvert)}>
          {ouvert ? 'Replier' : 'Détail des étapes'}
        </button>
      </div>
      <ol className="etapes" hidden={!ouvert}>
        {wf.etapes.map((e) => (
          <li key={e.id} className="etape">
            <span className="icone-etape"><IconeStatut statut={e.statut} /></span>
            <div style={{ minWidth: 0 }}>
              <div className="ligne" style={{ gap: '0.4rem' }}>
                <span style={{ fontWeight: 500 }}>{e.ordre}. {e.libelle}</span>
                <span className="etiquette">{e.protocole}</span>
                {e.tentatives > 1 && <span className="etiquette">{e.tentatives} tentatives</span>}
              </div>
              {e.erreur && <div className="erreur-etape">{e.erreur}</div>}
              {(e.requete != null || e.reponse != null) && (
                <details>
                  <summary className="discret" style={{ cursor: 'pointer' }}>Échanges</summary>
                  <pre className="mono defilement" style={{ fontSize: '0.75rem', margin: '0.3rem 0', background: 'var(--surface-2)', padding: '0.5rem', borderRadius: 6 }}>
                    {JSON.stringify({ requete: e.requete, reponse: e.reponse }, null, 2)}
                  </pre>
                </details>
              )}
            </div>
            <span className="discret" style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
              <PastilleStatut statut={e.statut} />
              <div>{e.statut === 'EN_COURS' ? `depuis ${fHeure(e.debut)}` : fEcart(e.debut, e.fin)}</div>
            </span>
          </li>
        ))}
      </ol>
    </article>
  );
}

function Declenchement({ surDeclenchement }: { surDeclenchement: () => void }) {
  const [type, setType] = useState<'A' | 'B'>('A');
  const [patientId, setPatientId] = useState('P007');
  const [typeAlerte, setTypeAlerte] = useState('CHUTE');
  const [message, setMessage] = useState<{ type: 'succes' | 'erreur'; texte: string } | null>(null);

  async function declencher(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    try {
      const r = await appeler<{ workflowId: string; action: string }>('/orchestrator/workflows', {
        methode: 'POST', corps: { type, patientId, ...(type === 'A' ? { typeAlerte, message: 'Déclenchement manuel (console d\'administration)' } : {}) },
      });
      setMessage({ type: 'succes', texte: `Workflow ${r.workflowId} : ${r.action}` });
      surDeclenchement();
    } catch (e2) {
      setMessage({ type: 'erreur', texte: messageErreur(e2) });
    }
  }

  return (
    <form className="carte" onSubmit={declencher} aria-labelledby="t-decl">
      <h2 id="t-decl">Déclencher un workflow</h2>
      <p className="discret" style={{ marginBottom: '0.75rem' }}>
        En fonctionnement normal, ce sont les alertes du capteur qui déclenchent les workflows. Ce formulaire simule une alerte.
      </p>
      <div className="formulaire">
        <label className="champ"><span>Type</span>
          <select aria-label="Type de workflow" value={type} onChange={(e) => setType(e.target.value as 'A' | 'B')}>
            <option value="A">A : urgence (alerte ROUGE)</option>
            <option value="B">B : pré-alerte (ORANGE)</option>
          </select>
        </label>
        <label className="champ"><span>Patient</span>
          <select aria-label="Patient concerné" value={patientId} onChange={(e) => setPatientId(e.target.value)}>{PATIENTS.map((p) => <option key={p}>{p}</option>)}</select>
        </label>
        {type === 'A' && (
          <label className="champ"><span>Alerte</span>
            <select aria-label="Type d'alerte" value={typeAlerte} onChange={(e) => setTypeAlerte(e.target.value)}>
              <option value="CRISE_CARDIAQUE">Crise cardiaque</option>
              <option value="DETRESSE_RESPIRATOIRE">Détresse respiratoire</option>
              <option value="CHUTE">Chute</option>
              <option value="SCORE_NEWS2_ELEVE">Score NEWS2 élevé</option>
            </select>
          </label>
        )}
      </div>
      <button className="bouton principal" type="submit" style={{ marginTop: '0.75rem' }}>Déclencher</button>
      {message && <div className={`bandeau ${message.type}`} role="status" style={{ margin: '0.75rem 0 0' }}>{message.texte}</div>}
    </form>
  );
}

export default function Workflows() {
  const [filtre, setFiltre] = useState<Filtre>('tous');
  const [recents, setRecents] = useState<Set<string>>(new Set());
  const liste = useChargement(() => appeler<Workflow[]>('/orchestrator/workflows?limite=100'), []);

  // Chaque mise à jour (nouvelle étape, changement de statut) arrive en direct
  const etat = useFluxSse<Workflow>('/orchestrator/workflows/flux', 'workflow', (wf) => {
    liste.definir((l) => {
      const autres = (l ?? []).filter((w) => w.id !== wf.id);
      const existe = (l ?? []).some((w) => w.id === wf.id);
      if (!existe) setRecents((s) => new Set(s).add(wf.id));
      return [wf, ...autres].sort((a, b) => b.debut.localeCompare(a.debut));
    });
  });

  const workflows = useMemo(() => (liste.donnees ?? []).filter((w) =>
    filtre === 'tous' || (filtre === 'actifs' ? ACTIFS.includes(w.statut) : !ACTIFS.includes(w.statut))), [liste.donnees, filtre]);
  const compte = (statuts: string[]) => (liste.donnees ?? []).filter((w) => statuts.includes(w.statut)).length;

  return (
    <>
      <div className="titre-page">
        <div><h1>Workflows d'orchestration</h1><p>Mode codé : chaque étape est enregistrée avant son exécution</p></div>
        <IndicateurDirect etat={etat} />
      </div>
      <div className="grille-3" style={{ marginBottom: '1rem' }}>
        {[
          ['En cours ou en attente', compte(ACTIFS), 'EN_COURS'],
          ['Terminés', compte(['TERMINE', 'TERMINE_AVEC_AVERTISSEMENTS']), 'TERMINE'],
          ['Échoués ou compensés', compte(['ECHEC', 'COMPENSE']), 'ECHEC'],
        ].map(([libelle, n, statut]) => (
          <div className="carte" key={String(libelle)}>
            <div className="ligne"><IconeStatutPetite statut={String(statut)} /><span className="secondaire">{libelle}</span></div>
            <div style={{ fontSize: '2rem', fontWeight: 650, fontVariantNumeric: 'tabular-nums' }}>{n}</div>
          </div>
        ))}
      </div>
      <div className="colonnes-tableau">
        <div className="pile">
          <div className="ligne-entre">
            <div className="segment" role="group" aria-label="Filtre">
              {([['tous', 'Tous'], ['actifs', 'En cours'], ['termines', 'Finis']] as [Filtre, string][]).map(([v, l]) => (
                <button key={v} aria-pressed={filtre === v} onClick={() => setFiltre(v)}>{l}</button>
              ))}
            </div>
            <button className="bouton petit" onClick={() => void liste.recharger()}>Actualiser</button>
          </div>
          <BandeauErreur message={liste.erreur} />
          {liste.enCours && !liste.donnees ? <Chargement /> : workflows.length === 0 ? <Vide>Aucun workflow.</Vide>
            : workflows.map((wf) => <CarteWorkflow key={wf.id} wf={wf} nouveau={recents.has(wf.id)} />)}
        </div>
        <div className="pile">
          <Declenchement surDeclenchement={() => {}} />
          <section className="carte">
            <h2>Légende des étapes</h2>
            <ul className="pile" style={{ listStyle: 'none', padding: 0, margin: 0, gap: '0.4rem' }}>
              {['SUCCES', 'EN_COURS', 'ECHEC', 'IGNOREE', 'COMPENSEE'].map((s) => <li key={s}><PastilleStatut statut={s} /></li>)}
            </ul>
          </section>
        </div>
      </div>
    </>
  );
}

function IconeStatutPetite({ statut }: { statut: string }) {
  return <span style={{ width: 18, height: 18, display: 'inline-flex' }}><IconeStatut statut={statut} /></span>;
}
