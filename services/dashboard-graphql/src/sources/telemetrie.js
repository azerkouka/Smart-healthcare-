// Source 1 : Service 4 Télémétrie (gRPC).
// Le client est généré à l'exécution depuis le MÊME fichier .proto que le serveur Python
// (contracts/grpc/telemetrie.proto) : c'est l'interopérabilité multi-langage du contrat gRPC.
import grpc from '@grpc/grpc-js';
import protoLoader from '@grpc/proto-loader';

const sansPrefixe = (valeur, prefixe) => (valeur ?? '').replace(prefixe, '') || 'INCONNU';

export function versDate(ts) {
  if (!ts) return null;
  const ms = Number(ts.seconds ?? 0) * 1000 + Math.floor((ts.nanos ?? 0) / 1e6);
  return ms === 0 ? null : new Date(ms);
}

export function versTimestamp(date) {
  const ms = date.getTime();
  return { seconds: String(Math.floor(ms / 1000)), nanos: (ms % 1000) * 1e6 };
}

/** Mesure protobuf → type GraphQL ConstantesVitales. */
export function versConstantes(m) {
  return {
    horodatage: versDate(m.horodatage),
    frequenceCardiaque: m.frequence_cardiaque,
    spo2: m.spo2,
    frequenceRespiratoire: m.frequence_respiratoire,
    temperature: Math.round(m.temperature * 10) / 10,
    tensionSystolique: m.tension_systolique,
    tensionDiastolique: m.tension_diastolique,
    oxygeneSupplementaire: m.oxygene_supplementaire,
    // CONSCIENCE_ALERTE → ALERTE, CONSCIENCE_INCONNUE → INCONNUE (mêmes valeurs que l'enum du SDL)
    conscience: (m.conscience || 'CONSCIENCE_INCONNUE').replace('CONSCIENCE_', ''),
    scoreNews2: m.score_news2,
    niveauRisque: sansPrefixe(m.niveau_risque, 'NIVEAU_RISQUE_'),
  };
}

export function creerSourceTelemetrie({ adresse, cheminProto, delaiMs = 2500, jeton = () => null }) {
  const definition = protoLoader.loadSync(cheminProto, {
    keepCase: true, longs: String, enums: String, defaults: true, oneofs: true,
  });
  const paquet = grpc.loadPackageDefinition(definition).smarthealthcare.telemetrie.v1;
  const client = new paquet.TelemetrieMedicale(adresse, grpc.credentials.createInsecure());

  const appeler = (methode, requete, correlationId) => new Promise((resoudre, rejeter) => {
    const meta = new grpc.Metadata();
    if (correlationId) meta.set('x-correlation-id', correlationId);
    const j = jeton();
    if (j) meta.set('authorization', `Bearer ${j}`);
    client[methode](requete, meta, { deadline: Date.now() + delaiMs }, (err, rep) => (err ? rejeter(err) : resoudre(rep)));
  });

  return {
    nom: 'telemetrie',
    /** Une seule requête gRPC pour tout le lot → Map(patientId → ConstantesVitales). */
    async dernieresMesures(patientIds, correlationId) {
      const rep = await appeler('ObtenirDernieresMesures', { patient_ids: patientIds }, correlationId);
      return new Map(Object.entries(rep.par_patient ?? {}).map(([id, m]) => [id, versConstantes(m)]));
    },
    async historique(patientId, debut, fin, limite, correlationId) {
      const rep = await appeler('ObtenirHistorique', {
        patient_id: patientId, debut: versTimestamp(debut), fin: versTimestamp(fin), limite,
      }, correlationId);
      return (rep.mesures ?? []).map(versConstantes);
    },
    fermer: () => client.close(),
  };
}
