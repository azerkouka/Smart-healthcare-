// API REST : création, idempotence, liste par lot, fin d'appel, webhook, conformité au contrat OpenAPI.
using System.Text.Json;
using Xunit;
using static SmartHealthcare.Teleconsultation.Tests.Contrats;

namespace SmartHealthcare.Teleconsultation.Tests;

public class ApiTests
{
    private static readonly object Creation = new
    {
        patientId = "P001", medecinId = "M001", motif = "Pré-alerte NEWS2 ORANGE", rdvId = "RDV-000042", workflowId = "WF-B-1",
    };

    [Fact]
    public async Task Cree_une_teleconsultation_planifiee_avec_les_liens_patient_et_medecin()
    {
        await using var env = await Environnement.Demarrer();
        var r = await env.Api("POST", "/api/teleconsultations", Creation);
        Assert.Equal(201, r.Statut);
        var id = r.Corps.S("id");
        Assert.Equal($"/teleconsultation/api/teleconsultations/{id}", r.Brute.Headers.Location!.OriginalString);
        Assert.Equal("PLANIFIEE", r.Corps.S("statut"));
        Assert.Equal("P001", r.Corps.S("patientId"));
        Assert.Equal("RDV-000042", r.Corps.S("rdvId"));
        Assert.Equal("WF-B-1", r.Corps.S("workflowId"));
        Assert.Equal($"http://localhost:8080/patient/teleconsultations/{id}", r.Corps.S("lienPatient"));
        Assert.Equal($"http://localhost:8080/medecin/teleconsultations/{id}", r.Corps.S("lienMedecin"));
        Assert.False(r.Corps.TryGetProperty("notesAssisteesIa", out _));        // seulement une fois TERMINEE
        ConformeOpenApi("Teleconsultation", r.Corps);
    }

    [Fact]
    public async Task Idempotence_la_meme_cle_renvoie_la_meme_teleconsultation()
    {
        await using var env = await Environnement.Demarrer();
        var cle = new Dictionary<string, string> { ["Idempotency-Key"] = "WF-B-1:etape-4" };
        var a = await env.Api("POST", "/api/teleconsultations", Creation, cle);
        var b = await env.Api("POST", "/api/teleconsultations", Creation, cle);
        Assert.Equal(a.Corps.S("id"), b.Corps.S("id"));
        Assert.Equal("rejouee", b.Entete("x-idempotence"));
    }

    [Fact]
    public async Task Valide_les_entrees_400_au_format_RFC_9457()
    {
        await using var env = await Environnement.Demarrer();
        object[] invalides =
        [
            new { patientId = "X1", medecinId = "M001", motif = "Pré-alerte" },
            new { patientId = "P001", medecinId = "", motif = "Pré-alerte" },
            new { patientId = "P001", medecinId = "M001", motif = "a" },
            new { patientId = "P001\n", medecinId = "M001", motif = "Pré-alerte" },
        ];
        foreach (var corps in invalides)
        {
            var r = await env.Api("POST", "/api/teleconsultations", corps);
            Assert.Equal(400, r.Statut);
            Assert.StartsWith("application/problem+json", r.Entete("Content-Type"));
            ConformeOpenApi("Probleme", r.Corps);
        }
        Assert.Equal(400, (await env.Api("GET", "/api/teleconsultations?statut=FINIE")).Statut);
    }

    [Fact]
    public async Task Liste_par_lot_de_patients_et_filtre_par_statut()
    {
        await using var env = await Environnement.Demarrer();
        await env.Api("POST", "/api/teleconsultations", Creation);
        var r = await env.Api("GET", "/api/teleconsultations?patientIds=P001,P002");
        Assert.Equal(["P001", "P002"], r.Corps.EnumerateArray().Select(t => t.S("patientId")).ToHashSet().Order());
        foreach (var t in r.Corps.EnumerateArray()) ConformeOpenApi("Teleconsultation", t);
        var terminees = (await env.Api("GET", "/api/teleconsultations?patientId=P002&statut=TERMINEE")).Corps;
        Assert.Equal(1, terminees.GetArrayLength());
        Assert.Equal("RAS", terminees[0].S("decision"));
        Assert.Equal(840, terminees[0].GetProperty("dureeSecondes").GetInt32());
    }

    [Fact]
    public async Task Consulter_une_teleconsultation_inconnue_404()
    {
        await using var env = await Environnement.Demarrer();
        var r = await env.Api("GET", "/api/teleconsultations/TLC-999999");
        Assert.Equal(404, r.Statut);
        Assert.EndsWith("teleconsultation-inconnue", r.Corps.S("type"));
        Assert.False(string.IsNullOrEmpty(r.Corps.S("correlationId")));
    }

    [Fact]
    public async Task Terminer_200_puis_409_si_on_recommence_et_decision_invalide_400()
    {
        await using var env = await Environnement.Demarrer();
        var id = (await env.Api("POST", "/api/teleconsultations", Creation)).Corps.S("id");
        Assert.Equal(400, (await env.Api("POST", $"/api/teleconsultations/{id}/terminer", new { decision = "HOSPITALISER" })).Statut);
        var r = await env.Api("POST", $"/api/teleconsultations/{id}/terminer",
            new { decision = "CONSULTATION_PRESENTIELLE", notes = "À revoir au cabinet", notesAssisteesIa = true });
        Assert.Equal(200, r.Statut);
        Assert.Equal("TERMINEE", r.Corps.S("statut"));
        Assert.Equal(0, r.Corps.GetProperty("dureeSecondes").GetInt32());
        Assert.Equal("CONSULTATION_PRESENTIELLE", r.Corps.S("decision"));
        Assert.True(r.Corps.GetProperty("notesAssisteesIa").GetBoolean());
        ConformeOpenApi("Teleconsultation", r.Corps);
        Assert.Equal(409, (await env.Api("POST", $"/api/teleconsultations/{id}/terminer", new { decision = "RAS" })).Statut);
    }

    [Fact]
    public async Task Webhook_vers_l_orchestrateur_avec_correlation_et_nouvelle_tentative()
    {
        await using var factice = await ServeurFactice.Demarrer((_, rang) => (rang == 1 ? 503 : 200, null));
        await using var env = await Environnement.Demarrer(urlWebhook: $"{factice.Url}/orchestrator/callbacks/teleconsultation");
        var id = (await env.Api("POST", "/api/teleconsultations", Creation)).Corps.S("id");
        await env.Api("POST", $"/api/teleconsultations/{id}/terminer", new { decision = "AMBULANCE", notes = "Détresse" },
            new() { ["X-Correlation-Id"] = "WF-B-1" });
        await Attendre(() => factice.Requetes.Count >= 2);
        await Task.Delay(100);
        Assert.Equal(2, factice.Requetes.Count);                               // 1 échec (503) puis 1 succès
        var recue = factice.Requetes[1];
        Assert.Equal("WF-B-1", recue.Entetes["x-correlation-id"].ToString());
        var c = recue.Corps!.Value;
        Assert.Equal(("teleconsultation-terminee", id, "WF-B-1", "AMBULANCE", "P001", "RDV-000042"),
            (c.S("evenement"), c.S("teleconsultationId"), c.S("workflowId"), c.S("decision"), c.S("patientId"), c.S("rdvId")));
    }

    [Fact]
    public async Task Pas_de_webhook_pour_une_teleconsultation_hors_workflow()
    {
        await using var factice = await ServeurFactice.Demarrer((_, _) => (200, null));
        await using var env = await Environnement.Demarrer(urlWebhook: factice.Url);
        var id = (await env.Api("POST", "/api/teleconsultations", new { patientId = "P001", medecinId = "M001", motif = "Contrôle" })).Corps.S("id");
        await env.Api("POST", $"/api/teleconsultations/{id}/terminer", new { decision = "RAS" });
        await Task.Delay(150);
        Assert.Empty(factice.Requetes);
    }

    [Fact]
    public async Task Corps_JSON_mal_forme_et_route_inconnue_problemes_RFC_9457()
    {
        await using var env = await Environnement.Demarrer();
        var r = await env.Api("POST", "/api/teleconsultations", "{oups");
        Assert.Equal(400, r.Statut);
        Assert.Equal("Corps JSON mal formé", r.Corps.S("detail"));
        Assert.Equal(404, (await env.Api("GET", "/api/nimporte")).Statut);
    }

    [Fact]
    public async Task Health_renvoie_l_etat_du_service()
    {
        await using var env = await Environnement.Demarrer();
        var r = await env.Api("GET", "/health");
        Assert.Equal(("UP", "teleconsultation", "grpc", "NON_CONFIGUREE"),
            (r.Corps.S("statut"), r.Corps.S("service"), r.Corps.S("sourceConstantes"), r.Corps.S("iaLocale")));
    }

    [Fact]
    public async Task Toutes_les_operations_du_contrat_OpenAPI_sont_exposees()
    {
        await using var env = await Environnement.Demarrer();
        var id = (await env.Api("POST", "/api/teleconsultations", Creation)).Corps.S("id");
        var chemins = (Dictionary<object, object>)DocumentOpenApi["paths"];
        var verifiees = 0;
        foreach (var (chemin, operations) in chemins)
        {
            foreach (var methode in ((Dictionary<object, object>)operations).Keys.Cast<string>().Where(m => m is "get" or "post"))
            {
                var url = ((string)chemin)["/teleconsultation".Length..].Replace("{id}", id);
                object corps = url.EndsWith("/terminer") ? new { decision = "RAS" }
                    : url.EndsWith("/brouillon-compte-rendu") ? new { notes = "notes" } : Creation;
                var r = await env.Api(methode.ToUpperInvariant(), url, methode == "post" ? corps : null);
                Assert.True(r.Statut != 404, $"{methode.ToUpperInvariant()} {chemin} → 404");
                verifiees++;
            }
        }
        Assert.True(verifiees >= 6, $"{verifiees} opérations seulement dans le contrat");
    }

    internal static async Task Attendre(Func<bool> condition, int delaiMs = 3000)
    {
        var fin = DateTime.UtcNow.AddMilliseconds(delaiMs);
        while (!condition() && DateTime.UtcNow < fin) await Task.Delay(20);
    }
}
