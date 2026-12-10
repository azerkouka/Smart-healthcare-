// Tableau de bord médical (service 3, GraphQL) : effectifs par niveau de risque, liste des patients
// filtrable (risque, service, recherche) et fil d'alertes temps réel.
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { requeteGraphQL } from '../../api/graphql';
import { fHeure } from '../../api/format';
import type { NiveauRisque } from '../../api/types';
import { Avertissements, BandeauErreur, Chargement, Vide } from '../../composants/Etats';
import { Icone, PastilleRisque } from '../../composants/Pastilles';
import { useChargement } from '../../hooks/useChargement';
import { AlertesTempsReel } from './AlertesTempsReel';

interface LignePatient {
  id: string; nom: string; prenom: string; age: number; sexe: string; niveauRisque: NiveauRisque; pathologies: string[];
  service?: { code: string; nom: string } | null;
  dernieresConstantes?: { horodatage: string; frequenceCardiaque: number; spo2: number; frequenceRespiratoire: number; temperature: number; tensionSystolique: number; tensionDiastolique: number; scoreNews2: number } | null;
}

// Une seule requête GraphQL : la liste filtrée, les effectifs (alias « tous ») et les services
const REQUETE = `query Tableau($filtre: FiltrePatients) {
  patients(filtre: $filtre, limite: 200) {
    id nom prenom age sexe niveauRisque pathologies
    service { code nom }
    dernieresConstantes { horodatage frequenceCardiaque spo2 frequenceRespiratoire temperature tensionSystolique tensionDiastolique scoreNews2 }
  }
  tous: patients(limite: 200) { niveauRisque }
  servicesHospitaliers { code nom }
}`;

const ORDRE: Record<string, number> = { ROUGE: 0, ORANGE: 1, VERT: 2, INCONNU: 3 };
const NIVEAUX: { niveau: NiveauRisque; libelle: string; forme: 'losange' | 'triangle' | 'coche' }[] = [
  { niveau: 'ROUGE', libelle: 'Critiques', forme: 'losange' },
  { niveau: 'ORANGE', libelle: 'Sous surveillance', forme: 'triangle' },
  { niveau: 'VERT', libelle: 'Stables', forme: 'coche' },
];

export default function TableauDeBord() {
  const navigation = useNavigate();
  const [risques, setRisques] = useState<NiveauRisque[]>([]);
  const [service, setService] = useState('');
  const [recherche, setRecherche] = useState('');
  const [rechercheAppliquee, setRechercheAppliquee] = useState('');

  const filtre = {
    ...(risques.length ? { niveauRisque: risques } : {}),
    ...(service ? { service } : {}),
    ...(rechercheAppliquee ? { recherche: rechercheAppliquee } : {}),
  };
  const tableau = useChargement(
    () => requeteGraphQL<{ patients: LignePatient[]; tous: { niveauRisque: NiveauRisque }[]; servicesHospitaliers: { code: string; nom: string }[] }>(REQUETE, { filtre }),
    [JSON.stringify(filtre)], 10_000,
  );

  const basculer = (n: NiveauRisque) => setRisques((l) => (l.includes(n) ? l.filter((x) => x !== n) : [...l, n]));
  const patients = [...(tableau.donnees?.data.patients ?? [])].sort(
    (a, b) => ORDRE[a.niveauRisque] - ORDRE[b.niveauRisque] || (b.dernieresConstantes?.scoreNews2 ?? 0) - (a.dernieresConstantes?.scoreNews2 ?? 0),
  );
  const effectifs = (n: NiveauRisque) => tableau.donnees?.data.tous.filter((p) => p.niveauRisque === n).length ?? 0;

  return (
    <>
      <div className="titre-page">
        <div><h1>Tableau de bord médical</h1><p>Patients suivis, triés par gravité · actualisé toutes les 10 s et à chaque alerte</p></div>
      </div>

      {/* Effectifs par niveau : cliquer filtre la liste (plusieurs niveaux possibles) */}
      <div className="grille-3" style={{ marginBottom: '1rem' }} role="group" aria-label="Filtrer par niveau de risque">
        {NIVEAUX.map(({ niveau, libelle, forme }) => (
          <button key={niveau} className={`carte lisere ${niveau}`} aria-pressed={risques.includes(niveau)} onClick={() => basculer(niveau)}
                  style={{ textAlign: 'left', cursor: 'pointer', font: 'inherit', color: 'inherit', outline: risques.includes(niveau) ? '2px solid var(--accent)' : undefined }}>
            <div className="ligne" style={{ gap: '0.4rem' }}>
              <span style={{ width: 18, height: 18, display: 'inline-flex' }}><Icone forme={forme} /></span>
              <span className="secondaire">{libelle}</span>
            </div>
            <div style={{ fontSize: '2rem', fontWeight: 650, lineHeight: 1.15, fontVariantNumeric: 'tabular-nums' }}>{effectifs(niveau)}</div>
            <div className="discret">{risques.includes(niveau) ? 'Filtre actif · cliquer pour retirer' : 'Cliquer pour filtrer'}</div>
          </button>
        ))}
      </div>

      <div className="colonnes-tableau">
        <section className="carte" aria-labelledby="t-patients">
          <div className="carte-entete">
            <h2 id="t-patients">Patients <span className="etiquette">{patients.length}</span></h2>
            <form className="ligne" onSubmit={(e) => { e.preventDefault(); setRechercheAppliquee(recherche.trim()); }}>
              <select aria-label="Service hospitalier" value={service} onChange={(e) => setService(e.target.value)} style={{ width: 'auto' }}>
                <option value="">Tous les services</option>
                {(tableau.donnees?.data.servicesHospitaliers ?? []).map((s) => <option key={s.code} value={s.code}>{s.nom}</option>)}
              </select>
              <input type="search" aria-label="Rechercher un patient" placeholder="Nom, prénom ou identifiant" value={recherche}
                     onChange={(e) => { setRecherche(e.target.value); if (!e.target.value) setRechercheAppliquee(''); }} style={{ width: 220 }} />
              <button className="bouton" type="submit">Rechercher</button>
            </form>
          </div>
          {(risques.length > 0 || service || rechercheAppliquee) && (
            <div className="ligne discret" style={{ marginBottom: '0.5rem' }}>
              Filtres : {[...risques, service, rechercheAppliquee && `« ${rechercheAppliquee} »`].filter(Boolean).join(' · ')}
              <button className="bouton petit" onClick={() => { setRisques([]); setService(''); setRecherche(''); setRechercheAppliquee(''); }}>Effacer</button>
            </div>
          )}
          <BandeauErreur message={tableau.erreur} />
          <Avertissements liste={tableau.donnees?.avertissements ?? []} />
          {tableau.enCours && !tableau.donnees ? <Chargement /> : patients.length === 0 ? <Vide>Aucun patient ne correspond aux filtres.</Vide> : (
            <div className="defilement">
              <table>
                <thead>
                  <tr><th>Patient</th><th>Service</th><th title="Monte automatiquement avec les alertes, redescend sur décision du médecin">Niveau du dossier</th><th className="nombre" title="Score NEWS2 de la dernière mesure">NEWS2</th><th className="nombre">FC</th><th className="nombre">SpO₂</th>
                    <th className="nombre">FR</th><th className="nombre">TA</th><th className="nombre">Temp.</th><th>Mesure</th></tr>
                </thead>
                <tbody>
                  {patients.map((p) => {
                    const c = p.dernieresConstantes;
                    return (
                      <tr key={p.id} className={`cliquable lisere ${p.niveauRisque}`} tabIndex={0}
                          onClick={() => navigation(`/medecin/patients/${p.id}`)}
                          onKeyDown={(e) => { if (e.key === 'Enter') navigation(`/medecin/patients/${p.id}`); }}>
                        <td>
                          <strong>{p.prenom} {p.nom}</strong>
                          <div className="discret">{p.id} · {p.age} ans · {p.pathologies.slice(0, 2).join(', ') || '—'}</div>
                        </td>
                        <td>{p.service?.code ?? '—'}</td>
                        <td><PastilleRisque niveau={p.niveauRisque} /></td>
                        <td className="nombre"><strong>{c?.scoreNews2 ?? "—"}</strong></td>
                        <td className="nombre">{c?.frequenceCardiaque ?? '—'}</td>
                        <td className="nombre">{c ? `${c.spo2} %` : '—'}</td>
                        <td className="nombre">{c?.frequenceRespiratoire ?? '—'}</td>
                        <td className="nombre">{c ? `${c.tensionSystolique}/${c.tensionDiastolique}` : '—'}</td>
                        <td className="nombre">{c ? c.temperature.toLocaleString('fr-FR', { minimumFractionDigits: 1 }) : '—'}</td>
                        <td className="discret mono">{c ? fHeure(c.horodatage) : '—'}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <AlertesTempsReel surNouvelleAlerte={() => void tableau.recharger()} />
      </div>
    </>
  );
}
