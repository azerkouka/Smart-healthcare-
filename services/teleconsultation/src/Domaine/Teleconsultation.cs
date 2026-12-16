// Modèle et cycle de vie d'une téléconsultation : logique pure, sans base ni réseau (testée unitairement).
//
//   PLANIFIEE ──(2e participant entre dans la salle)──► EN_COURS ──(/terminer)──► TERMINEE
//       └───────────────────────(/terminer, patient jamais venu : durée 0)──────────┘
//
// Toute autre transition est un conflit (409).
using SmartHealthcare.Teleconsultation.Constantes;

namespace SmartHealthcare.Teleconsultation.Domaine;

public static class Statuts
{
    public const string Planifiee = "PLANIFIEE";
    public const string EnCours = "EN_COURS";
    public const string Terminee = "TERMINEE";
    public static readonly string[] Tous = [Planifiee, EnCours, Terminee];
}

public sealed class Teleconsultation
{
    public string Id { get; set; } = "";
    public string PatientId { get; set; } = "";
    public string MedecinId { get; set; } = "";
    public string? RdvId { get; set; }
    public string Motif { get; set; } = "";
    public string Statut { get; set; } = Statuts.Planifiee;
    public DateTime CreeLe { get; set; }
    public DateTime? Debut { get; set; }
    public DateTime? Fin { get; set; }
    public int? DureeSecondes { get; set; }
    public string? Notes { get; set; }
    public string? Decision { get; set; }
    public bool NotesAssisteesIa { get; set; }
    public string? WorkflowId { get; set; }
    /// <summary>Interne : jamais exposé par l'API.</summary>
    public string? IdempotencyKey { get; set; }
    /// <summary>Interne : résumé des constantes de l'appel (min/max, NEWS2), utilisé par le brouillon.</summary>
    public ResumeConstantes? ConstantesResume { get; set; }

    public Teleconsultation Copie() => (Teleconsultation)MemberwiseClone();
}

/// <summary>Données de fin d'appel envoyées par le médecin.</summary>
public sealed record FinAppel(string? Decision, string? Notes, bool NotesAssisteesIa, bool NotesNonTexte = false);

public static class CycleDeVie
{
    public static readonly string[] Decisions = ["RAS", "CONSULTATION_PRESENTIELLE", "AMBULANCE"];
    public const int NotesMax = 5000;

    /// <summary>Passage en EN_COURS : sans effet (même instance) si la téléconsultation est déjà en cours.</summary>
    public static Teleconsultation Demarrer(Teleconsultation tlc, DateTime maintenant)
    {
        if (tlc.Statut == Statuts.EnCours) return tlc;
        if (tlc.Statut != Statuts.Planifiee)
        {
            throw ErreurMetier.Conflit("TELECONSULTATION_TERMINEE", $"La téléconsultation {tlc.Id} est terminée");
        }
        var d = tlc.Copie();
        d.Statut = Statuts.EnCours;
        d.Debut = maintenant;
        return d;
    }

    /// <summary>Fin de l'appel : durée calculée depuis le passage en EN_COURS (0 si l'appel n'a jamais eu lieu).</summary>
    public static Teleconsultation Terminer(Teleconsultation tlc, FinAppel fin, DateTime maintenant)
    {
        if (tlc.Statut == Statuts.Terminee)
        {
            throw ErreurMetier.Conflit("TELECONSULTATION_TERMINEE", $"La téléconsultation {tlc.Id} est déjà terminée");
        }
        if (fin.Decision is null || !Decisions.Contains(fin.Decision))
        {
            throw ErreurMetier.RequeteInvalide($"decision doit valoir {string.Join(", ", Decisions)}");
        }
        if (fin.NotesNonTexte || fin.Notes?.Length > NotesMax)
        {
            throw ErreurMetier.RequeteInvalide($"notes : texte de {NotesMax} caractères maximum");
        }
        var t = tlc.Copie();
        t.Statut = Statuts.Terminee;
        t.Fin = maintenant;
        t.DureeSecondes = tlc.Debut is { } debut
            ? (int)Math.Max(0, Math.Round((maintenant - debut).TotalSeconds, MidpointRounding.AwayFromZero))
            : 0;
        t.Notes = fin.Notes;
        t.Decision = fin.Decision;
        t.NotesAssisteesIa = fin.NotesAssisteesIa;
        return t;
    }
}
