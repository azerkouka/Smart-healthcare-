// Réglages JSON communs (REST, SignalR, journaux, colonne JSONB) et petites aides de lecture.
using System.Globalization;
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace SmartHealthcare.Teleconsultation;

public static class Json
{
    /// <summary>camelCase, champs nuls omis, accents écrits tels quels (pas de é).</summary>
    public static readonly JsonSerializerOptions Options = Configurer(new JsonSerializerOptions());

    public static JsonSerializerOptions Configurer(JsonSerializerOptions o)
    {
        o.PropertyNamingPolicy = JsonNamingPolicy.CamelCase;
        o.DictionaryKeyPolicy = null;
        o.DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull;
        o.Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping;
        return o;
    }

    /// <summary>Date ISO 8601 UTC avec millisecondes, comme Date.toISOString() : 2026-11-23T06:00:00.000Z.</summary>
    public static string Iso(DateTime date) =>
        date.ToUniversalTime().ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'", CultureInfo.InvariantCulture);

    /// <summary>Propriété d'un objet JSON, ou null si absente / si l'élément n'est pas un objet.</summary>
    public static JsonElement? Champ(JsonElement? objet, string nom) =>
        objet is { ValueKind: JsonValueKind.Object } o && o.TryGetProperty(nom, out var v) ? v : null;

    public static bool EstAbsent(JsonElement? e) => e is null || e.Value.ValueKind is JsonValueKind.Null or JsonValueKind.Undefined;

    public static string? Texte(JsonElement? e) => e is { ValueKind: JsonValueKind.String } s ? s.GetString() : null;

    /// <summary>Vérité « à la JavaScript » (Boolean(x)) : utile pour les drapeaux envoyés par des clients variés.</summary>
    public static bool Vrai(JsonElement? e) => e?.ValueKind switch
    {
        JsonValueKind.True or JsonValueKind.Object or JsonValueKind.Array => true,
        JsonValueKind.Number => e.Value.GetDouble() is not 0 and not double.NaN,
        JsonValueKind.String => e.Value.GetString()!.Length > 0,
        _ => false,
    };
}
