// Point d'entrée : node src/index.js
import { lireConfig } from './config.js';
import { configurerJournal, journal } from './journal.js';
import { creerDepotMemoire } from './depot/memoire.js';
import { creerDepotPostgres } from './depot/postgres.js';
import { creerSourceTelemetrie } from './sources/telemetrie.js';
import { creerSourcePortail, creerSourceTeleconsultation } from './sources/rest.js';
import { creerServeur } from './serveur.js';
import { avecDisjoncteur } from './disjoncteur.js';
import { fournisseurJetonService } from './securite.js';

const config = lireConfig();
configurerJournal(config.niveauLog);

const depot = config.databaseUrl ? creerDepotPostgres(config.databaseUrl) : creerDepotMemoire();
const cree = await depot.initialiser({ donneesDemo: config.donneesDemo, maintenant: new Date() });
journal.info(cree ? 'Données de démo créées' : 'Données existantes conservées', { depot: depot.nom });

// Chaque source est protégée par un disjoncteur : une source en panne ne ralentit pas le dashboard
const disjoncteur = { pauseMs: config.pauseDisjoncteurMs };
// Appels sortants authentifiés par un jeton de service (rôle SYSTEME)
const jeton = fournisseurJetonService(config.jwtSecret, 'dashboard-graphql');
const sources = {
  telemetrie: avecDisjoncteur(creerSourceTelemetrie({ adresse: config.telemetrieAddr, cheminProto: config.cheminProto, delaiMs: config.delaiSourcesMs, jeton }), disjoncteur),
  portail: avecDisjoncteur(creerSourcePortail({ baseUrl: config.portailUrl, delaiMs: config.delaiSourcesMs, jeton }), disjoncteur),
  teleconsultation: avecDisjoncteur(creerSourceTeleconsultation({ baseUrl: config.teleconsultationUrl, delaiMs: config.delaiSourcesMs, jeton }), disjoncteur),
};

const serveur = await creerServeur({ depot, sources, cheminSchema: config.cheminSchema, secret: config.jwtSecret, sandbox: config.sandbox });
const port = await serveur.demarrer(config.port);
journal.info(`Service GraphQL prêt : http://localhost:${port}/graphql (HTTP et WebSocket)`, {
  telemetrie: config.telemetrieAddr, portail: config.portailUrl, teleconsultation: config.teleconsultationUrl,
});

const arret = async (signal) => {
  journal.info(`Arrêt (${signal})`);
  await serveur.arreter();
  sources.telemetrie.fermer();
  await depot.fermer();
  process.exit(0);
};
process.on('SIGTERM', arret);
process.on('SIGINT', arret);
