// Gestion des flux de constantes par téléconsultation (une salle = un flux), avec :
//  - repli automatique sur le simulateur si la source gRPC tombe ;
//  - nouvelle tentative gRPC périodique (retour à la vraie source dès qu'elle revient) ;
//  - résumé statistique de l'appel (min/max, NEWS2 maximal), utilisé par le brouillon de
//    compte rendu et enregistré à la fin de la téléconsultation.
import { journal } from '../journal.js';

const RANG = { INCONNU: 0, VERT: 1, ORANGE: 2, ROUGE: 3 };

function nouveauResume() {
  return { nombreMesures: 0, sources: [], frequenceCardiaque: null, spo2: null, frequenceRespiratoire: null,
    temperature: null, tensionSystolique: null, scoreNews2Max: null, niveauRisqueMax: null, derniere: null };
}

function cumuler(resume, v) {
  resume.nombreMesures += 1;
  if (!resume.sources.includes(v.source)) resume.sources.push(v.source);
  for (const champ of ['frequenceCardiaque', 'spo2', 'frequenceRespiratoire', 'temperature', 'tensionSystolique']) {
    const x = v[champ];
    if (typeof x !== 'number') continue;
    resume[champ] = resume[champ] ? { min: Math.min(resume[champ].min, x), max: Math.max(resume[champ].max, x) } : { min: x, max: x };
  }
  resume.scoreNews2Max = Math.max(resume.scoreNews2Max ?? 0, v.scoreNews2 ?? 0);
  if ((RANG[v.niveauRisque] ?? 0) >= (RANG[resume.niveauRisqueMax] ?? 0)) resume.niveauRisqueMax = v.niveauRisque;
  resume.derniere = v;
}

export function creerGestionnaireConstantes({ sourcePrincipale, simulateur, reessaiMs = 15_000 }) {
  /** tlcId → { patientId, emettre, arreter, resume, minuterie } */
  const flux = new Map();

  function brancher(tlcId, source) {
    const f = flux.get(tlcId);
    if (!f) return;
    f.arreter?.();
    f.source = source.nom;
    f.arreter = source.suivre(f.patientId, (v) => {
      const courant = flux.get(tlcId);
      if (!courant) return;
      cumuler(courant.resume, v);
      courant.emettre(v);
    }, (erreur) => {
      journal.warn('Flux gRPC des constantes interrompu : repli sur le simulateur', { teleconsultationId: tlcId, erreur: erreur.details ?? erreur.message });
      brancher(tlcId, simulateur);
      // Nouvelle tentative gRPC plus tard : on revient à la vraie source dès qu'elle est disponible
      const courant = flux.get(tlcId);
      if (courant && !courant.minuterie) {
        courant.minuterie = setTimeout(() => {
          const encore = flux.get(tlcId);
          if (encore) { encore.minuterie = null; brancher(tlcId, sourcePrincipale); }
        }, reessaiMs);
      }
    }, f.correlationId);
  }

  return {
    /** Démarre le flux d'une téléconsultation (sans effet s'il tourne déjà). */
    demarrer(tlcId, patientId, emettre, correlationId) {
      if (flux.has(tlcId)) return;
      flux.set(tlcId, { patientId, emettre, correlationId, resume: nouveauResume(), arreter: null, minuterie: null, source: null });
      brancher(tlcId, sourcePrincipale ?? simulateur);
      journal.info('Flux de constantes démarré', { teleconsultationId: tlcId, patientId, source: flux.get(tlcId).source });
    },
    /** Arrête le flux et retourne le résumé de l'appel. */
    arreter(tlcId) {
      const f = flux.get(tlcId);
      if (!f) return null;
      f.arreter?.();
      clearTimeout(f.minuterie);
      flux.delete(tlcId);
      return f.resume;
    },
    resume: (tlcId) => flux.get(tlcId)?.resume ?? null,
    sourceActive: (tlcId) => flux.get(tlcId)?.source ?? null,
    nombreFlux: () => flux.size,
  };
}
