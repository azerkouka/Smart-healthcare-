// Dépôt PostgreSQL (base teleconsultation_db).
import pg from 'pg';
import { journal } from '../journal.js';
import { teleconsultationsDemo } from './donnees-demo.js';

const SCHEMA = `
CREATE SEQUENCE IF NOT EXISTS seq_teleconsultation;
CREATE TABLE IF NOT EXISTS teleconsultation (
  id                   VARCHAR(20)  PRIMARY KEY,
  patient_id           VARCHAR(10)  NOT NULL,
  medecin_id           VARCHAR(10)  NOT NULL,
  rdv_id               VARCHAR(20),
  motif                TEXT         NOT NULL,
  statut               VARCHAR(12)  NOT NULL CHECK (statut IN ('PLANIFIEE', 'EN_COURS', 'TERMINEE')),
  cree_le              TIMESTAMPTZ  NOT NULL,
  debut                TIMESTAMPTZ,
  fin                  TIMESTAMPTZ,
  duree_secondes       INTEGER,
  notes                TEXT,
  decision             VARCHAR(30),
  notes_assistees_ia   BOOLEAN      NOT NULL DEFAULT FALSE,
  workflow_id          VARCHAR(60),
  idempotency_key      VARCHAR(128) UNIQUE,
  constantes_resume    JSONB
);
CREATE INDEX IF NOT EXISTS idx_tlc_patient ON teleconsultation (patient_id, cree_le DESC);
`;

const COLONNES = {
  patientId: 'patient_id', medecinId: 'medecin_id', rdvId: 'rdv_id', motif: 'motif', statut: 'statut',
  creeLe: 'cree_le', debut: 'debut', fin: 'fin', dureeSecondes: 'duree_secondes', notes: 'notes',
  decision: 'decision', notesAssisteesIa: 'notes_assistees_ia', workflowId: 'workflow_id',
  idempotencyKey: 'idempotency_key', constantesResume: 'constantes_resume',
};

const versObjet = (l) => (l ? {
  id: l.id, ...Object.fromEntries(Object.entries(COLONNES).map(([cle, col]) => [cle, l[col]])),
} : null);

const valeurs = (t) => Object.keys(COLONNES).map((cle) =>
  (cle === 'constantesResume' && t[cle] ? JSON.stringify(t[cle]) : t[cle] ?? (cle === 'notesAssisteesIa' ? false : null)));

export function creerDepotPostgres(url) {
  const pool = new pg.Pool({ connectionString: url, max: 5 });
  const q = async (sql, p) => (await pool.query(sql, p)).rows;

  const depot = {
    nom: 'postgres',
    async initialiser({ donneesDemo, maintenant }) {
      for (let i = 1; ; i += 1) {
        try { await pool.query('SELECT 1'); break; } catch (e) {
          if (i >= 20) throw new Error('PostgreSQL injoignable');
          journal.warn(`PostgreSQL indisponible (essai ${i}/20)`, { erreur: e.code ?? e.message });
          await new Promise((r) => setTimeout(r, 2000));
        }
      }
      await pool.query(SCHEMA);
      const [{ n }] = await q('SELECT count(*)::int AS n FROM teleconsultation');
      if (!donneesDemo || n > 0) return false;
      for (const t of teleconsultationsDemo(maintenant)) await depot.creer(t);
      return true;
    },
    async disponible() { try { await pool.query('SELECT 1'); return true; } catch { return false; } },
    fermer: () => pool.end(),

    async creer(tlc) {
      const cols = Object.values(COLONNES);
      const [l] = await q(
        `INSERT INTO teleconsultation (id, ${cols.join(', ')})
         VALUES ('TLC-' || lpad(nextval('seq_teleconsultation')::text, 6, '0'), ${cols.map((_, i) => `$${i + 1}`).join(', ')})
         RETURNING *`, valeurs(tlc));
      return versObjet(l);
    },
    async parId(id) { return versObjet((await q('SELECT * FROM teleconsultation WHERE id = $1', [id]))[0]); },
    async parCleIdempotence(cle) {
      return versObjet((await q('SELECT * FROM teleconsultation WHERE idempotency_key = $1', [cle]))[0]);
    },
    async lister({ patientIds, medecinId, statut } = {}) {
      const conditions = [], params = [];
      if (patientIds?.length) { params.push(patientIds); conditions.push(`patient_id = ANY($${params.length})`); }
      if (medecinId) { params.push(medecinId); conditions.push(`medecin_id = $${params.length}`); }
      if (statut) { params.push(statut); conditions.push(`statut = $${params.length}`); }
      const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
      return (await q(`SELECT * FROM teleconsultation ${where} ORDER BY cree_le DESC, id DESC`, params)).map(versObjet);
    },
    async enregistrer(tlc) {
      const cols = Object.values(COLONNES);
      const [l] = await q(
        `UPDATE teleconsultation SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')} WHERE id = $1 RETURNING *`,
        [tlc.id, ...valeurs(tlc)]);
      return versObjet(l);
    },
  };
  return depot;
}
