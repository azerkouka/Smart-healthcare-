// Journalisation JSON, une ligne par événement :
//   {"horodatage":"…","niveau":"INFO","service":"teleconsultation","message":"…", …champs}
// Le même format que les autres services : les journaux se corrèlent par correlationId.
using System.Text.Json;
using System.Text.Json.Nodes;

namespace SmartHealthcare.Teleconsultation;

public static class Journal
{
    private static readonly Dictionary<string, int> Niveaux = new() { ["debug"] = 10, ["info"] = 20, ["warn"] = 30, ["error"] = 40 };
    private static int _seuil = 20;
    private static readonly object Verrou = new();

    public static void Configurer(string niveau) =>
        _seuil = Niveaux.GetValueOrDefault(niveau.ToLowerInvariant(), 20);

    public static void Debug(string message, object? champs = null) => Ecrire("debug", message, champs);
    public static void Info(string message, object? champs = null) => Ecrire("info", message, champs);
    public static void Warn(string message, object? champs = null) => Ecrire("warn", message, champs);
    public static void Error(string message, object? champs = null) => Ecrire("error", message, champs);

    private static void Ecrire(string niveau, string message, object? champs)
    {
        if (Niveaux[niveau] < _seuil) return;
        var ligne = new JsonObject
        {
            ["horodatage"] = Json.Iso(DateTime.UtcNow),
            ["niveau"] = niveau.ToUpperInvariant(),
            ["service"] = "teleconsultation",
            ["message"] = message,
        };
        if (champs is not null && JsonSerializer.SerializeToNode(champs, Json.Options) is JsonObject extra)
        {
            foreach (var (cle, valeur) in extra.ToList())
            {
                extra.Remove(cle);
                ligne[cle] = valeur;
            }
        }
        var texte = ligne.ToJsonString(Json.Options);
        lock (Verrou) (niveau == "error" ? Console.Error : Console.Out).WriteLine(texte);
    }
}

/// <summary>Redirige les journaux du framework (ASP.NET Core, SignalR) vers le format JSON commun.</summary>
public sealed class FournisseurJournal : ILoggerProvider
{
    public ILogger CreateLogger(string categorie) => new Enregistreur(categorie);
    public void Dispose() { }

    private sealed class Enregistreur(string categorie) : ILogger
    {
        public IDisposable? BeginScope<T>(T etat) where T : notnull => null;
        public bool IsEnabled(LogLevel niveau) => niveau >= LogLevel.Warning;
        public void Log<T>(LogLevel niveau, EventId id, T etat, Exception? exception, Func<T, Exception?, string> formateur)
        {
            if (!IsEnabled(niveau)) return;
            var champs = new { categorie, erreur = exception?.Message };
            if (niveau >= LogLevel.Error) Journal.Error(formateur(etat, exception), champs);
            else Journal.Warn(formateur(etat, exception), champs);
        }
    }
}
