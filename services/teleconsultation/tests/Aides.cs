// Outils de test : service complet sur un vrai port (dépôt en mémoire), sources de constantes
// pilotables, clients SignalR, serveur HTTP factice (orchestrateur, Ollama).
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.SignalR.Client;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using SmartHealthcare.Teleconsultation.Brouillon;
using SmartHealthcare.Teleconsultation.Constantes;
using SmartHealthcare.Teleconsultation.Depot;
using SmartHealthcare.Teleconsultation.TempsReel;

namespace SmartHealthcare.Teleconsultation.Tests;

/// <summary>Source de constantes pilotée par le test : Pousser(patientId, …) émet une mesure, Tomber() simule une panne.</summary>
public sealed class SourcePilotee(string nom) : ISourceConstantes
{
    private readonly Dictionary<string, (Action<Mesure> SurMesure, Action<Exception> SurErreur)> _abonnes = [];
    public string Nom => nom;

    public IDisposable Suivre(string patientId, Action<Mesure> surMesure, Action<Exception> surErreur, string? correlationId)
    {
        lock (_abonnes) _abonnes[patientId] = (surMesure, surErreur);
        return new Desabonnement(() => { lock (_abonnes) _abonnes.Remove(patientId); });
    }

    public void Pousser(string patientId, int fc = 88, int spo2 = 93, int score = 5, string niveau = "ORANGE")
    {
        (Action<Mesure> SurMesure, Action<Exception> SurErreur) a;
        lock (_abonnes) if (!_abonnes.TryGetValue(patientId, out a)) return;
        a.SurMesure(new Mesure(patientId, Json.Iso(DateTime.UtcNow), fc, spo2, 22, 37.9, 130, 80, score, niveau, nom));
    }

    public void Tomber(string patientId)
    {
        (Action<Mesure> SurMesure, Action<Exception> SurErreur) a;
        lock (_abonnes) if (!_abonnes.TryGetValue(patientId, out a)) return;
        a.SurErreur(new InvalidOperationException("UNAVAILABLE : connexion refusée"));
    }

    private sealed class Desabonnement(Action action) : IDisposable
    {
        public void Dispose() => action();
    }
}

public sealed record Reponse(int Statut, HttpResponseMessage Brute, JsonElement Corps)
{
    public string? Entete(string nom) =>
        Brute.Headers.TryGetValues(nom, out var v) ? v.First()
        : Brute.Content.Headers.TryGetValues(nom, out var c) ? c.First() : null;
}

public sealed record RequeteRecue(string Methode, string Url, IHeaderDictionary Entetes, JsonElement? Corps);

/// <summary>Serveur HTTP factice : enregistre les requêtes et répond via <c>repondre(requete, rang)</c>.</summary>
public sealed class ServeurFactice : IAsyncDisposable
{
    private readonly WebApplication _app;
    public List<RequeteRecue> Requetes { get; } = [];
    public string Url { get; }

    private ServeurFactice(WebApplication app, string url) { _app = app; Url = url; }

    public static async Task<ServeurFactice> Demarrer(Func<RequeteRecue, int, (int Statut, object? Json)> repondre)
    {
        var builder = WebApplication.CreateBuilder();
        builder.Logging.ClearProviders();
        builder.WebHost.UseUrls("http://127.0.0.1:0");
        var app = builder.Build();
        ServeurFactice? moi = null;
        app.Run(async http =>
        {
            using var lecteur = new StreamReader(http.Request.Body);
            var texte = await lecteur.ReadToEndAsync();
            var requete = new RequeteRecue(http.Request.Method, http.Request.Path + http.Request.QueryString,
                new HeaderDictionary(http.Request.Headers.ToDictionary(e => e.Key, e => e.Value, StringComparer.OrdinalIgnoreCase)),
                texte.Length > 0 ? JsonDocument.Parse(texte).RootElement.Clone() : null);
            int rang;
            lock (moi!.Requetes) { moi.Requetes.Add(requete); rang = moi.Requetes.Count; }
            var (statut, json) = repondre(requete, rang);
            http.Response.StatusCode = statut;
            await http.Response.WriteAsJsonAsync(json ?? new { });
        });
        await app.StartAsync();
        var adresse = app.Services.GetRequiredService<IServer>().Features.Get<IServerAddressesFeature>()!.Addresses.First();
        moi = new ServeurFactice(app, adresse);
        return moi;
    }

    public async ValueTask DisposeAsync() => await _app.DisposeAsync();
}

/// <summary>Service de téléconsultation complet, démarré sur un port libre de 127.0.0.1.</summary>
public sealed class Environnement : IAsyncDisposable
{
    public const string Secret = "secret-de-test-suffisamment-long-pour-hs256";

    private readonly WebApplication _app;
    private readonly List<HubConnection> _connexions = [];
    public HttpClient Http { get; }
    public string Base { get; }
    public SourcePilotee Source { get; }
    public SourcePilotee Simulateur { get; }
    public IDepot Depot { get; }
    public GestionnaireConstantes Constantes => _app.Services.GetRequiredService<GestionnaireConstantes>();
    public RegistreSalles Salles => _app.Services.GetRequiredService<RegistreSalles>();

    private Environnement(WebApplication app, string adresse, IDepot depot, SourcePilotee source, SourcePilotee simulateur)
    {
        _app = app;
        Source = source;
        Simulateur = simulateur;
        Base = adresse;
        Depot = depot;
        Http = new HttpClient { BaseAddress = new Uri(adresse) };
    }

    public static async Task<Environnement> Demarrer(string? secret = null, IRedacteurIa? redacteurIa = null, string? urlWebhook = null)
    {
        var depot = new DepotMemoire();
        await depot.Initialiser(true, DateTime.UtcNow);
        var source = new SourcePilotee("grpc");
        var simulateur = new SourcePilotee("simulator");
        var config = new Config
        {
            Port = 0, UrlPublique = "http://localhost:8080", SourceConstantes = "grpc",
            UrlCallbackOrchestrateur = urlWebhook, JwtSecret = secret, NiveauLog = "error",
        };
        var app = Application.Construire(config, new Dependances
        {
            Depot = depot, SourcePrincipale = source, Simulateur = simulateur, DelaiReessaiGrpc = TimeSpan.FromMilliseconds(200),
            RedacteurIa = redacteurIa, DelaiBaseWebhookMs = 20,
        });
        await app.StartAsync();
        var adresse = app.Services.GetRequiredService<IServer>().Features.Get<IServerAddressesFeature>()!.Addresses.First();
        return new Environnement(app, adresse, depot, source, simulateur);
    }

    public async Task<Reponse> Api(string methode, string chemin, object? corps = null, Dictionary<string, string>? entetes = null)
    {
        using var requete = new HttpRequestMessage(new HttpMethod(methode), $"/teleconsultation{chemin}");
        if (corps is string brut) requete.Content = new StringContent(brut, Encoding.UTF8, "application/json");
        else if (corps is not null) requete.Content = new StringContent(JsonSerializer.Serialize(corps, Json.Options), Encoding.UTF8, "application/json");
        foreach (var (nom, valeur) in entetes ?? [])
        {
            if (nom.Equals("Authorization", StringComparison.OrdinalIgnoreCase)) requete.Headers.Authorization = AuthenticationHeaderValue.Parse(valeur);
            else requete.Headers.TryAddWithoutValidation(nom, valeur);
        }
        var r = await Http.SendAsync(requete);
        var texte = await r.Content.ReadAsStringAsync();
        var json = texte.Length > 0 ? JsonDocument.Parse(texte).RootElement.Clone() : default;
        return new Reponse((int)r.StatusCode, r, json);
    }

    public static Dictionary<string, string> Bearer(string jeton) => new() { ["Authorization"] = $"Bearer {jeton}" };

    /// <summary>Client SignalR en mode développement (rôle et id déclarés dans l'URL).</summary>
    public HubConnection Connecter(string hub, string role, string id) =>
        Construire($"{Base}/teleconsultation/hubs/{hub}?role={role}&utilisateur={id}", null);

    /// <summary>Client SignalR authentifié par JWT (paramètre access_token, comme le navigateur).</summary>
    public HubConnection ConnecterAvecJeton(string hub, string? jeton) =>
        Construire($"{Base}/teleconsultation/hubs/{hub}", jeton);

    private HubConnection Construire(string url, string? jeton)
    {
        var c = new HubConnectionBuilder()
            .WithUrl(url, o =>
            {
                o.Transports = Microsoft.AspNetCore.Http.Connections.HttpTransportType.WebSockets;
                if (jeton is not null) o.AccessTokenProvider = () => Task.FromResult<string?>(jeton);
            })
            .AddJsonProtocol(o => Json.Configurer(o.PayloadSerializerOptions))
            .Build();
        _connexions.Add(c);
        return c;
    }

    /// <summary>Connexion ouverte puis entrée en salle ; retourne l'accusé de « join ».</summary>
    public static async Task<JsonElement> Rejoindre(HubConnection c, string teleconsultationId)
    {
        if (c.State == HubConnectionState.Disconnected) await c.StartAsync();
        return await c.InvokeAsync<JsonElement>("join", new { teleconsultationId });
    }

    public async ValueTask DisposeAsync()
    {
        foreach (var c in _connexions) await c.DisposeAsync();
        Http.Dispose();
        await _app.StopAsync();
        await _app.DisposeAsync();
    }
}

public static class Evenements
{
    /// <summary>Attend le prochain événement <paramref name="nom"/> (à appeler AVANT de déclencher l'action).</summary>
    public static Task<JsonElement> Attendre(HubConnection c, string nom, int delaiMs = 3000)
    {
        var tcs = new TaskCompletionSource<JsonElement>(TaskCreationOptions.RunContinuationsAsynchronously);
        IDisposable? abonnement = null;
        abonnement = c.On<JsonElement>(nom, p =>
        {
            if (tcs.TrySetResult(p)) abonnement?.Dispose();
        });
        return tcs.Task.WaitAsync(TimeSpan.FromMilliseconds(delaiMs));
    }

    public static string S(this JsonElement e, string nom) => e.GetProperty(nom).ToString();
}
