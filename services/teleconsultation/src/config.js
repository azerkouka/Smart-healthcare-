// Configuration par variables d'environnement.
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ici = path.dirname(fileURLToPath(import.meta.url));

export function lireConfig(env = process.env) {
  const iceServers = [{ urls: env.STUN_URL ?? 'stun:stun.l.google.com:19302' }];
  // TURN (coturn) optionnel : nécessaire seulement si les deux navigateurs sont derrière des NAT stricts
  if (env.TURN_URL) {
    iceServers.push({ urls: env.TURN_URL, username: env.TURN_USERNAME ?? '', credential: env.TURN_CREDENTIAL ?? '' });
  }
  return {
    port: Number(env.PORT ?? 3000),
    databaseUrl: env.DATABASE_URL || null,                 // absente : dépôt en mémoire
    donneesDemo: (env.DEMO_DONNEES ?? 'true') === 'true',
    urlPublique: env.URL_PUBLIQUE ?? 'http://localhost:8080',
    iceServers,
    // Constantes pendant l'appel : flux gRPC du service 4, ou simulateur de repli
    sourceConstantes: env.VITALS_SOURCE ?? 'grpc',
    telemetrieAddr: env.TELEMETRIE_ADDR ?? 'localhost:50051',
    cheminProto: env.PROTO_PATH ?? path.resolve(ici, '..', '..', '..', 'contracts', 'grpc', 'telemetrie.proto'),
    // Webhook de fin d'appel vers l'orchestrateur (workflow B)
    urlCallbackOrchestrateur: env.ORCHESTRATEUR_CALLBACK_URL || null,
    // IA locale (Ollama) pour le brouillon de compte rendu
    ollamaUrl: env.OLLAMA_URL || null,                      // absente : brouillon par modèle de texte
    ollamaModele: env.OLLAMA_MODELE ?? 'qwen2.5:3b',
    ollamaDelaiMs: Number(env.OLLAMA_DELAI_MS ?? 90000),
    niveauLog: env.LOG_LEVEL ?? 'info',
    // Secret JWT partagé : absent = authentification désactivée (développement)
    jwtSecret: env.JWT_SECRET || null,
  };
}
