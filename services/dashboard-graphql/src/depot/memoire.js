// Dépôt en mémoire : même interface que le dépôt PostgreSQL.
// Utilisé par les tests et pour lancer le service sans base (DATABASE_URL absente).
import { randomUUID } from 'node:crypto';
import { comparerPatients } from '../risque.js';
import { historiqueDemo, PATIENTS, SERVICES } from './donnees-demo.js';

const copie = (x) => structuredClone(x);
const dansPeriode = (d, debut, fin) => d >= debut && d <= fin;

export function creerDepotMemoire() {
  let services = [], patients = [], alertes = [], traitements = [], comptesRendus = [], historiqueNiveau = [];
  let idTraitement = 0;

  return {
    nom: 'memoire',
    async initialiser({ donneesDemo, maintenant }) {
      if (!donneesDemo || patients.length) return false;
      services = copie(SERVICES);
      patients = copie(PATIENTS);
      const h = historiqueDemo(maintenant);
      traitements = h.traitements.map((t) => ({ id: String(++idTraitement), ...t }));
      alertes = h.alertes.map((a) => ({ id: randomUUID(), ...a }));
      comptesRendus = h.comptesRendus.map((c) => ({ id: randomUUID(), ...c }));
      return true;
    },
    async disponible() { return true; },
    async fermer() {},

    async tousLesServices() { return copie(services); },
    async servicesParIds(ids) { return copie(services.filter((s) => ids.includes(s.id))); },
    async patientsParIds(ids) { return copie(patients.filter((p) => ids.includes(p.id))); },
    async patientsParServices(ids) { return copie(patients.filter((p) => ids.includes(p.serviceId))).sort(comparerPatients); },

    async rechercherPatients({ service, pathologie, niveauxRisque, recherche, limite, decalage }) {
      const code = service && services.find((s) => s.code === service.toUpperCase());
      const r = recherche?.toLowerCase();
      return copie(patients.filter((p) =>
        (!service || p.serviceId === code?.id)
        && (!pathologie || p.pathologies.some((x) => x.toLowerCase().includes(pathologie.toLowerCase())))
        && (!niveauxRisque?.length || niveauxRisque.includes(p.niveauRisque))
        && (!r || `${p.id} ${p.nom} ${p.prenom}`.toLowerCase().includes(r)),
      ).sort(comparerPatients).slice(decalage, decalage + limite));
    },

    async alertesParPatients(ids, parPatient = 50) {
      return copie(ids.flatMap((id) => alertes.filter((a) => a.patientId === id)
        .sort((a, b) => b.horodatage - a.horodatage).slice(0, parPatient)));
    },
    async alertes({ nonAcquitteesSeulement, limite }) {
      return copie(alertes.filter((a) => !nonAcquitteesSeulement || !a.acquittee)
        .sort((a, b) => b.horodatage - a.horodatage).slice(0, limite));
    },
    async alertesPeriode(patientId, debut, fin) {
      return copie(alertes.filter((a) => a.patientId === patientId && dansPeriode(a.horodatage, debut, fin)));
    },
    async ajouterAlerte(a) {
      const alerte = { id: randomUUID(), acquittee: false, ...a };
      alertes.push(alerte);
      return copie(alerte);
    },
    async acquitterAlerte(id) {
      const a = alertes.find((x) => x.id === id);
      if (!a) return null;
      a.acquittee = true;
      return copie(a);
    },

    async traitementsParPatients(ids) { return copie(traitements.filter((t) => ids.includes(t.patientId))); },

    async comptesRendusParPatients(ids) {
      return copie(comptesRendus.filter((c) => ids.includes(c.patientId)).sort((a, b) => b.date - a.date));
    },
    async comptesRendusPeriode(patientId, debut, fin) {
      return copie(comptesRendus.filter((c) => c.patientId === patientId && dansPeriode(c.date, debut, fin)));
    },
    async ajouterCompteRendu(c) {
      const cr = { id: randomUUID(), ...c };
      comptesRendus.push(cr);
      return copie(cr);
    },

    async changerNiveauRisque(patientId, nouveau, motif, date) {
      const p = patients.find((x) => x.id === patientId);
      if (!p) return null;
      historiqueNiveau.push({ patientId, ancien: p.niveauRisque, nouveau, motif, date });
      p.niveauRisque = nouveau;
      return copie(p);
    },
    async historiqueNiveauRisque(patientId) { return copie(historiqueNiveau.filter((h) => h.patientId === patientId)); },
  };
}
