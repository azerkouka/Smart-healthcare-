// Validation des réponses et des événements contre les contrats (contracts/rest, contracts/asyncapi).
// Petit validateur JSON Schema couvrant les mots-clés employés par nos contrats :
// $ref, allOf, type, required, properties, items, enum, pattern, minLength, maxLength, format date-time.
using System.Globalization;
using System.Text.Json;
using System.Text.RegularExpressions;
using YamlDotNet.Serialization;

namespace SmartHealthcare.Teleconsultation.Tests;

public static class Contrats
{
    public static readonly string Dossier = TrouverDossier();
    private static readonly Lazy<Dictionary<object, object>> OpenApi = new(() => Charger("rest/teleconsultation.openapi.yaml"));
    private static readonly Lazy<Dictionary<object, object>> AsyncApi = new(() => Charger("asyncapi/teleconsultation.asyncapi.yaml"));

    private static string TrouverDossier()
    {
        for (var d = new DirectoryInfo(AppContext.BaseDirectory); d is not null; d = d.Parent)
        {
            var candidat = Path.Combine(d.FullName, "contracts");
            if (File.Exists(Path.Combine(candidat, "rest", "teleconsultation.openapi.yaml"))) return candidat;
        }
        throw new DirectoryNotFoundException("Dossier contracts/ introuvable au-dessus de " + AppContext.BaseDirectory);
    }

    private static Dictionary<object, object> Charger(string relatif) =>
        new DeserializerBuilder().Build().Deserialize<Dictionary<object, object>>(File.ReadAllText(Path.Combine(Dossier, relatif)));

    public static Dictionary<object, object> DocumentOpenApi => OpenApi.Value;

    private static object Noeud(Dictionary<object, object> racine, params string[] chemin)
    {
        object courant = racine;
        foreach (var segment in chemin) courant = ((Dictionary<object, object>)courant)[segment];
        return courant;
    }

    public static void ConformeOpenApi(string schema, JsonElement valeur) =>
        Verifier(OpenApi.Value, Noeud(OpenApi.Value, "components", "schemas", schema), valeur, schema);

    public static void ConformeAsyncApi(string message, JsonElement valeur) =>
        Verifier(AsyncApi.Value, Noeud(AsyncApi.Value, "components", "messages", message, "payload"), valeur, message);

    private static void Verifier(Dictionary<object, object> racine, object schema, JsonElement valeur, string nom)
    {
        var erreurs = new List<string>();
        Valider(racine, (Dictionary<object, object>)schema, valeur, "$", erreurs);
        if (erreurs.Count > 0) throw new Xunit.Sdk.XunitException($"Non conforme à {nom} : {string.Join(" ; ", erreurs)}\n{valeur}");
    }

    private static void Valider(Dictionary<object, object> racine, Dictionary<object, object> s, JsonElement v, string chemin, List<string> erreurs)
    {
        if (s.TryGetValue("$ref", out var reference))
        {
            var segments = ((string)reference).TrimStart('#', '/').Split('/');
            Valider(racine, (Dictionary<object, object>)Noeud(racine, segments), v, chemin, erreurs);
            return;
        }
        if (s.TryGetValue("allOf", out var tous))
            foreach (var sous in (List<object>)tous) Valider(racine, (Dictionary<object, object>)sous, v, chemin, erreurs);

        if (s.TryGetValue("type", out var type))
        {
            var ok = (string)type switch
            {
                "object" => v.ValueKind == JsonValueKind.Object,
                "array" => v.ValueKind == JsonValueKind.Array,
                "string" => v.ValueKind == JsonValueKind.String,
                "boolean" => v.ValueKind is JsonValueKind.True or JsonValueKind.False,
                "number" => v.ValueKind == JsonValueKind.Number,
                "integer" => v.ValueKind == JsonValueKind.Number && v.TryGetInt64(out _),
                _ => true,
            };
            if (!ok) { erreurs.Add($"{chemin} : type {type} attendu, reçu {v.ValueKind}"); return; }
        }
        if (s.TryGetValue("enum", out var valeurs) && !((List<object>)valeurs).Select(x => x.ToString()).Contains(v.ToString()))
            erreurs.Add($"{chemin} : « {v} » hors de l'énumération");
        if (v.ValueKind == JsonValueKind.String)
        {
            var texte = v.GetString()!;
            if (s.TryGetValue("pattern", out var motif) && !Regex.IsMatch(texte, (string)motif)) erreurs.Add($"{chemin} : motif {motif}");
            if (s.TryGetValue("minLength", out var min) && texte.Length < int.Parse((string)min)) erreurs.Add($"{chemin} : trop court");
            if (s.TryGetValue("maxLength", out var max) && texte.Length > int.Parse((string)max)) erreurs.Add($"{chemin} : trop long");
            if (s.TryGetValue("format", out var format) && (string)format == "date-time"
                && !(texte.Contains('T') && DateTimeOffset.TryParse(texte, CultureInfo.InvariantCulture, DateTimeStyles.None, out _)))
                erreurs.Add($"{chemin} : date-time attendu");
        }
        if (v.ValueKind == JsonValueKind.Object)
        {
            if (s.TryGetValue("required", out var requis))
                foreach (var champ in ((List<object>)requis).Cast<string>())
                    if (!v.TryGetProperty(champ, out _)) erreurs.Add($"{chemin}.{champ} : requis");
            if (s.TryGetValue("properties", out var proprietes))
                foreach (var (cle, sousSchema) in (Dictionary<object, object>)proprietes)
                    if (v.TryGetProperty((string)cle, out var p)) Valider(racine, (Dictionary<object, object>)sousSchema, p, $"{chemin}.{cle}", erreurs);
        }
        if (v.ValueKind == JsonValueKind.Array && s.TryGetValue("items", out var items))
        {
            var i = 0;
            foreach (var element in v.EnumerateArray()) Valider(racine, (Dictionary<object, object>)items, element, $"{chemin}[{i++}]", erreurs);
        }
    }
}
