// Santé de la plateforme : l'orchestrateur interroge le /health de chaque service (et grpc.health.v1).
import { appeler } from '../../api/http';
import { fHeure } from '../../api/format';
import type { SanteService } from '../../api/types';
import { BandeauErreur, Chargement } from '../../composants/Etats';
import { PastilleStatut } from '../../composants/Pastilles';
import { useChargement } from '../../hooks/useChargement';

interface Sante { statutGlobal: string; services: SanteService[]; verifieLe: string; gateway: string }

async function charger(): Promise<Sante> {
  const [plateforme, gateway] = await Promise.all([
    appeler<{ statutGlobal: string; services: SanteService[] }>('/orchestrator/sante'),
    appeler<{ statut?: string; status?: string }>('/health').then((r) => r.statut ?? r.status ?? 'UP').catch(() => 'DOWN'),
  ]);
  return { ...plateforme, gateway, verifieLe: new Date().toISOString() };
}

/** Résumé lisible des détails renvoyés par chaque /health (base de données, IA, sources…). */
function details(s: SanteService): string {
  const d = s.details ?? {};
  const morceaux = Object.entries(d)
    .filter(([k, v]) => !['statut', 'status', 'service'].includes(k) && (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'))
    .map(([k, v]) => `${k} : ${v}`);
  if (s.erreur) morceaux.unshift(s.erreur);
  return morceaux.join(' · ') || '—';
}

export default function SantePlateforme() {
  const sante = useChargement(charger, [], 10_000);
  const s = sante.donnees;
  return (
    <>
      <div className="titre-page">
        <div><h1>Santé de la plateforme</h1><p>Vérification des endpoints /health de chaque service, toutes les 10 s</p></div>
        <div className="ligne">
          {s && <PastilleStatut statut={s.statutGlobal} libelle={s.statutGlobal === 'UP' ? 'Plateforme opérationnelle' : 'Plateforme dégradée'} />}
          <button className="bouton petit" onClick={() => void sante.recharger()}>Vérifier maintenant</button>
        </div>
      </div>
      <BandeauErreur message={sante.erreur} />
      {sante.enCours && !s ? <Chargement /> : s && (
        <section className="carte">
          <div className="defilement">
            <table>
              <thead><tr><th>Service</th><th>Protocole</th><th>Statut</th><th className="nombre">Latence</th><th>Détails</th></tr></thead>
              <tbody>
                <tr className={`lisere ${s.gateway === 'UP' ? 'VERT' : 'ROUGE'}`}>
                  <td><strong>gateway</strong> <span className="discret">(Nginx)</span></td><td>HTTP · WebSocket · SSE</td>
                  <td><PastilleStatut statut={s.gateway === 'UP' ? 'UP' : 'DOWN'} /></td><td className="nombre">—</td><td className="discret">point d'entrée unique, contrôle JWT</td>
                </tr>
                {s.services.map((x) => (
                  <tr key={x.service} className={`lisere ${x.statut === 'UP' ? 'VERT' : x.statut === 'DEGRADED' ? 'ORANGE' : 'ROUGE'}`}>
                    <td><strong>{x.service}</strong></td>
                    <td>{x.protocole}</td>
                    <td><PastilleStatut statut={x.statut} /></td>
                    <td className="nombre">{x.latenceMs != null ? `${x.latenceMs} ms` : '—'}</td>
                    <td className="discret" style={{ maxWidth: 420 }}>{details(x)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="discret" style={{ marginTop: '0.75rem' }}>Dernière vérification : {fHeure(s.verifieLe)}</p>
        </section>
      )}
    </>
  );
}
