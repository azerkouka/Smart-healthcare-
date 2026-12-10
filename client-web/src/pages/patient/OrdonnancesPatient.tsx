// Ordonnances du patient, de la plus récente à la plus ancienne.
import { appeler } from '../../api/http';
import { useSession } from '../../api/session';
import { fDate } from '../../api/format';
import type { Ordonnance, Page } from '../../api/types';
import { BandeauErreur, Chargement, Vide } from '../../composants/Etats';
import { useChargement } from '../../hooks/useChargement';

export default function OrdonnancesPatient() {
  const { utilisateur } = useSession();
  const ordonnances = useChargement(
    () => appeler<Page<Ordonnance>>(`/api/patients/${utilisateur?.patientId}/ordonnances?taille=50`), [utilisateur?.patientId],
  );
  return (
    <>
      <div className="titre-page"><div><h1>Mes ordonnances</h1><p>Prescriptions de vos médecins</p></div></div>
      <BandeauErreur message={ordonnances.erreur} />
      {ordonnances.enCours && !ordonnances.donnees ? <Chargement /> : !ordonnances.donnees?.elements.length ? <Vide>Aucune ordonnance.</Vide> : (
        <div className="grille-2">
          {ordonnances.donnees.elements.map((o) => (
            <article className="carte" key={o.id}>
              <div className="carte-entete">
                <div>
                  <h2>Ordonnance du {fDate(o.date)}</h2>
                  <p className="discret">{o.id} · {o.medecinNom ?? o.medecinId}</p>
                </div>
                {o.renouvelable && <span className="etiquette">Renouvelable</span>}
              </div>
              <div className="defilement">
                <table>
                  <thead><tr><th>Médicament</th><th>Posologie</th><th className="nombre">Durée</th></tr></thead>
                  <tbody>
                    {o.lignes.map((l, i) => (
                      <tr key={i}><td><strong>{l.medicament}</strong></td><td>{l.posologie}</td><td className="nombre">{l.dureeJours ? `${l.dureeJours} j` : '—'}</td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </article>
          ))}
        </div>
      )}
    </>
  );
}
