// Sources de constantes vitales pour la salle de téléconsultation.
//
//  - gRPC : abonnement server-streaming `SuivreConstantes` au service 4, client généré à
//    l'exécution depuis le même contrat .proto que le serveur Python ;
//  - simulateur : valeurs normales plausibles (NEWS2 = 0), utilisé si VITALS_SOURCE=simulator
//    ou en repli quand le service 4 est injoignable. Chaque événement porte `source` : l'interface
//    peut donc signaler clairement des données simulées.
import grpc from '@grpc/grpc-js';
import protoLoader from '@grpc/proto-loader';

function horodatageIso(ts) {
  const ms = Number(ts?.seconds ?? 0) * 1000 + Math.floor((ts?.nanos ?? 0) / 1e6);
  return new Date(ms || Date.now()).toISOString();
}

/** Mesure protobuf → charge utile de l'événement Socket.IO `vitals` (voir AsyncAPI). */
export function versEvenementVitals(m, source = 'grpc') {
  return {
    patientId: m.patient_id,
    horodatage: horodatageIso(m.horodatage),
    frequenceCardiaque: m.frequence_cardiaque,
    spo2: m.spo2,
    frequenceRespiratoire: m.frequence_respiratoire,
    temperature: Math.round(m.temperature * 10) / 10,
    tensionSystolique: m.tension_systolique,
    tensionDiastolique: m.tension_diastolique,
    scoreNews2: m.score_news2,
    niveauRisque: (m.niveau_risque || 'NIVEAU_RISQUE_INCONNU').replace('NIVEAU_RISQUE_', ''),
    source,
  };
}

export function creerSourceGrpc({ adresse, cheminProto, jeton = () => null }) {
  const definition = protoLoader.loadSync(cheminProto, { keepCase: true, longs: String, enums: String, defaults: true });
  const paquet = grpc.loadPackageDefinition(definition).smarthealthcare.telemetrie.v1;
  const client = new paquet.TelemetrieMedicale(adresse, grpc.credentials.createInsecure());
  return {
    nom: 'grpc',
    /** Retourne une fonction d'arrêt. `surErreur` n'est pas appelée pour une annulation volontaire. */
    suivre(patientId, surMesure, surErreur, correlationId) {
      const meta = new grpc.Metadata();
      if (correlationId) meta.set('x-correlation-id', correlationId);
      const j = jeton();
      if (j) meta.set('authorization', `Bearer ${j}`);
      const appel = client.SuivreConstantes({ patient_id: patientId, inclure_derniere: true }, meta);
      appel.on('data', (m) => surMesure(versEvenementVitals(m, 'grpc')));
      appel.on('error', (e) => { if (e.code !== grpc.status.CANCELLED) surErreur(e); });
      appel.on('end', () => {});
      return () => appel.cancel();
    },
    fermer: () => client.close(),
  };
}

export function creerSimulateur({ intervalleMs = 1000 } = {}) {
  return {
    nom: 'simulator',
    suivre(patientId, surMesure) {
      const bruit = (amplitude) => (Math.random() - 0.5) * 2 * amplitude;
      const emettre = () => surMesure({
        patientId,
        horodatage: new Date().toISOString(),
        frequenceCardiaque: Math.round(74 + bruit(3)),
        spo2: 97,
        frequenceRespiratoire: 15,
        temperature: Math.round((36.8 + bruit(0.1)) * 10) / 10,
        tensionSystolique: Math.round(124 + bruit(3)),
        tensionDiastolique: Math.round(79 + bruit(2)),
        scoreNews2: 0,
        niveauRisque: 'VERT',
        source: 'simulator',
      });
      emettre();
      const minuterie = setInterval(emettre, intervalleMs);
      return () => clearInterval(minuterie);
    },
  };
}
