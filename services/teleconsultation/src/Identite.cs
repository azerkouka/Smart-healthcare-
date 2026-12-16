// Identité et droits d'accès des utilisateurs du service de téléconsultation.
//
// Avec JWT_SECRET (cas normal) : l'identité vient UNIQUEMENT du JWT vérifié. Pour SignalR, le
// navigateur ne peut pas ajouter d'en-tête à un WebSocket : le jeton arrive dans le paramètre
// `access_token` (convention SignalR) ou `token`, que la Gateway contrôle aussi. Le rôle et
// l'identifiant ne sont jamais déclarés par le client.
// Sans JWT_SECRET (développement) : le client déclare `?role=…&utilisateur=…`, format contrôlé
// (pas `id` : SignalR réserve ce paramètre à l'identifiant de connexion).
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace SmartHealthcare.Teleconsultation;

/// <summary>Utilisateur authentifié. Id = patientId ou medecinId (null pour ADMIN et SYSTEME).</summary>
public sealed record Utilisateur(string Role, string? Id, string? Sujet = null);

public static partial class Identite
{
    public const string Audience = "smart-healthcare";
    public static readonly string[] Emetteurs = ["smart-healthcare-auth", "smart-healthcare-service"];

    [GeneratedRegex(@"^P[0-9]{3,6}\z")] public static partial Regex FormatPatient();
    [GeneratedRegex(@"^M[0-9]{3,6}\z")] public static partial Regex FormatMedecin();

    /// <summary>Un participant n'entre que dans SA téléconsultation (le patient concerné ou le médecin attribué).</summary>
    public static bool AutoriseDans(Utilisateur u, Domaine.Teleconsultation tlc) =>
        (u.Role == "PATIENT" && u.Id == tlc.PatientId) || (u.Role == "MEDECIN" && u.Id == tlc.MedecinId);

    /// <summary>Lecture : ses participants, l'administrateur et les services.</summary>
    public static bool PeutConsulter(Utilisateur? u, Domaine.Teleconsultation tlc) =>
        u is null || u.Role is "ADMIN" or "SYSTEME" || AutoriseDans(u, tlc);

    /// <summary>Terminer, ou demander un brouillon : le médecin attribué (ou un service, l'administrateur).</summary>
    public static bool PeutPiloter(Utilisateur? u, Domaine.Teleconsultation tlc) =>
        u is null || u.Role is "ADMIN" or "SYSTEME" || (u.Role == "MEDECIN" && u.Id == tlc.MedecinId);
}

/// <summary>
/// JWT HS256 (RFC 7519) vérifiés et signés avec la cryptographie de la bibliothèque standard .NET :
/// HMAC-SHA256 et comparaison en temps constant. Algorithme imposé (pas de « alg: none » ni de confusion
/// d'algorithme), émetteur, audience et dates contrôlés avec 30 s de tolérance d'horloge.
/// </summary>
public static class Jwt
{
    private static string Base64Url(byte[] octets) => Convert.ToBase64String(octets).TrimEnd('=').Replace('+', '-').Replace('/', '_');

    private static byte[] DepuisBase64Url(string texte)
    {
        var b64 = texte.Replace('-', '+').Replace('_', '/');
        return Convert.FromBase64String(b64.PadRight(b64.Length + (4 - b64.Length % 4) % 4, '='));
    }

    private static byte[] Signature(string secret, string entete, string charge) =>
        HMACSHA256.HashData(Encoding.UTF8.GetBytes(secret), Encoding.UTF8.GetBytes($"{entete}.{charge}"));

    public static string Signer(string secret, IReadOnlyDictionary<string, object> revendications)
    {
        var entete = Base64Url(JsonSerializer.SerializeToUtf8Bytes(new { alg = "HS256", typ = "JWT" }));
        var charge = Base64Url(JsonSerializer.SerializeToUtf8Bytes(revendications));
        return $"{entete}.{charge}.{Base64Url(Signature(secret, entete, charge))}";
    }

    /// <summary>Revendications d'un jeton valide ; sinon ErreurMetier 401 (« Jeton expiré » ou « Jeton invalide »).</summary>
    public static JsonElement Verifier(string secret, string jeton, DateTimeOffset maintenant)
    {
        var invalide = ErreurMetier.NonAuthentifie("Jeton invalide");
        var parties = jeton.Split('.');
        if (parties.Length != 3) throw invalide;
        JsonElement entete, charge;
        byte[] signature;
        try
        {
            entete = JsonDocument.Parse(DepuisBase64Url(parties[0])).RootElement.Clone();
            charge = JsonDocument.Parse(DepuisBase64Url(parties[1])).RootElement.Clone();
            signature = DepuisBase64Url(parties[2]);
        }
        catch (Exception e) when (e is FormatException or JsonException)
        {
            throw invalide;
        }
        if (Json.Texte(Json.Champ(entete, "alg")) != "HS256") throw invalide;
        if (!CryptographicOperations.FixedTimeEquals(signature, Signature(secret, parties[0], parties[1]))) throw invalide;
        if (charge.ValueKind != JsonValueKind.Object) throw invalide;

        var tolerance = TimeSpan.FromSeconds(30);
        DateTimeOffset? Date(string nom) => Json.Champ(charge, nom) is { ValueKind: JsonValueKind.Number } n
            ? DateTimeOffset.FromUnixTimeSeconds((long)n.GetDouble()) : null;
        if (Date("exp") is { } exp && maintenant - tolerance >= exp) throw ErreurMetier.NonAuthentifie("Jeton expiré");
        if (Date("nbf") is { } nbf && maintenant + tolerance < nbf) throw invalide;
        if (!Identite.Emetteurs.Contains(Json.Texte(Json.Champ(charge, "iss")))) throw invalide;
        var aud = Json.Champ(charge, "aud");
        var audienceOk = aud?.ValueKind switch
        {
            JsonValueKind.String => aud.Value.GetString() == Identite.Audience,
            JsonValueKind.Array => aud.Value.EnumerateArray().Any(a => Json.Texte(a) == Identite.Audience),
            _ => false,
        };
        if (!audienceOk) throw invalide;
        return charge;
    }
}

/// <summary>Vérification des JWT émis par le service d'authentification (ou par un service).</summary>
public sealed class VerificateurJeton(string secret, TimeProvider? horloge = null)
{
    public Task<Utilisateur> Verifier(string? jeton)
    {
        if (string.IsNullOrWhiteSpace(jeton)) throw ErreurMetier.NonAuthentifie("Jeton JWT absent");
        var c = Jwt.Verifier(secret, jeton, (horloge ?? TimeProvider.System).GetUtcNow());
        var role = Json.Texte(Json.Champ(c, "role")) ?? throw ErreurMetier.NonAuthentifie("Jeton invalide");
        var id = Json.Texte(Json.Champ(c, "patientId")) ?? Json.Texte(Json.Champ(c, "medecinId"));
        return Task.FromResult(new Utilisateur(role, id, Json.Texte(Json.Champ(c, "sub"))));
    }
}

/// <summary>Jeton de service (rôle SYSTEME, 5 min) pour les appels sortants (gRPC, webhook). Mis en cache.</summary>
public sealed class FournisseurJetonService(string? secret, string nomService)
{
    private readonly object _verrou = new();
    private string? _jeton;
    private DateTimeOffset _expire = DateTimeOffset.MinValue;

    public string? Jeton()
    {
        if (secret is null) return null;
        lock (_verrou)
        {
            // Renouvelé une minute avant expiration
            var maintenant = DateTimeOffset.UtcNow;
            if (_jeton is null || maintenant > _expire.AddMinutes(-1))
            {
                _expire = maintenant.AddMinutes(5);
                _jeton = Jwt.Signer(secret, new Dictionary<string, object>
                {
                    ["role"] = "SYSTEME", ["sub"] = $"service:{nomService}", ["iss"] = "smart-healthcare-service",
                    ["aud"] = Identite.Audience, ["iat"] = maintenant.ToUnixTimeSeconds(), ["exp"] = _expire.ToUnixTimeSeconds(),
                });
            }
            return _jeton;
        }
    }
}

/// <summary>Identité d'une connexion temps réel (négociation SignalR puis WebSocket).</summary>
public sealed class IdentificateurConnexion(VerificateurJeton? verificateur)
{
    public async Task<Utilisateur> Identifier(HttpContext http)
    {
        var requete = http.Request;
        if (verificateur is not null)
        {
            var entete = requete.Headers.Authorization.ToString();
            var jeton = entete.StartsWith("bearer ", StringComparison.OrdinalIgnoreCase) ? entete[7..].Trim()
                : requete.Query["access_token"].FirstOrDefault() ?? requete.Query["token"].FirstOrDefault();
            var u = await verificateur.Verifier(jeton);
            if (u.Role is not ("MEDECIN" or "PATIENT") || u.Id is null)
            {
                throw ErreurMetier.AccesRefuse("Seuls un médecin et un patient participent à une téléconsultation");
            }
            return u;
        }
        // Mode développement (sans secret) : identité déclarée, format contrôlé
        var role = (requete.Query["role"].FirstOrDefault() ?? "").ToUpperInvariant();
        var id = requete.Query["utilisateur"].FirstOrDefault() ?? "";
        var format = role switch { "MEDECIN" => Identite.FormatMedecin(), "PATIENT" => Identite.FormatPatient(), _ => null };
        if (format is null || !format.IsMatch(id))
        {
            throw ErreurMetier.NonAuthentifie("Identité absente ou invalide (rôle MEDECIN ou PATIENT et identifiant attendus)");
        }
        return new Utilisateur(role, id);
    }
}
