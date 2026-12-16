// Brouillon de compte rendu : IA locale (Ollama factice), modèle de texte de secours, règles d'accès.
using System.Text.Json;
using SmartHealthcare.Teleconsultation.Brouillon;
using SmartHealthcare.Teleconsultation.Constantes;
using Xunit;
using static SmartHealthcare.Teleconsultation.Tests.Contrats;

namespace SmartHealthcare.Teleconsultation.Tests;

public class BrouillonTests
{
    private const string Notes = "dyspnée modérée depuis 2 j, pas de fièvre, toux grasse, SpO2 basse";

    /// <summary>Démarre un appel EN_COURS pour P002 avec deux mesures de constantes.</summary>
    private static async Task<string> AppelEnCours(Environnement env)
    {
        var id = (await env.Api("POST", "/api/teleconsultations", new { patientId = "P002", medecinId = "M002", motif = "Désaturation progressive" })).Corps.S("id");
        await Environnement.Rejoindre(env.Connecter("salle", "MEDECIN", "M002"), id);
        await Environnement.Rejoindre(env.Connecter("salle", "PATIENT", "P002"), id);
        env.Source.Pousser("P002", fc: 88, spo2: 93, score: 4, niveau: "VERT");
        env.Source.Pousser("P002", fc: 91, spo2: 92, score: 5, niveau: "ORANGE");
        return id;
    }

    private static (int, object?) ReponseOllama(object contenu) =>
        (200, new { message = new { role = "assistant", content = contenu is string s ? s : JsonSerializer.Serialize(contenu) } });

    [Fact]
    public async Task Envoie_notes_et_constantes_au_modele_avec_un_schema_JSON_impose()
    {
        await using var ollama = await ServeurFactice.Demarrer((_, _) => ReponseOllama(new
        {
            motif = "Désaturation progressive chez une patiente BPCO",
            constatations = "Dyspnée modérée depuis 2 jours, toux grasse, apyrexie. SpO2 92 à 93 %, NEWS2 maximal 5.",
            conduiteATenir = "Proposition : consultation présentielle rapide pour réévaluation clinique.",
        }));
        await using var env = await Environnement.Demarrer(redacteurIa: new RedacteurOllama(ollama.Url, "qwen2.5:3b", TimeSpan.FromSeconds(10)));
        var id = await AppelEnCours(env);

        var r = await env.Api("POST", $"/api/teleconsultations/{id}/brouillon-compte-rendu", new { notes = Notes });
        Assert.Equal(200, r.Statut);
        Assert.Equal((id, "IA_LOCALE", "qwen2.5:3b"), (r.Corps.S("teleconsultationId"), r.Corps.S("source"), r.Corps.S("modele")));
        Assert.Contains("consultation présentielle", r.Corps.S("conduiteATenir"));
        Assert.Contains("relire", r.Corps.S("avertissement"));
        ConformeOpenApi("BrouillonCompteRendu", r.Corps);

        var envoye = ollama.Requetes[0];
        Assert.Equal("/api/chat", envoye.Url);
        var c = envoye.Corps!.Value;
        Assert.Equal(("qwen2.5:3b", "False"), (c.S("model"), c.S("stream")));
        Assert.Equal("""["motif","constatations","conduiteATenir"]""", c.GetProperty("format").GetProperty("required").GetRawText());
        Assert.Matches("(?i)n'invente aucun", c.GetProperty("messages")[0].S("content"));       // consignes de sécurité
        var invite = c.GetProperty("messages")[1].S("content");
        Assert.Contains(Notes, invite);
        Assert.Contains("SpO2 : 92 à 93 %", invite);                                          // constantes de l'appel transmises
        Assert.DoesNotMatch("Trabelsi|Fatma", invite);                                         // aucune identité nominative
    }

    [Fact]
    public async Task Modele_hors_schema_brouillon_de_secours_sans_erreur_pour_le_medecin()
    {
        await using var ollama = await ServeurFactice.Demarrer((_, _) => ReponseOllama("""{"motif": "x"}"""));
        await using var env = await Environnement.Demarrer(redacteurIa: new RedacteurOllama(ollama.Url, "qwen2.5:3b", TimeSpan.FromSeconds(10)));
        var id = await AppelEnCours(env);
        var r = await env.Api("POST", $"/api/teleconsultations/{id}/brouillon-compte-rendu", new { notes = Notes });
        Assert.Equal(("MODELE_TEXTE", "À compléter par le médecin."), (r.Corps.S("source"), r.Corps.S("conduiteATenir")));
        Assert.Contains("non conforme", r.Corps.S("avertissement"));
    }

    [Fact]
    public async Task IA_injoignable_brouillon_de_secours_contenant_les_notes_et_les_constantes()
    {
        await using var env = await Environnement.Demarrer(redacteurIa: new RedacteurOllama("http://127.0.0.1:1", "qwen2.5:3b", TimeSpan.FromMilliseconds(500)));
        var id = await AppelEnCours(env);
        var r = await env.Api("POST", $"/api/teleconsultations/{id}/brouillon-compte-rendu", new { notes = Notes });
        Assert.Equal("MODELE_TEXTE", r.Corps.S("source"));
        Assert.Contains(Notes, r.Corps.S("constatations"));
        Assert.Contains("Score NEWS2 maximal : 5 (niveau ORANGE)", r.Corps.S("constatations"));
        ConformeOpenApi("BrouillonCompteRendu", r.Corps);
    }

    [Fact]
    public async Task Regles_409_avant_le_debut_400_sans_notes_404_si_inconnue_possible_apres_la_fin()
    {
        await using var env = await Environnement.Demarrer();
        var id = (await env.Api("POST", "/api/teleconsultations", new { patientId = "P001", medecinId = "M001", motif = "Contrôle" })).Corps.S("id");
        var chemin = $"/api/teleconsultations/{id}/brouillon-compte-rendu";
        Assert.Equal(409, (await env.Api("POST", chemin, new { notes = Notes })).Statut);
        Assert.Equal(400, (await env.Api("POST", chemin, new { })).Statut);
        Assert.Equal(404, (await env.Api("POST", "/api/teleconsultations/TLC-999999/brouillon-compte-rendu", new { notes = Notes })).Statut);
        var passee = (await env.Api("GET", "/api/teleconsultations?patientId=P002&statut=TERMINEE")).Corps[0].S("id");
        Assert.Equal(200, (await env.Api("POST", $"/api/teleconsultations/{passee}/brouillon-compte-rendu", new { notes = Notes })).Statut);
    }

    [Fact]
    public void Signale_clairement_les_constantes_simulees_dans_le_resume()
    {
        var texte = Redaction.DecrireConstantes(new ResumeConstantes
        {
            NombreMesures = 3, Sources = ["grpc", "simulator"], Spo2 = new Plage(97, 97), ScoreNews2Max = 0, NiveauRisqueMax = "VERT",
        });
        Assert.Contains("SIMULÉES", texte);
        Assert.Contains("SpO2 : 97 %", texte);
        Assert.Matches("Aucune constante", Redaction.DecrireConstantes(null));
    }
}
