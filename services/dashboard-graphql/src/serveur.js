// Assemblage du serveur : Express 5 + Apollo Server 5 (HTTP) + graphql-ws (subscriptions).
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import express from 'express';
import { ApolloServer } from '@apollo/server';
import { expressMiddleware } from '@as-integrations/express5';
import { ApolloServerPluginDrainHttpServer } from '@apollo/server/plugin/drainHttpServer';
import {
  ApolloServerPluginLandingPageLocalDefault,
  ApolloServerPluginLandingPageProductionDefault,
} from '@apollo/server/plugin/landingPage/default';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { PubSub } from 'graphql-subscriptions';
import { WebSocketServer } from 'ws';
import { useServer } from 'graphql-ws/use/ws';
import { creerContexte } from './contexte.js';
import { creerResolveurs } from './resolveurs.js';
import { journal } from './journal.js';
import { extraireJeton, verifierJeton } from './securite.js';

/** Ajoute à chaque réponse les compteurs d'appels (preuve du regroupement DataLoader) et les avertissements. */
const pluginExtensions = {
  async requestDidStart() {
    return {
      async willSendResponse({ response, contextValue }) {
        if (response.body.kind !== 'single') return;
        const r = response.body.singleResult;
        r.extensions = {
          ...r.extensions,
          appelsSources: contextValue.appelsSources,
          ...(contextValue.avertissements.length ? { avertissements: contextValue.avertissements } : {}),
        };
      },
    };
  },
};

/**
 * @param {{ depot, sources, cheminSchema: string, horloge?: () => Date }} deps
 */
export async function creerServeur({ depot, sources, cheminSchema, horloge = () => new Date(), secret = null, sandbox = false }) {
  // Le schéma servi est exactement le contrat SDL versionné dans le dépôt
  const typeDefs = readFileSync(cheminSchema, 'utf8');
  const pubsub = new PubSub();
  const schema = makeExecutableSchema({ typeDefs, resolvers: creerResolveurs({ pubsub }) });

  const app = express();
  const httpServer = createServer(app);

  // Subscriptions : WebSocket (protocole graphql-transport-ws) sur le même chemin /graphql
  const wss = new WebSocketServer({ server: httpServer, path: '/graphql' });
  const nettoyageWs = useServer({
    schema,
    // Pas de cache DataLoader sur une connexion longue : les données doivent rester fraîches
    context: (ctx) => creerContexte({ depot, sources, horloge, cache: false, utilisateur: ctx.extra.utilisateur ?? null }),
    // Authentification à l'ouverture du WebSocket : jeton dans connectionParams ou dans l'URL (?token=)
    onConnect: (ctx) => {
      if (secret) {
        try {
          // La clé varie selon le client : « authorization » (client web) ou « Authorization » (Apollo Sandbox)
          const parametres = ctx.connectionParams ?? {};
          const entete = parametres.authorization ?? parametres.Authorization;
          ctx.extra.utilisateur = verifierJeton(secret, extraireJeton(entete, ctx.extra.request.url));
        } catch {
          return false;                                     // connexion refusée (code 4403)
        }
      }
      journal.info('Abonné WebSocket connecté', { utilisateur: ctx.extra.utilisateur?.sujet });
      return true;
    },
  }, wss);

  const apollo = new ApolloServer({
    schema,
    introspection: true,
    plugins: [
      ApolloServerPluginDrainHttpServer({ httpServer }),
      { async serverWillStart() { return { async drainServer() { await nettoyageWs.dispose(); } }; } },
      pluginExtensions,
      // Page d'accueil de GET /graphql : l'éditeur Apollo Sandbox intégré (démonstration, SANDBOX_GRAPHQL=true)
      // ou la page sobre de production. Le Sandbox se charge depuis le CDN d'Apollo (gratuit, sans compte) ;
      // les requêtes partent de la page vers ce même serveur, avec le jeton saisi dans l'onglet Headers.
      sandbox
        ? ApolloServerPluginLandingPageLocalDefault({ embed: true, includeCookies: false })
        : ApolloServerPluginLandingPageProductionDefault({ footer: false }),
    ],
    formatError: (erreur) => {
      if (!erreur.extensions?.code || erreur.extensions.code === 'INTERNAL_SERVER_ERROR') {
        journal.error('Erreur GraphQL inattendue', { erreur: erreur.message });
      }
      return erreur;
    },
  });
  await apollo.start();

  app.get('/health', async (_req, res) => {
    const base = await depot.disponible();
    // L'état des disjoncteurs est informatif : une source externe en panne ne rend pas ce service DOWN
    const circuits = Object.fromEntries(Object.entries(sources).map(([nom, s]) => [nom, s.etatCircuit?.() ?? 'FERME']));
    res.status(base ? 200 : 503).json({
      statut: base ? 'UP' : 'DOWN', service: 'dashboard-graphql', baseDeDonnees: base ? 'UP' : 'DOWN', depot: depot.nom, circuits,
    });
  });

  // Journal d'accès : chaque opération GraphQL est tracée avec son correlationId (suivi d'un workflow de bout en bout)
  app.use('/graphql', express.json({ limit: '1mb' }), (req, res, next) => {
    // Le correlationId est fixé ici, avant Apollo, pour être disponible dans le journal d'accès
    if (!req.get('x-correlation-id')) req.headers['x-correlation-id'] = randomUUID();
    const debut = process.hrtime.bigint();
    res.on('finish', () => {
      if (req.method !== 'POST') return;
      const operation = req.body?.operationName
        ?? (req.body?.query ?? '').match(/^\s*(query|mutation|subscription)?[^{]*\{\s*(\w+)/)?.slice(1).filter(Boolean).join(' ');
      journal.info(`GraphQL ${operation || '?'} -> ${res.statusCode}`, {
        correlationId: res.get('x-correlation-id'), dureeMs: Number((process.hrtime.bigint() - debut) / 1_000_000n),
      });
    });
    next();
  }, expressMiddleware(apollo, {
    context: async ({ req, res }) => {
      const correlationId = req.get('x-correlation-id') || randomUUID();
      res.set('x-correlation-id', correlationId);
      // Défense en profondeur : le JWT est revérifié ici, même derrière la Gateway
      const utilisateur = secret ? verifierJeton(secret, extraireJeton(req.get('authorization'))) : null;
      return creerContexte({ depot, sources, horloge, correlationId, utilisateur });
    },
  }));

  return {
    app, httpServer, pubsub, schema,
    async demarrer(port) {
      await new Promise((resoudre) => httpServer.listen(port, resoudre));
      return httpServer.address().port;
    },
    async arreter() {
      await apollo.stop();
      await new Promise((resoudre) => httpServer.close(resoudre));
    },
  };
}
