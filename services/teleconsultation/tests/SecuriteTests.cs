// Sécurité de la téléconsultation : identité tirée du JWT (jamais déclarée), rôles, participants seulement.
using System.Net;
using System.Text.Json;
using Microsoft.AspNetCore.SignalR.Client;
using Xunit;

namespace SmartHealthcare.Teleconsultation.Tests;

public class SecuriteTests
{
    internal static string Jeton(string role, string? cle = null, string? valeur = null, int expireDansS = 3600,
        string emetteur = "smart-healthcare-auth", string secret = Environnement.Secret)
    {
        var maintenant = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        var c = new Dictionary<string, object>
        {
            ["role"] = role, ["sub"] = "u", ["iss"] = emetteur, ["aud"] = "smart-healthcare", ["iat"] = maintenant, ["exp"] = maintenant + expireDansS,
        };
        if (cle is not null) c[cle] = valeur!;
        return Jwt.Signer(secret, c);
    }

    private static readonly string P002 = Jeton("PATIENT", "patientId", "P002"), P009 = Jeton("PATIENT", "patientId", "P009");
    private static readonly string M002 = Jeton("MEDECIN", "medecinId", "M002"), M001 = Jeton("MEDECIN", "medecinId", "M001");
    private static readonly string Admin = Jeton("ADMIN");

    private static async Task<JsonElement> Creer(Environnement env) =>
        (await env.Api("POST", "/api/teleconsultations", new { patientId = "P002", medecinId = "M002", motif = "Suivi BPCO" },
            Environnement.Bearer(M002))).Corps;

    [Fact]
    public async Task Sans_jeton_401_et_health_reste_public()
    {
        await using var env = await Environnement.Demarrer(Environnement.Secret);
        Assert.Equal(401, (await env.Api("GET", "/api/teleconsultations")).Statut);
        Assert.Equal(200, (await env.Api("GET", "/health")).Statut);
    }

    [Fact]
    public async Task Jetons_falsifies_expires_ou_d_une_autre_audience_refuses()
    {
        await using var env = await Environnement.Demarrer(Environnement.Secret);
        var expire = await env.Api("GET", "/api/teleconsultations", null, Environnement.Bearer(Jeton("ADMIN", expireDansS: -120)));
        Assert.Equal((401, "Jeton expiré"), (expire.Statut, expire.Corps.S("detail")));
        var autreSecret = Jeton("ADMIN", secret: "un-autre-secret-de-test-tout-aussi-long-que-le-vrai");
        Assert.Equal(401, (await env.Api("GET", "/api/teleconsultations", null, Environnement.Bearer(autreSecret))).Statut);
        Assert.Equal(401, (await env.Api("GET", "/api/teleconsultations", null, Environnement.Bearer(Jeton("ADMIN", emetteur: "pirate")))).Statut);
        // « alg: none » : signature vide
        var parties = Admin.Split('.');
        var sansSignature = $"{Convert.ToBase64String("{\"alg\":\"none\"}"u8.ToArray()).TrimEnd('=')}.{parties[1]}.";
        Assert.Equal(401, (await env.Api("GET", "/api/teleconsultations", null, Environnement.Bearer(sansSignature))).Statut);
        Assert.Equal(200, (await env.Api("GET", "/api/teleconsultations", null, Environnement.Bearer(Admin))).Statut);
    }

    [Fact]
    public async Task Seuls_les_soignants_et_les_services_creent_une_teleconsultation()
    {
        await using var env = await Environnement.Demarrer(Environnement.Secret);
        var r = await env.Api("POST", "/api/teleconsultations", new { patientId = "P002", medecinId = "M002", motif = "xxxxx" }, Environnement.Bearer(P002));
        Assert.Equal(403, r.Statut);
        Assert.Equal("PLANIFIEE", (await Creer(env)).S("statut"));
        var systeme = new FournisseurJetonService(Environnement.Secret, "orchestrateur").Jeton()!;
        Assert.Equal(201, (await env.Api("POST", "/api/teleconsultations", new { patientId = "P003", medecinId = "M003", motif = "Workflow B" },
            Environnement.Bearer(systeme))).Statut);
    }

    [Fact]
    public async Task Un_patient_ne_voit_que_les_siennes_un_medecin_celles_qui_lui_sont_attribuees()
    {
        await using var env = await Environnement.Demarrer(Environnement.Secret);
        var id = (await Creer(env)).S("id");
        var miennes = (await env.Api("GET", "/api/teleconsultations", null, Environnement.Bearer(P002))).Corps;
        Assert.True(miennes.GetArrayLength() > 0);
        Assert.All(miennes.EnumerateArray(), t => Assert.Equal("P002", t.S("patientId")));
        Assert.Equal(403, (await env.Api("GET", "/api/teleconsultations?patientIds=P001", null, Environnement.Bearer(P002))).Statut);
        Assert.Equal(403, (await env.Api("GET", $"/api/teleconsultations/{id}", null, Environnement.Bearer(P009))).Statut);
        Assert.Equal(0, (await env.Api("GET", "/api/teleconsultations", null, Environnement.Bearer(M001))).Corps.GetArrayLength());
        Assert.Equal(403, (await env.Api("GET", "/api/teleconsultations?medecinId=M002", null, Environnement.Bearer(M001))).Statut);
    }

    [Fact]
    public async Task Seul_le_medecin_attribue_termine_l_appel()
    {
        await using var env = await Environnement.Demarrer(Environnement.Secret);
        var id = (await Creer(env)).S("id");
        var fin = new { decision = "RAS" };
        Assert.Equal(403, (await env.Api("POST", $"/api/teleconsultations/{id}/terminer", fin, Environnement.Bearer(M001))).Statut);
        Assert.Equal(403, (await env.Api("POST", $"/api/teleconsultations/{id}/terminer", fin, Environnement.Bearer(P002))).Statut);
        Assert.Equal(200, (await env.Api("POST", $"/api/teleconsultations/{id}/terminer", fin, Environnement.Bearer(M002))).Statut);
    }

    [Fact]
    public async Task SignalR_connexion_refusee_sans_jeton_meme_si_le_client_declare_un_role()
    {
        await using var env = await Environnement.Demarrer(Environnement.Secret);
        var c = env.Connecter("salle", "MEDECIN", "M002");                   // ?role=…&utilisateur=… déclarés : ignorés
        var e = await Assert.ThrowsAsync<HttpRequestException>(() => c.StartAsync());
        Assert.Equal(HttpStatusCode.Unauthorized, e.StatusCode);
    }

    [Fact]
    public async Task SignalR_un_administrateur_ne_participe_pas_a_un_appel()
    {
        await using var env = await Environnement.Demarrer(Environnement.Secret);
        var e = await Assert.ThrowsAsync<HttpRequestException>(() => env.ConnecterAvecJeton("salle", Admin).StartAsync());
        Assert.Equal(HttpStatusCode.Forbidden, e.StatusCode);
        var n = await Assert.ThrowsAsync<HttpRequestException>(() => env.ConnecterAvecJeton("notifications", Admin).StartAsync());
        Assert.Equal(HttpStatusCode.Forbidden, n.StatusCode);
    }

    [Fact]
    public async Task SignalR_medecin_et_patient_authentifies_entrent_dans_LEUR_salle()
    {
        await using var env = await Environnement.Demarrer(Environnement.Secret);
        var id = (await Creer(env)).S("id");
        var medecin = await Environnement.Rejoindre(env.ConnecterAvecJeton("salle", M002), id);
        Assert.True(medecin.GetProperty("ok").GetBoolean());
        Assert.Equal("MEDECIN", medecin.S("role"));
        var intrus = await Environnement.Rejoindre(env.ConnecterAvecJeton("salle", P009), id);
        Assert.Equal("NON_AUTORISE", intrus.GetProperty("erreur").S("code"));
        var patient = await Environnement.Rejoindre(env.ConnecterAvecJeton("salle", P002), id);
        Assert.Equal(("True", "EN_COURS"), (patient.S("ok"), patient.S("statut")));
    }
}
