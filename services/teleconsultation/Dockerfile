# syntax=docker/dockerfile:1
# =============================================================================
# Service 5 : Téléconsultation (REST + signalisation WebRTC Socket.IO + brouillon IA locale)
#   docker build -f services/teleconsultation/Dockerfile .
# =============================================================================
FROM node:22-slim AS deps
WORKDIR /app
COPY services/teleconsultation/package.json services/teleconsultation/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

FROM node:22-slim
ENV NODE_ENV=production PROTO_PATH=/contracts/grpc/telemetrie.proto
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY services/teleconsultation/package.json ./
COPY services/teleconsultation/src ./src
COPY contracts/grpc /contracts/grpc
USER node
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/teleconsultation/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "src/index.js"]
