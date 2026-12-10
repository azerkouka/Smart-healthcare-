"""Workflows A et B, en mode codé : déterministes, testables, traçables.

Chaque bloc try/except ci-dessous EST la politique d'erreur de l'étape (docs/CONCEPTION.md § 8).
Les clés d'idempotence sont dérivées de l'identifiant du workflow (« WF-A-000001:ambulance ») :
un même workflow rejoué ne crée jamais deux ambulances ni deux feuilles de soins.
"""
from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Any

from ..erreurs import ErreurMetier
from .execution import EchecEtape, Executeur, WorkflowInterrompu

if TYPE_CHECKING:
    from .orchestrateur import Orchestrateur

ACTE_TRANSPORT = "TS-SMUR"
ACTES_URGENCE = ["TS-SMUR", "K-ECG"]
ACTE_TELECONSULTATION = "TLC"


# --- Résumés enregistrés avec chaque étape (affichés dans la page d'administration) ---------
def _resume_historique(h: dict) -> dict:
    ald = (h.get("affectionsLongueDuree") or {}).get("ald") or []
    actes = (h.get("actes") or {}).get("acte") or []
    return {"affections": [f"{a['code']} {a['libelle']}" for a in ald],
            "derniersActes": [f"{str(a['dateSoins'])[:10]} {a['codeActe']} {a['libelle']}" for a in actes[-3:]],
            "nombreActes": len(actes)}


def _resume_droits(d: dict) -> dict:
    return {"filiere": d.get("filiere"), "priseEnCharge": d.get("priseEnCharge"), "taux": float(d["tauxRemboursement"]),
            "motifTaux": d.get("motifTaux"), "plafondRestant": d.get("plafondRestant")}


class Workflows:
    def __init__(self, ex: Executeur, clients, config, orchestrateur: "Orchestrateur") -> None:
        self.ex = ex
        self.c = clients
        self.config = config
        self.orchestrateur = orchestrateur

    # =====================================================================================
    # WORKFLOW A : alerte d'urgence à domicile (ROUGE)
    # =====================================================================================
    async def executer_a(self, wf: dict, depuis_etape: int = 1) -> dict:
        ex, c, p, cid, al = self.ex, self.c, wf["patientId"], wf["correlationId"], wf["declencheur"]
        try:
            droits: dict | None = None
            refus_droits: str | None = None
            historique: dict = {}

            # 1. gRPC : réception de l'alerte ROUGE
            if depuis_etape <= 1:
                await ex.note(wf, "ALERTE_RECUE", f"Alerte {al['type']} ({al['niveauRisque']}) reçue", "gRPC", "SUCCES", reponse=al)

            # 2. SOAP : historique certifié + droits CNAM (en parallèle logique, séquentiels ici pour la traçabilité)
            if depuis_etape <= 2:
                aujourdhui = ex.horloge().date()
                try:
                    h = await ex.etape(wf, "HISTORIQUE_CNAM", "Historique certifié des actes (12 derniers mois)", "SOAP",
                                       lambda: c.dpi.consulter_historique(p, aujourdhui - timedelta(days=365), aujourdhui, cid),
                                       requete={"identifiantPatient": p}, resumer=_resume_historique)
                    historique = _resume_historique(h)
                except EchecEtape:
                    pass                    # Politique : on continue sans antécédents (avertissement)
                try:
                    d = await ex.etape(wf, "DROITS_CNAM", "Vérification des droits CNAM (transport SMUR)", "SOAP",
                                       lambda: c.dpi.verifier_droits(p, ACTE_TRANSPORT, cid),
                                       requete={"identifiantPatient": p, "codeActe": ACTE_TRANSPORT}, resumer=_resume_droits)
                    droits = _resume_droits(d)
                except EchecEtape as e:
                    # Politique : l'URGENCE VITALE PRIME. Droits fermés → on continue ; la prise en charge
                    # est « non garantie » et la facturation sera régularisée.
                    refus_droits = e.code if e.metier else "SERVICE_INDISPONIBLE"
                await ex.contexte(wf, droits=droits, refusDroits=refus_droits, historique=historique)

            # 3a. REST : ambulance P1 (étape CRITIQUE)
            try:
                ambulance = await ex.etape(
                    wf, "AMBULANCE", "Déclenchement d'une ambulance (priorité P1)", "REST",
                    lambda: c.portail.dispatcher_ambulance({"patientId": p, "priorite": "P1", "workflowId": wf["id"],
                                                             "motif": f"{al['type']} : {al['message']}"},
                                                            cle=f"{wf['id']}:ambulance", correlation_id=cid),
                    requete={"patientId": p, "priorite": "P1"},
                    resumer=lambda a: {k: a.get(k) for k in ("id", "statut", "vehicule", "delaiEstimeMinutes")})
            except EchecEtape as e:
                # Politique : sans ambulance, le workflow échoue, mais le médecin DOIT être prévenu
                try:
                    await ex.etape(wf, "ALERTE_ECHEC_AMBULANCE", "Alerte critique : ambulance non engagée", "GraphQL",
                                   lambda: c.dashboard.ajouter_alerte({
                                       "patientId": p, "type": al["type"], "priorite": "CRITIQUE", "niveauRisque": "ROUGE",
                                       "scoreNews2": al.get("scoreNews2"), "source": "ORCHESTRATEUR", "workflowId": wf["id"],
                                       "message": f"AMBULANCE NON ENGAGÉE ({e.cause}) : appeler immédiatement le SAMU (190). {al['message']}"},
                                       cid))
                except EchecEtape:
                    pass
                return await ex.terminer(wf, "ECHEC")
            await ex.contexte(wf, ambulanceId=ambulance["id"])

            # 3b. REST : RDV d'URGENCE (non critique : l'ambulance n'est jamais annulée pour un RDV)
            rdv: dict | None = None
            try:
                rdv = await ex.etape(
                    wf, "RDV_URGENCE", "Réservation d'un créneau d'URGENCE", "REST",
                    lambda: c.portail.reserver({"patientId": p, "type": "URGENCE", "motif": f"{al['type']} : {al['message']}",
                                                "origine": "WORKFLOW", "workflowId": wf["id"]},
                                               cle=f"{wf['id']}:rdv-urgence", correlation_id=cid),
                    resumer=lambda r: {k: r.get(k) for k in ("id", "medecinId", "medecinNom", "debut")})
                await ex.contexte(wf, rdvUrgenceId=rdv["id"])
            except EchecEtape:
                pass

            # 4. GraphQL : fiche d'intervention enrichie sur le tableau de bord du médecin
            fiche = {
                "ambulanceId": ambulance["id"], "statutAmbulance": ambulance.get("statut"),
                "delaiEstimeMinutes": ambulance.get("delaiEstimeMinutes"), "rendezVousUrgenceId": rdv["id"] if rdv else None,
                "droitsCNAMOuverts": True if droits else (False if refus_droits in ("DROITS_FERMES",) else None),
                "tauxRemboursement": droits["taux"] if droits else None,
                "affectionsLongueDuree": wf["contexte"].get("historique", {}).get("affections", []),
                "derniersActes": wf["contexte"].get("historique", {}).get("derniersActes", []),
            }
            try:
                await ex.etape(wf, "ALERTE_DASHBOARD", "Fiche d'intervention sur le tableau de bord", "GraphQL",
                               lambda: c.dashboard.ajouter_alerte({
                                   "patientId": p, "type": al["type"], "priorite": al.get("priorite") or "CRITIQUE",
                                   "niveauRisque": "ROUGE", "scoreNews2": al.get("scoreNews2"), "message": al["message"],
                                   "source": "ORCHESTRATEUR", "workflowId": wf["id"], "ficheIntervention": fiche}, cid),
                               requete={"ficheIntervention": fiche}, resumer=lambda a: {"alerteId": a["id"]})
            except EchecEtape:
                pass                        # Politique : l'alerte brute existe déjà dans la télémétrie

            # 5. SOAP : feuille de soins de l'intervention
            if refus_droits == "DROITS_FERMES":
                await ex.note(wf, "FEUILLE_DE_SOINS", "Feuille de soins de l'intervention", "SOAP", "IGNOREE",
                              erreur="Droits CNAM fermés : facturation à régulariser par le service administratif")
            else:
                try:
                    await ex.etape(wf, "FEUILLE_DE_SOINS", "Feuille de soins de l'intervention (SMUR + ECG)", "SOAP",
                                   lambda: c.dpi.emettre_feuille(p, self.config.medecin_urgentiste, ACTES_URGENCE,
                                                                 f"{wf['id']}:feuille", cid),
                                   requete={"actes": ACTES_URGENCE, "referenceExterne": f"{wf['id']}:feuille"},
                                   resumer=lambda f: {"numero": f["numero"], "montantTotal": f["montantTotal"],
                                                      "partCNAM": f["partCNAM"], "partPatient": f["partPatient"]})
                except EchecEtape:
                    pass                    # Politique : feuille « à régulariser »

            return await ex.terminer(wf)
        except WorkflowInterrompu:
            return await self.ex.depot.obtenir(wf["id"])

    # =====================================================================================
    # WORKFLOW B : pré-alerte et téléconsultation (ORANGE)
    # =====================================================================================
    async def executer_b(self, wf: dict) -> dict:
        ex, c, p, cid, al = self.ex, self.c, wf["patientId"], wf["correlationId"], wf["declencheur"]
        motif = f"Pré-alerte {al['type']} : {al['message']}"
        try:
            # 1. gRPC : réception de l'alerte ORANGE
            await ex.note(wf, "ALERTE_RECUE", f"Alerte {al['type']} ({al['niveauRisque']}) reçue", "gRPC", "SUCCES", reponse=al)

            # 1 bis. GraphQL : la pré-alerte apparaît dans le flux temps réel du tableau de bord
            try:
                await ex.etape(wf, "ALERTE_DASHBOARD", "Pré-alerte sur le tableau de bord", "GraphQL",
                               lambda: c.dashboard.ajouter_alerte({
                                   "patientId": p, "type": al["type"], "priorite": al.get("priorite") or "MOYENNE",
                                   "niveauRisque": "ORANGE", "scoreNews2": al.get("scoreNews2"), "message": al["message"],
                                   "source": "ORCHESTRATEUR", "workflowId": wf["id"]}, cid),
                               resumer=lambda a: {"alerteId": a["id"]})
            except EchecEtape:
                pass

            # Choix du médecin : le médecin traitant s'il pratique la téléconsultation, sinon un généraliste
            try:
                medecin = await ex.etape(wf, "CHOIX_MEDECIN", "Choix du médecin (médecin traitant pratiquant la téléconsultation)",
                                         "REST", lambda: self._choisir_medecin(p, cid), resumer=lambda m: m)
            except EchecEtape:
                return await ex.terminer(wf, "ECHEC")
            await ex.contexte(wf, medecinId=medecin["id"])

            # 2. SOAP : la téléconsultation est-elle couverte ?
            try:
                droits = await ex.etape(wf, "DROITS_TELECONSULTATION", "Couverture CNAM de l'acte de téléconsultation", "SOAP",
                                        lambda: c.dpi.verifier_droits(p, ACTE_TELECONSULTATION, cid),
                                        requete={"identifiantPatient": p, "codeActe": ACTE_TELECONSULTATION}, resumer=_resume_droits)
                await ex.contexte(wf, droits=_resume_droits(droits))
            except EchecEtape as e:
                if e.metier:
                    # Politique : acte non couvert ou droits fermés → réorientation vers une consultation présentielle
                    try:
                        await ex.etape(wf, "REORIENTATION_PRESENTIEL",
                                       f"Téléconsultation non prise en charge ({e.code}) : rendez-vous présentiel", "REST",
                                       lambda: self._reserver_premier_creneau(wf, medecin["id"], "PRESENTIEL", motif, f"{wf['id']}:rdv-presentiel"),
                                       resumer=lambda r: {k: r.get(k) for k in ("id", "debut", "medecinNom")})
                    except EchecEtape:
                        return await ex.terminer(wf, "ECHEC")
                    return await ex.terminer(wf)
                # Service CNAM indisponible : le suivi médical ne doit pas attendre la facturation, on continue

            # 3. REST : rendez-vous de TÉLÉCONSULTATION
            try:
                rdv = await ex.etape(wf, "RDV_TELECONSULTATION", "Réservation d'un créneau de téléconsultation", "REST",
                                     lambda: self._reserver_premier_creneau(wf, medecin["id"], "TELECONSULTATION", motif, f"{wf['id']}:rdv-tlc"),
                                     resumer=lambda r: {k: r.get(k) for k in ("id", "debut", "medecinNom")})
            except EchecEtape:
                return await ex.terminer(wf, "ECHEC")
            await ex.contexte(wf, rdvId=rdv["id"])

            # 4. Service 5 : création de la téléconsultation (il notifie lui-même médecin et patient)
            try:
                tlc = await ex.etape(wf, "CREATION_TELECONSULTATION", "Création de la téléconsultation et envoi des liens", "REST",
                                     lambda: c.teleconsultation.creer({"patientId": p, "medecinId": medecin["id"], "rdvId": rdv["id"],
                                                                       "motif": motif[:500], "workflowId": wf["id"]},
                                                                      cle=f"{wf['id']}:teleconsultation", correlation_id=cid),
                                     resumer=lambda t: {k: t.get(k) for k in ("id", "statut", "lienPatient", "lienMedecin")})
            except EchecEtape:
                # Politique : COMPENSATION. Le rendez-vous de l'étape 3 n'a plus de sens, on l'annule.
                try:
                    await ex.etape(wf, "COMPENSATION_RDV", f"Compensation : annulation du rendez-vous {rdv['id']}", "REST",
                                   lambda: c.portail.annuler(rdv["id"], cid))
                    await ex.marquer_compensee(wf, "RDV_TELECONSULTATION")
                except EchecEtape:
                    pass
                return await ex.terminer(wf, "COMPENSE")
            await ex.contexte(wf, teleconsultationId=tlc["id"], lienPatient=tlc.get("lienPatient"),
                              lienMedecin=tlc.get("lienMedecin"), attenteDepuis=ex.horloge().isoformat())

            # 5. Attente de la fin de l'appel (webhook du service 5) : le workflow est mis en pause
            await ex.note(wf, "ATTENTE_FIN_APPEL", "En attente de la fin de la téléconsultation", "WebSocket", "EN_COURS")
            await ex.changer_statut(wf, "EN_ATTENTE")
            return await ex.depot.obtenir(wf["id"])
        except WorkflowInterrompu:
            return await ex.depot.obtenir(wf["id"])

    async def suite_b(self, wf: dict, fin: dict) -> dict:
        """Reprise du workflow B à la fin de l'appel (étapes 5' à 7)."""
        ex, c, p, cid = self.ex, self.c, wf["patientId"], wf["correlationId"]
        decision, duree = fin.get("decision"), fin.get("dureeSecondes") or 0
        medecin_id = wf["contexte"].get("medecinId")
        try:
            await ex.cloturer(wf, "ATTENTE_FIN_APPEL", "SUCCES", reponse={"decision": decision, "dureeSecondes": duree})

            # 5'. Suite selon la DÉCISION DU MÉDECIN
            if decision == "CONSULTATION_PRESENTIELLE":
                try:
                    await ex.etape(wf, "SUITE_DECISION", "Décision : consultation présentielle, réservation", "REST",
                                   lambda: self._reserver_premier_creneau(wf, medecin_id, "PRESENTIEL",
                                                                          "Suite de téléconsultation", f"{wf['id']}:rdv-presentiel"),
                                   resumer=lambda r: {k: r.get(k) for k in ("id", "debut", "medecinNom")})
                except EchecEtape:
                    pass
            elif decision == "AMBULANCE":
                # Bascule sur le workflow A à partir de l'étape 3 (ambulance, RDV d'urgence, alerte, feuille)
                sous = await ex.etape(wf, "SUITE_DECISION", "Décision : ambulance, bascule sur le workflow A (étape 3)", "Interne",
                                      lambda: self.orchestrateur.lancer_sous_workflow_a(wf, fin),
                                      resumer=lambda s: {"sousWorkflow": s["id"], "statut": s["statut"]})
                await ex.contexte(wf, sousWorkflowA=sous["id"])
            else:
                await ex.note(wf, "SUITE_DECISION", "Décision : RAS, aucune action", "Interne", "IGNOREE")

            # 6. SOAP : feuille de soins de la téléconsultation
            if duree == 0:
                await ex.note(wf, "FEUILLE_DE_SOINS", "Feuille de soins (téléconsultation)", "SOAP", "IGNOREE",
                              erreur="Appel non réalisé (durée nulle) : aucun acte à facturer")
            else:
                try:
                    await ex.etape(wf, "FEUILLE_DE_SOINS", "Feuille de soins de la téléconsultation", "SOAP",
                                   lambda: c.dpi.emettre_feuille(p, medecin_id, [ACTE_TELECONSULTATION], f"{wf['id']}:feuille", cid),
                                   resumer=lambda f: {"numero": f["numero"], "montantTotal": f["montantTotal"], "partCNAM": f["partCNAM"]})
                except EchecEtape:
                    pass

            # 7. GraphQL : compte rendu dans le dossier du tableau de bord
            try:
                await ex.etape(wf, "COMPTE_RENDU", "Compte rendu de téléconsultation", "GraphQL",
                               lambda: c.dashboard.ajouter_compte_rendu({
                                   "patientId": p, "teleconsultationId": fin.get("teleconsultationId"),
                                   "notes": fin.get("notes") or "Aucune note saisie par le médecin.",
                                   "decision": decision, "dureeSecondes": duree}, cid),
                               resumer=lambda r: {"compteRenduId": r["id"]})
            except EchecEtape:
                pass
            return await ex.terminer(wf)
        except WorkflowInterrompu:
            return await ex.depot.obtenir(wf["id"])

    # --- Aides du workflow B ----------------------------------------------------------------
    async def _choisir_medecin(self, patient_id: str, cid: str) -> dict:
        profil = await self.c.portail.profil(patient_id, cid)
        medecins = await self.c.portail.medecins(teleconsultation=True, correlation_id=cid)
        if not medecins:
            raise ErreurMetier("portail-rest", "aucun-medecin", "aucun médecin ne pratique la téléconsultation")
        traitant = next((m for m in medecins if m["id"] == profil.get("medecinTraitantId")), None)
        choisi = traitant or next((m for m in medecins if m["specialite"] == "MEDECINE_GENERALE"), medecins[0])
        return {"id": choisi["id"], "nom": f"Dr {choisi['prenom']} {choisi['nom']}", "specialite": choisi["specialite"],
                "medecinTraitant": traitant is not None}

    async def _reserver_premier_creneau(self, wf: dict, medecin_id: str, type_rdv: str, motif: str, cle: str) -> dict[str, Any]:
        """Premier créneau libre du médecin ; si un créneau est pris entre-temps (409), on essaie le suivant."""
        cid = wf["correlationId"]
        creneaux = await self.c.portail.creneaux_libres(medecin_id, type_rdv if type_rdv == "TELECONSULTATION" else None, 3, cid)
        for creneau in creneaux:
            try:
                return await self.c.portail.reserver({"patientId": wf["patientId"], "creneauId": creneau["id"], "type": type_rdv,
                                                      "motif": motif[:500], "origine": "WORKFLOW", "workflowId": wf["id"]},
                                                     cle=cle, correlation_id=cid)
            except ErreurMetier as e:
                if e.statut != 409:
                    raise
        raise ErreurMetier("portail-rest", "aucun-creneau", f"aucun créneau libre pour {medecin_id}")
