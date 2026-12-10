// API REST (contrat contracts/rest/teleconsultation.openapi.yaml).
// Toutes les routes vivent sous /teleconsultation : la Gateway transmet sans réécriture d'URL.
import express from 'express';
import { randomUUID } from 'node:crypto';
import { ErreurMetier } from './erreurs.js';
import { journal } from './journal.js';
import { accesRefuse, peutConsulter, peutPiloter, verifierJeton } from './identite.js';

const STATUTS_VALIDES = ['PLANIFIEE', 'EN_COURS', 'TERMINEE'];

function probleme(res, statut, code, titre, detail, correlationId) {
  res.status(statut).type('application/problem+json').json({
    type: `https://smart-healthcare.local/erreurs/${code.toLowerCase().replaceAll('_', '-')}`,
    title: titre, status: statut, detail, correlationId,
  });
}

const TITRES = { 400: 'Requête invalide', 401: 'Non authentifié', 403: 'Accès refusé', 404: 'Ressource introuvable', 409: 'Conflit' };

export function creerRoutes({ service, depot, constantes, salles, sourceConstantes, iaConfiguree, secret = null }) {
  const r = express.Router();
  // Toute fonction asynchrone qui échoue passe au gestionnaire d'erreurs
  const a = (f) => (req, res, next) => Promise.resolve(f(req, res)).catch(next);

  r.use((req, res, next) => {
    req.correlationId = req.get('x-correlation-id') || randomUUID();
    res.set('x-correlation-id', req.correlationId);
    // Journal d'accès avec corrélation (suivi d'un workflow de bout en bout)
    const debut = process.hrtime.bigint();
    res.on('finish', () => {
      if (req.path === '/health') return;
      journal.info(`${req.method} ${req.originalUrl} -> ${res.statusCode}`, {
        correlationId: req.correlationId, dureeMs: Number((process.hrtime.bigint() - debut) / 1_000_000n),
      });
    });
    next();
  });

  // Défense en profondeur : le JWT est revérifié ici, même derrière la Gateway (sauf /health)
  r.use((req, _res, next) => {
    if (!secret || req.path === '/health') return next();
    try {
      const entete = req.get('authorization') ?? '';
      req.utilisateur = verifierJeton(secret, entete.toLowerCase().startsWith('bearer ') ? entete.slice(7).trim() : null);
      next();
    } catch (e) {
      next(e);
    }
  });
  const exigerRoles = (req, ...roles) => {
    if (req.utilisateur && !roles.includes(req.utilisateur.role)) throw accesRefuse(`Action réservée aux rôles ${roles.join(', ')}`);
  };

  r.get('/health', a(async (_req, res) => {
    const base = await depot.disponible();
    res.status(base ? 200 : 503).json({
      statut: base ? 'UP' : 'DOWN', service: 'teleconsultation', baseDeDonnees: base ? 'UP' : 'DOWN',
      sourceConstantes, iaLocale: iaConfiguree ? 'CONFIGUREE' : 'NON_CONFIGUREE',
      sallesActives: salles.nombreSalles(), fluxConstantes: constantes.nombreFlux(),
    });
  }));

  r.post('/api/teleconsultations', express.json({ limit: '64kb' }), a(async (req, res) => {
    exigerRoles(req, 'MEDECIN', 'ADMIN', 'SYSTEME');
    const { tlc, creee } = await service.creer(req.body, req.get('idempotency-key') || null);
    if (!creee) res.set('x-idempotence', 'rejouee');                      // en-têtes AVANT l'envoi
    res.status(201).location(`/teleconsultation/api/teleconsultations/${tlc.id}`).json(service.vue(tlc));
  }));

  r.get('/api/teleconsultations', a(async (req, res) => {
    const { patientId, patientIds, medecinId, statut } = req.query;
    if (statut && !STATUTS_VALIDES.includes(statut)) throw new ErreurMetier(400, 'REQUETE_INVALIDE', `statut doit valoir ${STATUTS_VALIDES.join(', ')}`);
    let lot = [patientId, ...String(patientIds ?? '').split(',')].map((x) => (x ?? '').trim()).filter(Boolean);
    let filtreMedecin = medecinId || null;
    const u = req.utilisateur;
    if (u?.role === 'PATIENT') {                  // un patient ne voit que SES téléconsultations
      if (lot.some((p) => p !== u.id)) throw accesRefuse('Un patient ne peut consulter que ses propres téléconsultations');
      lot = [u.id];
    } else if (u?.role === 'MEDECIN') {           // un médecin, celles qui lui sont attribuées
      if (filtreMedecin && filtreMedecin !== u.id) throw accesRefuse('Un médecin ne consulte que ses propres téléconsultations');
      filtreMedecin = u.id;
    }
    if (lot.length > 500) throw new ErreurMetier(400, 'REQUETE_INVALIDE', '500 patients maximum par lot');
    const liste = await service.lister({ patientIds: lot, medecinId: filtreMedecin, statut: statut || null });
    res.json(liste.map(service.vue));
  }));

  r.get('/api/teleconsultations/:id', a(async (req, res) => {
    const tlc = await service.obtenir(req.params.id);
    if (!peutConsulter(req.utilisateur, tlc)) throw accesRefuse('Vous ne participez pas à cette téléconsultation');
    res.json(service.vue(tlc));
  }));
  const exigerPilotage = async (req) => {
    const tlc = await service.obtenir(req.params.id);
    if (!peutPiloter(req.utilisateur, tlc)) throw accesRefuse('Réservé au médecin attribué à cette téléconsultation');
  };

  r.post('/api/teleconsultations/:id/terminer', express.json({ limit: '64kb' }), a(async (req, res) => {
    await exigerPilotage(req);
    // Corrélation transmise au webhook seulement si l'appelant l'a fournie ; sinon, celle du workflow
    res.json(service.vue(await service.terminer(req.params.id, req.body, req.get('x-correlation-id') || null)));
  }));

  r.post('/api/teleconsultations/:id/brouillon-compte-rendu', express.json({ limit: '64kb' }), a(async (req, res) => {
    await exigerPilotage(req);
    res.json(await service.brouillon(req.params.id, req.body?.notes));
  }));

  r.use((req, res) => probleme(res, 404, 'RESSOURCE_INTROUVABLE', 'Ressource introuvable', `Aucune route ne correspond à ${req.method} ${req.originalUrl}`, req.correlationId));

  // Gestionnaire d'erreurs : tout devient un problème RFC 9457
  // eslint-disable-next-line no-unused-vars
  r.use((err, req, res, _next) => {
    if (err instanceof ErreurMetier) {
      return probleme(res, err.statut, err.code, TITRES[err.statut] ?? 'Erreur', err.message, req.correlationId);
    }
    if (err.type === 'entity.parse.failed') {
      return probleme(res, 400, 'REQUETE_INVALIDE', 'Requête invalide', 'Corps JSON mal formé', req.correlationId);
    }
    console.error(err);
    return probleme(res, 500, 'ERREUR_INTERNE', 'Erreur interne', 'Une erreur inattendue est survenue', req.correlationId);
  });
  return r;
}
