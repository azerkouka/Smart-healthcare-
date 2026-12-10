// Identité et droits d'accès des utilisateurs du service de téléconsultation.
//
// Avec JWT_SECRET (cas normal, phase 8) : l'identité vient UNIQUEMENT du JWT vérifié. Pour
// Socket.IO, il est passé dans la poignée de main (`auth.token`) ou dans l'URL (`?token=`, que
// la Gateway contrôle). Le rôle et l'identifiant ne sont jamais déclarés par le client.
// Sans JWT_SECRET (développement, tests historiques) : le client déclare `{ role, id }`.
import jwt from 'jsonwebtoken';
import { ErreurMetier } from './erreurs.js';

const AUDIENCE = 'smart-healthcare';
const EMETTEURS = ['smart-healthcare-auth', 'smart-healthcare-service'];
const FORMATS = { MEDECIN: /^M\d{3,6}$/, PATIENT: /^P\d{3,6}$/ };

const nonAuthentifie = (message) => new ErreurMetier(401, 'NON_AUTHENTIFIE', message);
export const accesRefuse = (message) => new ErreurMetier(403, 'NON_AUTORISE', message);

/** JWT vérifié → { role, id, sujet } (id = patientId ou medecinId, null pour ADMIN et SYSTEME). */
export function verifierJeton(secret, jeton) {
  if (!jeton) throw nonAuthentifie('Jeton JWT absent');
  let c;
  try {
    c = jwt.verify(jeton, secret, { algorithms: ['HS256'], audience: AUDIENCE, issuer: EMETTEURS, clockTolerance: 30 });
  } catch (e) {
    throw nonAuthentifie(e.name === 'TokenExpiredError' ? 'Jeton expiré' : 'Jeton invalide');
  }
  return { role: c.role, id: c.patientId ?? c.medecinId ?? null, sujet: c.sub };
}

/** Identité d'une connexion Socket.IO. */
export function identifier(handshake, secret = null) {
  if (secret) {
    const jeton = handshake.auth?.token ?? handshake.query?.token;
    const u = verifierJeton(secret, jeton);
    if (!['MEDECIN', 'PATIENT'].includes(u.role) || !u.id) {
      throw accesRefuse('Seuls un médecin et un patient participent à une téléconsultation');
    }
    return u;
  }
  // Mode développement (sans secret) : identité déclarée, format contrôlé
  const source = { ...(handshake.query ?? {}), ...(handshake.auth ?? {}) };
  const role = String(source.role ?? '').toUpperCase();
  const id = String(source.id ?? '');
  if (!FORMATS[role] || !FORMATS[role].test(id)) {
    throw nonAuthentifie('Identité absente ou invalide (rôle MEDECIN ou PATIENT et identifiant attendus)');
  }
  return { role, id };
}

/** Un participant ne peut entrer que dans SA téléconsultation (le patient concerné ou le médecin attribué). */
export function autoriseDans(identite, tlc) {
  return (identite.role === 'PATIENT' && identite.id === tlc.patientId)
    || (identite.role === 'MEDECIN' && identite.id === tlc.medecinId);
}

/** Lecture d'une téléconsultation : ses participants, l'administrateur et les services. */
export function peutConsulter(u, tlc) {
  return !u || ['ADMIN', 'SYSTEME'].includes(u.role) || autoriseDans(u, tlc);
}

/** Terminer, ou demander un brouillon : le médecin attribué (ou un service et l'administrateur). */
export function peutPiloter(u, tlc) {
  return !u || ['ADMIN', 'SYSTEME'].includes(u.role) || (u.role === 'MEDECIN' && u.id === tlc.medecinId);
}

/** Jeton de service (SYSTEME, 5 min) pour les appels sortants (gRPC, webhook). Mis en cache. */
export function fournisseurJetonService(secret, nomService) {
  if (!secret) return () => null;
  let cache = { jeton: null, expire: 0 };
  return () => {
    if (Date.now() > cache.expire - 60_000) {
      cache = {
        jeton: jwt.sign({ role: 'SYSTEME' }, secret, { algorithm: 'HS256', audience: AUDIENCE,
          issuer: 'smart-healthcare-service', subject: `service:${nomService}`, expiresIn: '5m' }),
        expire: Date.now() + 5 * 60_000,
      };
    }
    return cache.jeton;
  };
}
