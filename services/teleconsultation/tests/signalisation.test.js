// Signalisation WebRTC, constantes et notifications, avec de vrais clients Socket.IO.
// Chaque événement reçu est validé contre le contrat AsyncAPI.
import { afterEach, describe, expect, it } from 'vitest';
import { conformeAsyncApi, demarrer, evenement, rejoindre } from './aides.js';

let env;
afterEach(async () => { await env?.arreter(); env = null; });

async function teleconsultation(patientId = 'P001', medecinId = 'M001') {
  return (await env.api('POST', '/api/teleconsultations', { patientId, medecinId, motif: 'Pré-alerte ORANGE', workflowId: 'WF-B-7' })).corps;
}

describe('Salle /salle : entrée, rôles, démarrage de l\'appel', () => {
  it('le médecin entre (initiateur), puis le patient : peer-joined et passage EN_COURS', async () => {
    env = await demarrer();
    const tlc = await teleconsultation();
    const medecin = env.connecter('/salle', 'MEDECIN', 'M001');
    const r1 = await rejoindre(medecin, tlc.id);
    expect(r1).toMatchObject({ ok: true, role: 'MEDECIN', initiateur: true, pairPresent: false, statut: 'PLANIFIEE' });
    expect(r1.iceServers[0].urls).toMatch(/^stun:/);
    const { ok, ...joined } = r1;
    conformeAsyncApi('joined', joined);

    const patient = env.connecter('/salle', 'PATIENT', 'P001');
    const arrivee = evenement(medecin, 'peer-joined');
    const r2 = await rejoindre(patient, tlc.id);
    expect(r2).toMatchObject({ ok: true, initiateur: false, pairPresent: true, statut: 'EN_COURS' });
    const pj = await arrivee;
    expect(pj).toEqual({ role: 'PATIENT' });
    conformeAsyncApi('peerJoined', pj);
    expect((await env.api('GET', `/api/teleconsultations/${tlc.id}`)).corps).toMatchObject({ statut: 'EN_COURS' });
  });

  it('refuse : identité invalide, mauvais patient, rôle déjà pris, téléconsultation inconnue ou terminée', async () => {
    env = await demarrer();
    const tlc = await teleconsultation();

    const anonyme = env.connecter('/salle', 'ADMIN', 'X');
    const erreurConnexion = await new Promise((ok) => anonyme.on('connect_error', ok));
    expect(erreurConnexion.data.code).toBe('NON_AUTHENTIFIE');

    const intrus = env.connecter('/salle', 'PATIENT', 'P009');
    const refus = await rejoindre(intrus, tlc.id);
    expect(refus.erreur.code).toBe('NON_AUTORISE');
    conformeAsyncApi('erreur', refus.erreur);

    await rejoindre(env.connecter('/salle', 'MEDECIN', 'M001'), tlc.id);
    expect((await rejoindre(env.connecter('/salle', 'MEDECIN', 'M002'), tlc.id)).erreur.code).toBe('NON_AUTORISE');
    expect((await rejoindre(env.connecter('/salle', 'PATIENT', 'P001'), 'TLC-999999')).erreur.code).toBe('TELECONSULTATION_INCONNUE');

    const terminee = (await env.api('GET', '/api/teleconsultations?patientId=P002&statut=TERMINEE')).corps[0];
    expect((await rejoindre(env.connecter('/salle', 'PATIENT', 'P002'), terminee.id)).erreur.code).toBe('TELECONSULTATION_TERMINEE');
  });

  it('un même rôle ne peut pas être occupé deux fois, sauf par le même utilisateur (reconnexion)', async () => {
    env = await demarrer();
    const tlc = await teleconsultation();
    const ancien = env.connecter('/salle', 'MEDECIN', 'M001');
    await rejoindre(ancien, tlc.id);
    const deconnecte = new Promise((ok) => ancien.on('disconnect', ok));
    const nouveau = env.connecter('/salle', 'MEDECIN', 'M001');                 // rechargement de la page
    expect((await rejoindre(nouveau, tlc.id)).ok).toBe(true);
    await deconnecte;                                                           // l'ancienne connexion est remplacée
    expect(env.serveur.salles.participants(tlc.id)).toEqual(['MEDECIN']);
  });
});

describe('Relais de signalisation (offre / réponse / ICE)', () => {
  it('relaie l\'offre du médecin au patient, la réponse et les candidats ICE dans l\'autre sens', async () => {
    env = await demarrer();
    const tlc = await teleconsultation();
    const medecin = env.connecter('/salle', 'MEDECIN', 'M001');
    const patient = env.connecter('/salle', 'PATIENT', 'P001');
    await rejoindre(medecin, tlc.id);
    await rejoindre(patient, tlc.id);

    const offreRecue = evenement(patient, 'signal');
    medecin.emit('signal', { type: 'offer', sdp: 'v=0 offre-sdp' });
    const offre = await offreRecue;
    expect(offre).toEqual({ type: 'offer', sdp: 'v=0 offre-sdp', de: 'MEDECIN' });
    conformeAsyncApi('signalRelaye', offre);

    const reponseRecue = evenement(medecin, 'signal');
    patient.emit('signal', { type: 'answer', sdp: 'v=0 reponse-sdp' });
    expect(await reponseRecue).toMatchObject({ type: 'answer', de: 'PATIENT' });

    const iceRecu = evenement(medecin, 'signal');
    patient.emit('signal', { type: 'ice', candidate: { candidate: 'candidate:1 1 udp 2122260223 192.168.1.10 54400 typ host', sdpMid: '0', sdpMLineIndex: 0 } });
    expect((await iceRecu).candidate.sdpMLineIndex).toBe(0);
  });

  it('refuse une offre émise par le patient et un signal mal formé', async () => {
    env = await demarrer();
    const tlc = await teleconsultation();
    const patient = env.connecter('/salle', 'PATIENT', 'P001');
    await rejoindre(patient, tlc.id);
    const e1 = evenement(patient, 'erreur');
    patient.emit('signal', { type: 'offer', sdp: 'v=0' });
    expect((await e1).code).toBe('SIGNAL_INVALIDE');
    const e2 = evenement(patient, 'erreur');
    patient.emit('signal', { type: 'video', data: 'x' });
    expect((await e2).code).toBe('SIGNAL_INVALIDE');
  });
});

describe('Constantes en direct, départ et fin d\'appel', () => {
  it('pousse les constantes du patient (source gRPC) à toute la salle', async () => {
    env = await demarrer();
    const tlc = await teleconsultation();
    const medecin = env.connecter('/salle', 'MEDECIN', 'M001');
    await rejoindre(medecin, tlc.id);
    const recu = evenement(medecin, 'vitals');
    env.source.pousser('P001', { spo2: 91, scoreNews2: 6 });
    const v = await recu;
    expect(v).toMatchObject({ patientId: 'P001', spo2: 91, scoreNews2: 6, source: 'grpc' });
    conformeAsyncApi('vitals', v);
  });

  it('bascule sur le simulateur si le flux gRPC tombe, puis revient au gRPC', async () => {
    env = await demarrer();
    const tlc = await teleconsultation();
    const medecin = env.connecter('/salle', 'MEDECIN', 'M001');
    await rejoindre(medecin, tlc.id);
    env.source.tomber('P001');
    expect(env.constantes.sourceActive(tlc.id)).toBe('simulator');
    const simule = evenement(medecin, 'vitals');
    env.simulateur.pousser('P001');
    expect((await simule).source).toBe('simulator');
    await new Promise((ok) => setTimeout(ok, 300));                             // délai de nouvelle tentative (200 ms en test)
    expect(env.constantes.sourceActive(tlc.id)).toBe('grpc');
  });

  it('peer-left quand un participant se déconnecte', async () => {
    env = await demarrer();
    const tlc = await teleconsultation();
    const medecin = env.connecter('/salle', 'MEDECIN', 'M001');
    const patient = env.connecter('/salle', 'PATIENT', 'P001');
    await rejoindre(medecin, tlc.id);
    await rejoindre(patient, tlc.id);
    const depart = evenement(medecin, 'peer-left');
    patient.disconnect();
    const p = await depart;
    expect(p).toEqual({ role: 'PATIENT', raison: 'DECONNEXION' });
    conformeAsyncApi('peerLeft', p);
  });

  it('/terminer : call-ended dans la salle, flux arrêté, résumé des constantes enregistré', async () => {
    env = await demarrer();
    const tlc = await teleconsultation();
    const medecin = env.connecter('/salle', 'MEDECIN', 'M001');
    const patient = env.connecter('/salle', 'PATIENT', 'P001');
    await rejoindre(medecin, tlc.id);
    await rejoindre(patient, tlc.id);
    env.source.pousser('P001', { frequenceCardiaque: 92, spo2: 94, scoreNews2: 3, niveauRisque: 'VERT' });
    env.source.pousser('P001', { frequenceCardiaque: 104, spo2: 91, scoreNews2: 6, niveauRisque: 'ORANGE' });

    const fin = evenement(patient, 'call-ended');
    await env.api('POST', `/api/teleconsultations/${tlc.id}/terminer`, { decision: 'CONSULTATION_PRESENTIELLE', notes: 'À revoir' });
    const ce = await fin;
    expect(ce).toMatchObject({ teleconsultationId: tlc.id, decision: 'CONSULTATION_PRESENTIELLE' });
    conformeAsyncApi('callEnded', ce);
    expect(env.constantes.nombreFlux()).toBe(0);
    expect(env.serveur.salles.nombreSalles()).toBe(0);
    const enregistree = await env.depot.parId(tlc.id);
    expect(enregistree.constantesResume).toMatchObject({ nombreMesures: 2, frequenceCardiaque: { min: 92, max: 104 },
      spo2: { min: 91, max: 94 }, scoreNews2Max: 6, niveauRisqueMax: 'ORANGE' });
  });
});

describe('Notifications /notifications', () => {
  it('le patient et le médecin reçoivent chacun leur lien à la création', async () => {
    env = await demarrer();
    const notifPatient = env.connecter('/notifications', 'PATIENT', 'P003');
    const notifMedecin = env.connecter('/notifications', 'MEDECIN', 'M003');
    await Promise.all([evenement(notifPatient, 'connect'), evenement(notifMedecin, 'connect')]);
    const pourPatient = evenement(notifPatient, 'teleconsultation-planifiee');
    const pourMedecin = evenement(notifMedecin, 'teleconsultation-planifiee');
    const tlc = await teleconsultation('P003', 'M003');
    const [np, nm] = await Promise.all([pourPatient, pourMedecin]);
    expect(np.lien).toBe(tlc.lienPatient);
    expect(nm.lien).toBe(tlc.lienMedecin);
    conformeAsyncApi('teleconsultationPlanifiee', np);
  });
});
