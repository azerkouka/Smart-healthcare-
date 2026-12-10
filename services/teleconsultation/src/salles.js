// Registre des salles de téléconsultation (état éphémère, en mémoire).
// Règles : 2 participants au maximum, un par rôle (un MEDECIN, un PATIENT).
import { conflit } from './erreurs.js';

export function creerRegistreSalles() {
  const salles = new Map();      // tlcId → { MEDECIN?: { socketId, userId }, PATIENT?: { socketId, userId } }
  const parSocket = new Map();   // socketId → { tlcId, role }

  return {
    /**
     * Inscrit un participant. Si le même utilisateur revient avec une nouvelle connexion
     * (rechargement de la page), l'ancienne est remplacée : `remplace` contient l'ancien socketId.
     */
    rejoindre(tlcId, role, socketId, userId) {
      const salle = salles.get(tlcId) ?? {};
      const occupant = salle[role];
      let remplace = null;
      if (occupant && occupant.socketId !== socketId) {
        if (occupant.userId !== userId) {
          throw conflit('ROLE_DEJA_PRIS', `Le rôle ${role} est déjà occupé dans la salle ${tlcId}`);
        }
        remplace = occupant.socketId;
        parSocket.delete(remplace);
      }
      if (!occupant && Object.keys(salle).length >= 2) {
        throw conflit('SALLE_PLEINE', `La salle ${tlcId} est complète`);
      }
      salle[role] = { socketId, userId };
      salles.set(tlcId, salle);
      parSocket.set(socketId, { tlcId, role });
      const autre = role === 'MEDECIN' ? 'PATIENT' : 'MEDECIN';
      return { pairPresent: Boolean(salle[autre]), remplace };
    },
    /** Retire une connexion. Retourne { tlcId, role, salleVide } ou null si elle n'était dans aucune salle. */
    quitter(socketId) {
      const entree = parSocket.get(socketId);
      if (!entree) return null;
      parSocket.delete(socketId);
      const salle = salles.get(entree.tlcId);
      if (salle?.[entree.role]?.socketId === socketId) delete salle[entree.role];
      const salleVide = !salle || Object.keys(salle).length === 0;
      if (salleVide) salles.delete(entree.tlcId);
      return { ...entree, salleVide };
    },
    occupation: (socketId) => parSocket.get(socketId) ?? null,
    autre(tlcId, role) {
      return salles.get(tlcId)?.[role === 'MEDECIN' ? 'PATIENT' : 'MEDECIN']?.socketId ?? null;
    },
    participants: (tlcId) => Object.keys(salles.get(tlcId) ?? {}),
    vider(tlcId) {
      for (const p of Object.values(salles.get(tlcId) ?? {})) parSocket.delete(p.socketId);
      salles.delete(tlcId);
    },
    nombreSalles: () => salles.size,
  };
}
