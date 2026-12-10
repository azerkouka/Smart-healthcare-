// Socket.IO (chemin /teleconsultation/socket.io), conformément au contrat AsyncAPI :
//  - namespace /salle         : signalisation WebRTC (join, signal, leave) et constantes (vitals) ;
//  - namespace /notifications : liens envoyés au médecin et au patient (teleconsultation-planifiee…).
//
// Le serveur ne relaie QUE la signalisation (offres et réponses SDP, candidats ICE) :
// l'audio et la vidéo circulent en pair-à-pair entre les deux navigateurs (WebRTC).
import { Server } from 'socket.io';
import { identifier, autoriseDans } from './identite.js';
import { ErreurMetier } from './erreurs.js';
import { STATUTS } from './domaine/cycle-de-vie.js';
import { journal } from './journal.js';

const salleSio = (tlcId) => `tlc:${tlcId}`;

const middlewareIdentite = (secret) => (socket, suivant) => {
  try {
    socket.data.identite = identifier(socket.handshake, secret);
    suivant();
  } catch (e) {
    const err = new Error(e.message);
    err.data = { code: e.code ?? 'NON_AUTHENTIFIE' };
    suivant(err);
  }
};

function signalValide(s) {
  if (!s || typeof s !== 'object') return false;
  if (s.type === 'offer' || s.type === 'answer') return typeof s.sdp === 'string' && s.sdp.length > 0 && s.sdp.length < 100_000;
  if (s.type === 'ice') return s.candidate && typeof s.candidate === 'object';
  return false;
}

export function brancherTempsReel(httpServer, { service, salles, constantes, iceServers, secret = null }) {
  // Pas d'en-têtes CORS ici : le navigateur passe par la Gateway (même origine), qui centralise le CORS
  const io = new Server(httpServer, { path: '/teleconsultation/socket.io' });
  const nspSalle = io.of('/salle');
  const nspNotif = io.of('/notifications');
  nspSalle.use(middlewareIdentite(secret));
  nspNotif.use(middlewareIdentite(secret));

  // --- Notifications : chaque utilisateur écoute sa propre « room » user:<id> ---------------
  nspNotif.on('connection', (socket) => socket.join(`user:${socket.data.identite.id}`));

  service.sur('creee', (tlc) => {
    const l = service.liens(tlc);
    const base = { teleconsultationId: tlc.id, patientId: tlc.patientId, medecinId: tlc.medecinId, motif: tlc.motif, creeLe: new Date(tlc.creeLe).toISOString() };
    nspNotif.to(`user:${tlc.patientId}`).emit('teleconsultation-planifiee', { ...base, lien: l.lienPatient });
    nspNotif.to(`user:${tlc.medecinId}`).emit('teleconsultation-planifiee', { ...base, lien: l.lienMedecin });
  });

  service.sur('terminee', (tlc) => {
    const fin = { teleconsultationId: tlc.id, decision: tlc.decision, dureeSecondes: tlc.dureeSecondes };
    nspSalle.to(salleSio(tlc.id)).emit('call-ended', fin);
    nspSalle.in(salleSio(tlc.id)).socketsLeave(salleSio(tlc.id));
    salles.vider(tlc.id);
    nspNotif.to(`user:${tlc.patientId}`).to(`user:${tlc.medecinId}`).emit('teleconsultation-terminee', fin);
  });

  // --- Salle : signalisation WebRTC ---------------------------------------------------------
  nspSalle.on('connection', (socket) => {
    const { role, id: userId } = socket.data.identite;
    const signalerErreur = (e, ack) => {
      const erreur = { code: e.code ?? 'ERREUR', message: e.message };
      socket.emit('erreur', erreur);
      if (typeof ack === 'function') ack({ ok: false, erreur });
    };

    async function quitter(raison) {
      const sortie = salles.quitter(socket.id);
      if (!sortie) return;
      socket.leave(salleSio(sortie.tlcId));
      nspSalle.to(salleSio(sortie.tlcId)).emit('peer-left', { role: sortie.role, raison });
      if (sortie.salleVide) {
        // Plus personne : on arrête le flux de constantes en conservant son résumé
        await service.memoriserResume(sortie.tlcId, constantes.arreter(sortie.tlcId)).catch(() => {});
      }
    }

    socket.on('join', async (message, ack) => {
      try {
        const tlcId = message?.teleconsultationId;
        if (typeof tlcId !== 'string') throw new ErreurMetier(400, 'TELECONSULTATION_INCONNUE', 'teleconsultationId attendu');
        let tlc = await service.obtenir(tlcId);
        if (tlc.statut === STATUTS.TERMINEE) throw new ErreurMetier(409, 'TELECONSULTATION_TERMINEE', `La téléconsultation ${tlcId} est terminée`);
        if (!autoriseDans(socket.data.identite, tlc)) {
          throw new ErreurMetier(403, 'NON_AUTORISE', `${userId} ne participe pas à la téléconsultation ${tlcId}`);
        }
        const { pairPresent, remplace } = salles.rejoindre(tlcId, role, socket.id, userId);
        if (remplace) nspSalle.sockets.get(remplace)?.disconnect(true);
        socket.join(salleSio(tlcId));

        if (pairPresent && tlc.statut === STATUTS.PLANIFIEE) tlc = await service.demarrer(tlcId);
        constantes.demarrer(tlcId, tlc.patientId, (v) => nspSalle.to(salleSio(tlcId)).emit('vitals', v), tlc.workflowId);

        const reponse = { teleconsultationId: tlcId, role, initiateur: role === 'MEDECIN', pairPresent, statut: tlc.statut, iceServers };
        socket.emit('joined', reponse);
        if (typeof ack === 'function') ack({ ok: true, ...reponse });
        socket.to(salleSio(tlcId)).emit('peer-joined', { role });
        journal.info('Participant entré en salle', { teleconsultationId: tlcId, role, userId, statut: tlc.statut });
      } catch (e) {
        signalerErreur(e, ack);
      }
    });

    socket.on('signal', (signal) => {
      const place = salles.occupation(socket.id);
      if (!place) return signalerErreur({ code: 'NON_AUTORISE', message: 'Rejoindre la salle avant de signaler' });
      if (!signalValide(signal)) return signalerErreur({ code: 'SIGNAL_INVALIDE', message: 'Signal attendu : offer/answer (sdp) ou ice (candidate)' });
      // Le médecin est l'initiateur : seul lui crée l'offre
      if (signal.type === 'offer' && place.role !== 'MEDECIN') {
        return signalerErreur({ code: 'SIGNAL_INVALIDE', message: 'Seul le médecin crée l\'offre WebRTC' });
      }
      const destinataire = salles.autre(place.tlcId, place.role);
      if (destinataire) {
        const { type, sdp, candidate } = signal;
        nspSalle.to(destinataire).emit('signal', { type, ...(sdp ? { sdp } : {}), ...(candidate ? { candidate } : {}), de: place.role });
      }
    });

    socket.on('leave', () => quitter('QUITTE'));
    socket.on('disconnect', () => quitter('DECONNEXION'));
  });

  return io;
}
