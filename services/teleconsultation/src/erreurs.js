// Erreurs métier, traduites en RFC 9457 (REST) ou en événement `erreur` (Socket.IO).
export class ErreurMetier extends Error {
  /**
   * @param {number} statut  code HTTP (400, 403, 404, 409)
   * @param {string} code    code stable (ex. TELECONSULTATION_TERMINEE), réutilisé par Socket.IO
   * @param {string} message message lisible
   */
  constructor(statut, code, message) {
    super(message);
    this.statut = statut;
    this.code = code;
  }
}

export const introuvable = (id) =>
  new ErreurMetier(404, 'TELECONSULTATION_INCONNUE', `Aucune téléconsultation ne correspond à ${id}`);
export const requeteInvalide = (message) => new ErreurMetier(400, 'REQUETE_INVALIDE', message);
export const conflit = (code, message) => new ErreurMetier(409, code, message);
