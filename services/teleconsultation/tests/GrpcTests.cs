// Client gRPC des constantes testé contre un VRAI serveur gRPC (server streaming SuivreConstantes),
// généré depuis le même contrat .proto que le service Python.
using System.Net;
using Google.Protobuf.WellKnownTypes;
using Grpc.Core;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Microsoft.AspNetCore.Server.Kestrel.Core;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using SmartHealthcare.Teleconsultation.Constantes;
using Xunit;
using Telemetrie = Smarthealthcare.Telemetrie.V1;

namespace SmartHealthcare.Teleconsultation.Tests;

public class GrpcTests
{
    /// <summary>Faux service 4 : envoie deux mesures puis garde le flux ouvert.</summary>
    private sealed class FauxTelemetrie : Telemetrie.TelemetrieMedicale.TelemetrieMedicaleBase
    {
        public static Telemetrie.PatientId? Requete;
        public static string? Correlation;
        public static string? Autorisation;

        public override async Task SuivreConstantes(Telemetrie.PatientId requete, IServerStreamWriter<Telemetrie.Mesure> flux, ServerCallContext contexte)
        {
            Requete = requete;
            Correlation = contexte.RequestHeaders.GetValue("x-correlation-id");
            Autorisation = contexte.RequestHeaders.GetValue("authorization");
            foreach (var spo2 in new[] { 94, 92 })
            {
                await flux.WriteAsync(new Telemetrie.Mesure
                {
                    PatientId = "P002", Horodatage = Timestamp.FromDateTime(new DateTime(2026, 11, 23, 6, 0, 0, DateTimeKind.Utc)),
                    FrequenceCardiaque = 90, Spo2 = spo2, FrequenceRespiratoire = 22, Temperature = 37.94,
                    TensionSystolique = 132, TensionDiastolique = 80, ScoreNews2 = 5, NiveauRisque = Telemetrie.NiveauRisque.Orange,
                });
            }
            try { await Task.Delay(Timeout.Infinite, contexte.CancellationToken); } catch (OperationCanceledException) { }
        }
    }

    [Fact]
    public async Task S_abonne_au_patient_convertit_chaque_mesure_et_transmet_correlation_et_jeton()
    {
        var builder = WebApplication.CreateBuilder();
        builder.Logging.ClearProviders();
        builder.WebHost.ConfigureKestrel(k => k.Listen(IPAddress.Loopback, 0, l => l.Protocols = HttpProtocols.Http2));
        builder.Services.AddGrpc();
        await using var serveur = builder.Build();
        serveur.MapGrpcService<FauxTelemetrie>();
        await serveur.StartAsync();
        var adresse = serveur.Services.GetRequiredService<IServer>().Features.Get<IServerAddressesFeature>()!.Addresses.First();

        var jetons = new FournisseurJetonService(Environnement.Secret, "teleconsultation");
        using var source = new SourceGrpc(adresse.Replace("http://", ""), jetons.Jeton);
        var mesures = new List<Mesure>();
        using (source.Suivre("P002", m => { lock (mesures) mesures.Add(m); }, _ => { }, "WF-B-5"))
        {
            await ApiTests.Attendre(() => { lock (mesures) return mesures.Count >= 2; });
        }

        Assert.Equal(("P002", true), (FauxTelemetrie.Requete!.PatientId_, FauxTelemetrie.Requete.InclureDerniere));
        Assert.Equal("WF-B-5", FauxTelemetrie.Correlation);
        Assert.StartsWith("Bearer ey", FauxTelemetrie.Autorisation);                 // jeton de service SYSTEME
        Assert.Equal([94, 92], mesures.Select(m => m.Spo2));
        Assert.Equal(new Mesure("P002", "2026-11-23T06:00:00.000Z", 90, 94, 22, 37.9, 132, 80, 5, "ORANGE", "grpc"), mesures[0]);
    }

    [Fact]
    public async Task Signale_une_erreur_si_le_service_de_telemetrie_est_injoignable()
    {
        using var source = new SourceGrpc("127.0.0.1:1", () => null);
        var erreur = new TaskCompletionSource<Exception>();
        using var _ = source.Suivre("P001", _ => { }, e => erreur.TrySetResult(e), null);
        var e = await erreur.Task.WaitAsync(TimeSpan.FromSeconds(10));
        Assert.Equal(StatusCode.Unavailable, Assert.IsType<RpcException>(e).StatusCode);
    }
}
