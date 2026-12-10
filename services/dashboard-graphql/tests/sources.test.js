// Clients des sources externes, testés contre de VRAIS serveurs : un serveur gRPC généré
// depuis le même .proto que le service Python, et un serveur HTTP qui imite le portail REST.
import { createServer } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import grpc from '@grpc/grpc-js';
import protoLoader from '@grpc/proto-loader';
import { CHEMIN_PROTO } from './aides.js';
import { creerSourceTelemetrie } from '../src/sources/telemetrie.js';
import { creerSourcePortail } from '../src/sources/rest.js';

const arrets = [];
afterEach(async () => { while (arrets.length) await arrets.pop()(); });

describe('Source télémétrie (client gRPC)', () => {
  it('envoie un lot unique, transmet la corrélation et convertit enums et Timestamp', async () => {
    const recu = {};
    const def = protoLoader.loadSync(CHEMIN_PROTO, { keepCase: true, longs: String, enums: String, defaults: true });
    const paquet = grpc.loadPackageDefinition(def).smarthealthcare.telemetrie.v1;
    const serveur = new grpc.Server();
    serveur.addService(paquet.TelemetrieMedicale.service, {
      ObtenirDernieresMesures(appel, rappel) {
        recu.ids = appel.request.patient_ids;
        recu.correlation = appel.metadata.get('x-correlation-id')[0];
        rappel(null, { par_patient: { P002: {
          patient_id: 'P002', horodatage: { seconds: '1795413600', nanos: 500_000_000 }, frequence_cardiaque: 91, spo2: 92,
          frequence_respiratoire: 22, temperature: 37.9, tension_systolique: 132, tension_diastolique: 80,
          conscience: 'CONSCIENCE_ALERTE', score_news2: 5, niveau_risque: 'NIVEAU_RISQUE_ORANGE' } } });
      },
    });
    const port = await new Promise((ok, ko) => serveur.bindAsync('127.0.0.1:0', grpc.ServerCredentials.createInsecure(), (e, p) => (e ? ko(e) : ok(p))));
    arrets.push(() => new Promise((ok) => serveur.tryShutdown(ok)));

    const source = creerSourceTelemetrie({ adresse: `127.0.0.1:${port}`, cheminProto: CHEMIN_PROTO });
    arrets.push(async () => source.fermer());
    const resultat = await source.dernieresMesures(['P001', 'P002'], 'WF-B-9');

    expect(recu).toEqual({ ids: ['P001', 'P002'], correlation: 'WF-B-9' });
    expect([...resultat.keys()]).toEqual(['P002']);
    expect(resultat.get('P002')).toMatchObject({
      frequenceCardiaque: 91, spo2: 92, scoreNews2: 5, niveauRisque: 'ORANGE', conscience: 'ALERTE', temperature: 37.9,
    });
    expect(resultat.get('P002').horodatage.toISOString()).toBe('2026-11-23T06:00:00.500Z');
  });

  it('rejette rapidement si le serveur est injoignable (délai court)', async () => {
    const source = creerSourceTelemetrie({ adresse: '127.0.0.1:1', cheminProto: CHEMIN_PROTO, delaiMs: 300 });
    arrets.push(async () => source.fermer());
    await expect(source.dernieresMesures(['P001'])).rejects.toBeTruthy();
  });
});

describe('Source portail (client REST)', () => {
  it('parcourt toutes les pages et regroupe par patient', async () => {
    const requetes = [];
    const serveur = createServer((req, res) => {
      const url = new URL(req.url, 'http://x');
      requetes.push({ ids: url.searchParams.get('patientIds'), page: url.searchParams.get('page'), correlation: req.headers['x-correlation-id'] });
      const page = Number(url.searchParams.get('page'));
      const rdv = (id, p) => ({ id, patientId: p, debut: '2026-11-25T08:00:00+01:00', fin: '2026-11-25T08:30:00+01:00',
        type: 'PRESENTIEL', statut: 'CONFIRME', medecinId: 'M001' });
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ elements: page === 1 ? [rdv('RDV-1', 'P001'), rdv('RDV-2', 'P002')] : [rdv('RDV-3', 'P001')], page, taille: 2, total: 3, pages: 2 }));
    });
    await new Promise((ok) => serveur.listen(0, '127.0.0.1', ok));
    arrets.push(() => new Promise((ok) => serveur.close(ok)));

    const source = creerSourcePortail({ baseUrl: `http://127.0.0.1:${serveur.address().port}` });
    const resultat = await source.rendezVousParPatients(['P001', 'P002', 'P003'], 'WF-A-2');
    expect(requetes).toEqual([
      { ids: 'P001,P002,P003', page: '1', correlation: 'WF-A-2' },
      { ids: 'P001,P002,P003', page: '2', correlation: 'WF-A-2' },
    ]);
    expect(resultat.get('P001').map((r) => r.id)).toEqual(['RDV-1', 'RDV-3']);
    expect(resultat.get('P003')).toEqual([]);
    expect(resultat.get('P002')[0].debut.toISOString()).toBe('2026-11-25T07:00:00.000Z');
  });
});
