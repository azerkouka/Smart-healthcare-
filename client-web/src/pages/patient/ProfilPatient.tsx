// Profil patient : état civil (lecture seule, il relève du DPI) et coordonnées modifiables (PATCH).
import { useEffect, useState, type FormEvent } from 'react';
import { appeler, messageErreur } from '../../api/http';
import { useSession } from '../../api/session';
import { fDate } from '../../api/format';
import type { Profil } from '../../api/types';
import { BandeauErreur, Chargement } from '../../composants/Etats';
import { useChargement } from '../../hooks/useChargement';

const CHAMPS: { cle: keyof Profil; libelle: string; type?: string; autoComplete?: string }[] = [
  { cle: 'telephone', libelle: 'Téléphone', type: 'tel', autoComplete: 'tel' },
  { cle: 'email', libelle: 'E-mail', type: 'email', autoComplete: 'email' },
  { cle: 'adresse', libelle: 'Adresse', autoComplete: 'street-address' },
  { cle: 'ville', libelle: 'Ville', autoComplete: 'address-level2' },
  { cle: 'contactUrgenceNom', libelle: 'Contact d\'urgence' },
  { cle: 'contactUrgenceTelephone', libelle: 'Téléphone du contact d\'urgence', type: 'tel' },
];

export default function ProfilPatient() {
  const { utilisateur } = useSession();
  const chemin = `/api/patients/${utilisateur?.patientId}/profil`;
  const profil = useChargement(() => appeler<Profil>(chemin), [chemin]);
  const [formulaire, setFormulaire] = useState<Partial<Profil>>({});
  const [message, setMessage] = useState<{ type: 'succes' | 'erreur'; texte: string } | null>(null);
  const [envoi, setEnvoi] = useState(false);

  useEffect(() => { if (profil.donnees) setFormulaire(profil.donnees); }, [profil.donnees]);

  async function enregistrer(e: FormEvent) {
    e.preventDefault();
    if (!profil.donnees) return;
    // On n'envoie que les champs modifiés
    const modifications = Object.fromEntries(
      CHAMPS.map((c) => c.cle).filter((k) => (formulaire[k] ?? '') !== (profil.donnees![k] ?? '')).map((k) => [k, formulaire[k]]),
    );
    if (!Object.keys(modifications).length) { setMessage({ type: 'succes', texte: 'Aucune modification.' }); return; }
    setEnvoi(true);
    try {
      const maj = await appeler<Profil>(chemin, { methode: 'PATCH', corps: modifications });
      profil.definir(() => maj);
      setMessage({ type: 'succes', texte: 'Coordonnées enregistrées.' });
    } catch (e2) {
      setMessage({ type: 'erreur', texte: messageErreur(e2) });
    } finally {
      setEnvoi(false);
    }
  }

  if (profil.enCours && !profil.donnees) return <Chargement />;
  const p = profil.donnees;
  return (
    <>
      <div className="titre-page"><div><h1>Mon profil</h1><p>Dossier {utilisateur?.patientId}</p></div></div>
      <BandeauErreur message={profil.erreur} />
      {p && (
        <div className="grille-2">
          <section className="carte">
            <h2>État civil</h2>
            <dl className="formulaire" style={{ margin: 0 }}>
              {[['Nom', p.nom], ['Prénom', p.prenom], ['Date de naissance', fDate(p.dateNaissance)], ['Sexe', p.sexe === 'F' ? 'Féminin' : p.sexe === 'M' ? 'Masculin' : '—'], ['Médecin traitant', p.medecinTraitantId ?? '—']].map(([l, v]) => (
                <div key={l}><dt className="discret">{l}</dt><dd style={{ margin: 0, fontWeight: 500 }}>{v}</dd></div>
              ))}
            </dl>
            <p className="discret" style={{ marginTop: '1rem' }}>L'état civil est géré par le dossier patient informatisé de l'hôpital.</p>
          </section>
          <form className="carte" onSubmit={enregistrer}>
            <h2>Coordonnées</h2>
            <div className="formulaire">
              {CHAMPS.map((c) => (
                <label className="champ" key={c.cle}>
                  <span>{c.libelle}</span>
                  <input type={c.type ?? 'text'} autoComplete={c.autoComplete} value={(formulaire[c.cle] as string) ?? ''}
                         onChange={(e) => setFormulaire((f) => ({ ...f, [c.cle]: e.target.value }))} />
                </label>
              ))}
            </div>
            {message && <div className={`bandeau ${message.type}`} role="status" style={{ margin: '1rem 0 0' }}>{message.texte}</div>}
            <div className="ligne" style={{ marginTop: '1rem' }}>
              <button className="bouton principal" type="submit" disabled={envoi}>{envoi ? 'Enregistrement…' : 'Enregistrer'}</button>
              <button className="bouton" type="button" onClick={() => { setFormulaire(p); setMessage(null); }}>Annuler</button>
            </div>
          </form>
        </div>
      )}
    </>
  );
}
