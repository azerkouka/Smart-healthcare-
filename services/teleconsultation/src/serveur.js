// Assemblage : Express (REST) + Socket.IO (signalisation, constantes, notifications) sur un même port.
import { createServer } from 'node:http';
import express from 'express';
import { creerRoutes } from './routes.js';
import { creerRegistreSalles } from './salles.js';
import { creerServiceTeleconsultations } from './service.js';
import { brancherTempsReel } from './temps-reel.js';

/**
 * @param {object} deps dépôt, gestionnaire de constantes, service de brouillon, webhook, configuration
 */
export function creerServeur({ depot, constantes, brouillons, webhook, iceServers, urlPublique, sourceConstantes, iaConfiguree, horloge, secret = null }) {
  const salles = creerRegistreSalles();
  const service = creerServiceTeleconsultations({ depot, constantes, brouillons, webhook, horloge, urlPublique });

  const app = express();
  app.disable('x-powered-by');
  app.use('/teleconsultation', creerRoutes({ service, depot, constantes, salles, sourceConstantes, iaConfiguree, secret }));

  const httpServer = createServer(app);
  const io = brancherTempsReel(httpServer, { service, salles, constantes, iceServers, secret });

  return {
    app, httpServer, io, service, salles,
    async demarrer(port) {
      await new Promise((ok) => httpServer.listen(port, ok));
      return httpServer.address().port;
    },
    async arreter() {
      io.close();
      await new Promise((ok) => httpServer.close(() => ok()));
    },
  };
}
