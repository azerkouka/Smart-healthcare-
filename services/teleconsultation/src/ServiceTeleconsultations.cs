// Service applicatif des téléconsultations : il orchestre le dépôt, le cycle de vie, les
// constantes, les notifications et le webhook. Le transport (REST ou SignalR) l'appelle,
// sans contenir de règle métier.
using System.Text.Json;
using SmartHealthcare.Teleconsultation.Brouillon;
using SmartHealthcare.Teleconsultation.Constantes;
using SmartHealthcare.Teleconsultation.Depot;
using SmartHealthcare.Teleconsultation.Domaine;

namespace SmartHealthcare.Teleconsultation;

public sealed class ServiceTeleconsultations(
    IDepot depot, GestionnaireConstantes constantes, ServiceBrouillon brouillons, Webhook webhook, Config config, TimeProvider horloge)
{
    // Abonnés aux événements du cycle de vie (les hubs SignalR s'y branchent)
    private readonly List<Func<Tlc, Task>> _creee = [];
    private readonly List<Func<Tlc, Task>> _terminee = [];

    public void SurCreation(Func<Tlc, Task> abonne) => _creee.Add(abonne);
    public void SurFin(Func<Tlc, Task> abonne) => _terminee.Add(abonne);

    private static async Task Publier(List<Func<Tlc, Task>> abonnes, Tlc tlc)
    {
        foreach (var abonne in abonnes)
        {
            try { await abonne(tlc); }
            catch (Exception e) { Journal.Warn("Diffusion temps réel en échec", new { teleconsultationId = tlc.Id, erreur = e.Message }); }
        }
    }

    private DateTime Maintenant() => horloge.GetUtcNow().UtcDateTime;

    public (string LienPatient, string LienMedecin) Liens(Tlc tlc) =>
        ($"{config.UrlPublique}/patient/teleconsultations/{tlc.Id}", $"{config.UrlPublique}/medecin/teleconsultations/{tlc.Id}");

    /// <summary>Représentation publique (contrat OpenAPI) : champs internes retirés, champs vides omis.</summary>
    public Dictionary<string, object?> Vue(Tlc t)
    {
        var (lienPatient, lienMedecin) = Liens(t);
        var v = new Dictionary<string, object?>
        {
            ["id"] = t.Id, ["patientId"] = t.PatientId, ["medecinId"] = t.MedecinId, ["rdvId"] = t.RdvId,
            ["motif"] = t.Motif, ["statut"] = t.Statut, ["creeLe"] = Json.Iso(t.CreeLe),
            ["debut"] = t.Debut is { } d ? Json.Iso(d) : null, ["fin"] = t.Fin is { } f ? Json.Iso(f) : null,
            ["dureeSecondes"] = t.DureeSecondes, ["notes"] = t.Notes, ["decision"] = t.Decision,
            // La traçabilité IA n'a de sens qu'une fois le compte rendu enregistré
            ["notesAssisteesIa"] = t.Statut == Statuts.Terminee ? t.NotesAssisteesIa : null,
            ["workflowId"] = t.WorkflowId, ["lienPatient"] = lienPatient, ["lienMedecin"] = lienMedecin,
        };
        foreach (var cle in v.Where(kv => kv.Value is null).Select(kv => kv.Key).ToList()) v.Remove(cle);
        return v;
    }

    private static void ValiderCreation(JsonElement? c)
    {
        if (c is not { ValueKind: JsonValueKind.Object }) throw ErreurMetier.RequeteInvalide("Corps JSON attendu");
        if (!Identite.FormatPatient().IsMatch(Json.Texte(Json.Champ(c, "patientId")) ?? ""))
            throw ErreurMetier.RequeteInvalide("patientId invalide (attendu P001…)");
        if (!Identite.FormatMedecin().IsMatch(Json.Texte(Json.Champ(c, "medecinId")) ?? ""))
            throw ErreurMetier.RequeteInvalide("medecinId invalide (attendu M001…)");
        var motif = Json.Texte(Json.Champ(c, "motif"));
        if (motif is null || motif.Trim().Length < 3 || motif.Length > 500)
            throw ErreurMetier.RequeteInvalide("motif : texte de 3 à 500 caractères");
        var rdv = Json.Champ(c, "rdvId");
        if (!Json.EstAbsent(rdv) && rdv!.Value.ValueKind != JsonValueKind.String)
            throw ErreurMetier.RequeteInvalide("rdvId doit être une chaîne");
        var wf = Json.Champ(c, "workflowId");
        if (!Json.EstAbsent(wf) && (wf!.Value.ValueKind != JsonValueKind.String || wf.Value.GetString()!.Length > 60))
            throw ErreurMetier.RequeteInvalide("workflowId : 60 caractères maximum");
    }

    public async Task<(Tlc Tlc, bool Creee)> Creer(JsonElement? demande, string? cleIdempotence)
    {
        if (cleIdempotence is not null && await depot.ParCleIdempotence(cleIdempotence) is { } existante) return (existante, false);
        ValiderCreation(demande);
        var tlc = await depot.Creer(new Tlc
        {
            PatientId = Json.Texte(Json.Champ(demande, "patientId"))!,
            MedecinId = Json.Texte(Json.Champ(demande, "medecinId"))!,
            RdvId = Json.Texte(Json.Champ(demande, "rdvId")),
            Motif = Json.Texte(Json.Champ(demande, "motif"))!.Trim(),
            Statut = Statuts.Planifiee,
            CreeLe = Maintenant(),
            WorkflowId = Json.Texte(Json.Champ(demande, "workflowId")),
            IdempotencyKey = cleIdempotence,
        });
        await Publier(_creee, tlc);
        return (tlc, true);
    }

    public async Task<Tlc> Obtenir(string id) => await depot.ParId(id) ?? throw ErreurMetier.Introuvable(id);

    public Task<IReadOnlyList<Tlc>> Lister(FiltresListe filtres) => depot.Lister(filtres);

    /// <summary>Appelé quand le 2e participant entre dans la salle : PLANIFIEE → EN_COURS.</summary>
    public async Task<Tlc> Demarrer(string id)
    {
        var tlc = await Obtenir(id);
        var demarree = CycleDeVie.Demarrer(tlc, Maintenant());
        return ReferenceEquals(demarree, tlc) ? tlc : await depot.Enregistrer(demarree);
    }

    /// <summary>Persiste le résumé des constantes de l'appel (min/max, NEWS2) s'il contient des mesures.</summary>
    public async Task MemoriserResume(string id, ResumeConstantes? resume)
    {
        if (resume is null || resume.NombreMesures == 0) return;
        if (await depot.ParId(id) is { } tlc)
        {
            tlc.ConstantesResume = resume;
            await depot.Enregistrer(tlc);
        }
    }

    public async Task<Tlc> Terminer(string id, JsonElement? corps, string? correlationId)
    {
        var tlc = await Obtenir(id);
        var notes = Json.Champ(corps, "notes");
        var fin = new FinAppel(
            Json.Texte(Json.Champ(corps, "decision")),
            Json.Texte(notes),
            Json.Vrai(Json.Champ(corps, "notesAssisteesIa")),
            NotesNonTexte: !Json.EstAbsent(notes) && notes!.Value.ValueKind != JsonValueKind.String);
        var terminee = CycleDeVie.Terminer(tlc, fin, Maintenant());
        var resume = constantes.Arreter(id);
        terminee.ConstantesResume = resume is { NombreMesures: > 0 } ? resume : tlc.ConstantesResume;
        var enregistree = await depot.Enregistrer(terminee);
        await Publier(_terminee, enregistree);
        if (enregistree.WorkflowId is not null)
        {
            var evenement = new
            {
                evenement = "teleconsultation-terminee", teleconsultationId = id, workflowId = enregistree.WorkflowId,
                patientId = enregistree.PatientId, medecinId = enregistree.MedecinId, rdvId = enregistree.RdvId,
                decision = enregistree.Decision, dureeSecondes = enregistree.DureeSecondes, notes = enregistree.Notes,
                notesAssisteesIa = enregistree.NotesAssisteesIa,
            };
            // Non bloquant : le médecin n'attend pas l'orchestrateur. Sans corrélation fournie par
            // l'appelant, celle du workflow est reprise : la trace reste continue.
            _ = Task.Run(() => webhook.Notifier(evenement, id, correlationId ?? enregistree.WorkflowId));
        }
        return enregistree;
    }

    public async Task<BrouillonCompteRendu> Brouillon(string id, JsonElement? notesJson)
    {
        var notes = Json.Texte(notesJson);
        if (notes is null || notes.Trim().Length < 3 || notes.Length > 5000)
        {
            throw ErreurMetier.RequeteInvalide("notes : texte de 3 à 5000 caractères");
        }
        var tlc = await Obtenir(id);
        if (tlc.Statut == Statuts.Planifiee)
        {
            throw ErreurMetier.Conflit("TELECONSULTATION_NON_COMMENCEE", $"La téléconsultation {id} n'a pas encore commencé");
        }
        var resume = constantes.Resume(id) ?? tlc.ConstantesResume;
        return await brouillons.Generer(id, new DonneesBrouillon(tlc.Motif, notes, resume));
    }
}
