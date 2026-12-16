// API REST (contrat contracts/rest/teleconsultation.openapi.yaml).
// Toutes les routes vivent sous /teleconsultation : la Gateway transmet sans réécriture d'URL.
using System.Diagnostics;
using System.Text.Json;
using SmartHealthcare.Teleconsultation.Constantes;
using SmartHealthcare.Teleconsultation.Depot;
using SmartHealthcare.Teleconsultation.Domaine;
using SmartHealthcare.Teleconsultation.TempsReel;

namespace SmartHealthcare.Teleconsultation.Api;

public static class Routes
{
    public const string Prefixe = "/teleconsultation";
    public const string PrefixeHubs = "/teleconsultation/hubs";
    private const int TailleMaxCorps = 64 * 1024;

    private static readonly Dictionary<int, string> Titres = new()
    {
        [400] = "Requête invalide", [401] = "Non authentifié", [403] = "Accès refusé", [404] = "Ressource introuvable", [409] = "Conflit",
    };

    /// <summary>Problème RFC 9457 (application/problem+json).</summary>
    public static Task EcrireProbleme(HttpContext http, int statut, string code, string titre, string detail)
    {
        http.Response.StatusCode = statut;
        http.Response.ContentType = "application/problem+json; charset=utf-8";
        var corps = new
        {
            type = $"https://smart-healthcare.local/erreurs/{code.ToLowerInvariant().Replace('_', '-')}",
            title = titre, status = statut, detail, correlationId = http.Items["correlationId"] as string,
        };
        return http.Response.WriteAsync(JsonSerializer.Serialize(corps, Json.Options));
    }

    public static Task EcrireProbleme(HttpContext http, ErreurMetier e) =>
        EcrireProbleme(http, e.Statut, e.Code, Titres.GetValueOrDefault(e.Statut, "Erreur"), e.Message);

    /// <summary>Corrélation, journal d'accès, erreurs RFC 9457, authentification (REST et hubs).</summary>
    public static void UtiliserIntergiciels(WebApplication app, VerificateurJeton? verificateur, IdentificateurConnexion identificateur)
    {
        app.Use(async (http, suivant) =>
        {
            var correlationId = http.Request.Headers["x-correlation-id"].FirstOrDefault() is { Length: > 0 } c ? c : Guid.NewGuid().ToString();
            http.Items["correlationId"] = correlationId;
            http.Response.Headers["x-correlation-id"] = correlationId;
            var chemin = http.Request.Path.Value ?? "";
            var chrono = Stopwatch.StartNew();
            try
            {
                await suivant(http);
            }
            catch (ErreurMetier e) when (!http.Response.HasStarted)
            {
                await EcrireProbleme(http, e);
            }
            catch (BadHttpRequestException) when (!http.Response.HasStarted)
            {
                await EcrireProbleme(http, 400, "REQUETE_INVALIDE", "Requête invalide", "Requête mal formée");
            }
            catch (Exception e) when (!http.Response.HasStarted)
            {
                Journal.Error("Erreur inattendue", new { erreur = e.ToString(), correlationId });
                await EcrireProbleme(http, 500, "ERREUR_INTERNE", "Erreur interne", "Une erreur inattendue est survenue");
            }
            finally
            {
                // Journal d'accès avec corrélation (suivi d'un workflow de bout en bout) ; ni sonde ni trafic des hubs
                if (chemin != $"{Prefixe}/health" && !chemin.StartsWith(PrefixeHubs, StringComparison.Ordinal))
                {
                    Journal.Info($"{http.Request.Method} {chemin}{http.Request.QueryString} -> {http.Response.StatusCode}",
                        new { correlationId, dureeMs = chrono.ElapsedMilliseconds });
                }
            }
        });

        app.Use(async (http, suivant) =>
        {
            var chemin = http.Request.Path.Value ?? "";
            if (chemin.StartsWith(PrefixeHubs, StringComparison.Ordinal))
            {
                // Temps réel : seuls un médecin et un patient authentifiés négocient une connexion
                await identificateur.Identifier(http);
            }
            else if (verificateur is not null && chemin != $"{Prefixe}/health")
            {
                // Défense en profondeur : le JWT est revérifié ici, même derrière la Gateway
                var entete = http.Request.Headers.Authorization.ToString();
                http.Items["utilisateur"] = await verificateur.Verifier(
                    entete.StartsWith("bearer ", StringComparison.OrdinalIgnoreCase) ? entete[7..].Trim() : null);
            }
            await suivant(http);
        });
    }

    private static Utilisateur? Utilisateur(HttpContext http) => http.Items["utilisateur"] as Utilisateur;

    private static void ExigerRoles(HttpContext http, params string[] roles)
    {
        if (Utilisateur(http) is { } u && !roles.Contains(u.Role))
            throw ErreurMetier.AccesRefuse($"Action réservée aux rôles {string.Join(", ", roles)}");
    }

    /// <summary>Corps JSON (null si absent ou si le type de contenu n'est pas JSON).</summary>
    private static async Task<JsonElement?> LireCorps(HttpRequest requete)
    {
        if (requete.ContentType?.Contains("json", StringComparison.OrdinalIgnoreCase) != true) return null;
        if (requete.ContentLength > TailleMaxCorps) throw ErreurMetier.RequeteInvalide("Corps JSON trop volumineux (64 Ko maximum)");
        using var lecteur = new StreamReader(requete.Body);
        var texte = await lecteur.ReadToEndAsync();
        if (texte.Length > TailleMaxCorps) throw ErreurMetier.RequeteInvalide("Corps JSON trop volumineux (64 Ko maximum)");
        if (string.IsNullOrWhiteSpace(texte)) return null;
        try
        {
            using var doc = JsonDocument.Parse(texte);
            return doc.RootElement.Clone();
        }
        catch (JsonException)
        {
            throw ErreurMetier.RequeteInvalide("Corps JSON mal formé");
        }
    }

    private static string? Entete(HttpContext http, string nom) =>
        http.Request.Headers[nom].FirstOrDefault() is { Length: > 0 } v ? v : null;

    private static IResult JsonOk(object valeur, int statut = 200) => Results.Json(valeur, Json.Options, statusCode: statut);

    public static void Declarer(WebApplication app)
    {
        var r = app.MapGroup(Prefixe);

        r.MapGet("/health", async (IDepot depot, Config config, Brouillon.ServiceBrouillon ia, RegistreSalles salles, GestionnaireConstantes constantes) =>
        {
            var base_ = await depot.Disponible();
            return JsonOk(new
            {
                statut = base_ ? "UP" : "DOWN", service = "teleconsultation", baseDeDonnees = base_ ? "UP" : "DOWN",
                sourceConstantes = config.SourceConstantes, iaLocale = ia.IaConfiguree ? "CONFIGUREE" : "NON_CONFIGUREE",
                sallesActives = salles.NombreSalles, fluxConstantes = constantes.NombreFlux,
            }, base_ ? 200 : 503);
        });

        r.MapPost("/api/teleconsultations", async (HttpContext http, ServiceTeleconsultations service) =>
        {
            ExigerRoles(http, "MEDECIN", "ADMIN", "SYSTEME");
            var (tlc, creee) = await service.Creer(await LireCorps(http.Request), Entete(http, "idempotency-key"));
            if (!creee) http.Response.Headers["x-idempotence"] = "rejouee";
            http.Response.Headers.Location = $"{Prefixe}/api/teleconsultations/{tlc.Id}";
            return JsonOk(service.Vue(tlc), 201);
        });

        r.MapGet("/api/teleconsultations", async (HttpContext http, ServiceTeleconsultations service) =>
        {
            var q = http.Request.Query;
            string? Param(string nom) => q[nom].FirstOrDefault() is { Length: > 0 } v ? v : null;
            var statut = Param("statut");
            if (statut is not null && !Statuts.Tous.Contains(statut))
                throw ErreurMetier.RequeteInvalide($"statut doit valoir {string.Join(", ", Statuts.Tous)}");
            var lot = new[] { Param("patientId") }.Concat((Param("patientIds") ?? "").Split(','))
                .Select(x => (x ?? "").Trim()).Where(x => x.Length > 0).ToList();
            var filtreMedecin = Param("medecinId");
            var u = Utilisateur(http);
            if (u?.Role == "PATIENT")
            {
                // Un patient ne voit que SES téléconsultations
                if (lot.Any(p => p != u.Id)) throw ErreurMetier.AccesRefuse("Un patient ne peut consulter que ses propres téléconsultations");
                lot = [u.Id ?? ""];
            }
            else if (u?.Role == "MEDECIN")
            {
                // Un médecin, celles qui lui sont attribuées
                if (filtreMedecin is not null && filtreMedecin != u.Id)
                    throw ErreurMetier.AccesRefuse("Un médecin ne consulte que ses propres téléconsultations");
                filtreMedecin = u.Id;
            }
            if (lot.Count > 500) throw ErreurMetier.RequeteInvalide("500 patients maximum par lot");
            var liste = await service.Lister(new FiltresListe(lot, filtreMedecin, statut));
            return JsonOk(liste.Select(service.Vue).ToList());
        });

        r.MapGet("/api/teleconsultations/{id}", async (string id, HttpContext http, ServiceTeleconsultations service) =>
        {
            var tlc = await service.Obtenir(id);
            if (!Identite.PeutConsulter(Utilisateur(http), tlc)) throw ErreurMetier.AccesRefuse("Vous ne participez pas à cette téléconsultation");
            return JsonOk(service.Vue(tlc));
        });

        async Task ExigerPilotage(HttpContext http, ServiceTeleconsultations service, string id)
        {
            var tlc = await service.Obtenir(id);
            if (!Identite.PeutPiloter(Utilisateur(http), tlc)) throw ErreurMetier.AccesRefuse("Réservé au médecin attribué à cette téléconsultation");
        }

        r.MapPost("/api/teleconsultations/{id}/terminer", async (string id, HttpContext http, ServiceTeleconsultations service) =>
        {
            await ExigerPilotage(http, service, id);
            var corps = await LireCorps(http.Request);
            // Corrélation transmise au webhook seulement si l'appelant l'a fournie ; sinon, celle du workflow
            return JsonOk(service.Vue(await service.Terminer(id, corps, Entete(http, "x-correlation-id"))));
        });

        r.MapPost("/api/teleconsultations/{id}/brouillon-compte-rendu", async (string id, HttpContext http, ServiceTeleconsultations service) =>
        {
            await ExigerPilotage(http, service, id);
            var corps = await LireCorps(http.Request);
            return JsonOk(await service.Brouillon(id, Json.Champ(corps, "notes")));
        });

        app.MapHub<SalleHub>($"{PrefixeHubs}/salle");
        app.MapHub<NotificationsHub>($"{PrefixeHubs}/notifications");

        app.MapFallback(async http =>
            await EcrireProbleme(http, 404, "RESSOURCE_INTROUVABLE", "Ressource introuvable",
                $"Aucune route ne correspond à {http.Request.Method} {http.Request.Path}{http.Request.QueryString}"));
    }
}
