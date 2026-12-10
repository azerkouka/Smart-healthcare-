"""Workflow A (alerte ROUGE) : nominal, droits fermés, nouvelles tentatives, échec critique de l'ambulance."""
from tests.factices import alerte, env  # noqa: F401  (fixture)


async def test_nominal_enchaine_les_4_protocoles(env):
    decision, wf = await env.lancer(alerte("P001"))
    assert decision["action"] == "WORKFLOW_A" and wf["id"] == "WF-A-000001"
    assert env.etapes(wf) == [
        ("ALERTE_RECUE", "SUCCES"),          # gRPC
        ("HISTORIQUE_CNAM", "SUCCES"),       # SOAP
        ("DROITS_CNAM", "SUCCES"),           # SOAP
        ("AMBULANCE", "SUCCES"),             # REST
        ("RDV_URGENCE", "SUCCES"),           # REST
        ("ALERTE_DASHBOARD", "SUCCES"),      # GraphQL
        ("FEUILLE_DE_SOINS", "SUCCES"),      # SOAP
    ]
    assert [e["protocole"] for e in wf["etapes"]] == ["gRPC", "SOAP", "SOAP", "REST", "REST", "GraphQL", "SOAP"]
    assert wf["statut"] == "TERMINE"
    assert wf["contexte"]["ambulanceId"] == "AMB-000001"


async def test_correlation_et_idempotence_propagees_partout(env):
    _, wf = await env.lancer(alerte("P001"))
    tous = env.clients.dpi.appels + env.clients.portail.appels + env.clients.dashboard.appels
    assert {cid for *_, cid in tous} == {wf["id"]}                        # un seul identifiant de bout en bout
    _, (corps, cle), _ = env.clients.portail.appels_de("dispatcher_ambulance")[0]
    assert cle == "WF-A-000001:ambulance" and corps["priorite"] == "P1"
    *_, (p, medecin, actes, ref), _ = env.clients.dpi.appels_de("emettre_feuille")[0]
    assert (medecin, actes, ref) == ("M004", ("TS-SMUR", "K-ECG"), "WF-A-000001:feuille")


async def test_fiche_intervention_enrichie(env):
    await env.lancer(alerte("P001"))
    fiche = env.clients.dashboard.alertes[0]["ficheIntervention"]
    assert fiche == {"ambulanceId": "AMB-000001", "statutAmbulance": "DEMANDEE", "delaiEstimeMinutes": 8,
                     "rendezVousUrgenceId": "RDV-000001", "droitsCNAMOuverts": True, "tauxRemboursement": 100.0,
                     "affectionsLongueDuree": ["ALD-05 Cardiopathie ischémique"],
                     "derniersActes": ["2026-10-29 B-TROPO Dosage de la troponine"]}


async def test_droits_fermes_l_urgence_prime(env):
    """P003 a ses droits fermés : l'ambulance part quand même, la facturation est différée."""
    _, wf = await env.lancer(alerte("P003"))
    assert env.etapes(wf) == [
        ("ALERTE_RECUE", "SUCCES"), ("HISTORIQUE_CNAM", "SUCCES"), ("DROITS_CNAM", "ECHEC"),
        ("AMBULANCE", "SUCCES"), ("RDV_URGENCE", "SUCCES"), ("ALERTE_DASHBOARD", "SUCCES"), ("FEUILLE_DE_SOINS", "IGNOREE"),
    ]
    assert "DROITS_FERMES" in wf["etapes"][2]["erreur"]
    assert "régulariser" in wf["etapes"][6]["erreur"]
    assert wf["statut"] == "TERMINE_AVEC_AVERTISSEMENTS"
    assert env.clients.dashboard.alertes[0]["ficheIntervention"]["droitsCNAMOuverts"] is False
    assert env.clients.dpi.appels_de("emettre_feuille") == []


async def test_erreur_transitoire_retentee_puis_reussie(env):
    env.clients.portail.pannes["dispatcher_ambulance"] = 2               # 2 échecs réseau, puis succès
    _, wf = await env.lancer(alerte("P001"))
    ambulance = next(e for e in wf["etapes"] if e["code"] == "AMBULANCE")
    assert (ambulance["statut"], ambulance["tentatives"]) == ("SUCCES", 3)
    assert len(env.clients.portail.appels_de("dispatcher_ambulance")) == 3
    # la même clé d'idempotence à chaque tentative : jamais deux ambulances
    assert {a[1][1] for a in env.clients.portail.appels_de("dispatcher_ambulance")} == {"WF-A-000001:ambulance"}
    assert wf["statut"] == "TERMINE"


async def test_erreur_metier_non_retentee(env):
    env.clients.portail.ambulance_refusee = True
    _, wf = await env.lancer(alerte("P001"))
    assert next(e for e in wf["etapes"] if e["code"] == "AMBULANCE")["tentatives"] == 1


async def test_ambulance_impossible_echec_critique_et_medecin_alerte(env):
    env.clients.portail.pannes["dispatcher_ambulance"] = 99               # service définitivement en panne
    _, wf = await env.lancer(alerte("P001"))
    assert env.etapes(wf)[-2:] == [("AMBULANCE", "ECHEC"), ("ALERTE_ECHEC_AMBULANCE", "SUCCES")]
    assert next(e for e in wf["etapes"] if e["code"] == "AMBULANCE")["tentatives"] == 4    # 1 essai + 3 nouvelles tentatives
    assert "SAMU (190)" in env.clients.dashboard.alertes[0]["message"]
    assert wf["statut"] == "ECHEC"
    assert env.clients.portail.appels_de("reserver") == [] and env.clients.dpi.appels_de("emettre_feuille") == []


async def test_etapes_non_critiques_en_panne_le_workflow_continue(env):
    env.clients.dpi.pannes.update({"consulter_historique": 99, "emettre_feuille": 99})
    env.clients.dashboard.pannes["ajouter_alerte"] = 99
    _, wf = await env.lancer(alerte("P001"))
    statuts = dict(env.etapes(wf))
    assert statuts["AMBULANCE"] == "SUCCES" and statuts["RDV_URGENCE"] == "SUCCES"
    assert statuts["HISTORIQUE_CNAM"] == statuts["ALERTE_DASHBOARD"] == statuts["FEUILLE_DE_SOINS"] == "ECHEC"
    assert wf["statut"] == "TERMINE_AVEC_AVERTISSEMENTS"
