// Téléconsultations de démo, cohérentes avec les autres services : la téléconsultation passée
// de P002 correspond au compte rendu présent dans le tableau de bord (service 3).
const JOUR = 86_400_000;

export function teleconsultationsDemo(maintenant) {
  const debutPassee = new Date(maintenant.getTime() - 9 * JOUR);
  return [
    {
      patientId: 'P002', medecinId: 'M002', rdvId: null, motif: 'Suivi BPCO : gêne respiratoire depuis 2 jours',
      statut: 'TERMINEE', creeLe: new Date(debutPassee.getTime() - 3_600_000), debut: debutPassee,
      fin: new Date(debutPassee.getTime() + 840_000), dureeSecondes: 840, decision: 'RAS', notesAssisteesIa: false,
      notes: 'Exacerbation légère de BPCO. Majoration du bronchodilatateur, surveillance de la SpO2 renforcée.',
      workflowId: null, idempotencyKey: null, constantesResume: null,
    },
    {
      patientId: 'P002', medecinId: 'M002', rdvId: null, motif: 'Contrôle après exacerbation de BPCO',
      statut: 'PLANIFIEE', creeLe: maintenant, debut: null, fin: null, dureeSecondes: null, decision: null,
      notesAssisteesIa: false, notes: null, workflowId: null, idempotencyKey: null, constantesResume: null,
    },
  ];
}
