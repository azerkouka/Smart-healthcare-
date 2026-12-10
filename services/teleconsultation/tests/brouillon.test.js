// Brouillon de compte rendu : IA locale (Ollama factice), modèle de texte de secours, règles d'accès.
import { afterEach, describe, expect, it } from 'vitest';
import { creerRedacteurOllama, decrireConstantes } from '../src/brouillon/redaction.js';
import { conformeOpenApi, demarrer, rejoindre, serveurFactice } from './aides.js';

let env, ollama;
afterEach(async () => { await env?.arreter(); await ollama?.fermer(); env = ollama = null; });

const NOTES = 'dyspnée modérée depuis 2 j, pas de fièvre, toux grasse, SpO2 basse';

/** Démarre un appel EN_COURS pour P002 avec deux mesures de constantes. */
async function appelEnCours() {
  const tlc = (await env.api('POST', '/api/teleconsultations', { patientId: 'P002', medecinId: 'M002', motif: 'Désaturation progressive' })).corps;
  await rejoindre(env.connecter('/salle', 'MEDECIN', 'M002'), tlc.id);
  await rejoindre(env.connecter('/salle', 'PATIENT', 'P002'), tlc.id);
  env.source.pousser('P002', { spo2: 93, frequenceCardiaque: 88, scoreNews2: 4, niveauRisque: 'VERT' });
  env.source.pousser('P002', { spo2: 92, frequenceCardiaque: 91, scoreNews2: 5, niveauRisque: 'ORANGE' });
  return tlc;
}

describe('Brouillon par IA locale (Ollama)', () => {
  it('envoie notes + constantes au modèle avec un schéma JSON imposé, et renvoie un brouillon structuré', async () => {
    ollama = await serveurFactice(() => ({ json: { message: { role: 'assistant', content: JSON.stringify({
      motif: 'Désaturation progressive chez une patiente BPCO',
      constatations: 'Dyspnée modérée depuis 2 jours, toux grasse, apyrexie. SpO2 92 à 93 %, NEWS2 maximal 5.',
      conduiteATenir: 'Proposition : consultation présentielle rapide pour réévaluation clinique.',
    }) } } }));
    env = await demarrer({ redacteurIa: creerRedacteurOllama({ url: ollama.url, modele: 'qwen2.5:3b' }) });
    const tlc = await appelEnCours();

    const r = await env.api('POST', `/api/teleconsultations/${tlc.id}/brouillon-compte-rendu`, { notes: NOTES });
    expect(r.statut).toBe(200);
    expect(r.corps).toMatchObject({ teleconsultationId: tlc.id, source: 'IA_LOCALE', modele: 'qwen2.5:3b',
      conduiteATenir: expect.stringContaining('consultation présentielle') });
    expect(r.corps.avertissement).toMatch(/relire/);
    conformeOpenApi('BrouillonCompteRendu', r.corps);

    const envoye = ollama.requetes[0].corps;
    expect(ollama.requetes[0].url).toBe('/api/chat');
    expect(envoye).toMatchObject({ model: 'qwen2.5:3b', stream: false, format: { required: ['motif', 'constatations', 'conduiteATenir'] } });
    expect(envoye.messages[0].content).toMatch(/n'invente aucun/i);           // consignes de sécurité
    expect(envoye.messages[1].content).toContain(NOTES);
    expect(envoye.messages[1].content).toContain('SpO2 : 92 à 93 %');           // constantes de l'appel transmises
    expect(envoye.messages[1].content).not.toMatch(/Trabelsi|Fatma/);           // aucune identité nominative envoyée
  });

  it('modèle hors schéma : brouillon de secours, sans erreur pour le médecin', async () => {
    ollama = await serveurFactice(() => ({ json: { message: { content: '{"motif": "x"}' } } }));
    env = await demarrer({ redacteurIa: creerRedacteurOllama({ url: ollama.url, modele: 'qwen2.5:3b' }) });
    const tlc = await appelEnCours();
    const r = await env.api('POST', `/api/teleconsultations/${tlc.id}/brouillon-compte-rendu`, { notes: NOTES });
    expect(r.corps).toMatchObject({ source: 'MODELE_TEXTE', conduiteATenir: 'À compléter par le médecin.' });
    expect(r.corps.avertissement).toMatch(/non conforme/);
  });

  it('IA injoignable : brouillon de secours contenant les notes et les constantes', async () => {
    env = await demarrer({ redacteurIa: creerRedacteurOllama({ url: 'http://127.0.0.1:1', modele: 'qwen2.5:3b', delaiMs: 500 }) });
    const tlc = await appelEnCours();
    const r = await env.api('POST', `/api/teleconsultations/${tlc.id}/brouillon-compte-rendu`, { notes: NOTES });
    expect(r.corps.source).toBe('MODELE_TEXTE');
    expect(r.corps.constatations).toContain(NOTES);
    expect(r.corps.constatations).toContain('Score NEWS2 maximal : 5 (niveau ORANGE)');
    conformeOpenApi('BrouillonCompteRendu', r.corps);
  });
});

describe('Règles d\'accès au brouillon', () => {
  it('409 avant le début de l\'appel, 400 sans notes, 404 si inconnue ; possible après la fin', async () => {
    env = await demarrer();
    const tlc = (await env.api('POST', '/api/teleconsultations', { patientId: 'P001', medecinId: 'M001', motif: 'Contrôle' })).corps;
    expect((await env.api('POST', `/api/teleconsultations/${tlc.id}/brouillon-compte-rendu`, { notes: NOTES })).statut).toBe(409);
    expect((await env.api('POST', `/api/teleconsultations/${tlc.id}/brouillon-compte-rendu`, {})).statut).toBe(400);
    expect((await env.api('POST', '/api/teleconsultations/TLC-999999/brouillon-compte-rendu', { notes: NOTES })).statut).toBe(404);
    const passee = (await env.api('GET', '/api/teleconsultations?patientId=P002&statut=TERMINEE')).corps[0];
    expect((await env.api('POST', `/api/teleconsultations/${passee.id}/brouillon-compte-rendu`, { notes: NOTES })).statut).toBe(200);
  });

  it('signale clairement les constantes simulées dans le résumé', () => {
    const texte = decrireConstantes({ nombreMesures: 3, sources: ['grpc', 'simulator'], spo2: { min: 97, max: 97 }, scoreNews2Max: 0, niveauRisqueMax: 'VERT' });
    expect(texte).toContain('SIMULÉES');
    expect(decrireConstantes(null)).toMatch(/Aucune constante/);
  });
});
