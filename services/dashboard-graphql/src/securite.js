// Authentification et autorisation du tableau de bord (défense en profondeur : le jeton est
// revérifié ici, même derrière la Gateway). Sans JWT_SECRET, l'authentification est désactivée.
import jwt from 'jsonwebtoken';
import { GraphQLError } from 'graphql';

const AUDIENCE = 'smart-healthcare';
const EMETTEURS = ['smart-healthcare-auth', 'smart-healthcare-service'];

export const nonAuthentifie = (message) =>
  new GraphQLError(message, { extensions: { code: 'UNAUTHENTICATED', http: { status: 401 } } });
const accesRefuse = (message) => new GraphQLError(message, { extensions: { code: 'FORBIDDEN' } });

/** Vérifie un jeton et retourne l'utilisateur { sujet, role, patientId, medecinId }. */
export function verifierJeton(secret, jeton) {
  if (!jeton) throw nonAuthentifie('Jeton JWT absent');
  try {
    const c = jwt.verify(jeton, secret, { algorithms: ['HS256'], audience: AUDIENCE, issuer: EMETTEURS, clockTolerance: 30 });
    return { sujet: c.sub, role: c.role, patientId: c.patientId ?? null, medecinId: c.medecinId ?? null };
  } catch (e) {
    throw nonAuthentifie(e.name === 'TokenExpiredError' ? 'Jeton expiré' : 'Jeton invalide');
  }
}

/** Jeton extrait d'un en-tête « Bearer … », ou du paramètre ?token= (WebSocket du navigateur). */
export function extraireJeton(entete, url) {
  if (entete?.toLowerCase().startsWith('bearer ')) return entete.slice(7).trim();
  if (url) return new URL(url, 'http://x').searchParams.get('token');
  return null;
}

/** Jeton de service (rôle SYSTEME, 5 min) pour appeler les autres services. Mis en cache jusqu'à 1 min de son expiration. */
export function fournisseurJetonService(secret, nomService) {
  if (!secret) return () => null;
  let cache = { jeton: null, expire: 0 };
  return () => {
    if (Date.now() > cache.expire - 60_000) {
      cache = {
        jeton: jwt.sign({ role: 'SYSTEME' }, secret, { algorithm: 'HS256', audience: AUDIENCE, issuer: 'smart-healthcare-service',
          subject: `service:${nomService}`, expiresIn: '5m' }),
        expire: Date.now() + 5 * 60_000,
      };
    }
    return cache.jeton;
  };
}

// --- Règles d'accès (sans effet si l'authentification est désactivée : utilisateur null) ---------
export function exigerRoles(ctx, ...roles) {
  if (ctx.utilisateur && !roles.includes(ctx.utilisateur.role)) {
    throw accesRefuse(`Action réservée aux rôles ${roles.join(', ')}`);
  }
}

export function exigerAccesPatient(ctx, patientId) {
  if (ctx.utilisateur?.role === 'PATIENT' && ctx.utilisateur.patientId !== patientId) {
    throw accesRefuse('Un patient ne peut accéder qu\'à son propre dossier');
  }
}
