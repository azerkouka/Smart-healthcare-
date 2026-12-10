// Données de démo du tableau de bord, cohérentes avec les autres services
// (mêmes patients P001–P010, mêmes médecins, traitements alignés sur les ordonnances du portail).
// Les dates sont relatives à « maintenant ».

export const SERVICES = [
  { id: 1, code: 'CARDIO', nom: 'Cardiologie', etage: 2, capaciteLits: 24 },
  { id: 2, code: 'PNEUMO', nom: 'Pneumologie', etage: 3, capaciteLits: 20 },
  { id: 3, code: 'GERIATRIE', nom: 'Gériatrie', etage: 1, capaciteLits: 30 },
  { id: 4, code: 'URGENCES', nom: 'Urgences', etage: 0, capaciteLits: 15 },
  { id: 5, code: 'MED_INTERNE', nom: 'Médecine interne', etage: 2, capaciteLits: 28 },
];

export const PATIENTS = [
  { id: 'P001', nom: 'Ben Salah', prenom: 'Mohamed', dateNaissance: '1959-03-12', sexe: 'M', serviceId: 1, niveauRisque: 'VERT', medecinReferentId: 'M001',
    pathologies: ['Cardiopathie ischémique', 'Post-infarctus', 'Dyslipidémie'] },
  { id: 'P002', nom: 'Trabelsi', prenom: 'Fatma', dateNaissance: '1954-07-21', sexe: 'F', serviceId: 2, niveauRisque: 'VERT', medecinReferentId: 'M002',
    pathologies: ['BPCO', 'Insuffisance respiratoire chronique'] },
  { id: 'P003', nom: 'Gharbi', prenom: 'Ali', dateNaissance: '1981-01-05', sexe: 'M', serviceId: 5, niveauRisque: 'VERT', medecinReferentId: 'M003',
    pathologies: ['Diabète de type 2'] },
  { id: 'P004', nom: 'Jlassi', prenom: 'Amel', dateNaissance: '1988-09-14', sexe: 'F', serviceId: 2, niveauRisque: 'VERT', medecinReferentId: 'M003',
    pathologies: ['Asthme'] },
  { id: 'P005', nom: 'Mansouri', prenom: 'Karim', dateNaissance: '1972-04-30', sexe: 'M', serviceId: 1, niveauRisque: 'VERT', medecinReferentId: 'M003',
    pathologies: ['Hypertension artérielle'] },
  { id: 'P006', nom: 'Hamdi', prenom: 'Sonia', dateNaissance: '1997-02-18', sexe: 'F', serviceId: 5, niveauRisque: 'VERT', medecinReferentId: 'M003',
    pathologies: ['Grossesse suivie'] },
  { id: 'P007', nom: 'Chaabane', prenom: 'Habib', dateNaissance: '1945-11-02', sexe: 'M', serviceId: 3, niveauRisque: 'ORANGE', medecinReferentId: 'M005',
    pathologies: ['Hypertension artérielle sévère', 'Risque de chute', "Troubles de l'équilibre"] },
  { id: 'P008', nom: 'Bouazizi', prenom: 'Nour', dateNaissance: '1992-06-08', sexe: 'F', serviceId: 5, niveauRisque: 'VERT', medecinReferentId: 'M003',
    pathologies: ['Migraine'] },
  { id: 'P009', nom: 'Khelifi', prenom: 'Youssef', dateNaissance: '1965-12-19', sexe: 'M', serviceId: 1, niveauRisque: 'VERT', medecinReferentId: 'M001',
    pathologies: ['Insuffisance cardiaque'] },
  { id: 'P010', nom: 'Ayari', prenom: 'Lina', dateNaissance: '2018-05-25', sexe: 'F', serviceId: 5, niveauRisque: 'VERT', medecinReferentId: 'M003',
    pathologies: ['Asthme pédiatrique'] },
];

const JOUR = 86_400_000;
const date = (maintenant, jours) => new Date(maintenant.getTime() + jours * JOUR).toISOString().slice(0, 10);
const instant = (maintenant, jours) => new Date(maintenant.getTime() + jours * JOUR);

/** Traitements, alertes et comptes rendus passés, relatifs à `maintenant`. */
export function historiqueDemo(maintenant) {
  return {
    traitements: [
      ['P001', 'Bisoprolol 5 mg', '1 comprimé le matin', -30, 60, 'M001'],
      ['P001', 'Acide acétylsalicylique 100 mg', '1 sachet par jour', -30, 60, 'M001'],
      ['P001', 'Atorvastatine 40 mg', '1 comprimé le soir', -30, 60, 'M001'],
      ['P002', 'Tiotropium 18 µg (inhalateur)', '1 inhalation le matin', -45, 45, 'M002'],
      ['P002', 'Salbutamol 100 µg', '2 bouffées si gêne respiratoire', -45, null, 'M002'],
      ['P005', 'Amlodipine 5 mg', '1 comprimé par jour', -60, 30, 'M003'],
      ['P006', 'Fer + acide folique', '1 comprimé par jour', -20, 40, 'M003'],
      ['P007', 'Périndopril 5 mg', '1 comprimé le matin', -15, 75, 'M005'],
      ['P007', 'Paracétamol 1 g', '1 comprimé si douleur', -15, -5, 'M005'],   // terminé
      ['P009', 'Furosémide 40 mg', '1 comprimé le matin', -200, null, 'M001'],
    ].map(([patientId, medicament, posologie, debut, fin, prescripteurId]) => ({
      patientId, medicament, posologie, dateDebut: date(maintenant, debut),
      dateFin: fin === null ? null : date(maintenant, fin), prescripteurId,
    })),
    alertes: [
      { patientId: 'P007', type: 'CHUTE', priorite: 'CRITIQUE', niveauRisque: 'ROUGE', scoreNews2: 4,
        message: "Chute détectée (pic d'accélération 3.1 g)", source: 'TELEMETRIE', jours: -20, acquittee: true },
      { patientId: 'P002', type: 'SCORE_NEWS2_ELEVE', priorite: 'MOYENNE', niveauRisque: 'ORANGE', scoreNews2: 5,
        message: 'Score NEWS2 = 5 (ORANGE) : dégradation clinique (FR, SpO2)', source: 'TELEMETRIE', jours: -10, acquittee: true },
      { patientId: 'P007', type: 'SCORE_NEWS2_ELEVE', priorite: 'MOYENNE', niveauRisque: 'ORANGE', scoreNews2: 5,
        message: 'Score NEWS2 = 5 (ORANGE) : dégradation clinique (FC, TAS)', source: 'TELEMETRIE', jours: -2, acquittee: false },
    ].map(({ jours, ...a }) => ({ ...a, horodatage: instant(maintenant, jours), workflowId: null, ficheIntervention: null })),
    comptesRendus: [
      { patientId: 'P002', teleconsultationId: null, auteurId: 'M002', decision: 'RAS', dureeSecondes: 840,
        notes: 'Exacerbation légère de BPCO. Majoration du bronchodilatateur, surveillance de la SpO2 renforcée.',
        date: instant(maintenant, -9) },
    ],
  };
}
