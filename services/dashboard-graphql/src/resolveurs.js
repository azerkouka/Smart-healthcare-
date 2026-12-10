// Résolveurs GraphQL du tableau de bord médical.
import { GraphQLError, Kind } from 'graphql';
import { withFilter } from 'graphql-subscriptions';
import { RANG_RISQUE, plusGrave } from './risque.js';
import { exigerAccesPatient, exigerRoles } from './securite.js';

export const EVENEMENT_ALERTE = 'NOUVELLE_ALERTE';
const HEURE = 3_600_000;

const introuvable = (quoi, id) =>
  new GraphQLError(`${quoi} introuvable : ${id}`, { extensions: { code: 'INTROUVABLE' } });
const entreeInvalide = (message) => new GraphQLError(message, { extensions: { code: 'ENTREE_INVALIDE' } });

// Scalaire DateTime : de simples fonctions greffées sur le scalaire déclaré dans le SDL.
// On n'utilise pas un GraphQLScalarType complet, qui remplacerait la définition du contrat
// (et notamment sa description).
const lireDate = (v) => {
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) throw entreeInvalide(`DateTime invalide : ${v}`);
  return d;
};
const DateTime = {
  serialize: (v) => (v instanceof Date ? v : new Date(v)).toISOString(),
  parseValue: lireDate,
  parseLiteral: (ast) => {
    if (ast.kind !== Kind.STRING) throw entreeInvalide('DateTime attendu sous forme de chaîne ISO 8601');
    return lireDate(ast.value);
  },
};

function age(dateNaissance, maintenant) {
  const [a, m, j] = dateNaissance.split('-').map(Number);
  let ans = maintenant.getUTCFullYear() - a;
  if (maintenant.getUTCMonth() + 1 < m || (maintenant.getUTCMonth() + 1 === m && maintenant.getUTCDate() < j)) ans -= 1;
  return ans;
}

const enCours = (t, aujourdhui) => t.dateDebut <= aujourdhui && (!t.dateFin || t.dateFin >= aujourdhui);

async function patientExistant(ctx, id) {
  const p = await ctx.chargeurs.patient.load(id);
  if (!p) throw introuvable('Patient', id);
  return p;
}

export function creerResolveurs({ pubsub }) {
  return {
    DateTime,

    Query: {
      patient: (_, { id }, ctx) => { exigerAccesPatient(ctx, id); return ctx.chargeurs.patient.load(id); },

      patients: (_, { filtre = {}, limite = 50, decalage = 0 }, ctx) => {
        exigerRoles(ctx, 'MEDECIN', 'ADMIN', 'SYSTEME');
        if (limite < 1 || limite > 200) throw entreeInvalide('limite doit être comprise entre 1 et 200');
        return ctx.sql(() => ctx.depot.rechercherPatients({
          service: filtre?.service, pathologie: filtre?.pathologie, niveauxRisque: filtre?.niveauRisque,
          recherche: filtre?.recherche, limite, decalage,
        }));
      },

      servicesHospitaliers: (_, __, ctx) => { exigerRoles(ctx, 'MEDECIN', 'ADMIN', 'SYSTEME'); return ctx.sql(() => ctx.depot.tousLesServices()); },

      alertes: (_, { nonAcquitteesSeulement, limite }, ctx) => {
        exigerRoles(ctx, 'MEDECIN', 'ADMIN', 'SYSTEME');
        return ctx.sql(() => ctx.depot.alertes({ nonAcquitteesSeulement, limite: Math.min(limite, 500) }));
      },

      historiqueSoins: async (_, { patientId, periode: { debut, fin } }, ctx) => {
        exigerAccesPatient(ctx, patientId);
        if (debut > fin) throw entreeInvalide('La période est invalide : debut est postérieur à fin');
        const patient = await patientExistant(ctx, patientId);
        const [alertes, comptesRendus, traitements, rendezVous, teleconsultations, mesures] = await Promise.all([
          ctx.sql(() => ctx.depot.alertesPeriode(patientId, debut, fin)),
          ctx.sql(() => ctx.depot.comptesRendusPeriode(patientId, debut, fin)),
          ctx.chargeurs.traitements.load(patientId),
          ctx.chargeurs.rendezVous.load(patientId),
          ctx.chargeurs.teleconsultations.load(patientId),
          ctx.externe('grpc', 'télémétrie (gRPC)',
            () => ctx.sources.telemetrie.historique(patientId, debut, fin, 5000, ctx.correlationId), []),
        ]);
        const jourDebut = debut.toISOString().slice(0, 10), jourFin = fin.toISOString().slice(0, 10);
        const rdvPeriode = rendezVous.filter((r) => r.debut >= debut && r.debut <= fin);
        const tlcPeriode = teleconsultations.filter((t) => (t.debut ?? t.creeLe) >= debut && (t.debut ?? t.creeLe) <= fin);
        const traitementsPeriode = traitements.filter((t) => t.dateDebut <= jourFin && (!t.dateFin || t.dateFin >= jourDebut));

        const parType = new Map();
        alertes.forEach((a) => parType.set(a.type, (parType.get(a.type) ?? 0) + 1));
        const scores = mesures.map((m) => m.scoreNews2);

        const evenements = [
          ...alertes.map((a) => ({ date: a.horodatage, categorie: 'ALERTE', libelle: `${a.type} (${a.niveauRisque}) : ${a.message}`, referenceId: a.id })),
          ...rdvPeriode.map((r) => ({ date: r.debut, categorie: 'RENDEZ_VOUS', libelle: `${r.type} avec ${r.medecinNom ?? r.medecinId} (${r.statut})`, referenceId: r.id })),
          ...tlcPeriode.map((t) => ({ date: t.debut ?? t.creeLe, categorie: 'TELECONSULTATION', libelle: `Téléconsultation ${t.statut}${t.decision ? ` : ${t.decision}` : ''}`, referenceId: t.id })),
          ...comptesRendus.map((c) => ({ date: c.date, categorie: 'COMPTE_RENDU', libelle: `Compte rendu${c.decision ? ` (${c.decision})` : ''}`, referenceId: c.id })),
          ...traitements.filter((t) => t.dateDebut >= jourDebut && t.dateDebut <= jourFin)
            .map((t) => ({ date: new Date(`${t.dateDebut}T00:00:00Z`), categorie: 'TRAITEMENT', libelle: `Début : ${t.medicament}`, referenceId: t.id })),
        ].sort((a, b) => b.date - a.date);

        return {
          patient, debut, fin,
          nombreAlertes: alertes.length,
          alertesParType: [...parType].map(([type, nombre]) => ({ type, nombre })),
          scoreNews2Moyen: scores.length ? Math.round((scores.reduce((s, x) => s + x, 0) / scores.length) * 100) / 100 : null,
          scoreNews2Max: scores.length ? Math.max(...scores) : null,
          nombreRendezVous: rdvPeriode.length,
          nombreTeleconsultations: tlcPeriode.length,
          comptesRendus, traitements: traitementsPeriode, evenements,
        };
      },
    },

    Mutation: {
      ajouterAlerte: async (_, { input }, ctx) => {
        exigerRoles(ctx, 'MEDECIN', 'ADMIN', 'SYSTEME');
        const patient = await patientExistant(ctx, input.patientId);
        const alerte = await ctx.sql(() => ctx.depot.ajouterAlerte({
          ...input, source: input.source ?? 'MANUELLE', horodatage: ctx.maintenant(),
          ficheIntervention: input.ficheIntervention ?? null, workflowId: input.workflowId ?? null,
        }));
        // Une alerte plus grave que le niveau courant fait monter le niveau du patient
        if (plusGrave(alerte.niveauRisque, patient.niveauRisque)) {
          await ctx.sql(() => ctx.depot.changerNiveauRisque(patient.id, alerte.niveauRisque,
            `Alerte ${alerte.type} (${alerte.source})`, ctx.maintenant()));
          ctx.chargeurs.patient.clear(patient.id);
        }
        const service = patient.serviceId ? await ctx.chargeurs.service.load(patient.serviceId) : null;
        await pubsub.publish(EVENEMENT_ALERTE, { nouvelleAlerte: alerte, serviceCode: service?.code ?? null });
        return alerte;
      },

      ajouterCompteRendu: async (_, { input }, ctx) => {
        exigerRoles(ctx, 'MEDECIN', 'SYSTEME');
        await patientExistant(ctx, input.patientId);
        if (!input.notes?.trim()) throw entreeInvalide('Les notes du compte rendu sont obligatoires');
        // Phase 8 : l'auteur sera le médecin identifié par le JWT
        return ctx.sql(() => ctx.depot.ajouterCompteRendu({ ...input, auteurId: ctx.utilisateur?.medecinId ?? 'SYSTEME', date: ctx.maintenant() }));
      },

      mettreAJourNiveauRisque: async (_, { patientId, niveau, motif }, ctx) => {
        exigerRoles(ctx, 'MEDECIN', 'ADMIN', 'SYSTEME');
        await patientExistant(ctx, patientId);
        const p = await ctx.sql(() => ctx.depot.changerNiveauRisque(patientId, niveau, motif ?? null, ctx.maintenant()));
        ctx.chargeurs.patient.clear(patientId);
        return p;
      },

      acquitterAlerte: async (_, { id }, ctx) => {
        exigerRoles(ctx, 'MEDECIN', 'ADMIN');
        const a = await ctx.sql(() => ctx.depot.acquitterAlerte(id));
        if (!a) throw introuvable('Alerte', id);
        return a;
      },
    },

    Subscription: {
      nouvelleAlerte: {
        subscribe: withFilter(
          (_, __, ctx) => { exigerRoles(ctx, 'MEDECIN', 'ADMIN'); return pubsub.asyncIterableIterator(EVENEMENT_ALERTE); },
          ({ nouvelleAlerte, serviceCode }, { niveauMinimum = 'ORANGE', service }) =>
            RANG_RISQUE[nouvelleAlerte.niveauRisque] >= RANG_RISQUE[niveauMinimum] && (!service || service === serviceCode),
        ),
      },
    },

    Patient: {
      age: (p, _, ctx) => age(p.dateNaissance, ctx.maintenant()),
      service: (p, _, ctx) => (p.serviceId ? ctx.chargeurs.service.load(p.serviceId) : null),
      dernieresConstantes: (p, _, ctx) => ctx.chargeurs.constantes.load(p.id),
      constantes: (p, { depuis, limite }, ctx) => {
        const fin = ctx.maintenant();
        const debut = depuis ?? new Date(fin.getTime() - HEURE);
        return ctx.externe('grpc', 'télémétrie (gRPC)',
          () => ctx.sources.telemetrie.historique(p.id, debut, fin, Math.min(limite, 5000), ctx.correlationId), []);
      },
      alertesRecentes: async (p, { limite }, ctx) => (await ctx.chargeurs.alertes.load(p.id)).slice(0, limite),
      traitementEnCours: async (p, _, ctx) => {
        const aujourdhui = ctx.maintenant().toISOString().slice(0, 10);
        return (await ctx.chargeurs.traitements.load(p.id)).filter((t) => enCours(t, aujourdhui));
      },
      traitements: (p, _, ctx) => ctx.chargeurs.traitements.load(p.id),
      rendezVous: async (p, { aVenir }, ctx) => {
        const tous = await ctx.chargeurs.rendezVous.load(p.id);
        const maintenant = ctx.maintenant();
        return aVenir ? tous.filter((r) => r.debut >= maintenant && r.statut === 'CONFIRME') : tous;
      },
      teleconsultations: (p, _, ctx) => ctx.chargeurs.teleconsultations.load(p.id),
      comptesRendus: (p, _, ctx) => ctx.chargeurs.comptesRendus.load(p.id),
    },

    ServiceHospitalier: {
      patients: async (s, { niveauRisque }, ctx) =>
        (await ctx.chargeurs.patientsDuService.load(s.id)).filter((p) => !niveauRisque || p.niveauRisque === niveauRisque),
    },

    Traitement: {
      actif: (t, _, ctx) => enCours(t, ctx.maintenant().toISOString().slice(0, 10)),
    },

    Alerte: {
      patient: (a, _, ctx) => ctx.chargeurs.patient.load(a.patientId),
      ficheIntervention: (a) => (a.ficheIntervention
        ? { affectionsLongueDuree: [], derniersActes: [], ...a.ficheIntervention }
        : null),
    },

    CompteRendu: {
      patient: (c, _, ctx) => ctx.chargeurs.patient.load(c.patientId),
    },
  };
}
