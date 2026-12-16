// Gestion des flux de constantes par téléconsultation (une salle = un flux), avec :
//  - repli automatique sur le simulateur si la source gRPC tombe ;
//  - nouvelle tentative gRPC périodique (retour à la vraie source dès qu'elle revient) ;
//  - résumé statistique de l'appel (min/max, NEWS2 maximal), utilisé par le brouillon de
//    compte rendu et enregistré à la fin de la téléconsultation.
namespace SmartHealthcare.Teleconsultation.Constantes;

public sealed class GestionnaireConstantes(ISourceConstantes? sourcePrincipale, ISourceConstantes simulateur, TimeSpan reessai)
{
    private sealed class Flux(string patientId, Action<Mesure> emettre, string? correlationId)
    {
        public string PatientId { get; } = patientId;
        public Action<Mesure> Emettre { get; } = emettre;
        public string? CorrelationId { get; } = correlationId;
        public ResumeConstantes Resume { get; } = new();
        public IDisposable? Abonnement { get; set; }
        public Timer? Minuterie { get; set; }
        public string? Source { get; set; }
        /// <summary>Incrémentée à chaque branchement : les rappels d'un ancien abonnement sont ignorés.</summary>
        public int Generation { get; set; }
    }

    private readonly Dictionary<string, Flux> _flux = [];
    private readonly object _verrou = new();

    /// <summary>À appeler sous verrou : le flux est-il toujours celui de ce branchement ?</summary>
    private bool Actif(string tlcId, Flux f, int generation) =>
        _flux.TryGetValue(tlcId, out var courant) && courant == f && f.Generation == generation;

    private void Brancher(string tlcId, ISourceConstantes source)
    {
        Flux? f;
        IDisposable? ancien;
        int generation;
        lock (_verrou)
        {
            if (!_flux.TryGetValue(tlcId, out f)) return;
            ancien = f.Abonnement;
            f.Abonnement = null;
            f.Source = source.Nom;
            generation = ++f.Generation;
        }
        ancien?.Dispose();

        var abonnement = source.Suivre(f.PatientId, v =>
        {
            lock (_verrou)
            {
                if (!Actif(tlcId, f, generation)) return;
                f.Resume.Cumuler(v);
            }
            f.Emettre(v);
        }, erreur =>
        {
            lock (_verrou)
            {
                if (!Actif(tlcId, f, generation)) return;
            }
            Journal.Warn("Flux gRPC des constantes interrompu : repli sur le simulateur",
                new { teleconsultationId = tlcId, erreur = erreur.Message });
            Brancher(tlcId, simulateur);
            // Nouvelle tentative gRPC plus tard : retour à la vraie source dès qu'elle est disponible
            lock (_verrou)
            {
                if (!_flux.TryGetValue(tlcId, out var courant) || courant != f || f.Minuterie is not null) return;
                f.Minuterie = new Timer(_ =>
                {
                    lock (_verrou)
                    {
                        if (!_flux.TryGetValue(tlcId, out var encore) || encore != f) return;
                        f.Minuterie?.Dispose();
                        f.Minuterie = null;
                    }
                    Brancher(tlcId, sourcePrincipale ?? simulateur);
                }, null, reessai, Timeout.InfiniteTimeSpan);
            }
        }, f.CorrelationId);

        lock (_verrou)
        {
            if (Actif(tlcId, f, generation))
            {
                f.Abonnement = abonnement;
                return;
            }
        }
        abonnement.Dispose();     // flux arrêté ou rebranché pendant l'abonnement
    }

    /// <summary>Démarre le flux d'une téléconsultation (sans effet s'il tourne déjà).</summary>
    public void Demarrer(string tlcId, string patientId, Action<Mesure> emettre, string? correlationId)
    {
        lock (_verrou)
        {
            if (_flux.ContainsKey(tlcId)) return;
            _flux[tlcId] = new Flux(patientId, emettre, correlationId);
        }
        Brancher(tlcId, sourcePrincipale ?? simulateur);
        Journal.Info("Flux de constantes démarré", new { teleconsultationId = tlcId, patientId, source = SourceActive(tlcId) });
    }

    /// <summary>Arrête le flux et retourne le résumé de l'appel (null s'il n'y avait pas de flux).</summary>
    public ResumeConstantes? Arreter(string tlcId)
    {
        Flux? f;
        lock (_verrou)
        {
            if (!_flux.Remove(tlcId, out f)) return null;
        }
        f.Abonnement?.Dispose();
        f.Minuterie?.Dispose();
        return f.Resume;
    }

    public ResumeConstantes? Resume(string tlcId)
    {
        lock (_verrou) return _flux.GetValueOrDefault(tlcId)?.Resume;
    }

    public string? SourceActive(string tlcId)
    {
        lock (_verrou) return _flux.GetValueOrDefault(tlcId)?.Source;
    }

    public int NombreFlux
    {
        get { lock (_verrou) return _flux.Count; }
    }
}
