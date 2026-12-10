// Sources 2 et 3 : Service 2 Portail (rendez-vous) et Service 5 Téléconsultation (REST).
// Chaque appel transporte un LOT de patients (paramètre patientIds) : un seul aller-retour
// HTTP par requête GraphQL, quel que soit le nombre de patients affichés.

async function obtenirJson(url, correlationId, delaiMs, jeton) {
  const reponse = await fetch(url, {
    headers: { Accept: 'application/json', ...(correlationId ? { 'X-Correlation-Id': correlationId } : {}),
      ...(jeton ? { Authorization: `Bearer ${jeton}` } : {}) },
    signal: AbortSignal.timeout(delaiMs),
  });
  if (!reponse.ok) throw new Error(`HTTP ${reponse.status} sur ${new URL(url).pathname}`);
  return reponse.json();
}

function grouperParPatient(elements, patientIds) {
  const groupes = new Map(patientIds.map((id) => [id, []]));
  for (const e of elements) groupes.get(e.patientId)?.push(e);
  return groupes;
}

export function creerSourcePortail({ baseUrl, delaiMs = 2500, jeton = () => null }) {
  return {
    nom: 'portail',
    /** Map(patientId → RendezVous[]), toutes pages comprises. */
    async rendezVousParPatients(patientIds, correlationId) {
      const elements = [];
      for (let page = 1; ; page += 1) {
        const url = `${baseUrl}/api/rendez-vous?patientIds=${encodeURIComponent(patientIds.join(','))}&taille=100&page=${page}`;
        const corps = await obtenirJson(url, correlationId, delaiMs, jeton());
        elements.push(...corps.elements);
        if (page >= corps.pages) break;
      }
      return grouperParPatient(elements.map((r) => ({
        id: r.id, patientId: r.patientId, debut: new Date(r.debut), fin: new Date(r.fin), type: r.type,
        statut: r.statut, motif: r.motif ?? null, medecinId: r.medecinId, medecinNom: r.medecinNom ?? null,
        specialite: r.specialite ?? null,
      })), patientIds);
    },
  };
}

export function creerSourceTeleconsultation({ baseUrl, delaiMs = 2500, jeton = () => null }) {
  return {
    nom: 'teleconsultation',
    /** Map(patientId → Teleconsultation[]). */
    async teleconsultationsParPatients(patientIds, correlationId) {
      const url = `${baseUrl}/teleconsultation/api/teleconsultations?patientIds=${encodeURIComponent(patientIds.join(','))}`;
      const liste = await obtenirJson(url, correlationId, delaiMs, jeton());
      return grouperParPatient(liste.map((t) => ({
        id: t.id, patientId: t.patientId, statut: t.statut, motif: t.motif, medecinId: t.medecinId,
        rendezVousId: t.rdvId ?? null, debut: t.debut ? new Date(t.debut) : null, fin: t.fin ? new Date(t.fin) : null,
        dureeSecondes: t.dureeSecondes ?? null, decision: t.decision ?? null, creeLe: new Date(t.creeLe),
      })), patientIds);
    },
  };
}
