// Sources de constantes vitales pour la salle de téléconsultation.
//
//  - gRPC : abonnement server-streaming `SuivreConstantes` au service 4 (Python), client généré
//    au build depuis le même contrat .proto que le serveur ;
//  - simulateur : valeurs normales plausibles (NEWS2 = 0), utilisé si VITALS_SOURCE=simulator
//    ou en repli quand le service 4 est injoignable. Chaque mesure porte `source` : l'interface
//    peut donc signaler clairement des données simulées.
using Grpc.Core;
using Grpc.Net.Client;
using Telemetrie = Smarthealthcare.Telemetrie.V1;

namespace SmartHealthcare.Teleconsultation.Constantes;

public interface ISourceConstantes
{
    string Nom { get; }

    /// <summary>
    /// S'abonne aux mesures d'un patient. Disposer le résultat arrête l'abonnement ;
    /// <paramref name="surErreur"/> n'est pas appelée pour un arrêt volontaire.
    /// </summary>
    IDisposable Suivre(string patientId, Action<Mesure> surMesure, Action<Exception> surErreur, string? correlationId);
}

public sealed class SourceGrpc : ISourceConstantes, IDisposable
{
    private readonly GrpcChannel _canal;
    private readonly Telemetrie.TelemetrieMedicale.TelemetrieMedicaleClient _client;
    private readonly Func<string?> _jeton;

    /// <param name="adresse">hôte:port (HTTP/2 en clair sur le réseau interne Docker)</param>
    public SourceGrpc(string adresse, Func<string?> jeton)
    {
        _canal = GrpcChannel.ForAddress(adresse.Contains("://") ? adresse : $"http://{adresse}");
        _client = new Telemetrie.TelemetrieMedicale.TelemetrieMedicaleClient(_canal);
        _jeton = jeton;
    }

    public string Nom => "grpc";

    /// <summary>Mesure protobuf → charge utile de l'événement « vitals ».</summary>
    public static Mesure VersMesure(Telemetrie.Mesure m, string source = "grpc")
    {
        var horodatage = m.Horodatage is { } ts && (ts.Seconds != 0 || ts.Nanos != 0) ? ts.ToDateTime() : DateTime.UtcNow;
        return new Mesure(
            m.PatientId, Json.Iso(horodatage), m.FrequenceCardiaque, m.Spo2, m.FrequenceRespiratoire,
            Math.Round(m.Temperature * 10, MidpointRounding.AwayFromZero) / 10,
            m.TensionSystolique, m.TensionDiastolique, m.ScoreNews2,
            // NIVEAU_RISQUE_ORANGE → enum C# « Orange » → « ORANGE »
            m.NiveauRisque.ToString().ToUpperInvariant(), source);
    }

    public IDisposable Suivre(string patientId, Action<Mesure> surMesure, Action<Exception> surErreur, string? correlationId)
    {
        var arret = new CancellationTokenSource();
        var meta = new Metadata();
        if (correlationId is not null) meta.Add("x-correlation-id", correlationId);
        if (_jeton() is { } j) meta.Add("authorization", $"Bearer {j}");
        _ = Task.Run(async () =>
        {
            try
            {
                using var appel = _client.SuivreConstantes(
                    new Telemetrie.PatientId { PatientId_ = patientId, InclureDerniere = true }, meta, cancellationToken: arret.Token);
                await foreach (var m in appel.ResponseStream.ReadAllAsync(arret.Token)) surMesure(VersMesure(m));
            }
            catch (Exception) when (arret.IsCancellationRequested)
            {
                // arrêt volontaire : pas une panne
            }
            catch (Exception e)
            {
                surErreur(e);
            }
        });
        return new Arret(arret);
    }

    public void Dispose() => _canal.Dispose();

    private sealed class Arret(CancellationTokenSource source) : IDisposable
    {
        public void Dispose()
        {
            try { source.Cancel(); } catch (ObjectDisposedException) { }
        }
    }
}

public sealed class Simulateur(TimeSpan? intervalle = null) : ISourceConstantes
{
    public string Nom => "simulator";

    public IDisposable Suivre(string patientId, Action<Mesure> surMesure, Action<Exception> surErreur, string? correlationId)
    {
        double Bruit(double amplitude) => (Random.Shared.NextDouble() - 0.5) * 2 * amplitude;
        int Arrondi(double x) => (int)Math.Round(x, MidpointRounding.AwayFromZero);
        void Emettre() => surMesure(new Mesure(
            patientId, Json.Iso(DateTime.UtcNow), Arrondi(74 + Bruit(3)), 97, 15,
            Math.Round((36.8 + Bruit(0.1)) * 10, MidpointRounding.AwayFromZero) / 10,
            Arrondi(124 + Bruit(3)), Arrondi(79 + Bruit(2)), 0, "VERT", "simulator"));
        Emettre();
        var periode = intervalle ?? TimeSpan.FromSeconds(1);
        return new Timer(_ => Emettre(), null, periode, periode);
    }
}
