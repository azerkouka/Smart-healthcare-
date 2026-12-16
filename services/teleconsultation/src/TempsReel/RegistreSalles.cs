// Registre des salles de téléconsultation (état éphémère, en mémoire).
// Règles : 2 participants au maximum, un par rôle (un MEDECIN, un PATIENT).
namespace SmartHealthcare.Teleconsultation.TempsReel;

public sealed record Occupation(string TlcId, string Role);
public sealed record Sortie(string TlcId, string Role, bool SalleVide);
public sealed record Entree(bool PairPresent, string? Remplace);

public sealed class RegistreSalles
{
    private sealed record Participant(string ConnexionId, string UserId);

    private readonly Dictionary<string, Dictionary<string, Participant>> _salles = [];   // tlcId → rôle → participant
    private readonly Dictionary<string, Occupation> _parConnexion = [];                  // connexionId → place
    private readonly object _verrou = new();

    private static string Autre(string role) => role == "MEDECIN" ? "PATIENT" : "MEDECIN";

    /// <summary>
    /// Inscrit un participant. Si le même utilisateur revient avec une nouvelle connexion (rechargement
    /// de la page), l'ancienne est remplacée : <see cref="Entree.Remplace"/> contient son identifiant.
    /// </summary>
    public Entree Rejoindre(string tlcId, string role, string connexionId, string userId)
    {
        lock (_verrou)
        {
            var salle = _salles.GetValueOrDefault(tlcId) ?? [];
            string? remplace = null;
            if (salle.TryGetValue(role, out var occupant) && occupant.ConnexionId != connexionId)
            {
                if (occupant.UserId != userId)
                {
                    throw ErreurMetier.Conflit("ROLE_DEJA_PRIS", $"Le rôle {role} est déjà occupé dans la salle {tlcId}");
                }
                remplace = occupant.ConnexionId;
                _parConnexion.Remove(remplace);
            }
            if (occupant is null && salle.Count >= 2)
            {
                throw ErreurMetier.Conflit("SALLE_PLEINE", $"La salle {tlcId} est complète");
            }
            salle[role] = new Participant(connexionId, userId);
            _salles[tlcId] = salle;
            _parConnexion[connexionId] = new Occupation(tlcId, role);
            return new Entree(salle.ContainsKey(Autre(role)), remplace);
        }
    }

    /// <summary>Retire une connexion ; null si elle n'était dans aucune salle.</summary>
    public Sortie? Quitter(string connexionId)
    {
        lock (_verrou)
        {
            if (!_parConnexion.Remove(connexionId, out var place)) return null;
            var salle = _salles.GetValueOrDefault(place.TlcId);
            if (salle is not null && salle.TryGetValue(place.Role, out var p) && p.ConnexionId == connexionId) salle.Remove(place.Role);
            var vide = salle is null || salle.Count == 0;
            if (vide) _salles.Remove(place.TlcId);
            return new Sortie(place.TlcId, place.Role, vide);
        }
    }

    public Occupation? OccupationDe(string connexionId)
    {
        lock (_verrou) return _parConnexion.GetValueOrDefault(connexionId);
    }

    /// <summary>Connexion de l'autre participant de la salle, ou null.</summary>
    public string? AutreParticipant(string tlcId, string role)
    {
        lock (_verrou) return _salles.GetValueOrDefault(tlcId)?.GetValueOrDefault(Autre(role))?.ConnexionId;
    }

    public IReadOnlyList<string> Roles(string tlcId)
    {
        lock (_verrou) return _salles.GetValueOrDefault(tlcId)?.Keys.ToList() ?? [];
    }

    /// <summary>Vide la salle (fin d'appel) et retourne les connexions qui l'occupaient.</summary>
    public IReadOnlyList<string> Vider(string tlcId)
    {
        lock (_verrou)
        {
            if (!_salles.Remove(tlcId, out var salle)) return [];
            foreach (var p in salle.Values) _parConnexion.Remove(p.ConnexionId);
            return salle.Values.Select(p => p.ConnexionId).ToList();
        }
    }

    public int NombreSalles
    {
        get { lock (_verrou) return _salles.Count; }
    }
}
