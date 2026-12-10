// Outils de test : serveur complet en mémoire, source de constantes pilotable, serveurs HTTP factices.
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { io as ioClient } from 'socket.io-client';
import YAML from 'yaml';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { creerDepotMemoire } from '../src/depot/memoire.js';
import { creerGestionnaireConstantes } from '../src/constantes/gestionnaire.js';
import { creerServiceBrouillon } from '../src/brouillon/redaction.js';
import { creerWebhook } from '../src/webhook.js';
import { creerServeur } from '../src/serveur.js';

const ici = path.dirname(fileURLToPath(import.meta.url));
export const CONTRATS = path.resolve(ici, '..', '..', '..', 'contracts');

/** Source de constantes pilotée par le test : `pousser(patientId, valeurs)` émet une mesure. */
export function sourcePilotee(nom = 'grpc') {
  const abonnes = new Map();
  return {
    nom,
    abonnes,
    suivre(patientId, surMesure, surErreur) {
      abonnes.set(patientId, { surMesure, surErreur });
      return () => abonnes.delete(patientId);
    },
    pousser(patientId, valeurs = {}) {
      abonnes.get(patientId)?.surMesure({
        patientId, horodatage: new Date().toISOString(), frequenceCardiaque: 88, spo2: 93, frequenceRespiratoire: 22,
        temperature: 37.9, tensionSystolique: 130, tensionDiastolique: 80, scoreNews2: 5, niveauRisque: 'ORANGE', source: nom, ...valeurs,
      });
    },
    tomber(patientId) { abonnes.get(patientId)?.surErreur(Object.assign(new Error('UNAVAILABLE'), { details: 'connexion refusée' })); },
  };
}

/** Serveur HTTP factice : enregistre les requêtes et répond via `repondre(req, corps)`. */
export async function serveurFactice(repondre) {
  const requetes = [];
  const srv = createServer((req, res) => {
    let corps = '';
    req.on('data', (c) => { corps += c; });
    req.on('end', async () => {
      const entree = { methode: req.method, url: req.url, entetes: req.headers, corps: corps ? JSON.parse(corps) : null };
      requetes.push(entree);
      const { statut = 200, json } = await repondre(entree, requetes.length);
      res.writeHead(statut, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(json ?? {}));
    });
  });
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  return { url: `http://127.0.0.1:${srv.address().port}`, requetes, fermer: () => new Promise((ok) => srv.close(ok)) };
}

export async function demarrer({ redacteurIa = null, urlWebhook = null, secret = null } = {}) {
  const depot = creerDepotMemoire();
  await depot.initialiser({ donneesDemo: true, maintenant: new Date() });
  const source = sourcePilotee('grpc');
  const simulateur = sourcePilotee('simulator');
  const constantes = creerGestionnaireConstantes({ sourcePrincipale: source, simulateur, reessaiMs: 200 });
  const serveur = creerServeur({
    depot, constantes, brouillons: creerServiceBrouillon({ redacteurIa }),
    webhook: creerWebhook({ url: urlWebhook, delaiBaseMs: 20 }),
    iceServers: [{ urls: 'stun:stun.l.google.com:19302' }], urlPublique: 'http://localhost:8080',
    sourceConstantes: 'grpc', iaConfiguree: Boolean(redacteurIa), secret,
  });
  const port = await serveur.demarrer(0);
  const base = `http://127.0.0.1:${port}`;
  const sockets = [];

  const api = async (methode, chemin, corps, entetes = {}) => {
    const r = await fetch(`${base}/teleconsultation${chemin}`, {
      method: methode, headers: { 'Content-Type': 'application/json', ...entetes }, body: corps ? JSON.stringify(corps) : undefined,
    });
    return { statut: r.status, entetes: r.headers, corps: await r.json().catch(() => null) };
  };

  /** Connexion Socket.IO identifiée (mode développement : rôle et id dans la poignée de main). */
  const connecter = (namespace, role, id, auth = { role, id }) => {
    const s = ioClient(`${base}${namespace}`, { path: '/teleconsultation/socket.io', auth, transports: ['websocket'], forceNew: true });
    sockets.push(s);
    return s;
  };

  return {
    serveur, depot, source, simulateur, constantes, base, api, connecter,
    async arreter() { sockets.forEach((s) => s.close()); await serveur.arreter(); },
  };
}

/** Attend le prochain événement `nom` sur un socket (avec délai maximal). */
export const evenement = (socket, nom, delaiMs = 2000) => new Promise((ok, ko) => {
  const t = setTimeout(() => ko(new Error(`événement « ${nom} » non reçu en ${delaiMs} ms`)), delaiMs);
  socket.once(nom, (p) => { clearTimeout(t); ok(p); });
});

export const rejoindre = (socket, teleconsultationId) => new Promise((ok) => socket.emit('join', { teleconsultationId }, ok));

// --- Validation contre les contrats (OpenAPI et AsyncAPI) ---------------------------------------
const ajv = addFormats(new Ajv2020({ strict: false, allErrors: true }));
ajv.addSchema(YAML.parse(readFileSync(path.join(CONTRATS, 'rest', 'teleconsultation.openapi.yaml'), 'utf8')), 'https://contrats.smart-healthcare.local/openapi');
ajv.addSchema(YAML.parse(readFileSync(path.join(CONTRATS, 'asyncapi', 'teleconsultation.asyncapi.yaml'), 'utf8')), 'https://contrats.smart-healthcare.local/asyncapi');

export function conformeOpenApi(nomSchema, donnees) {
  const valider = ajv.getSchema(`https://contrats.smart-healthcare.local/openapi#/components/schemas/${nomSchema}`);
  if (!valider(donnees)) throw new Error(`Non conforme à ${nomSchema} : ${ajv.errorsText(valider.errors)}`);
}

export function conformeAsyncApi(nomMessage, donnees) {
  const valider = ajv.getSchema(`https://contrats.smart-healthcare.local/asyncapi#/components/messages/${nomMessage}/payload`);
  if (!valider(donnees)) throw new Error(`Non conforme au message ${nomMessage} : ${ajv.errorsText(valider.errors)}`);
}

export const OPENAPI = YAML.parse(readFileSync(path.join(CONTRATS, 'rest', 'teleconsultation.openapi.yaml'), 'utf8'));
