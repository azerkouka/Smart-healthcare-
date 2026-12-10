// Point d'entrée : node src/index.js
import { lireConfig } from './config.js';
import { configurerJournal, journal } from './journal.js';
import { creerDepotMemoire } from './depot/memoire.js';
import { creerDepotPostgres } from './depot/postgres.js';
import { creerSourceGrpc, creerSimulateur } from './constantes/sources.js';
import { creerGestionnaireConstantes } from './constantes/gestionnaire.js';
import { creerRedacteurOllama, creerServiceBrouillon } from './brouillon/redaction.js';
import { creerWebhook } from './webhook.js';
import { creerServeur } from './serveur.js';
import { fournisseurJetonService } from './identite.js';

const config = lireConfig();
configurerJournal(config.niveauLog);

const depot = config.databaseUrl ? creerDepotPostgres(config.databaseUrl) : creerDepotMemoire();
const cree = await depot.initialiser({ donneesDemo: config.donneesDemo, maintenant: new Date() });
journal.info(cree ? 'Données de démo créées' : 'Données existantes conservées', { depot: depot.nom });

// Appels sortants (gRPC, webhook) authentifiés par un jeton de service
const jeton = fournisseurJetonService(config.jwtSecret, 'teleconsultation');
const simulateur = creerSimulateur();
const sourceGrpc = config.sourceConstantes === 'grpc'
  ? creerSourceGrpc({ adresse: config.telemetrieAddr, cheminProto: config.cheminProto, jeton }) : null;
const constantes = creerGestionnaireConstantes({ sourcePrincipale: sourceGrpc, simulateur });

const redacteurIa = config.ollamaUrl
  ? creerRedacteurOllama({ url: config.ollamaUrl, modele: config.ollamaModele, delaiMs: config.ollamaDelaiMs }) : null;

const serveur = creerServeur({
  depot, constantes,
  brouillons: creerServiceBrouillon({ redacteurIa }),
  webhook: creerWebhook({ url: config.urlCallbackOrchestrateur, jeton }),
  iceServers: config.iceServers, urlPublique: config.urlPublique,
  sourceConstantes: config.sourceConstantes, iaConfiguree: Boolean(redacteurIa), secret: config.jwtSecret,
});
const port = await serveur.demarrer(config.port);
journal.info(`Service de téléconsultation prêt sur :${port}`, {
  constantes: config.sourceConstantes, iaLocale: redacteurIa ? `${config.ollamaUrl} (${config.ollamaModele})` : 'non configurée',
  webhook: config.urlCallbackOrchestrateur ?? 'non configuré', turn: config.iceServers.length > 1,
});

const arret = async (signal) => {
  journal.info(`Arrêt (${signal})`);
  await serveur.arreter();
  sourceGrpc?.fermer();
  await depot.fermer();
  process.exit(0);
};
process.on('SIGTERM', arret);
process.on('SIGINT', arret);
