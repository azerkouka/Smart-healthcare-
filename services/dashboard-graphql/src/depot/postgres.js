// Dépôt PostgreSQL (base dashboard_db). Toutes les lectures « par lot » utilisent
// WHERE … = ANY($1) : une seule requête SQL par DataLoader, quel que soit le nombre de patients.
import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { journal } from '../journal.js';
import { historiqueDemo, PATIENTS, SERVICES } from './donnees-demo.js';

// Les colonnes DATE restent des chaînes AAAA-MM-JJ (pas de conversion vers un Date local)
pg.types.setTypeParser(1082, (v) => v);

const SCHEMA = `
CREATE TABLE IF NOT EXISTS service_hospitalier (
  id INTEGER PRIMARY KEY, code VARCHAR(20) UNIQUE NOT NULL, nom VARCHAR(80) NOT NULL,
  etage INTEGER, capacite_lits INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS patient_clinique (
  id VARCHAR(10) PRIMARY KEY, nom VARCHAR(80) NOT NULL, prenom VARCHAR(80) NOT NULL,
  date_naissance DATE NOT NULL, sexe CHAR(1) NOT NULL,
  service_id INTEGER REFERENCES service_hospitalier(id), pathologies TEXT[] NOT NULL DEFAULT '{}',
  niveau_risque VARCHAR(10) NOT NULL DEFAULT 'VERT', medecin_referent_id VARCHAR(10));
CREATE TABLE IF NOT EXISTS alerte (
  id UUID PRIMARY KEY, patient_id VARCHAR(10) NOT NULL REFERENCES patient_clinique(id),
  type VARCHAR(30) NOT NULL, priorite VARCHAR(10) NOT NULL, niveau_risque VARCHAR(10) NOT NULL,
  score_news2 INTEGER, message TEXT NOT NULL, source VARCHAR(20) NOT NULL,
  horodatage TIMESTAMPTZ NOT NULL, acquittee BOOLEAN NOT NULL DEFAULT FALSE,
  workflow_id VARCHAR(60), fiche_intervention JSONB);
CREATE INDEX IF NOT EXISTS idx_alerte_patient ON alerte (patient_id, horodatage DESC);
CREATE TABLE IF NOT EXISTS traitement (
  id SERIAL PRIMARY KEY, patient_id VARCHAR(10) NOT NULL REFERENCES patient_clinique(id),
  medicament VARCHAR(120) NOT NULL, posologie VARCHAR(200) NOT NULL,
  date_debut DATE NOT NULL, date_fin DATE, prescripteur_id VARCHAR(10));
CREATE TABLE IF NOT EXISTS compte_rendu (
  id UUID PRIMARY KEY, patient_id VARCHAR(10) NOT NULL REFERENCES patient_clinique(id),
  teleconsultation_id VARCHAR(30), auteur_id VARCHAR(10) NOT NULL, notes TEXT NOT NULL,
  decision VARCHAR(30), duree_secondes INTEGER, date TIMESTAMPTZ NOT NULL);
CREATE TABLE IF NOT EXISTS historique_niveau_risque (
  id SERIAL PRIMARY KEY, patient_id VARCHAR(10) NOT NULL REFERENCES patient_clinique(id),
  ancien VARCHAR(10) NOT NULL, nouveau VARCHAR(10) NOT NULL, motif TEXT, date TIMESTAMPTZ NOT NULL);
`;

const RANG_SQL = "CASE niveau_risque WHEN 'ROUGE' THEN 3 WHEN 'ORANGE' THEN 2 WHEN 'VERT' THEN 1 ELSE 0 END";

const versPatient = (l) => ({
  id: l.id, nom: l.nom, prenom: l.prenom, dateNaissance: l.date_naissance, sexe: l.sexe, serviceId: l.service_id,
  pathologies: l.pathologies, niveauRisque: l.niveau_risque, medecinReferentId: l.medecin_referent_id,
});
const versService = (l) => ({ id: l.id, code: l.code, nom: l.nom, etage: l.etage, capaciteLits: l.capacite_lits });
const versAlerte = (l) => ({
  id: l.id, patientId: l.patient_id, type: l.type, priorite: l.priorite, niveauRisque: l.niveau_risque,
  scoreNews2: l.score_news2, message: l.message, source: l.source, horodatage: l.horodatage,
  acquittee: l.acquittee, workflowId: l.workflow_id, ficheIntervention: l.fiche_intervention,
});
const versTraitement = (l) => ({
  id: String(l.id), patientId: l.patient_id, medicament: l.medicament, posologie: l.posologie,
  dateDebut: l.date_debut, dateFin: l.date_fin, prescripteurId: l.prescripteur_id,
});
const versCompteRendu = (l) => ({
  id: l.id, patientId: l.patient_id, teleconsultationId: l.teleconsultation_id, auteurId: l.auteur_id,
  notes: l.notes, decision: l.decision, dureeSecondes: l.duree_secondes, date: l.date,
});

export function creerDepotPostgres(url) {
  const pool = new pg.Pool({ connectionString: url, max: 5 });
  const q = async (sql, params) => (await pool.query(sql, params)).rows;

  async function attendre(tentatives = 20) {
    for (let i = 1; i <= tentatives; i += 1) {
      try { await pool.query('SELECT 1'); return; } catch (e) {
        journal.warn(`PostgreSQL indisponible (essai ${i}/${tentatives})`, { erreur: e.code ?? e.message });
        await new Promise((r) => setTimeout(r, 2000));
      }
    }
    throw new Error('PostgreSQL injoignable');
  }

  const ALERTE_COLS = 'id, patient_id, type, priorite, niveau_risque, score_news2, message, source, horodatage, acquittee, workflow_id, fiche_intervention';
  async function insererAlerte(client, a) {
    const id = a.id ?? randomUUID();
    const [l] = (await client.query(
      `INSERT INTO alerte (${ALERTE_COLS}) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
      [id, a.patientId, a.type, a.priorite, a.niveauRisque, a.scoreNews2 ?? null, a.message, a.source, a.horodatage,
        a.acquittee ?? false, a.workflowId ?? null, a.ficheIntervention ? JSON.stringify(a.ficheIntervention) : null],
    )).rows;
    return versAlerte(l);
  }

  return {
    nom: 'postgres',
    async initialiser({ donneesDemo, maintenant }) {
      await attendre();
      await pool.query(SCHEMA);
      const [{ n }] = await q('SELECT count(*)::int AS n FROM patient_clinique');
      if (!donneesDemo || n > 0) return false;
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        for (const s of SERVICES) {
          await client.query('INSERT INTO service_hospitalier VALUES ($1,$2,$3,$4,$5)', [s.id, s.code, s.nom, s.etage, s.capaciteLits]);
        }
        for (const p of PATIENTS) {
          await client.query('INSERT INTO patient_clinique VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
            [p.id, p.nom, p.prenom, p.dateNaissance, p.sexe, p.serviceId, p.pathologies, p.niveauRisque, p.medecinReferentId]);
        }
        const h = historiqueDemo(maintenant);
        for (const t of h.traitements) {
          await client.query('INSERT INTO traitement (patient_id, medicament, posologie, date_debut, date_fin, prescripteur_id) VALUES ($1,$2,$3,$4,$5,$6)',
            [t.patientId, t.medicament, t.posologie, t.dateDebut, t.dateFin, t.prescripteurId]);
        }
        for (const a of h.alertes) await insererAlerte(client, a);
        for (const c of h.comptesRendus) {
          await client.query('INSERT INTO compte_rendu VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
            [randomUUID(), c.patientId, c.teleconsultationId, c.auteurId, c.notes, c.decision, c.dureeSecondes, c.date]);
        }
        await client.query('COMMIT');
        return true;
      } catch (e) {
        await client.query('ROLLBACK');
        throw e;
      } finally {
        client.release();
      }
    },
    async disponible() { try { await pool.query('SELECT 1'); return true; } catch { return false; } },
    fermer: () => pool.end(),

    async tousLesServices() { return (await q('SELECT * FROM service_hospitalier ORDER BY id')).map(versService); },
    async servicesParIds(ids) { return (await q('SELECT * FROM service_hospitalier WHERE id = ANY($1)', [ids])).map(versService); },
    async patientsParIds(ids) { return (await q('SELECT * FROM patient_clinique WHERE id = ANY($1)', [ids])).map(versPatient); },
    async patientsParServices(ids) {
      return (await q(`SELECT * FROM patient_clinique WHERE service_id = ANY($1) ORDER BY ${RANG_SQL} DESC, nom`, [ids])).map(versPatient);
    },

    async rechercherPatients({ service, pathologie, niveauxRisque, recherche, limite, decalage }) {
      const conditions = [], params = [];
      const p = (v) => { params.push(v); return `$${params.length}`; };
      if (service) conditions.push(`service_id = (SELECT id FROM service_hospitalier WHERE code = ${p(service.toUpperCase())})`);
      if (pathologie) conditions.push(`EXISTS (SELECT 1 FROM unnest(pathologies) x WHERE x ILIKE ${p(`%${pathologie}%`)})`);
      if (niveauxRisque?.length) conditions.push(`niveau_risque = ANY(${p(niveauxRisque)})`);
      if (recherche) conditions.push(`(id || ' ' || nom || ' ' || prenom) ILIKE ${p(`%${recherche}%`)}`);
      const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
      return (await q(`SELECT * FROM patient_clinique ${where} ORDER BY ${RANG_SQL} DESC, nom LIMIT ${p(limite)} OFFSET ${p(decalage)}`, params))
        .map(versPatient);
    },

    async alertesParPatients(ids, parPatient = 50) {
      return (await q(`SELECT * FROM (SELECT a.*, row_number() OVER (PARTITION BY patient_id ORDER BY horodatage DESC) AS rang
                        FROM alerte a WHERE patient_id = ANY($1)) x WHERE rang <= $2 ORDER BY horodatage DESC`, [ids, parPatient]))
        .map(versAlerte);
    },
    async alertes({ nonAcquitteesSeulement, limite }) {
      return (await q(`SELECT * FROM alerte ${nonAcquitteesSeulement ? 'WHERE NOT acquittee' : ''} ORDER BY horodatage DESC LIMIT $1`, [limite]))
        .map(versAlerte);
    },
    async alertesPeriode(patientId, debut, fin) {
      return (await q('SELECT * FROM alerte WHERE patient_id = $1 AND horodatage BETWEEN $2 AND $3', [patientId, debut, fin])).map(versAlerte);
    },
    ajouterAlerte: (a) => insererAlerte(pool, a),
    async acquitterAlerte(id) {
      const lignes = await q('UPDATE alerte SET acquittee = TRUE WHERE id::text = $1 RETURNING *', [id]);
      return lignes[0] ? versAlerte(lignes[0]) : null;
    },

    async traitementsParPatients(ids) {
      return (await q('SELECT * FROM traitement WHERE patient_id = ANY($1) ORDER BY date_debut DESC, id', [ids])).map(versTraitement);
    },
    async comptesRendusParPatients(ids) {
      return (await q('SELECT * FROM compte_rendu WHERE patient_id = ANY($1) ORDER BY date DESC', [ids])).map(versCompteRendu);
    },
    async comptesRendusPeriode(patientId, debut, fin) {
      return (await q('SELECT * FROM compte_rendu WHERE patient_id = $1 AND date BETWEEN $2 AND $3', [patientId, debut, fin])).map(versCompteRendu);
    },
    async ajouterCompteRendu(c) {
      const [l] = await q('INSERT INTO compte_rendu VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *',
        [randomUUID(), c.patientId, c.teleconsultationId ?? null, c.auteurId, c.notes, c.decision ?? null, c.dureeSecondes ?? null, c.date]);
      return versCompteRendu(l);
    },

    async changerNiveauRisque(patientId, nouveau, motif, date) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const { rows: [avant] } = await client.query('SELECT niveau_risque FROM patient_clinique WHERE id = $1 FOR UPDATE', [patientId]);
        if (!avant) { await client.query('ROLLBACK'); return null; }
        await client.query('INSERT INTO historique_niveau_risque (patient_id, ancien, nouveau, motif, date) VALUES ($1,$2,$3,$4,$5)',
          [patientId, avant.niveau_risque, nouveau, motif ?? null, date]);
        const { rows: [p] } = await client.query('UPDATE patient_clinique SET niveau_risque = $2 WHERE id = $1 RETURNING *', [patientId, nouveau]);
        await client.query('COMMIT');
        return versPatient(p);
      } catch (e) {
        await client.query('ROLLBACK');
        throw e;
      } finally {
        client.release();
      }
    },
    async historiqueNiveauRisque(patientId) {
      return q('SELECT ancien, nouveau, motif, date FROM historique_niveau_risque WHERE patient_id = $1 ORDER BY date', [patientId]);
    },
  };
}
