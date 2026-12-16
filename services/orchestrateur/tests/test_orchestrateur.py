"""Règles de déclenchement : déduplication, escalade B → A, délai d'attente, reprise au redémarrage."""
from datetime import datetime, timedelta, timezone

from app.moteur.orchestrateur import Orchestrateur
from tests.factices import alerte, env  # noqa: F401  (fixture)


async def test_alerte_repetee_dedupliquee(env):
    d1, _ = await env.lancer(alerte("P002", "ORANGE", "SCORE_NEWS2_ELEVE"))
    d2 = await env.orch.sur_alerte(alerte("P002", "ORANGE", "SCORE_NEWS2_ELEVE"))
    assert d1["action"] == "WORKFLOW_B"
    assert d2["action"] == "IGNOREE" and "déjà actif" in d2["raison"]
    assert len(await env.depot.lister()) == 1


async def test_alerte_rouge_pendant_un_workflow_b_escalade(env):
    _, b = await env.lancer(alerte("P002", "ORANGE", "SCORE_NEWS2_ELEVE"))       # B en attente de l'appel
    decision, a = await env.lancer(alerte("P002", "ROUGE", "DETRESSE_RESPIRATOIRE"))
    b = await env.depot.obtenir(b["id"])
    assert decision["action"] == "ESCALADE_VERS_A"
    assert b["statut"] == "ESCALADE"
    assert dict(env.etapes(b))["ATTENTE_FIN_APPEL"] == "IGNOREE"
    assert (a["parentId"], a["correlationId"], a["statut"]) == (b["id"], b["correlationId"], "TERMINE")
    # Le webhook arrivant ensuite pour B est ignoré
    assert (await env.orch.sur_fin_teleconsultation({"teleconsultationId": "TLC-000010", "workflowId": b["id"],
                                                     "decision": "RAS"}))["traite"] is False


async def test_alerte_rouge_repetee_ignoree_pendant_un_workflow_a(env):
    await env.orch.sur_alerte(alerte("P001"))                                       # A en cours (non attendu)
    assert (await env.orch.sur_alerte(alerte("P001")))["action"] == "IGNOREE"
    await env.orch.attendre_taches()


async def test_crise_qui_dure_une_seule_ambulance(env):
    """Le capteur rappelle l'alerte toutes les 60 s tant que la crise dure : une seule intervention."""
    d1, a = await env.lancer(alerte("P001"))
    assert d1["action"] == "WORKFLOW_A" and a["statut"] == "TERMINE"
    rappel = await env.orch.sur_alerte(alerte("P001"))                              # rappel 60 s plus tard
    assert rappel["action"] == "IGNOREE" and a["id"] in rappel["raison"]
    assert len(await env.depot.lister()) == 1


async def test_nouvelle_crise_apres_retour_a_la_normale(env):
    """Rappels espacés de 60 s : même épisode. Après un silence (retour à la normale), nouvel épisode."""
    instant = [datetime.now(timezone.utc)]
    orch = Orchestrateur(env.depot, env.bus, env.clients, env.config, horloge=lambda: instant[0])
    assert (await orch.sur_alerte(alerte("P001")))["action"] == "WORKFLOW_A"
    await orch.attendre_taches()
    instant[0] += timedelta(seconds=60)                                              # rappel du capteur
    assert (await orch.sur_alerte(alerte("P001")))["action"] == "IGNOREE"
    instant[0] += timedelta(seconds=env.config.fenetre_episode_s + 30)               # patient revenu à la normale
    assert (await orch.sur_alerte(alerte("P001")))["action"] == "WORKFLOW_A"         # nouvelle crise
    await orch.attendre_taches()
    assert len(await env.depot.lister()) == 2


async def test_rappel_relance_si_l_intervention_a_echoue(env):
    """Ambulance non engagée (workflow A en ECHEC) : le rappel suivant doit relancer l'intervention."""
    instant = [datetime.now(timezone.utc)]
    orch = Orchestrateur(env.depot, env.bus, env.clients, env.config, horloge=lambda: instant[0])
    await orch.sur_alerte(alerte("P001"))
    await orch.attendre_taches()
    premier = (await env.depot.lister())[0]
    await env.depot.maj_workflow(premier["id"], statut="ECHEC")
    instant[0] += timedelta(seconds=60)
    assert (await orch.sur_alerte(alerte("P001")))["action"] == "WORKFLOW_A"
    await orch.attendre_taches()


async def test_declenchement_manuel_toujours_possible_apres_une_intervention(env):
    await env.lancer(alerte("P007", "ROUGE", "CHUTE"))
    d = await env.orch.declencher_manuellement("A", "P007", "CHUTE", "Nouvelle chute constatée par le médecin")
    assert d["action"] == "WORKFLOW_A"
    await env.orch.attendre_taches()


async def test_niveau_vert_aucun_workflow(env):
    assert (await env.orch.sur_alerte(alerte("P001", "VERT")))["action"] == "IGNOREE"


async def test_patients_differents_en_parallele(env):
    await env.orch.sur_alerte(alerte("P001"))
    await env.orch.sur_alerte(alerte("P007", "ROUGE", "CHUTE"))
    await env.orch.attendre_taches()
    assert sorted(w["patientId"] for w in await env.depot.lister()) == ["P001", "P007"]


async def test_attente_expiree_echec(env):
    _, wf = await env.lancer(alerte("P002", "ORANGE", "SCORE_NEWS2_ELEVE"))
    futur = Orchestrateur(env.depot, env.bus, env.clients, env.config,
                          horloge=lambda: datetime.now(timezone.utc) + timedelta(hours=3))
    assert await futur.verifier_attentes_expirees() == [wf["id"]]
    wf = await env.depot.obtenir(wf["id"])
    assert wf["statut"] == "ECHEC"
    assert "non réalisée" in next(e for e in wf["etapes"] if e["code"] == "ATTENTE_FIN_APPEL")["erreur"]


async def test_reprise_au_demarrage(env):
    wf = await env.depot.creer_workflow("A", "P001", alerte(), None, None, datetime.now(timezone.utc))
    await env.depot.ajouter_etape(wf["id"], {"code": "AMBULANCE", "libelle": "x", "protocole": "REST", "statut": "EN_COURS",
                                             "debut": datetime.now(timezone.utc)})
    assert await env.orch.reprendre_au_demarrage() == [wf["id"]]
    wf = await env.depot.obtenir(wf["id"])
    assert wf["statut"] == "ECHEC" and wf["etapes"][0]["erreur"] == "Interrompu par un redémarrage"


async def test_declenchement_manuel(env):
    decision = await env.orch.declencher_manuellement("A", "P007", "CHUTE", None)
    await env.orch.attendre_taches()
    wf = await env.depot.obtenir(decision["workflowId"])
    assert wf["declencheur"]["type"] == "CHUTE" and wf["declencheur"]["origine"] == "MANUELLE"


async def test_chaque_changement_publie_sur_le_bus(env):
    file = env.bus.abonner()
    await env.lancer(alerte("P001"))
    evenements = []
    while not file.empty():
        evenements.append(file.get_nowait())
    assert len(evenements) >= 14                       # création + début et fin de chaque étape + fin du workflow
    assert evenements[-1]["workflow"]["statut"] == "TERMINE"
