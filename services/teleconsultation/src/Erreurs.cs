// Erreurs métier, traduites en RFC 9457 (REST) ou en événement « erreur » (SignalR).
namespace SmartHealthcare.Teleconsultation;

/// <param name="Statut">code HTTP (400, 401, 403, 404, 409)</param>
/// <param name="Code">code stable (ex. TELECONSULTATION_TERMINEE), réutilisé par SignalR</param>
public sealed class ErreurMetier(int statut, string code, string message) : Exception(message)
{
    public int Statut { get; } = statut;
    public string Code { get; } = code;

    public static ErreurMetier Introuvable(string id) =>
        new(404, "TELECONSULTATION_INCONNUE", $"Aucune téléconsultation ne correspond à {id}");
    public static ErreurMetier RequeteInvalide(string message) => new(400, "REQUETE_INVALIDE", message);
    public static ErreurMetier Conflit(string code, string message) => new(409, code, message);
    public static ErreurMetier NonAuthentifie(string message) => new(401, "NON_AUTHENTIFIE", message);
    public static ErreurMetier AccesRefuse(string message) => new(403, "NON_AUTORISE", message);
}
