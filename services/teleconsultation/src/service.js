// Service applicatif des téléconsultations : il orchestre le dépôt, le cycle de vie, les
// constantes, les notifications et le webhook. Le transport (REST ou Socket.IO) l'appelle,
// sans contenir de règle métier.
import { demarrer as demarrerTlc, terminer as terminerTlc, STATUTS } from './domaine/cycle-de-vie.js';
import { conflit, introuvable, requeteInvalide } from './erreurs.js';

const MOTIF_PATIENT = /^P\d{3,6}$/;
const MOTIF_MEDECIN = /^M\d{3,6}$/;

function validerCreation(c) {
  if (!c || typeof c !== 'object') throw requeteInvalide('Corps JSON attendu');
  if (!MOTIF_PATIENT.test(c.patientId ?? '')) throw requeteInvalide('patientId invalide (attendu P001…)');
  if (!MOTIF_MEDECIN.test(c.medecinId ?? '')) throw requeteInvalide('medecinId invalide (attendu M001…)');
  if (typeof c.motif !== 'string' || c.motif.trim().length < 3 || c.motif.length > 500) {
    throw requeteInvalide('motif : texte de 3 à 500 caractères');
  }
  if (c.rdvId != null && typeof c.rdvId !== 'string') throw requeteInvalide('rdvId doit être une chaîne');
  if (c.workflowId != null && (typeof c.workflowId !== 'string' || c.workflowId.length > 60)) {
    throw requeteInvalide('workflowId : 60 caractères maximum');
  }
}

export function creerServiceTeleconsultations({ depot, constantes, brouillons, webhook, horloge = () => new Date(), urlPublique }) {
  // Abonnés aux événements du cycle de vie (Socket.IO s'y branche)
  const abonnes = { creee: [], terminee: [] };
  const publier = (evt, tlc) => abonnes[evt].forEach((f) => f(tlc));

  const liens = (tlc) => ({
    lienPatient: `${urlPublique}/patient/teleconsultations/${tlc.id}`,
    lienMedecin: `${urlPublique}/medecin/teleconsultations/${tlc.id}`,
  });

  async function obtenir(id) {
    const tlc = await depot.parId(id);
    if (!tlc) throw introuvable(id);
    return tlc;
  }

  /** Persiste le résumé des constantes de l'appel (min/max, NEWS2) s'il contient des mesures. */
  async function memoriserResume(id, resume) {
    if (!resume?.nombreMesures) return;
    const tlc = await depot.parId(id);
    if (tlc) await depot.enregistrer({ ...tlc, constantesResume: resume });
  }

  return {
    sur: (evt, f) => abonnes[evt].push(f),
    liens,

    /** Représentation publique (contrat OpenAPI) : champs internes retirés, champs vides omis. */
    vue(tlc) {
      const { idempotencyKey, constantesResume, ...publique } = tlc;
      const v = { ...publique, ...liens(tlc) };
      for (const k of Object.keys(v)) if (v[k] == null) delete v[k];
      for (const k of ['creeLe', 'debut', 'fin']) if (v[k]) v[k] = new Date(v[k]).toISOString();
      if (v.statut !== STATUTS.TERMINEE) delete v.notesAssisteesIa;
      return v;
    },

    async creer(demande, cleIdempotence) {
      if (cleIdempotence) {
        const existante = await depot.parCleIdempotence(cleIdempotence);
        if (existante) return { tlc: existante, creee: false };
      }
      validerCreation(demande);
      const tlc = await depot.creer({
        patientId: demande.patientId, medecinId: demande.medecinId, rdvId: demande.rdvId ?? null,
        motif: demande.motif.trim(), statut: STATUTS.PLANIFIEE, creeLe: horloge(), debut: null, fin: null,
        dureeSecondes: null, notes: null, decision: null, notesAssisteesIa: false,
        workflowId: demande.workflowId ?? null, idempotencyKey: cleIdempotence ?? null, constantesResume: null,
      });
      publier('creee', tlc);
      return { tlc, creee: true };
    },

    obtenir,

    lister: (filtres) => depot.lister(filtres),

    /** Appelé quand le 2e participant entre dans la salle : PLANIFIEE → EN_COURS. */
    async demarrer(id) {
      const tlc = await obtenir(id);
      const demarree = demarrerTlc(tlc, horloge());
      return demarree === tlc ? tlc : depot.enregistrer(demarree);
    },

    async terminer(id, fin, correlationId) {
      const tlc = await obtenir(id);
      const terminee = terminerTlc(tlc, fin ?? {}, horloge());
      const resume = constantes.arreter(id);
      const enregistree = await depot.enregistrer({ ...terminee, constantesResume: resume?.nombreMesures ? resume : tlc.constantesResume });
      publier('terminee', enregistree);
      if (enregistree.workflowId) {
        // Non bloquant : le médecin n'attend pas l'orchestrateur
        webhook.notifier({
          evenement: 'teleconsultation-terminee', teleconsultationId: id, workflowId: enregistree.workflowId,
          patientId: enregistree.patientId, medecinId: enregistree.medecinId, rdvId: enregistree.rdvId,
          decision: enregistree.decision, dureeSecondes: enregistree.dureeSecondes, notes: enregistree.notes,
          notesAssisteesIa: enregistree.notesAssisteesIa,
          // Sans corrélation fournie par l'appelant, celle du workflow est reprise : la trace reste continue
        }, correlationId ?? enregistree.workflowId).catch(() => {});
      }
      return enregistree;
    },

    memoriserResume,

    async brouillon(id, notes) {
      if (typeof notes !== 'string' || notes.trim().length < 3 || notes.length > 5000) {
        throw requeteInvalide('notes : texte de 3 à 5000 caractères');
      }
      const tlc = await obtenir(id);
      if (tlc.statut === STATUTS.PLANIFIEE) {
        throw conflit('TELECONSULTATION_NON_COMMENCEE', `La téléconsultation ${id} n'a pas encore commencé`);
      }
      const resume = constantes.resume(id) ?? tlc.constantesResume;
      return brouillons.generer(id, { motif: tlc.motif, notes, resume });
    },
  };
}
