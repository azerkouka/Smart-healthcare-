// Tests unitaires du cycle de vie (logique pure).
using SmartHealthcare.Teleconsultation.Domaine;
using Xunit;

namespace SmartHealthcare.Teleconsultation.Tests;

public class CycleDeVieTests
{
    private static readonly DateTime T0 = new(2026, 11, 23, 10, 0, 0, DateTimeKind.Utc);
    private static DateTime Plus(double s) => T0.AddSeconds(s);
    private static Tlc Planifiee() => new() { Id = "TLC-000001", Statut = Statuts.Planifiee };

    [Fact]
    public void Demarre_en_enregistrant_l_heure_de_debut()
    {
        var t = CycleDeVie.Demarrer(Planifiee(), T0);
        Assert.Equal((Statuts.EnCours, T0), (t.Statut, t.Debut!.Value));
    }

    [Fact]
    public void Demarrer_une_teleconsultation_en_cours_est_sans_effet()
    {
        var enCours = CycleDeVie.Demarrer(Planifiee(), T0);
        Assert.Same(enCours, CycleDeVie.Demarrer(enCours, Plus(60)));      // 2e connexion, rechargement
    }

    [Fact]
    public void Calcule_la_duree_de_l_appel_a_la_fin()
    {
        var fin = CycleDeVie.Terminer(CycleDeVie.Demarrer(Planifiee(), T0), new FinAppel("RAS", "RAS", false), Plus(754.4));
        Assert.Equal(Statuts.Terminee, fin.Statut);
        Assert.Equal(Plus(754.4), fin.Fin);
        Assert.Equal(754, fin.DureeSecondes);
        Assert.Equal("RAS", fin.Decision);
        Assert.False(fin.NotesAssisteesIa);
    }

    [Fact]
    public void Planifiee_vers_terminee_directement_duree_nulle()
    {
        Assert.Equal(0, CycleDeVie.Terminer(Planifiee(), new FinAppel("CONSULTATION_PRESENTIELLE", null, false), Plus(600)).DureeSecondes);
    }

    [Fact]
    public void Trace_l_usage_d_un_brouillon_IA()
    {
        Assert.True(CycleDeVie.Terminer(Planifiee(), new FinAppel("RAS", null, true), T0).NotesAssisteesIa);
    }

    [Fact]
    public void Refuse_les_transitions_interdites_et_les_decisions_inconnues()
    {
        var terminee = CycleDeVie.Terminer(Planifiee(), new FinAppel("RAS", null, false), T0);
        var e = Assert.Throws<ErreurMetier>(() => CycleDeVie.Terminer(terminee, new FinAppel("RAS", null, false), T0));
        Assert.Equal((409, "TELECONSULTATION_TERMINEE"), (e.Statut, e.Code));
        Assert.Equal(409, Assert.Throws<ErreurMetier>(() => CycleDeVie.Demarrer(terminee, T0)).Statut);
        Assert.Equal(400, Assert.Throws<ErreurMetier>(() => CycleDeVie.Terminer(Planifiee(), new FinAppel("HOSPITALISER", null, false), T0)).Statut);
        Assert.Equal(400, Assert.Throws<ErreurMetier>(() => CycleDeVie.Terminer(Planifiee(), new FinAppel("RAS", new string('x', 5001), false), T0)).Statut);
    }
}
