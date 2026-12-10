// Brouillon de compte rendu de téléconsultation.
//
// Principe : l'IA ASSISTE la rédaction, elle ne décide rien.
//  - Un modèle de langage LOCAL (Ollama) structure les notes rapides du médecin et les
//    constantes relevées pendant l'appel. Les données de santé ne quittent jamais la plateforme.
//  - La sortie est contrainte par un schéma JSON (« structured outputs » d'Ollama) : motif,
//    constatations, conduite à tenir. Pas de texte libre inexploitable.
//  - L'IA ne choisit PAS la décision (RAS / consultation / ambulance) : cette décision déclenche
//    un workflow et revient au médecin.
//  - Si le modèle est absent, trop lent ou répond hors schéma, un brouillon est produit par un
//    modèle de texte déterministe : la fonction reste toujours disponible.

export const AVERTISSEMENT = 'Brouillon généré automatiquement : à relire, corriger et valider par le médecin avant enregistrement.';

export const SCHEMA_BROUILLON = {
  type: 'object',
  properties: {
    motif: { type: 'string' },
    constatations: { type: 'string' },
    conduiteATenir: { type: 'string' },
  },
  required: ['motif', 'constatations', 'conduiteATenir'],
};

const CONSIGNES = `Tu es un assistant de rédaction médicale pour des téléconsultations, en français.
Tu rédiges un BROUILLON de compte rendu à partir des notes rapides du médecin et des constantes mesurées pendant l'appel.
Règles impératives :
- N'invente aucun symptôme, antécédent, examen ni traitement absent des données fournies.
- Reste factuel, clair et concis, dans un style médical professionnel, avec des phrases complètes.
- Ne pose pas de diagnostic définitif et ne choisis pas la décision finale : propose seulement une conduite à tenir que le médecin validera.
- Intègre les constantes utiles (valeurs extrêmes, score NEWS2) dans les constatations.
Réponds uniquement avec l'objet JSON demandé (champs motif, constatations, conduiteATenir).`;

const plage = (p, unite = '') => (p ? (p.min === p.max ? `${p.min}${unite}` : `${p.min} à ${p.max}${unite}`) : null);

/** Résumé des constantes de l'appel en lignes lisibles (utilisé par le prompt et par le modèle de texte). */
export function decrireConstantes(resume) {
  if (!resume?.nombreMesures) return 'Aucune constante transmise pendant l\'appel.';
  const lignes = [
    plage(resume.frequenceCardiaque, ' bpm') && `Fréquence cardiaque : ${plage(resume.frequenceCardiaque, ' bpm')}`,
    plage(resume.spo2, ' %') && `SpO2 : ${plage(resume.spo2, ' %')}`,
    plage(resume.frequenceRespiratoire, '/min') && `Fréquence respiratoire : ${plage(resume.frequenceRespiratoire, '/min')}`,
    plage(resume.temperature, ' °C') && `Température : ${plage(resume.temperature, ' °C')}`,
    plage(resume.tensionSystolique, ' mmHg') && `Tension systolique : ${plage(resume.tensionSystolique, ' mmHg')}`,
    `Score NEWS2 maximal : ${resume.scoreNews2Max} (niveau ${resume.niveauRisqueMax})`,
    `${resume.nombreMesures} mesures${resume.sources.includes('simulator') ? ' (dont des valeurs SIMULÉES, capteur indisponible)' : ''}`,
  ];
  return lignes.filter(Boolean).join('\n');
}

/** Brouillon déterministe, sans IA : mise en forme des notes et des constantes. */
export function brouillonModeleTexte({ motif, notes, resume }) {
  return {
    motif,
    constatations: `${notes.trim()}\n\nConstantes pendant l'appel :\n${decrireConstantes(resume)}`,
    conduiteATenir: 'À compléter par le médecin.',
  };
}

/** Client Ollama : appel /api/chat avec sortie JSON contrainte. */
export function creerRedacteurOllama({ url, modele, delaiMs = 90_000 }) {
  return {
    modele,
    async rediger({ motif, notes, resume }) {
      const invite = `Motif de la téléconsultation : ${motif}\n\nNotes rapides du médecin :\n${notes}\n\nConstantes mesurées pendant l'appel :\n${decrireConstantes(resume)}`;
      const reponse = await fetch(`${url}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(delaiMs),
        body: JSON.stringify({
          model: modele,
          stream: false,
          format: SCHEMA_BROUILLON,
          keep_alive: '30m',                                  // le modèle reste chargé entre deux appels
          options: { temperature: 0.2, num_predict: 700 },
          messages: [{ role: 'system', content: CONSIGNES }, { role: 'user', content: invite }],
        }),
      });
      if (!reponse.ok) throw new Error(`Ollama HTTP ${reponse.status} : ${(await reponse.text()).slice(0, 200)}`);
      const corps = await reponse.json();
      let brouillon;
      try {
        brouillon = JSON.parse(corps.message?.content ?? '');
      } catch {
        throw new Error('réponse du modèle non conforme (JSON illisible)');
      }
      for (const champ of SCHEMA_BROUILLON.required) {
        if (typeof brouillon[champ] !== 'string' || !brouillon[champ].trim()) {
          throw new Error(`réponse du modèle non conforme (champ « ${champ} » manquant)`);
        }
      }
      return { motif: brouillon.motif.trim(), constatations: brouillon.constatations.trim(), conduiteATenir: brouillon.conduiteATenir.trim() };
    },
  };
}

/** Service de brouillon : IA locale si possible, sinon modèle de texte. */
export function creerServiceBrouillon({ redacteurIa = null }) {
  return {
    async generer(teleconsultationId, donnees) {
      const debut = Date.now();
      if (redacteurIa) {
        try {
          const b = await redacteurIa.rediger(donnees);
          return { teleconsultationId, ...b, source: 'IA_LOCALE', modele: redacteurIa.modele, avertissement: AVERTISSEMENT, dureeMs: Date.now() - debut };
        } catch (e) {
          const cause = e.name === 'TimeoutError' ? 'délai dépassé' : e.message;
          return { teleconsultationId, ...brouillonModeleTexte(donnees), source: 'MODELE_TEXTE',
            avertissement: `${AVERTISSEMENT} IA locale indisponible (${cause}) : brouillon de secours.`, dureeMs: Date.now() - debut };
        }
      }
      return { teleconsultationId, ...brouillonModeleTexte(donnees), source: 'MODELE_TEXTE',
        avertissement: `${AVERTISSEMENT} IA locale non configurée : brouillon de secours.`, dureeMs: Date.now() - debut };
    },
  };
}
