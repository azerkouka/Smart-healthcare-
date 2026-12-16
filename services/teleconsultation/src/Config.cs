// Configuration par variables d'environnement (mêmes noms que la version Node.js historique).
namespace SmartHealthcare.Teleconsultation;

/// <summary>Serveur ICE transmis au navigateur (STUN public par défaut, TURN coturn optionnel).</summary>
public sealed record ServeurIce(string Urls, string? Username = null, string? Credential = null);

public sealed record Config
{
    /// <summary>Port d'écoute ; 0 = port libre sur 127.0.0.1 (tests).</summary>
    public int Port { get; init; } = 3000;
    /// <summary>Absente : dépôt en mémoire (tests, lancement isolé).</summary>
    public string? DatabaseUrl { get; init; }
    public bool DonneesDemo { get; init; } = true;
    public string UrlPublique { get; init; } = "http://localhost:8080";
    public IReadOnlyList<ServeurIce> IceServers { get; init; } = [new("stun:stun.l.google.com:19302")];
    /// <summary>Constantes pendant l'appel : « grpc » (service 4) ou « simulator ».</summary>
    public string SourceConstantes { get; init; } = "grpc";
    public string TelemetrieAddr { get; init; } = "localhost:50051";
    /// <summary>Webhook de fin d'appel vers l'orchestrateur (workflow B).</summary>
    public string? UrlCallbackOrchestrateur { get; init; }
    /// <summary>IA locale (Ollama) ; absente : brouillon par modèle de texte.</summary>
    public string? OllamaUrl { get; init; }
    public string OllamaModele { get; init; } = "qwen2.5:3b";
    public int OllamaDelaiMs { get; init; } = 90_000;
    public string NiveauLog { get; init; } = "info";
    /// <summary>Secret JWT partagé ; absent = authentification désactivée (développement).</summary>
    public string? JwtSecret { get; init; }

    public static Config Lire(Func<string, string?> env)
    {
        string? Val(string nom) => string.IsNullOrEmpty(env(nom)) ? null : env(nom);
        var ice = new List<ServeurIce> { new(Val("STUN_URL") ?? "stun:stun.l.google.com:19302") };
        // TURN : nécessaire seulement si les deux navigateurs sont derrière des NAT stricts
        if (Val("TURN_URL") is { } turn) ice.Add(new(turn, Val("TURN_USERNAME") ?? "", Val("TURN_CREDENTIAL") ?? ""));
        return new Config
        {
            Port = int.Parse(Val("PORT") ?? "3000"),
            DatabaseUrl = Val("DATABASE_URL"),
            DonneesDemo = (Val("DEMO_DONNEES") ?? "true") == "true",
            UrlPublique = Val("URL_PUBLIQUE") ?? "http://localhost:8080",
            IceServers = ice,
            SourceConstantes = Val("VITALS_SOURCE") ?? "grpc",
            TelemetrieAddr = Val("TELEMETRIE_ADDR") ?? "localhost:50051",
            UrlCallbackOrchestrateur = Val("ORCHESTRATEUR_CALLBACK_URL"),
            OllamaUrl = Val("OLLAMA_URL"),
            OllamaModele = Val("OLLAMA_MODELE") ?? "qwen2.5:3b",
            OllamaDelaiMs = int.Parse(Val("OLLAMA_DELAI_MS") ?? "90000"),
            NiveauLog = Val("LOG_LEVEL") ?? "info",
            JwtSecret = Val("JWT_SECRET"),
        };
    }
}
