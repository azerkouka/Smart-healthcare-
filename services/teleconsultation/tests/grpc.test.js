// Client gRPC des constantes testé contre un VRAI serveur gRPC (server streaming SuivreConstantes)
// généré depuis le même contrat .proto que le service Python.
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import grpc from '@grpc/grpc-js';
import protoLoader from '@grpc/proto-loader';
import { CONTRATS } from './aides.js';
import { creerSourceGrpc } from '../src/constantes/sources.js';

const PROTO = path.join(CONTRATS, 'grpc', 'telemetrie.proto');
const nettoyages = [];
afterEach(async () => { while (nettoyages.length) await nettoyages.pop()(); });

describe('Source gRPC SuivreConstantes', () => {
  it('s\'abonne au patient, convertit chaque mesure et transmet la corrélation', async () => {
    const recu = {};
    const def = protoLoader.loadSync(PROTO, { keepCase: true, longs: String, enums: String, defaults: true });
    const paquet = grpc.loadPackageDefinition(def).smarthealthcare.telemetrie.v1;
    const serveur = new grpc.Server();
    serveur.addService(paquet.TelemetrieMedicale.service, {
      SuivreConstantes(appel) {
        recu.requete = appel.request;
        recu.correlation = appel.metadata.get('x-correlation-id')[0];
        for (const spo2 of [94, 92]) {
          appel.write({ patient_id: 'P002', horodatage: { seconds: '1795413600', nanos: 0 }, frequence_cardiaque: 90, spo2,
            frequence_respiratoire: 22, temperature: 37.94, tension_systolique: 132, tension_diastolique: 80,
            score_news2: 5, niveau_risque: 'NIVEAU_RISQUE_ORANGE' });
        }
      },
    });
    const port = await new Promise((ok, ko) => serveur.bindAsync('127.0.0.1:0', grpc.ServerCredentials.createInsecure(), (e, p) => (e ? ko(e) : ok(p))));
    nettoyages.push(() => new Promise((ok) => serveur.forceShutdown() || ok()));

    const source = creerSourceGrpc({ adresse: `127.0.0.1:${port}`, cheminProto: PROTO });
    nettoyages.push(async () => source.fermer());
    const mesures = [];
    const arreter = source.suivre('P002', (m) => mesures.push(m), () => {}, 'WF-B-5');
    await new Promise((ok) => setTimeout(ok, 300));
    arreter();

    expect(recu.requete).toMatchObject({ patient_id: 'P002', inclure_derniere: true });
    expect(recu.correlation).toBe('WF-B-5');
    expect(mesures.map((m) => m.spo2)).toEqual([94, 92]);
    expect(mesures[0]).toMatchObject({ patientId: 'P002', temperature: 37.9, niveauRisque: 'ORANGE', source: 'grpc',
      horodatage: '2026-11-23T06:00:00.000Z' });
  });

  it('signale une erreur si le service de télémétrie est injoignable', async () => {
    const source = creerSourceGrpc({ adresse: '127.0.0.1:1', cheminProto: PROTO });
    nettoyages.push(async () => source.fermer());
    const erreur = await new Promise((ok) => source.suivre('P001', () => {}, ok));
    expect(erreur.code).toBe(grpc.status.UNAVAILABLE);
  });
});
