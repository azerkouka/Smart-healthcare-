// Salle de téléconsultation : WebRTC pair à pair, signalisation SignalR (hub /teleconsultation/hubs/salle du service 5, .NET).
//
// Protocole (voir contracts/asyncapi/teleconsultation.asyncapi.yaml) :
//   invoke('join') → joined { initiateur, pairPresent, iceServers }
//   Le MÉDECIN est l'initiateur : il crée l'offre quand le patient est présent (joined.pairPresent
//   ou peer-joined). Le PATIENT répond. Les candidats ICE transitent par « signal ».
//   peer-left → on repart d'une connexion neuve et on attend le retour du pair.
//   call-ended → le médecin a terminé : fin de l'appel des deux côtés.
//   vitals → constantes du patient pendant l'appel (relayées par le service 5).
import { useCallback, useEffect, useRef, useState } from 'react';
import { HttpTransportType, HubConnectionBuilder, LogLevel, type HubConnection } from '@microsoft/signalr';
import { jetonCourant } from '../api/jeton';
import type { Mesure } from '../api/types';
import { ajouterMesure } from '../composants/Constantes';

export type EtatSalle = 'media' | 'connexion' | 'attente-pair' | 'negociation' | 'connecte' | 'terminee' | 'erreur';

interface Rejoint { teleconsultationId: string; role: string; initiateur: boolean; pairPresent: boolean; statut: string; iceServers: RTCIceServer[] }
interface Signal { type: 'offer' | 'answer' | 'ice'; sdp?: string; candidate?: RTCIceCandidateInit; de?: string }
export interface FinAppel { teleconsultationId: string; decision: string; dureeSecondes: number }

/** Caméra et micro ; à défaut, micro seul ; à défaut, réception seule (l'appel reste possible). */
async function obtenirMedia(): Promise<{ flux: MediaStream | null; avertissement: string | null }> {
  if (!navigator.mediaDevices?.getUserMedia) return { flux: null, avertissement: 'Ce navigateur ne donne pas accès à la caméra (page non sécurisée ?).' };
  try {
    return { flux: await navigator.mediaDevices.getUserMedia({ video: { width: 640, height: 480 }, audio: true }), avertissement: null };
  } catch {
    try {
      return { flux: await navigator.mediaDevices.getUserMedia({ audio: true }), avertissement: 'Caméra indisponible : appel en audio seul.' };
    } catch {
      return { flux: null, avertissement: 'Caméra et micro indisponibles : vous voyez et entendez votre interlocuteur sans être vu.' };
    }
  }
}

export function useSalle(teleconsultationId: string | undefined) {
  const [etat, setEtat] = useState<EtatSalle>('media');
  const [erreur, setErreur] = useState<string | null>(null);
  const [avertissementMedia, setAvertissementMedia] = useState<string | null>(null);
  const [fluxLocal, setFluxLocal] = useState<MediaStream | null>(null);
  const [fluxDistant, setFluxDistant] = useState<MediaStream | null>(null);
  const [pairPresent, setPairPresent] = useState(false);
  const [mesures, setMesures] = useState<Mesure[]>([]);
  const [fin, setFin] = useState<FinAppel | null>(null);
  const [micro, setMicro] = useState(true);
  const [camera, setCamera] = useState(true);

  const connexion = useRef<HubConnection | null>(null);
  const pc = useRef<RTCPeerConnection | null>(null);
  const local = useRef<MediaStream | null>(null);

  useEffect(() => {
    if (!teleconsultationId) return;
    let actif = true;
    let iceServers: RTCIceServer[] = [];
    let initiateur = false;
    let candidatsEnAttente: RTCIceCandidateInit[] = [];
    let fileSignaux: Promise<void> = Promise.resolve();     // traite les signaux dans l'ordre d'arrivée

    const envoyer = (s: Signal) => { void connexion.current?.send('signal', s).catch(() => {}); };

    function nouvelleConnexion(): RTCPeerConnection {
      pc.current?.close();
      setFluxDistant(null);
      candidatsEnAttente = [];
      const p = new RTCPeerConnection({ iceServers });
      if (local.current) local.current.getTracks().forEach((t) => p.addTrack(t, local.current!));
      // Sans média local, on reçoit quand même l'audio et la vidéo du pair
      if (!local.current?.getAudioTracks().length) p.addTransceiver('audio', { direction: 'recvonly' });
      if (!local.current?.getVideoTracks().length) p.addTransceiver('video', { direction: 'recvonly' });
      p.onicecandidate = (e) => { if (e.candidate) envoyer({ type: 'ice', candidate: e.candidate.toJSON() }); };
      p.ontrack = (e) => {
        const flux = e.streams[0] ?? new MediaStream([e.track]);
        if (actif) setFluxDistant(flux);
      };
      p.onconnectionstatechange = () => {
        if (!actif || pc.current !== p) return;
        if (p.connectionState === 'connected') setEtat('connecte');
        else if (p.connectionState === 'failed') setErreur('La connexion pair à pair a échoué (réseau ou pare-feu).');
      };
      pc.current = p;
      return p;
    }

    async function offrir() {
      const p = nouvelleConnexion();
      setEtat('negociation');
      const offre = await p.createOffer();
      await p.setLocalDescription(offre);
      envoyer({ type: 'offer', sdp: offre.sdp });
    }

    async function viderCandidats(p: RTCPeerConnection) {
      for (const c of candidatsEnAttente) await p.addIceCandidate(c).catch(() => {});
      candidatsEnAttente = [];
    }

    async function traiterSignal(s: Signal) {
      if (s.type === 'offer' && s.sdp) {
        const p = nouvelleConnexion();                      // une offre = une négociation neuve
        setEtat('negociation');
        await p.setRemoteDescription({ type: 'offer', sdp: s.sdp });
        await viderCandidats(p);
        const reponse = await p.createAnswer();
        await p.setLocalDescription(reponse);
        envoyer({ type: 'answer', sdp: reponse.sdp });
      } else if (s.type === 'answer' && s.sdp) {
        const p = pc.current;
        if (p && p.signalingState === 'have-local-offer') {
          await p.setRemoteDescription({ type: 'answer', sdp: s.sdp });
          await viderCandidats(p);
        }
      } else if (s.type === 'ice' && s.candidate) {
        const p = pc.current;
        if (p?.remoteDescription) await p.addIceCandidate(s.candidate).catch(() => {});
        else candidatsEnAttente.push(s.candidate);
      }
    }

    (async () => {
      const { flux, avertissement } = await obtenirMedia();
      if (!actif) { flux?.getTracks().forEach((t) => t.stop()); return; }
      local.current = flux;
      setFluxLocal(flux);
      setAvertissementMedia(avertissement);
      setEtat('connexion');

      // Le JWT part en Authorization à la négociation, puis en ?access_token= à l'ouverture du WebSocket
      const c = new HubConnectionBuilder()
        .withUrl('/teleconsultation/hubs/salle', {
          accessTokenFactory: () => jetonCourant() ?? '', transport: HttpTransportType.WebSockets,
        })
        .withAutomaticReconnect()
        .configureLogging(LogLevel.Warning)
        .build();
      connexion.current = c;
      const entrer = () => c.invoke('join', { teleconsultationId }).catch((e) => { if (actif) setErreur(String(e)); });

      c.on('erreur', (e: { code: string; message: string }) => {
        setErreur(e.message);
        if (['TELECONSULTATION_TERMINEE', 'NON_AUTORISE', 'RESSOURCE_INTROUVABLE', 'TELECONSULTATION_INCONNUE', 'SALLE_PLEINE', 'ROLE_DEJA_PRIS'].includes(e.code)) setEtat('erreur');
      });
      c.on('joined', (r: Rejoint) => {
        setErreur(null);
        iceServers = r.iceServers ?? [];
        initiateur = r.initiateur;
        setPairPresent(r.pairPresent);
        if (r.initiateur && r.pairPresent) void offrir().catch((e) => setErreur(String(e)));
        else { nouvelleConnexion(); setEtat(r.pairPresent ? 'negociation' : 'attente-pair'); }
      });
      c.on('peer-joined', () => {
        setPairPresent(true);
        if (initiateur) void offrir().catch((e) => setErreur(String(e)));
        else setEtat('negociation');
      });
      c.on('peer-left', () => {
        setPairPresent(false);
        nouvelleConnexion();
        setEtat('attente-pair');
      });
      c.on('signal', (sig: Signal) => {
        fileSignaux = fileSignaux.then(() => traiterSignal(sig)).catch((e) => setErreur(`Signalisation : ${e}`));
      });
      c.on('vitals', (m: Mesure) => setMesures((serie) => ajouterMesure(serie, m)));
      c.on('call-ended', (f: FinAppel) => {
        setFin(f);
        setEtat('terminee');
        pc.current?.close();
        local.current?.getTracks().forEach((t) => t.stop());
        void c.stop();
      });
      // Reconnexion automatique (réseau coupé, redémarrage du service) : on redemande l'entrée en salle
      c.onreconnected(() => { void entrer(); });

      try {
        await c.start();
      } catch (e) {
        if (actif) setErreur(`Connexion à la salle impossible : ${e instanceof Error ? e.message : String(e)}`);
        return;
      }
      if (actif) await entrer();
    })();

    return () => {
      actif = false;
      const c = connexion.current;
      connexion.current = null;
      // « leave » (départ volontaire, raison QUITTE) puis fermeture
      if (c) void c.send('leave').catch(() => {}).finally(() => { void c.stop(); });
      pc.current?.close();
      pc.current = null;
      local.current?.getTracks().forEach((t) => t.stop());
      local.current = null;
    };
  }, [teleconsultationId]);

  const basculerMicro = useCallback(() => {
    const pistes = local.current?.getAudioTracks() ?? [];
    pistes.forEach((t) => { t.enabled = !t.enabled; });
    setMicro(pistes.some((t) => t.enabled));
  }, []);

  const basculerCamera = useCallback(() => {
    const pistes = local.current?.getVideoTracks() ?? [];
    pistes.forEach((t) => { t.enabled = !t.enabled; });
    setCamera(pistes.some((t) => t.enabled));
  }, []);

  return {
    etat, erreur, avertissementMedia, fluxLocal, fluxDistant, pairPresent, mesures, fin,
    micro, camera, basculerMicro, basculerCamera,
    aMicro: !!fluxLocal?.getAudioTracks().length, aCamera: !!fluxLocal?.getVideoTracks().length,
  };
}
