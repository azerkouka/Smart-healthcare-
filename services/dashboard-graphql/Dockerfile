# syntax=docker/dockerfile:1
# =============================================================================
# Service 3 : Tableau de bord médical et consolidation (GraphQL / Node.js)
#   docker build -f services/dashboard-graphql/Dockerfile .
# =============================================================================

# --- Étape 1 : dépendances de production uniquement (sans vitest) ---
FROM node:22-slim AS deps
WORKDIR /app
COPY services/dashboard-graphql/package.json services/dashboard-graphql/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

# --- Étape 2 : image d'exécution ---
FROM node:22-slim
ENV NODE_ENV=production \
    SCHEMA_PATH=/contracts/graphql/dashboard.graphql \
    PROTO_PATH=/contracts/grpc/telemetrie.proto
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY services/dashboard-graphql/package.json ./
COPY services/dashboard-graphql/src ./src
# Contrats partagés : le SDL servi et le .proto du client gRPC
COPY contracts/graphql /contracts/graphql
COPY contracts/grpc /contracts/grpc
USER node
EXPOSE 4000
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:4000/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "src/index.js"]
