// Signalisation WebRTC, constantes et notifications, avec de vrais clients SignalR (WebSocket).
// Chaque événement reçu est validé contre le contrat AsyncAPI.
using System.Text.Json;
using Microsoft.AspNetCore.SignalR.Client;
using Xunit;
using static SmartHealthcare.Teleconsultation.Tests.Contrats;
using static SmartHealthcare.Teleconsultation.Tests.Evenements;

namespace SmartHealthcare.Teleconsultation.Tests;

public class SignalisationTests
{
    private static async Task<JsonElement> Teleconsultation(Environnement env, string patientId = "P001", string medecinId = "M001") =>
        (await env.Api("POST", "/api/teleconsultations", new { patientId, medecinId, motif = "Pré-alerte ORANGE", workflowId = "WF-B-7" })).Corps;

    /// <summary>L'accusé de « join » sans le champ ok : c'est le message « joined » du contrat.</summary>
    private static JsonElement SansOk(JsonElement accuse)
    {
        var d = accuse.EnumerateObject().Where(p => p.Name != "ok").ToDictionary(p => p.Name, p => p.Value);
        return JsonSerializer.SerializeToElement(d);
    }

    [Fact]
    public async Task Le_medecin_entre_initiateur_puis_le_patient_peer_joined_et_passage_EN_COURS()
    {
        await using var env = await Environnement.Demarrer();
        var id = (await Teleconsultation(env)).S("id");
        var medecin = env.Connecter("salle", "MEDECIN", "M001");
        await medecin.StartAsync();
        var joined = Attendre(medecin, "joined");
        var r1 = await Environnement.Rejoindre(medecin, id);
        Assert.Equal(("True", "MEDECIN", "True", "False", "PLANIFIEE"),
            (r1.S("ok"), r1.S("role"), r1.S("initiateur"), r1.S("pairPresent"), r1.S("statut")));
        Assert.StartsWith("stun:", r1.GetProperty("iceServers")[0].S("urls"));
        ConformeAsyncApi("joined", SansOk(r1));
        ConformeAsyncApi("joined", await joined);                             // l'événement « joined » est aussi émis

        var patient = env.Connecter("salle", "PATIENT", "P001");
        var arrivee = Attendre(medecin, "peer-joined");
        var r2 = await Environnement.Rejoindre(patient, id);
        Assert.Equal(("True", "False", "True", "EN_COURS"), (r2.S("ok"), r2.S("initiateur"), r2.S("pairPresent"), r2.S("statut")));
        var pj = await arrivee;
        Assert.Equal("""{"role":"PATIENT"}""", pj.GetRawText());
        ConformeAsyncApi("peerJoined", pj);
        Assert.Equal("EN_COURS", (await env.Api("GET", $"/api/teleconsultations/{id}")).Corps.S("statut"));
    }

    [Fact]
    public async Task Refuse_identite_invalide_mauvais_patient_role_deja_pris_inconnue_ou_terminee()
    {
        await using var env = await Environnement.Demarrer();
        var id = (await Teleconsultation(env)).S("id");

        var anonyme = env.Connecter("salle", "ADMIN", "X");
        Assert.Equal(System.Net.HttpStatusCode.Unauthorized, (await Assert.ThrowsAsync<HttpRequestException>(() => anonyme.StartAsync())).StatusCode);

        var intrus = env.Connecter("salle", "PATIENT", "P009");
        await intrus.StartAsync();
        var evtErreur = Attendre(intrus, "erreur");
        var refus = await Environnement.Rejoindre(intrus, id);
        Assert.Equal("NON_AUTORISE", refus.GetProperty("erreur").S("code"));
        ConformeAsyncApi("erreur", refus.GetProperty("erreur"));
        ConformeAsyncApi("erreur", await evtErreur);

        await Environnement.Rejoindre(env.Connecter("salle", "MEDECIN", "M001"), id);
        Assert.Equal("NON_AUTORISE", (await Environnement.Rejoindre(env.Connecter("salle", "MEDECIN", "M002"), id)).GetProperty("erreur").S("code"));
        Assert.Equal("TELECONSULTATION_INCONNUE",
            (await Environnement.Rejoindre(env.Connecter("salle", "PATIENT", "P001"), "TLC-999999")).GetProperty("erreur").S("code"));

        var terminee = (await env.Api("GET", "/api/teleconsultations?patientId=P002&statut=TERMINEE")).Corps[0].S("id");
        Assert.Equal("TELECONSULTATION_TERMINEE",
            (await Environnement.Rejoindre(env.Connecter("salle", "PATIENT", "P002"), terminee)).GetProperty("erreur").S("code"));
    }

    [Fact]
    public async Task Un_role_ne_peut_pas_etre_occupe_deux_fois_sauf_par_le_meme_utilisateur()
    {
        await using var env = await Environnement.Demarrer();
        var id = (await Teleconsultation(env)).S("id");
        var ancien = env.Connecter("salle", "MEDECIN", "M001");
        await Environnement.Rejoindre(ancien, id);
        var deconnecte = new TaskCompletionSource();
        ancien.Closed += _ => { deconnecte.TrySetResult(); return Task.CompletedTask; };
        var nouveau = env.Connecter("salle", "MEDECIN", "M001");               // rechargement de la page
        Assert.True((await Environnement.Rejoindre(nouveau, id)).GetProperty("ok").GetBoolean());
        await deconnecte.Task.WaitAsync(TimeSpan.FromSeconds(3));            // l'ancienne connexion est évincée
        Assert.Equal(["MEDECIN"], env.Salles.Roles(id));
    }

    [Fact]
    public async Task Relaie_l_offre_du_medecin_la_reponse_et_les_candidats_ICE()
    {
        await using var env = await Environnement.Demarrer();
        var id = (await Teleconsultation(env)).S("id");
        var medecin = env.Connecter("salle", "MEDECIN", "M001");
        var patient = env.Connecter("salle", "PATIENT", "P001");
        await Environnement.Rejoindre(medecin, id);
        await Environnement.Rejoindre(patient, id);

        var offreRecue = Attendre(patient, "signal");
        await medecin.InvokeAsync("signal", new { type = "offer", sdp = "v=0 offre-sdp" });
        var offre = await offreRecue;
        Assert.Equal("""{"type":"offer","sdp":"v=0 offre-sdp","de":"MEDECIN"}""", offre.GetRawText());
        ConformeAsyncApi("signalRelaye", offre);

        var reponseRecue = Attendre(medecin, "signal");
        await patient.InvokeAsync("signal", new { type = "answer", sdp = "v=0 reponse-sdp" });
        var reponse = await reponseRecue;
        Assert.Equal(("answer", "PATIENT"), (reponse.S("type"), reponse.S("de")));

        var iceRecu = Attendre(medecin, "signal");
        await patient.InvokeAsync("signal", new
        {
            type = "ice", candidate = new { candidate = "candidate:1 1 udp 2122260223 192.168.1.10 54400 typ host", sdpMid = "0", sdpMLineIndex = 0 },
        });
        Assert.Equal(0, (await iceRecu).GetProperty("candidate").GetProperty("sdpMLineIndex").GetInt32());
    }

    [Fact]
    public async Task Refuse_une_offre_emise_par_le_patient_et_un_signal_mal_forme()
    {
        await using var env = await Environnement.Demarrer();
        var id = (await Teleconsultation(env)).S("id");
        var patient = env.Connecter("salle", "PATIENT", "P001");
        await Environnement.Rejoindre(patient, id);
        var e1 = Attendre(patient, "erreur");
        await patient.InvokeAsync("signal", new { type = "offer", sdp = "v=0" });
        Assert.Equal("SIGNAL_INVALIDE", (await e1).S("code"));
        var e2 = Attendre(patient, "erreur");
        await patient.InvokeAsync("signal", new { type = "video", data = "x" });
        Assert.Equal("SIGNAL_INVALIDE", (await e2).S("code"));
    }

    [Fact]
    public async Task Pousse_les_constantes_du_patient_source_gRPC_a_toute_la_salle()
    {
        await using var env = await Environnement.Demarrer();
        var id = (await Teleconsultation(env)).S("id");
        var medecin = env.Connecter("salle", "MEDECIN", "M001");
        await Environnement.Rejoindre(medecin, id);
        var recu = Attendre(medecin, "vitals");
        env.Source.Pousser("P001", spo2: 91, score: 6);
        var v = await recu;
        Assert.Equal(("P001", 91, 6, "grpc"), (v.S("patientId"), v.GetProperty("spo2").GetInt32(), v.GetProperty("scoreNews2").GetInt32(), v.S("source")));
        ConformeAsyncApi("vitals", v);
    }

    [Fact]
    public async Task Bascule_sur_le_simulateur_si_le_flux_gRPC_tombe_puis_revient_au_gRPC()
    {
        await using var env = await Environnement.Demarrer();
        var id = (await Teleconsultation(env)).S("id");
        var medecin = env.Connecter("salle", "MEDECIN", "M001");
        await Environnement.Rejoindre(medecin, id);
        env.Source.Tomber("P001");
        Assert.Equal("simulator", env.Constantes.SourceActive(id));
        var simule = Attendre(medecin, "vitals");
        env.Simulateur.Pousser("P001");
        Assert.Equal("simulator", (await simule).S("source"));
        await Task.Delay(400);                                                // nouvelle tentative : 200 ms en test
        Assert.Equal("grpc", env.Constantes.SourceActive(id));
    }

    [Fact]
    public async Task Peer_left_quand_un_participant_se_deconnecte_ou_quitte()
    {
        await using var env = await Environnement.Demarrer();
        var id = (await Teleconsultation(env)).S("id");
        var medecin = env.Connecter("salle", "MEDECIN", "M001");
        var patient = env.Connecter("salle", "PATIENT", "P001");
        await Environnement.Rejoindre(medecin, id);
        await Environnement.Rejoindre(patient, id);
        var depart = Attendre(medecin, "peer-left");
        await patient.StopAsync();
        var p = await depart;
        Assert.Equal("""{"role":"PATIENT","raison":"DECONNEXION"}""", p.GetRawText());
        ConformeAsyncApi("peerLeft", p);

        var retour = env.Connecter("salle", "PATIENT", "P001");
        await Environnement.Rejoindre(retour, id);
        var quitte = Attendre(medecin, "peer-left");
        await retour.InvokeAsync("leave");
        Assert.Equal("QUITTE", (await quitte).S("raison"));
    }

    [Fact]
    public async Task Terminer_call_ended_dans_la_salle_flux_arrete_et_resume_enregistre()
    {
        await using var env = await Environnement.Demarrer();
        var id = (await Teleconsultation(env)).S("id");
        var medecin = env.Connecter("salle", "MEDECIN", "M001");
        var patient = env.Connecter("salle", "PATIENT", "P001");
        await Environnement.Rejoindre(medecin, id);
        await Environnement.Rejoindre(patient, id);
        env.Source.Pousser("P001", fc: 92, spo2: 94, score: 3, niveau: "VERT");
        env.Source.Pousser("P001", fc: 104, spo2: 91, score: 6, niveau: "ORANGE");

        var fin = Attendre(patient, "call-ended");
        await env.Api("POST", $"/api/teleconsultations/{id}/terminer", new { decision = "CONSULTATION_PRESENTIELLE", notes = "À revoir" });
        var ce = await fin;
        Assert.Equal((id, "CONSULTATION_PRESENTIELLE"), (ce.S("teleconsultationId"), ce.S("decision")));
        ConformeAsyncApi("callEnded", ce);
        Assert.Equal(0, env.Constantes.NombreFlux);
        Assert.Equal(0, env.Salles.NombreSalles);
        var resume = (await env.Depot.ParId(id))!.ConstantesResume!;
        Assert.Equal(2, resume.NombreMesures);
        Assert.Equal(new Constantes.Plage(92, 104), resume.FrequenceCardiaque);
        Assert.Equal(new Constantes.Plage(91, 94), resume.Spo2);
        Assert.Equal((6, "ORANGE"), (resume.ScoreNews2Max, resume.NiveauRisqueMax));
    }

    [Fact]
    public async Task Le_patient_et_le_medecin_recoivent_chacun_leur_lien_a_la_creation()
    {
        await using var env = await Environnement.Demarrer();
        var notifPatient = env.Connecter("notifications", "PATIENT", "P003");
        var notifMedecin = env.Connecter("notifications", "MEDECIN", "M003");
        await Task.WhenAll(notifPatient.StartAsync(), notifMedecin.StartAsync());
        // identite() répond après OnConnectedAsync : les deux abonnements user:<id> sont actifs
        Assert.Equal("P003", (await notifPatient.InvokeAsync<JsonElement>("identite")).S("id"));
        Assert.Equal("MEDECIN", (await notifMedecin.InvokeAsync<JsonElement>("identite")).S("role"));
        var pourPatient = Attendre(notifPatient, "teleconsultation-planifiee");
        var pourMedecin = Attendre(notifMedecin, "teleconsultation-planifiee");
        var tlc = await Teleconsultation(env, "P003", "M003");
        var np = await pourPatient;
        var nm = await pourMedecin;
        Assert.Equal(tlc.S("lienPatient"), np.S("lien"));
        Assert.Equal(tlc.S("lienMedecin"), nm.S("lien"));
        ConformeAsyncApi("teleconsultationPlanifiee", np);

        var terminee = Attendre(notifPatient, "teleconsultation-terminee");
        await env.Api("POST", $"/api/teleconsultations/{tlc.S("id")}/terminer", new { decision = "RAS" });
        ConformeAsyncApi("teleconsultationTerminee", await terminee);
    }
}
