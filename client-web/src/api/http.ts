// Appels HTTP vers la Gateway (même origine) : jeton JWT, corrélation, erreurs RFC 9457.
import { jetonCourant, signalerNonAuthentifie } from './jeton';

/** Erreur d'API lisible : titre et détail du « problem+json » renvoyé par les services. */
export class ErreurApi extends Error {
  constructor(
    public status: number,
    public titre: string,
    public detail?: string,
    public correlationId?: string,
  ) {
    super(detail ? `${titre} : ${detail}` : titre);
  }
}

/** Identifiant de corrélation généré par le navigateur : on le retrouve dans les journaux de chaque service. */
export function nouvelIdCorrelation(): string {
  const aleatoire = typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : Math.random().toString(16).slice(2) + Date.now().toString(16);
  return `web-${aleatoire}`;
}

interface Options {
  methode?: 'GET' | 'POST' | 'PATCH' | 'DELETE' | 'PUT';
  corps?: unknown;
  entetes?: Record<string, string>;
  signal?: AbortSignal;
}

export async function appeler<T>(chemin: string, { methode = 'GET', corps, entetes = {}, signal }: Options = {}): Promise<T> {
  const jeton = jetonCourant();
  let reponse: Response;
  try {
    reponse = await fetch(chemin, {
      method: methode,
      signal,
      headers: {
        Accept: 'application/json',
        'X-Correlation-Id': nouvelIdCorrelation(),
        ...(corps !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(jeton ? { Authorization: `Bearer ${jeton}` } : {}),
        ...entetes,
      },
      body: corps !== undefined ? JSON.stringify(corps) : undefined,
    });
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e;
    throw new ErreurApi(0, 'Plateforme injoignable', 'Vérifiez que la Gateway est démarrée');
  }

  if (reponse.status === 401 && jeton) signalerNonAuthentifie();     // jeton expiré : retour à la connexion
  if (reponse.status === 204) return undefined as T;

  const texte = await reponse.text();
  let donnees: any = null;
  try { donnees = texte ? JSON.parse(texte) : null; } catch { donnees = null; }

  if (!reponse.ok) {
    // RFC 9457 (title/detail) ou FastAPI ({detail}) ou message brut
    const titre = donnees?.title ?? `Erreur ${reponse.status}`;
    const detail = typeof donnees?.detail === 'string'
      ? donnees.detail
      : Array.isArray(donnees?.erreurs) ? donnees.erreurs.map((e: any) => `${e.champ} : ${e.message}`).join(' ; ')
      : Array.isArray(donnees?.detail) ? donnees.detail.map((e: any) => e.msg).join(' ; ') : undefined;
    throw new ErreurApi(reponse.status, titre, detail, donnees?.correlationId ?? reponse.headers.get('X-Correlation-Id') ?? undefined);
  }
  return donnees as T;
}

/** Message à afficher pour n'importe quelle erreur. */
export function messageErreur(e: unknown): string {
  if (e instanceof ErreurApi) return e.message;
  if (e instanceof Error) return e.message;
  return String(e);
}
