import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// En développement (npm run dev, port 5173), toutes les API passent par la Gateway Nginx :
// le navigateur reste sur une seule origine, exactement comme en production (client servi par la Gateway).
const gateway = process.env.GATEWAY_URL ?? 'http://localhost:8080';
const versGateway = { target: gateway, changeOrigin: false };

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/auth': versGateway,
      '/api': versGateway,
      '/soap': versGateway,
      '/orchestrator': versGateway,
      '/graphql': { ...versGateway, ws: true },                 // subscriptions graphql-ws
      '/teleconsultation': { ...versGateway, ws: true },        // REST + SignalR (WebSocket)
      '/health': versGateway,
    },
  },
  build: { outDir: 'dist', sourcemap: false, chunkSizeWarningLimit: 800 },
});
