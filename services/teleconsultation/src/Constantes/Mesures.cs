// Constantes vitales poussées dans la salle (événement SignalR « vitals », voir AsyncAPI)
// et résumé statistique de l'appel (enregistré en JSONB à la fin de la téléconsultation).
namespace SmartHealthcare.Teleconsultation.Constantes;

/// <summary>Charge utile de l'événement « vitals ». Source : « grpc » (service 4) ou « simulator ».</summary>
public sealed record Mesure(
    string PatientId,
    string Horodatage,
    int FrequenceCardiaque,
    int Spo2,
    int FrequenceRespiratoire,
    double Temperature,
    int TensionSystolique,
    int TensionDiastolique,
    int ScoreNews2,
    string NiveauRisque,
    string Source);

public sealed record Plage(double Min, double Max);

public sealed class ResumeConstantes
{
    private static readonly Dictionary<string, int> Rang = new() { ["INCONNU"] = 0, ["VERT"] = 1, ["ORANGE"] = 2, ["ROUGE"] = 3 };

    public int NombreMesures { get; set; }
    public List<string> Sources { get; set; } = [];
    public Plage? FrequenceCardiaque { get; set; }
    public Plage? Spo2 { get; set; }
    public Plage? FrequenceRespiratoire { get; set; }
    public Plage? Temperature { get; set; }
    public Plage? TensionSystolique { get; set; }
    public int? ScoreNews2Max { get; set; }
    public string? NiveauRisqueMax { get; set; }
    public Mesure? Derniere { get; set; }

    private static Plage Etendre(Plage? p, double x) => p is null ? new(x, x) : new(Math.Min(p.Min, x), Math.Max(p.Max, x));

    public void Cumuler(Mesure v)
    {
        NombreMesures += 1;
        if (!Sources.Contains(v.Source)) Sources.Add(v.Source);
        FrequenceCardiaque = Etendre(FrequenceCardiaque, v.FrequenceCardiaque);
        Spo2 = Etendre(Spo2, v.Spo2);
        FrequenceRespiratoire = Etendre(FrequenceRespiratoire, v.FrequenceRespiratoire);
        Temperature = Etendre(Temperature, v.Temperature);
        TensionSystolique = Etendre(TensionSystolique, v.TensionSystolique);
        ScoreNews2Max = Math.Max(ScoreNews2Max ?? 0, v.ScoreNews2);
        if (Rang.GetValueOrDefault(v.NiveauRisque) >= Rang.GetValueOrDefault(NiveauRisqueMax ?? "")) NiveauRisqueMax = v.NiveauRisque;
        Derniere = v;
    }
}
