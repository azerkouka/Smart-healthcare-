// Disjoncteur (circuit breaker) autour d'une source externe.
//
// Sans disjoncteur, une source en panne (ex. téléconsultation arrêtée) fait attendre CHAQUE
// requête GraphQL jusqu'au délai d'expiration (2,5 s) : tout le tableau de bord ralentit à
// cause d'un seul service. Avec le disjoncteur :
//   FERMÉ   : les appels passent normalement ;
//   OUVERT  : après un échec, les appels échouent immédiatement pendant `pauseMs`
//             (la réponse se dégrade sans attente) ;
//   ESSAI   : la pause écoulée, l'appel suivant est tenté. Un succès referme le circuit,
//             un échec le rouvre.
export function avecDisjoncteur(source, { pauseMs = 30_000, horloge = Date.now } = {}) {
  let ouvertJusqua = 0;
  const enveloppe = {};
  for (const [cle, valeur] of Object.entries(source)) {
    if (typeof valeur !== 'function' || cle === 'fermer') {
      enveloppe[cle] = valeur;
      continue;
    }
    enveloppe[cle] = async (...args) => {
      const maintenant = horloge();
      if (maintenant < ouvertJusqua) {
        const reste = Math.ceil((ouvertJusqua - maintenant) / 1000);
        throw Object.assign(new Error(`circuit ouvert, nouvel essai dans ${reste} s`), { circuitOuvert: true });
      }
      try {
        const resultat = await valeur(...args);
        ouvertJusqua = 0;
        return resultat;
      } catch (e) {
        ouvertJusqua = horloge() + pauseMs;
        throw e;
      }
    };
  }
  enveloppe.etatCircuit = () => (horloge() < ouvertJusqua ? 'OUVERT' : 'FERME');
  return enveloppe;
}
