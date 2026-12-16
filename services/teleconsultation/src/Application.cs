// Assemblage : API REST (minimal API) + hubs SignalR (signalisation, constantes, notifications) sur un même port.
using System.Net;
using SmartHealthcare.Teleconsultation.Api;
using SmartHealthcare.Teleconsultation.Brouillon;
using SmartHealthcare.Teleconsultation.Constantes;
using SmartHealthcare.Teleconsultation.Depot;
using SmartHealthcare.Teleconsultation.TempsReel;

namespace SmartHealthcare.Teleconsultation;

/// <summary>Dépendances remplaçables (les tests injectent des sources de constantes pilotées, un Ollama factice…).</summary>
public sealed record Dependances
{
    public IDepot? Depot { get; init; }
    public ISourceConstantes? SourcePrincipale { get; init; }
    public ISourceConstantes? Simulateur { get; init; }
    public TimeSpan DelaiReessaiGrpc { get; init; } = TimeSpan.FromSeconds(15);
    public IRedacteurIa? RedacteurIa { get; init; }
    public int DelaiBaseWebhookMs { get; init; } = 500;
    public TimeProvider? Horloge { get; init; }
}

public static class Application
{
    public static WebApplication Construire(Config config, Dependances? dependances = null)
    {
        var d = dependances ?? new Dependances();
        Journal.Configurer(config.NiveauLog);

        var builder = WebApplication.CreateBuilder();
        builder.Logging.ClearProviders();
        builder.Logging.AddProvider(new FournisseurJournal());
        builder.WebHost.ConfigureKestrel(k =>
        {
            k.AddServerHeader = false;
            if (config.Port == 0) k.Listen(IPAddress.Loopback, 0);     // tests : port libre
            else k.ListenAnyIP(config.Port);
        });

        var verificateur = config.JwtSecret is null ? null : new VerificateurJeton(config.JwtSecret);
        var identificateur = new IdentificateurConnexion(verificateur);
        // Appels sortants (gRPC, webhook) authentifiés par un jeton de service
        var jetonService = new FournisseurJetonService(config.JwtSecret, "teleconsultation");

        var depot = d.Depot ?? (config.DatabaseUrl is null ? new DepotMemoire() : new DepotPostgres(config.DatabaseUrl));
        var simulateur = d.Simulateur ?? new Simulateur();
        var sourcePrincipale = d.SourcePrincipale
            ?? (config.SourceConstantes == "grpc" ? new SourceGrpc(config.TelemetrieAddr, jetonService.Jeton) : null);
        var redacteur = d.RedacteurIa
            ?? (config.OllamaUrl is null ? null : new RedacteurOllama(config.OllamaUrl, config.OllamaModele, TimeSpan.FromMilliseconds(config.OllamaDelaiMs)));

        var s = builder.Services;
        s.AddSingleton(config);
        s.AddSingleton(identificateur);
        s.AddSingleton(depot);
        s.AddSingleton(new GestionnaireConstantes(sourcePrincipale, simulateur, d.DelaiReessaiGrpc));
        s.AddSingleton(new ServiceBrouillon(redacteur));
        s.AddSingleton(new Webhook(config.UrlCallbackOrchestrateur, jetonService.Jeton, delaiBaseMs: d.DelaiBaseWebhookMs));
        s.AddSingleton(d.Horloge ?? TimeProvider.System);
        s.AddSingleton<ServiceTeleconsultations>();
        s.AddSingleton<RegistreSalles>();
        s.AddSingleton<ConnexionsActives>();
        s.AddSingleton<DiffusionTempsReel>();
        // Pas d'en-têtes CORS : le navigateur passe par la Gateway (même origine), qui centralise le CORS
        s.AddSignalR(o => o.EnableDetailedErrors = false)
            .AddJsonProtocol(o => Json.Configurer(o.PayloadSerializerOptions));

        var app = builder.Build();
        app.UseWebSockets();
        Routes.UtiliserIntergiciels(app, verificateur, identificateur);
        Routes.Declarer(app);
        app.Services.GetRequiredService<DiffusionTempsReel>().Brancher();
        if (sourcePrincipale is SourceGrpc grpc) app.Lifetime.ApplicationStopped.Register(grpc.Dispose);
        return app;
    }
}
