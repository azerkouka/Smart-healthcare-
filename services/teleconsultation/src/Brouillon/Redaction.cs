// Brouillon de compte rendu de téléconsultation.
//
// Principe : l'IA ASSISTE la rédaction, elle ne décide rien.
//  - Un modèle de langage LOCAL (Ollama) structure les notes rapides du médecin et les
//    constantes relevées pendant l'appel. Les données de santé ne quittent jamais la plateforme.
//  - La sortie est contrainte par un schéma JSON (« structured outputs » d'Ollama) : motif,
//    constatations, conduite à tenir. Pas de texte libre inexploitable.
//  - L'IA ne choisit PAS la décision (RAS / consultation / ambulance) : cette décision déclenche
//    un workflow et revient au médecin.
//  - Si le modèle est absent, trop lent ou répond hors schéma, un brouillon est produit par un
//    modèle de texte déterministe : la fonction reste toujours disponible.
using System.Diagnostics;
using System.Globalization;
using System.Net.Http.Json;
using System.Text.Json;
using SmartHealthcare.Teleconsultation.Constantes;

namespace SmartHealthcare.Teleconsultation.Brouillon;

public sealed record DonneesBrouillon(string Motif, string Notes, ResumeConstantes? Resume);
public sealed record ContenuBrouillon(string Motif, string Constatations, string ConduiteATenir);

/// <summary>Réponse REST (schéma BrouillonCompteRendu du contrat OpenAPI).</summary>
public sealed record BrouillonCompteRendu(
    string TeleconsultationId, string Motif, string Constatations, string ConduiteATenir,
    string Source, string? Modele, string Avertissement, long DureeMs);

public interface IRedacteurIa
{
    string Modele { get; }
    Task<ContenuBrouillon> Rediger(DonneesBrouillon donnees);
}

public static class Redaction
{
    public const string Avertissement =
        "Brouillon généré automatiquement : à relire, corriger et valider par le médecin avant enregistrement.";

    public static readonly string[] ChampsRequis = ["motif", "constatations", "conduiteATenir"];

    public static readonly object SchemaBrouillon = new
    {
        type = "object",
        properties = new
        {
            motif = new { type = "string" },
            constatations = new { type = "string" },
            conduiteATenir = new { type = "string" },
        },
        required = ChampsRequis,
    };

    public const string Consignes = """
        Tu es un assistant de rédaction médicale pour des téléconsultations, en français.
        Tu rédiges un BROUILLON de compte rendu à partir des notes rapides du médecin et des constantes mesurées pendant l'appel.
        Règles impératives :
        - N'invente aucun symptôme, antécédent, examen ni traitement absent des données fournies.
        - Reste factuel, clair et concis, dans un style médical professionnel, avec des phrases complètes.
        - Ne pose pas de diagnostic définitif et ne choisis pas la décision finale : propose seulement une conduite à tenir que le médecin validera.
        - Intègre les constantes utiles (valeurs extrêmes, score NEWS2) dans les constatations.
        Réponds uniquement avec l'objet JSON demandé (champs motif, constatations, conduiteATenir).
        """;

    private static string N(double x) => x.ToString(CultureInfo.InvariantCulture);

    private static string? Intervalle(Plage? p, string unite = "") =>
        p is null ? null : p.Min == p.Max ? $"{N(p.Min)}{unite}" : $"{N(p.Min)} à {N(p.Max)}{unite}";

    /// <summary>Résumé des constantes en lignes lisibles (utilisé par l'invite et par le modèle de texte).</summary>
    public static string DecrireConstantes(ResumeConstantes? r)
    {
        if (r is null || r.NombreMesures == 0) return "Aucune constante transmise pendant l'appel.";
        string? Ligne(string libelle, Plage? p, string unite) => Intervalle(p, unite) is { } t ? $"{libelle} : {t}" : null;
        var lignes = new[]
        {
            Ligne("Fréquence cardiaque", r.FrequenceCardiaque, " bpm"),
            Ligne("SpO2", r.Spo2, " %"),
            Ligne("Fréquence respiratoire", r.FrequenceRespiratoire, "/min"),
            Ligne("Température", r.Temperature, " °C"),
            Ligne("Tension systolique", r.TensionSystolique, " mmHg"),
            $"Score NEWS2 maximal : {r.ScoreNews2Max?.ToString(CultureInfo.InvariantCulture) ?? "null"} (niveau {r.NiveauRisqueMax ?? "null"})",
            $"{r.NombreMesures} mesures{(r.Sources.Contains("simulator") ? " (dont des valeurs SIMULÉES, capteur indisponible)" : "")}",
        };
        return string.Join("\n", lignes.Where(l => l is not null));
    }

    /// <summary>Brouillon déterministe, sans IA : mise en forme des notes et des constantes.</summary>
    public static ContenuBrouillon ModeleTexte(DonneesBrouillon d) => new(
        d.Motif,
        $"{d.Notes.Trim()}\n\nConstantes pendant l'appel :\n{DecrireConstantes(d.Resume)}",
        "À compléter par le médecin.");
}

/// <summary>Client Ollama : appel /api/chat avec sortie JSON contrainte.</summary>
public sealed class RedacteurOllama(string url, string modele, TimeSpan delai) : IRedacteurIa
{
    private readonly HttpClient _http = new() { Timeout = delai };

    public string Modele => modele;

    public async Task<ContenuBrouillon> Rediger(DonneesBrouillon d)
    {
        var invite = $"Motif de la téléconsultation : {d.Motif}\n\nNotes rapides du médecin :\n{d.Notes}\n\n" +
                     $"Constantes mesurées pendant l'appel :\n{Redaction.DecrireConstantes(d.Resume)}";
        var corpsRequete = new
        {
            model = modele,
            stream = false,
            format = Redaction.SchemaBrouillon,
            keep_alive = "30m",                                    // le modèle reste chargé entre deux appels
            options = new { temperature = 0.2, num_predict = 700 },
            messages = new[] { new { role = "system", content = Redaction.Consignes }, new { role = "user", content = invite } },
        };
        using var reponse = await _http.PostAsJsonAsync($"{url.TrimEnd('/')}/api/chat", corpsRequete, Json.Options);
        var texte = await reponse.Content.ReadAsStringAsync();
        if (!reponse.IsSuccessStatusCode)
        {
            throw new InvalidOperationException($"Ollama HTTP {(int)reponse.StatusCode} : {texte[..Math.Min(200, texte.Length)]}");
        }
        JsonElement brouillon;
        try
        {
            using var corps = JsonDocument.Parse(texte);
            var contenu = Json.Texte(Json.Champ(Json.Champ(corps.RootElement, "message"), "content")) ?? "";
            brouillon = JsonDocument.Parse(contenu).RootElement.Clone();
        }
        catch (JsonException)
        {
            throw new InvalidOperationException("réponse du modèle non conforme (JSON illisible)");
        }
        foreach (var champ in Redaction.ChampsRequis)
        {
            if (string.IsNullOrWhiteSpace(Json.Texte(Json.Champ(brouillon, champ))))
            {
                throw new InvalidOperationException($"réponse du modèle non conforme (champ « {champ} » manquant)");
            }
        }
        string Lire(string champ) => Json.Texte(Json.Champ(brouillon, champ))!.Trim();
        return new ContenuBrouillon(Lire("motif"), Lire("constatations"), Lire("conduiteATenir"));
    }
}

/// <summary>Service de brouillon : IA locale si possible, sinon modèle de texte.</summary>
public sealed class ServiceBrouillon(IRedacteurIa? redacteurIa)
{
    public bool IaConfiguree => redacteurIa is not null;

    public async Task<BrouillonCompteRendu> Generer(string teleconsultationId, DonneesBrouillon donnees)
    {
        var chrono = Stopwatch.StartNew();
        BrouillonCompteRendu Secours(string raison)
        {
            var b = Redaction.ModeleTexte(donnees);
            return new(teleconsultationId, b.Motif, b.Constatations, b.ConduiteATenir, "MODELE_TEXTE", null,
                $"{Redaction.Avertissement} {raison} : brouillon de secours.", chrono.ElapsedMilliseconds);
        }
        if (redacteurIa is null) return Secours("IA locale non configurée");
        try
        {
            var b = await redacteurIa.Rediger(donnees);
            return new(teleconsultationId, b.Motif, b.Constatations, b.ConduiteATenir, "IA_LOCALE", redacteurIa.Modele,
                Redaction.Avertissement, chrono.ElapsedMilliseconds);
        }
        catch (Exception e)
        {
            var cause = e is TaskCanceledException or TimeoutException ? "délai dépassé" : e.Message;
            return Secours($"IA locale indisponible ({cause})");
        }
    }
}
