// GraphQL (service 3) : requêtes HTTP POST /graphql et subscriptions WebSocket (protocole graphql-ws).
import { createClient, type Client } from 'graphql-ws';
import { ErreurApi, appeler } from './http';
import { jetonCourant } from './jeton';

export interface ReponseGraphQL<T> {
  data: T;
  /** Le tableau de bord signale ici les sources indisponibles (dégradation gracieuse) */
  avertissements: string[];
}

export async function requeteGraphQL<T>(query: string, variables: Record<string, unknown> = {}): Promise<ReponseGraphQL<T>> {
  const r = await appeler<{ data?: T; errors?: { message: string; extensions?: { code?: string } }[]; extensions?: any }>(
    '/graphql', { methode: 'POST', corps: { query, variables } },
  );
  if (r.errors?.length && !r.data) {
    const e = r.errors[0];
    const status = e.extensions?.code === 'FORBIDDEN' ? 403 : e.extensions?.code === 'UNAUTHENTICATED' ? 401 : 400;
    throw new ErreurApi(status, 'Erreur GraphQL', r.errors.map((x) => x.message).join(' ; '));
  }
  const avertissements: string[] = [
    ...(r.extensions?.avertissements ?? []).map((a: any) => (typeof a === 'string' ? a : a.message ?? JSON.stringify(a))),
    ...(r.errors ?? []).map((e) => e.message),                // erreurs partielles : données présentes malgré tout
  ];
  return { data: r.data as T, avertissements };
}

/** URL WebSocket de même origine (ws:// ou wss:// selon la page). */
export function urlWebSocket(chemin: string): string {
  const { protocol, host } = window.location;
  return `${protocol === 'https:' ? 'wss' : 'ws'}://${host}${chemin}`;
}

/**
 * Client graphql-ws. Le jeton passe dans l'URL (?token=) pour la Gateway, qui ne voit pas les
 * connectionParams, et dans connectionParams pour le service lui-même.
 */
export function creerClientAbonnements(surEtat?: (etat: 'connecte' | 'deconnecte') => void): Client {
  const jeton = jetonCourant() ?? '';
  return createClient({
    url: urlWebSocket(`/graphql?token=${encodeURIComponent(jeton)}`),
    connectionParams: { authorization: `Bearer ${jeton}` },
    lazy: false,
    retryAttempts: Infinity,
    shouldRetry: () => true,
    retryWait: async (essai) => new Promise((ok) => setTimeout(ok, Math.min(1000 * 2 ** essai, 10_000))),
    on: {
      connected: () => surEtat?.('connecte'),
      closed: () => surEtat?.('deconnecte'),
    },
  });
}
