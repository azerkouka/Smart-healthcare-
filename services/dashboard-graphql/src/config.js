// Configuration par variables d'environnement.
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ici = path.dirname(fileURLToPath(import.meta.url));
const contrats = path.resolve(ici, '..', '..', '..', 'contracts');

export function lireConfig(env = process.env) {
  return {
    port: Number(env.PORT ?? 4000),
    // Absente : dépôt en mémoire (lancement isolé, tests)
    databaseUrl: env.DATABASE_URL || null,
    donneesDemo: (env.DEMO_DONNEES ?? 'true') === 'true',
    // Contrats partagés : en Docker, montés sous /contracts
    cheminSchema: env.SCHEMA_PATH ?? path.join(contrats, 'graphql', 'dashboard.graphql'),
    cheminProto: env.PROTO_PATH ?? path.join(contrats, 'grpc', 'telemetrie.proto'),
    // Sources consolidées
    telemetrieAddr: env.TELEMETRIE_ADDR ?? 'localhost:50051',
    portailUrl: env.PORTAIL_URL ?? 'http://localhost:8082',
    teleconsultationUrl: env.TELECONSULTATION_URL ?? 'http://localhost:3000',
    delaiSourcesMs: Number(env.DELAI_SOURCES_MS ?? 2500),
    // Durée pendant laquelle une source en échec est court-circuitée (disjoncteur ouvert)
    pauseDisjoncteurMs: Number(env.PAUSE_DISJONCTEUR_MS ?? 30000),
    niveauLog: env.LOG_LEVEL ?? 'info',
    // Secret JWT partagé : absent = authentification désactivée (développement)
    jwtSecret: env.JWT_SECRET || null,
    // Éditeur Apollo Sandbox sur GET /graphql (démonstration) ; sinon page d'accueil de production
    sandbox: (env.SANDBOX_GRAPHQL ?? 'false') === 'true',
  };
}
