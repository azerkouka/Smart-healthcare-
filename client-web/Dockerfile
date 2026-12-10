# syntax=docker/dockerfile:1
# =============================================================================
# Client web React (Vite) : construit en fichiers statiques, servi par Nginx.
# La Gateway relaie « / » vers ce conteneur : le navigateur reste sur une seule origine.
#   docker build -t smart-healthcare/client-web client-web
# =============================================================================
FROM node:24-slim AS construction
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY tsconfig.json vite.config.ts index.html ./
COPY public ./public
COPY src ./src
# Vérification des types puis build de production
RUN npm run build

FROM nginx:1.30.8-alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=construction /app/dist /usr/share/nginx/html
EXPOSE 80
HEALTHCHECK --interval=10s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1/sante-client || exit 1
