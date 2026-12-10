"""Workflow B (alerte ORANGE) : téléconsultation, attente, décisions, réorientation, compensation."""
from tests.factices import alerte, env  # noqa: F401  (fixture)

ORANGE = alerte("P002", "ORANGE", "SCORE_NEWS2_ELEVE")


def fin_appel(wf, decision="RAS", duree=600, notes="Désaturation modérée"):
    return {"evenement": "teleconsultation-terminee", "teleconsultationId": wf["contexte"]["teleconsultationId"],
            "workflowId": wf["id"], "decision": decision, "dureeSecondes": duree, "notes": notes}


async def test_jusqu_a_l_attente_de_fin_d_appel(env):
    decision, wf = await env.lancer(ORANGE)
    assert decision["action"] == "WORKFLOW_B"
    assert env.etapes(wf) == [
        ("ALERTE_RECUE", "SUCCES"), ("ALERTE_DASHBOARD", "SUCCES"), ("CHOIX_MEDECIN", "SUCCES"),
        ("DROITS_TELECONSULTATION", "SUCCES"), ("RDV_TELECONSULTATION", "SUCCES"),
        ("CREATION_TELECONSULTATION", "SUCCES"), ("ATTENTE_FIN_APPEL", "EN_COURS"),
    ]
    assert wf["statut"] == "EN_ATTENTE"
    assert wf["contexte"]["medecinId"] == "M002"                         # médecin traitant de P002 (téléconsultation)
    creation = env.clients.teleconsultation.appels_de("creer")[0][1][0]
    assert creation == {"patientId": "P002", "medecinId": "M002", "rdvId": "RDV-000001",
                        "motif": creation["motif"], "workflowId": wf["id"]}
    rdv = env.clients.portail.reservations[0]
    assert (rdv["type"], rdv["origine"], rdv["workflowId"]) == ("TELECONSULTATION", "WORKFLOW", wf["id"])


async def test_decision_consultation_presentielle(env):
    _, wf = await env.lancer(ORANGE)
    reponse = await env.orch.sur_fin_teleconsultation(fin_appel(wf, "CONSULTATION_PRESENTIELLE"))
    await env.orch.attendre_taches()
    wf = await env.depot.obtenir(wf["id"])
    assert reponse == {"traite": True, "workflowId": wf["id"]}
    assert env.etapes(wf)[6:] == [("ATTENTE_FIN_APPEL", "SUCCES"), ("SUITE_DECISION", "SUCCES"),
                                  ("FEUILLE_DE_SOINS", "SUCCES"), ("COMPTE_RENDU", "SUCCES")]
    assert env.clients.portail.reservations[1]["type"] == "PRESENTIEL"
    *_, (p, medecin, actes, ref), _ = env.clients.dpi.appels_de("emettre_feuille")[0]
    assert (medecin, actes) == ("M002", ("TLC",))
    assert env.clients.dashboard.comptes_rendus[0] == {"patientId": "P002", "teleconsultationId": "TLC-000010",
                                                       "notes": "Désaturation modérée", "decision": "CONSULTATION_PRESENTIELLE",
                                                       "dureeSecondes": 600}
    assert wf["statut"] == "TERMINE"


async def test_decision_ras_et_appel_non_realise(env):
    _, wf = await env.lancer(ORANGE)
    await env.orch.sur_fin_teleconsultation(fin_appel(wf, "RAS", duree=0, notes=None))
    await env.orch.attendre_taches()
    wf = await env.depot.obtenir(wf["id"])
    statuts = dict(env.etapes(wf))
    assert statuts["SUITE_DECISION"] == "IGNOREE" and statuts["FEUILLE_DE_SOINS"] == "IGNOREE"
    assert env.clients.dashboard.comptes_rendus[0]["notes"].startswith("Aucune note")
    assert wf["statut"] == "TERMINE"


async def test_decision_ambulance_bascule_sur_le_workflow_a_etape_3(env):
    _, b = await env.lancer(ORANGE)
    await env.orch.sur_fin_teleconsultation(fin_appel(b, "AMBULANCE"))
    await env.orch.attendre_taches()
    b = await env.depot.obtenir(b["id"])
    a = await env.depot.obtenir(b["contexte"]["sousWorkflowA"])
    assert (a["type"], a["parentId"], a["correlationId"]) == ("A", b["id"], b["correlationId"])
    # Le sous-workflow A commence à l'étape 3 : pas de nouvelle vérification d'historique et de droits
    assert [c for c, _ in env.etapes(a)] == ["ESCALADE_DEPUIS_B", "AMBULANCE", "RDV_URGENCE", "ALERTE_DASHBOARD", "FEUILLE_DE_SOINS"]
    assert a["statut"] == "TERMINE" and b["statut"] == "TERMINE"
    assert dict(env.etapes(b))["COMPTE_RENDU"] == "SUCCES"


async def test_webhook_idempotent(env):
    _, wf = await env.lancer(ORANGE)
    assert (await env.orch.sur_fin_teleconsultation(fin_appel(wf)))["traite"] is True
    await env.orch.attendre_taches()
    second = await env.orch.sur_fin_teleconsultation(fin_appel(wf))        # le service 5 renvoie le webhook
    assert second["traite"] is False and "TERMINE" in second["raison"]
    assert len(env.clients.dashboard.comptes_rendus) == 1
    assert (await env.orch.sur_fin_teleconsultation({**fin_appel(wf), "workflowId": "WF-B-999999"}))["raison"] == "workflow inconnu"


async def test_acte_non_couvert_reorientation_presentiel(env):
    """P005 (filière remboursement) : la téléconsultation n'est pas couverte → RDV présentiel."""
    _, wf = await env.lancer(alerte("P005", "ORANGE", "SCORE_NEWS2_ELEVE"))
    assert env.etapes(wf)[-2:] == [("DROITS_TELECONSULTATION", "ECHEC"), ("REORIENTATION_PRESENTIEL", "SUCCES")]
    assert "ACTE_NON_COUVERT" in wf["etapes"][-1]["libelle"]
    assert env.clients.portail.reservations[0]["type"] == "PRESENTIEL"
    assert env.clients.teleconsultation.appels == []
    assert wf["statut"] == "TERMINE_AVEC_AVERTISSEMENTS"


async def test_compensation_si_la_teleconsultation_ne_peut_etre_creee(env):
    env.clients.teleconsultation.en_panne = True
    _, wf = await env.lancer(ORANGE)
    assert env.etapes(wf)[-3:] == [("RDV_TELECONSULTATION", "COMPENSEE"), ("CREATION_TELECONSULTATION", "ECHEC"),
                                   ("COMPENSATION_RDV", "SUCCES")]
    assert env.clients.portail.annulations == ["RDV-000001"]
    assert len(env.clients.teleconsultation.appels) == 4                  # 1 essai + 3 nouvelles tentatives
    assert wf["statut"] == "COMPENSE"


async def test_creneau_pris_entre_temps_on_essaie_le_suivant(env):
    env.clients.portail.pris.add("CR-M002-1")
    _, wf = await env.lancer(ORANGE)
    assert env.clients.portail.reservations[0]["creneauId"] == "CR-M002-2"
    assert wf["statut"] == "EN_ATTENTE"
