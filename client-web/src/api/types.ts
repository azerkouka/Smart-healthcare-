// Types métier partagés par les écrans. Ils reprennent les contrats (OpenAPI, SDL GraphQL, AsyncAPI).

export type Role = 'PATIENT' | 'MEDECIN' | 'ADMIN';
export type NiveauRisque = 'VERT' | 'ORANGE' | 'ROUGE' | 'INCONNU';
export type Decision = 'RAS' | 'CONSULTATION_PRESENTIELLE' | 'AMBULANCE';

export interface Utilisateur {
  username: string;
  role: Role;
  nom: string;
  patientId?: string | null;
  medecinId?: string | null;
}

// --- Service 2 : portail REST -----------------------------------------------------------
export interface Medecin { id: string; nom: string; prenom: string; specialite: string; teleconsultation: boolean }
export interface Creneau { id: string; medecinId: string; medecinNom?: string; specialite?: string; debut: string; fin: string; statut: string }
export type TypeRendezVous = 'PRESENTIEL' | 'TELECONSULTATION' | 'URGENCE';
export interface RendezVous {
  id: string; patientId: string; medecinId: string; medecinNom?: string; specialite?: string; creneauId?: string;
  debut: string; fin: string; type: TypeRendezVous; statut: 'CONFIRME' | 'ANNULE' | 'HONORE';
  motif?: string; origine?: string; workflowId?: string; creeLe: string;
}
export interface Page<T> { page: number; taille: number; total: number; pages: number; elements: T[] }
export interface Profil {
  patientId: string; nom: string; prenom: string; dateNaissance: string; sexe?: 'F' | 'M';
  telephone?: string; email?: string; adresse?: string; ville?: string;
  contactUrgenceNom?: string; contactUrgenceTelephone?: string; medecinTraitantId?: string;
}
export interface Ordonnance {
  id: string; patientId: string; medecinId: string; medecinNom?: string; date: string; renouvelable?: boolean;
  lignes: { medicament: string; posologie: string; dureeJours?: number }[];
}

// --- Service 5 : téléconsultation --------------------------------------------------------
export type StatutTeleconsultation = 'PLANIFIEE' | 'EN_COURS' | 'TERMINEE';
export interface Teleconsultation {
  id: string; patientId: string; medecinId: string; rdvId?: string; motif: string; statut: StatutTeleconsultation;
  creeLe: string; debut?: string; fin?: string; dureeSecondes?: number; notes?: string; decision?: Decision;
  notesAssisteesIa?: boolean; workflowId?: string; lienPatient: string; lienMedecin: string;
}
export interface BrouillonCompteRendu {
  teleconsultationId: string; motif: string; constatations: string; conduiteATenir: string;
  source: 'IA_LOCALE' | 'MODELE_TEXTE'; modele?: string; avertissement: string; dureeMs: number;
}

// --- Mesures de constantes (gRPC relayé en SSE ou Socket.IO) -----------------------------
export interface Mesure {
  patientId?: string;
  horodatage: string;
  frequenceCardiaque: number;
  spo2: number;
  frequenceRespiratoire: number;
  temperature: number;
  tensionSystolique: number;
  tensionDiastolique: number;
  scoreNews2: number;
  niveauRisque: NiveauRisque;
  source?: string;
}

// --- Orchestrateur -------------------------------------------------------------------------
export type StatutEtape = 'SUCCES' | 'EN_COURS' | 'ECHEC' | 'IGNOREE' | 'COMPENSEE';
export type StatutWorkflow = 'EN_COURS' | 'EN_ATTENTE' | 'TERMINE' | 'TERMINE_AVEC_AVERTISSEMENTS' | 'ECHEC' | 'COMPENSE';
export interface Etape {
  id: number; ordre: number; code: string; libelle: string; protocole: string; statut: StatutEtape;
  tentatives: number; debut: string; fin?: string | null; requete?: unknown; reponse?: unknown; erreur?: string | null;
}
export interface Workflow {
  id: string; type: 'A' | 'B'; statut: StatutWorkflow; patientId: string; correlationId?: string; parentId?: string | null;
  declencheur?: Record<string, unknown> | null; contexte?: Record<string, unknown>; debut: string; fin?: string | null; etapes: Etape[];
}
export interface SanteService {
  service: string; protocole: string; statut: 'UP' | 'DOWN' | 'DEGRADED' | string;
  latenceMs?: number | null; erreur?: string; details?: Record<string, unknown> | null;
}
