// Contexte d'une requête GraphQL : DataLoaders, compteurs d'appels et avertissements.
//
// Problème N+1 : afficher 10 patients avec leurs constantes, rendez-vous et alertes
// déclencherait naïvement 1 + 10 × 4 appels. Chaque DataLoader regroupe les clés demandées
// pendant un même « tick » d'exécution, puis fait UN SEUL appel par source : 10 patients
// coûtent alors 1 requête SQL des patients + 1 SQL alertes + 1 gRPC + 1 REST portail +
// 1 REST téléconsultation. Les compteurs `appelsSources`, renvoyés dans les `extensions` de
// chaque réponse, permettent de le constater.
import DataLoader from 'dataloader';
import { journal } from './journal.js';

const grouper = (lignes, cle, ids) => {
  const groupes = new Map(ids.map((id) => [id, []]));
  for (const l of lignes) groupes.get(l[cle])?.push(l);
  return ids.map((id) => groupes.get(id));
};

export function creerContexte({ depot, sources, horloge = () => new Date(), correlationId = null, cache = true, utilisateur = null }) {
  const appelsSources = { sql: 0, grpc: 0, restPortail: 0, restTeleconsultation: 0 };
  const avertissements = [];
  const options = { cache, maxBatchSize: 500 };

  /** Appel SQL compté. */
  const sql = (fn) => { appelsSources.sql += 1; return fn(); };

  /** Source externe comptée, avec dégradation gracieuse si elle est indisponible. */
  const externe = async (compteur, nomSource, fn, repli) => {
    appelsSources[compteur] += 1;
    try {
      return await fn();
    } catch (e) {
      const message = `Source ${nomSource} indisponible : ${e.details ?? e.message}`;
      if (!avertissements.includes(message)) avertissements.push(message);
      journal.warn(message, { correlationId });
      return repli;
    }
  };

  const chargeurs = {
    patient: new DataLoader(async (ids) => {
      const lignes = await sql(() => depot.patientsParIds([...ids]));
      return ids.map((id) => lignes.find((p) => p.id === id) ?? null);
    }, options),
    service: new DataLoader(async (ids) => {
      const lignes = await sql(() => depot.servicesParIds([...ids]));
      return ids.map((id) => lignes.find((s) => s.id === id) ?? null);
    }, options),
    patientsDuService: new DataLoader(async (ids) =>
      grouper(await sql(() => depot.patientsParServices([...ids])), 'serviceId', ids), options),
    alertes: new DataLoader(async (ids) =>
      grouper(await sql(() => depot.alertesParPatients([...ids])), 'patientId', ids), options),
    traitements: new DataLoader(async (ids) =>
      grouper(await sql(() => depot.traitementsParPatients([...ids])), 'patientId', ids), options),
    comptesRendus: new DataLoader(async (ids) =>
      grouper(await sql(() => depot.comptesRendusParPatients([...ids])), 'patientId', ids), options),

    // --- Sources externes : un appel par lot ---
    constantes: new DataLoader(async (ids) => {
      const parPatient = await externe('grpc', 'télémétrie (gRPC)',
        () => sources.telemetrie.dernieresMesures([...ids], correlationId), new Map());
      return ids.map((id) => parPatient.get(id) ?? null);
    }, options),
    rendezVous: new DataLoader(async (ids) => {
      const parPatient = await externe('restPortail', 'portail (REST)',
        () => sources.portail.rendezVousParPatients([...ids], correlationId), new Map());
      return ids.map((id) => parPatient.get(id) ?? []);
    }, options),
    teleconsultations: new DataLoader(async (ids) => {
      const parPatient = await externe('restTeleconsultation', 'téléconsultation (REST)',
        () => sources.teleconsultation.teleconsultationsParPatients([...ids], correlationId), new Map());
      return ids.map((id) => parPatient.get(id) ?? []);
    }, options),
  };

  return {
    depot, sources, chargeurs, correlationId, appelsSources, avertissements, utilisateur,
    maintenant: horloge, sql, externe,
  };
}
