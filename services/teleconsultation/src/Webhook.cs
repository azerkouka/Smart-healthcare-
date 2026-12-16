// Webhook de fin de téléconsultation vers l'orchestrateur (workflow B, étape 5).
// L'envoi est asynchrone et n'est jamais bloquant pour le médecin. Il est retenté 3 fois
// (0,5 s, 1 s, 2 s) en cas d'échec. L'orchestrateur reconnaît un doublon grâce au teleconsultationId.
using System.Net.Http.Headers;
using System.Net.Http.Json;

namespace SmartHealthcare.Teleconsultation;

public sealed class Webhook(string? url, Func<string?> jeton, int tentatives = 3, int delaiBaseMs = 500, int delaiRequeteMs = 5000)
{
    private readonly HttpClient _http = new() { Timeout = TimeSpan.FromMilliseconds(delaiRequeteMs) };

    /// <returns>true si l'orchestrateur a accusé réception.</returns>
    public async Task<bool> Notifier(object evenement, string teleconsultationId, string? correlationId)
    {
        if (url is null) return false;
        for (var essai = 1; essai <= tentatives; essai++)
        {
            try
            {
                using var requete = new HttpRequestMessage(HttpMethod.Post, url) { Content = JsonContent.Create(evenement, options: Json.Options) };
                if (correlationId is not null) requete.Headers.Add("X-Correlation-Id", correlationId);
                if (jeton() is { } j) requete.Headers.Authorization = new AuthenticationHeaderValue("Bearer", j);
                using var r = await _http.SendAsync(requete);
                if (r.IsSuccessStatusCode)
                {
                    Journal.Info("Orchestrateur notifié de la fin de téléconsultation", new { teleconsultationId, correlationId });
                    return true;
                }
                throw new HttpRequestException($"HTTP {(int)r.StatusCode}");
            }
            catch (Exception e)
            {
                Journal.Warn($"Webhook orchestrateur en échec (essai {essai}/{tentatives})", new { erreur = e.Message, correlationId });
                if (essai < tentatives) await Task.Delay(delaiBaseMs * (1 << (essai - 1)));
            }
        }
        return false;
    }
}
