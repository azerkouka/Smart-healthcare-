// Constantes vitales en direct : tuiles de valeurs, courbes en petits multiples (une par constante,
// car leurs échelles diffèrent : jamais de double axe), infobulle au survol et vue tableau.
// SVG écrit à la main : ligne de 2 px, grille fine et discrète, zone normale NEWS2 en fond neutre.
import { useMemo, useRef, useState, type PointerEvent } from 'react';
import { fHeure } from '../api/format';
import type { Mesure } from '../api/types';
import { PastilleRisque } from './Pastilles';

type Cle = 'frequenceCardiaque' | 'spo2' | 'frequenceRespiratoire' | 'temperature' | 'tensionSystolique' | 'tensionDiastolique';

interface Serie { cle: Cle; nom: string; couleur: string }
interface Definition {
  id: string;
  titre: string;
  unite: string;
  domaine: [number, number];             // échelle minimale (s'élargit si une valeur sort)
  normale?: [number, number];            // zone où le score NEWS2 de la constante vaut 0
  series: Serie[];
  decimales?: number;
}

const DEFINITIONS: Definition[] = [
  { id: 'fc', titre: 'Fréquence cardiaque', unite: 'bpm', domaine: [40, 160], normale: [51, 90],
    series: [{ cle: 'frequenceCardiaque', nom: 'FC', couleur: 'var(--serie-1)' }] },
  { id: 'spo2', titre: 'Saturation en oxygène', unite: '%', domaine: [84, 100], normale: [96, 100],
    series: [{ cle: 'spo2', nom: 'SpO₂', couleur: 'var(--serie-1)' }] },
  { id: 'fr', titre: 'Fréquence respiratoire', unite: '/min', domaine: [6, 32], normale: [12, 20],
    series: [{ cle: 'frequenceRespiratoire', nom: 'FR', couleur: 'var(--serie-1)' }] },
  { id: 'temp', titre: 'Température', unite: '°C', domaine: [35, 40], normale: [36.1, 38], decimales: 1,
    series: [{ cle: 'temperature', nom: 'Temp.', couleur: 'var(--serie-1)' }] },
  { id: 'ta', titre: 'Tension artérielle', unite: 'mmHg', domaine: [40, 180],
    series: [
      { cle: 'tensionSystolique', nom: 'Systolique', couleur: 'var(--serie-1)' },
      { cle: 'tensionDiastolique', nom: 'Diastolique', couleur: 'var(--serie-2)' },
    ] },
];

// Géométrie du graphique (unités du viewBox, mises à l'échelle par le navigateur)
const L = 320, H = 132;
const M = { haut: 10, droite: 46, bas: 20, gauche: 34 };
const LARGEUR = L - M.gauche - M.droite, HAUTEUR = H - M.haut - M.bas;
const ECART_MAX_MS = 15_000;            // au-delà, la ligne est interrompue (capteur muet)

/** Graduations « rondes » (pas de 1, 2 ou 5 × 10^n) couvrant le domaine. */
function graduations(min: number, max: number, nombre = 3): number[] {
  const brut = (max - min) / nombre;
  const puissance = 10 ** Math.floor(Math.log10(brut));
  const pas = [1, 2, 5, 10].map((m) => m * puissance).find((p) => p >= brut) ?? brut;
  const debut = Math.ceil(min / pas) * pas;
  const t: number[] = [];
  for (let v = debut; v <= max + 1e-9; v += pas) t.push(Number(v.toFixed(6)));
  return t;
}

function formater(v: number, decimales = 0): string {
  return v.toLocaleString('fr-FR', { minimumFractionDigits: decimales, maximumFractionDigits: decimales });
}

interface PropsCourbe { definition: Definition; mesures: Mesure[]; fenetreMs: number }

function MiniCourbe({ definition: d, mesures, fenetreMs }: PropsCourbe) {
  const [survol, setSurvol] = useState<number | null>(null);
  const conteneur = useRef<HTMLDivElement>(null);
  const svg = useRef<SVGSVGElement>(null);

  const g = useMemo(() => {
    const points = mesures.map((m) => ({ t: new Date(m.horodatage).getTime(), m }));
    const tFin = points.length ? points[points.length - 1].t : Date.now();
    const tDebut = tFin - fenetreMs;
    const visibles = points.filter((p) => p.t >= tDebut);
    const valeurs = visibles.flatMap((p) => d.series.map((s) => p.m[s.cle] as number));
    const yMin = Math.min(d.domaine[0], ...valeurs);
    const yMax = Math.max(d.domaine[1], ...valeurs);
    const ticks = graduations(yMin, yMax);
    const y0 = Math.min(yMin, ticks[0]), y1 = Math.max(yMax, ticks[ticks.length - 1]);
    const x = (t: number) => M.gauche + ((t - tDebut) / fenetreMs) * LARGEUR;
    const y = (v: number) => M.haut + (1 - (v - y0) / (y1 - y0)) * HAUTEUR;
    const chemins = d.series.map((s) => {
      let chemin = '';
      visibles.forEach((p, i) => {
        const coupe = i === 0 || p.t - visibles[i - 1].t > ECART_MAX_MS;
        chemin += `${coupe ? 'M' : 'L'}${x(p.t).toFixed(1)},${y(p.m[s.cle] as number).toFixed(1)}`;
      });
      return chemin;
    });
    return { visibles, tDebut, tFin, ticks, x, y, chemins };
  }, [mesures, fenetreMs, d]);

  const dernier = g.visibles[g.visibles.length - 1];

  // Survol : le point le plus proche horizontalement (zone de détection = tout le graphique)
  function surMouvement(e: PointerEvent<SVGSVGElement>) {
    if (!svg.current || !g.visibles.length) return;
    const r = svg.current.getBoundingClientRect();
    const xVue = ((e.clientX - r.left) / r.width) * L;
    let meilleur = 0, distance = Infinity;
    g.visibles.forEach((p, i) => {
      const dx = Math.abs(g.x(p.t) - xVue);
      if (dx < distance) { distance = dx; meilleur = i; }
    });
    setSurvol(meilleur);
  }

  const pointSurvole = survol != null ? g.visibles[survol] : null;
  const gaucheInfobulle = pointSurvole ? (g.x(pointSurvole.t) / L) * 100 : 0;

  return (
    <figure className="mini-graphique" ref={conteneur} style={{ margin: 0 }}>
      <div className="ligne-entre">
        <h3>{d.titre} <small>({d.unite})</small></h3>
        {d.series.length > 1 && (
          <div className="legende" aria-label="Légende">
            {d.series.map((s) => <span key={s.cle}><i style={{ background: s.couleur }} />{s.nom}</span>)}
          </div>
        )}
      </div>
      <svg ref={svg} viewBox={`0 0 ${L} ${H}`} role="img"
           aria-label={`${d.titre} : ${dernier ? d.series.map((s) => `${s.nom} ${formater(dernier.m[s.cle] as number, d.decimales)} ${d.unite}`).join(', ') : 'aucune mesure'}`}
           onPointerMove={surMouvement} onPointerLeave={() => setSurvol(null)}>
        {/* Zone normale (score NEWS2 = 0) : fond neutre, sans couleur de statut */}
        {d.normale && (
          <rect x={M.gauche} width={LARGEUR}
                y={g.y(Math.min(d.normale[1], g.ticks[g.ticks.length - 1]))}
                height={Math.max(0, g.y(d.normale[0]) - g.y(Math.min(d.normale[1], g.ticks[g.ticks.length - 1])))}
                fill="var(--zone-normale)" />
        )}
        {/* Grille horizontale fine + graduations */}
        {g.ticks.map((t) => (
          <g key={t}>
            <line x1={M.gauche} x2={M.gauche + LARGEUR} y1={g.y(t)} y2={g.y(t)} stroke="var(--grille)" strokeWidth={1} />
            <text x={M.gauche - 6} y={g.y(t)} dy="0.32em" textAnchor="end" fontSize={10} fill="var(--texte-3)">{formater(t, d.decimales && t % 1 ? 1 : 0)}</text>
          </g>
        ))}
        {/* Axe du temps : début et fin de la fenêtre */}
        <text x={M.gauche} y={H - 4} fontSize={10} fill="var(--texte-3)">{g.visibles.length ? fHeure(new Date(g.tDebut).toISOString()) : ''}</text>
        <text x={M.gauche + LARGEUR} y={H - 4} fontSize={10} fill="var(--texte-3)" textAnchor="end">{g.visibles.length ? fHeure(new Date(g.tFin).toISOString()) : ''}</text>

        {/* Lignes de 2 px */}
        {d.series.map((s, i) => (
          <path key={s.cle} d={g.chemins[i]} fill="none" stroke={s.couleur} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        ))}

        {/* Dernière valeur : point de 8 px cerclé de la surface + étiquette directe en fin de ligne */}
        {dernier && d.series.map((s, i) => {
          const v = dernier.m[s.cle] as number;
          const yv = g.y(v);
          // Deux séries : on écarte les étiquettes si elles se chevauchent
          const autre = d.series.length > 1 ? g.y(dernier.m[d.series[1 - i].cle] as number) : null;
          const decalage = autre != null && Math.abs(autre - yv) < 11 ? (yv < autre ? -5 : 5) : 0;
          return (
            <g key={s.cle}>
              <circle cx={g.x(dernier.t)} cy={yv} r={4} fill={s.couleur} stroke="var(--surface-graphique)" strokeWidth={2} />
              <text x={g.x(dernier.t) + 8} y={yv + decalage} dy="0.32em" fontSize={11} fontWeight={600} fill="var(--texte)">
                {formater(v, d.decimales)}
              </text>
            </g>
          );
        })}

        {/* Réticule de survol */}
        {pointSurvole && (
          <g pointerEvents="none">
            <line x1={g.x(pointSurvole.t)} x2={g.x(pointSurvole.t)} y1={M.haut} y2={M.haut + HAUTEUR} stroke="var(--texte-3)" strokeWidth={1} />
            {d.series.map((s) => (
              <circle key={s.cle} cx={g.x(pointSurvole.t)} cy={g.y(pointSurvole.m[s.cle] as number)} r={4}
                      fill={s.couleur} stroke="var(--surface-graphique)" strokeWidth={2} />
            ))}
          </g>
        )}
        {!g.visibles.length && (
          <text x={M.gauche + LARGEUR / 2} y={M.haut + HAUTEUR / 2} textAnchor="middle" fontSize={11} fill="var(--texte-3)">En attente de mesures…</text>
        )}
      </svg>
      {pointSurvole && (
        <div className="infobulle" style={{ left: `clamp(0px, calc(${gaucheInfobulle}% - 60px), calc(100% - 130px))`, top: 28 }}>
          <div className="discret">{fHeure(pointSurvole.m.horodatage)}</div>
          {d.series.map((s) => (
            <div key={s.cle} className="ligne" style={{ gap: '0.35rem' }}>
              <span style={{ width: 10, height: 2, background: s.couleur, display: 'inline-block' }} />
              {d.series.length > 1 && <span className="secondaire">{s.nom}</span>}
              <span className="valeur-info">{formater(pointSurvole.m[s.cle] as number, d.decimales)} {d.unite}</span>
            </div>
          ))}
          <div className="discret">NEWS2 {pointSurvole.m.scoreNews2}</div>
        </div>
      )}
    </figure>
  );
}

/** Dernières valeurs en grand (une tuile par constante) et niveau de risque. */
export function TuilesConstantes({ mesure }: { mesure?: Mesure | null }) {
  if (!mesure) return <p className="vide">Aucune mesure reçue pour l'instant.</p>;
  const tuiles: [string, string, string][] = [
    ['Fréquence cardiaque', String(mesure.frequenceCardiaque), 'bpm'],
    ['SpO₂', String(mesure.spo2), '%'],
    ['Fréq. respiratoire', String(mesure.frequenceRespiratoire), '/min'],
    ['Température', formater(mesure.temperature, 1), '°C'],
    ['Tension', `${mesure.tensionSystolique}/${mesure.tensionDiastolique}`, 'mmHg'],
  ];
  return (
    <div className="pile" style={{ gap: '0.6rem' }}>
      <div className="ligne-entre">
        <PastilleRisque niveau={mesure.niveauRisque} score={mesure.scoreNews2} />
        <span className="discret">Mesure de {fHeure(mesure.horodatage)}</span>
      </div>
      <div className="tuiles">
        {tuiles.map(([libelle, valeur, unite]) => (
          <div className="tuile" key={libelle}>
            <div className="libelle">{libelle}</div>
            <div><span className="valeur">{valeur}</span><span className="unite">{unite}</span></div>
          </div>
        ))}
      </div>
    </div>
  );
}

function TableauMesures({ mesures }: { mesures: Mesure[] }) {
  const lignes = mesures.slice(-20).reverse();
  return (
    <div className="defilement">
      <table>
        <caption className="lecteur-ecran">20 dernières mesures, de la plus récente à la plus ancienne</caption>
        <thead>
          <tr><th>Heure</th><th className="nombre">FC</th><th className="nombre">SpO₂</th><th className="nombre">FR</th>
            <th className="nombre">Temp.</th><th className="nombre">TA</th><th className="nombre">NEWS2</th><th>Risque</th></tr>
        </thead>
        <tbody>
          {lignes.map((m) => (
            <tr key={m.horodatage} className={`lisere ${m.niveauRisque}`}>
              <td className="mono">{fHeure(m.horodatage)}</td>
              <td className="nombre">{m.frequenceCardiaque}</td>
              <td className="nombre">{m.spo2} %</td>
              <td className="nombre">{m.frequenceRespiratoire}</td>
              <td className="nombre">{formater(m.temperature, 1)}</td>
              <td className="nombre">{m.tensionSystolique}/{m.tensionDiastolique}</td>
              <td className="nombre">{m.scoreNews2}</td>
              <td><PastilleRisque niveau={m.niveauRisque} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Panneau complet : dernières valeurs, puis courbes ou tableau. */
export function PanneauConstantes({ mesures, fenetreSecondes = 180, compact = false }: { mesures: Mesure[]; fenetreSecondes?: number; compact?: boolean }) {
  const [vue, setVue] = useState<'courbes' | 'tableau'>('courbes');
  const definitions = compact ? DEFINITIONS.filter((d) => ['fc', 'spo2', 'fr'].includes(d.id)) : DEFINITIONS;
  return (
    <div className="pile" style={{ gap: '0.75rem' }}>
      <TuilesConstantes mesure={mesures[mesures.length - 1]} />
      <div className="ligne-entre">
        <span className="discret">Fenêtre glissante de {Math.round(fenetreSecondes / 60)} min · zone grisée verte = valeurs normales (NEWS2 = 0)</span>
        <div className="segment" role="group" aria-label="Affichage">
          <button aria-pressed={vue === 'courbes'} onClick={() => setVue('courbes')}>Courbes</button>
          <button aria-pressed={vue === 'tableau'} onClick={() => setVue('tableau')}>Tableau</button>
        </div>
      </div>
      {vue === 'courbes' ? (
        <div className="multiples">
          {definitions.map((d) => <MiniCourbe key={d.id} definition={d} mesures={mesures} fenetreMs={fenetreSecondes * 1000} />)}
        </div>
      ) : <TableauMesures mesures={mesures} />}
    </div>
  );
}

/** Ajoute une mesure à une série en évitant les doublons et en bornant la taille. */
export function ajouterMesure(serie: Mesure[], m: Mesure, max = 600): Mesure[] {
  // Les horodatages viennent de sources différentes (GraphQL, SSE, Socket.IO) : on compare des instants, pas des chaînes
  const t = (x: Mesure) => new Date(x.horodatage).getTime();
  const dernier = serie[serie.length - 1];
  if (dernier && t(m) <= t(dernier)) {
    if (serie.some((x) => t(x) === t(m))) return serie;
    return [...serie, m].sort((a, b) => t(a) - t(b)).slice(-max);
  }
  return [...serie, m].slice(-max);
}
