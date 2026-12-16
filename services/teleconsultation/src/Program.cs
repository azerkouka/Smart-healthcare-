// Point d'entrée : dotnet Teleconsultation.dll
//   --sonde : vérifie /teleconsultation/health et sort avec 0 ou 1 (HEALTHCHECK Docker, image sans curl).
using SmartHealthcare.Teleconsultation;
using SmartHealthcare.Teleconsultation.Depot;

var config = Config.Lire(Environment.GetEnvironmentVariable);

if (args.Contains("--sonde"))
{
    try
    {
        using var http = new HttpClient { Timeout = TimeSpan.FromSeconds(3) };
        var r = await http.GetAsync($"http://127.0.0.1:{config.Port}/teleconsultation/health");
        return r.IsSuccessStatusCode ? 0 : 1;
    }
    catch
    {
        return 1;
    }
}

var app = Application.Construire(config);
var depot = app.Services.GetRequiredService<IDepot>();
var cree = await depot.Initialiser(config.DonneesDemo, DateTime.UtcNow);
Journal.Info(cree ? "Données de démo créées" : "Données existantes conservées", new { depot = depot.Nom });

await app.StartAsync();
Journal.Info($"Service de téléconsultation prêt sur :{config.Port}", new
{
    constantes = config.SourceConstantes,
    iaLocale = config.OllamaUrl is null ? "non configurée" : $"{config.OllamaUrl} ({config.OllamaModele})",
    webhook = config.UrlCallbackOrchestrateur ?? "non configuré",
    turn = config.IceServers.Count > 1,
    runtime = System.Runtime.InteropServices.RuntimeInformation.FrameworkDescription,
});
await app.WaitForShutdownAsync();
Journal.Info("Arrêt");
return 0;
