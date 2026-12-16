// Dépôts des téléconsultations : PostgreSQL (base teleconsultation_db, schéma inchangé depuis la
// version Node.js : les données existantes sont reprises telles quelles) et mémoire (tests).
using System.Text.Json;
using Npgsql;
using NpgsqlTypes;
using SmartHealthcare.Teleconsultation.Constantes;
using SmartHealthcare.Teleconsultation.Domaine;

namespace SmartHealthcare.Teleconsultation.Depot;

public sealed record FiltresListe(IReadOnlyList<string> PatientIds, string? MedecinId, string? Statut);

public interface IDepot
{
    string Nom { get; }
    /// <returns>true si les données de démo ont été créées.</returns>
    Task<bool> Initialiser(bool donneesDemo, DateTime maintenant);
    Task<bool> Disponible();
    /// <summary>Insère et attribue l'identifiant TLC-000123.</summary>
    Task<Tlc> Creer(Tlc tlc);
    Task<Tlc?> ParId(string id);
    Task<Tlc?> ParCleIdempotence(string cle);
    /// <summary>Tri : plus récentes d'abord (cree_le DESC, id DESC).</summary>
    Task<IReadOnlyList<Tlc>> Lister(FiltresListe filtres);
    Task<Tlc> Enregistrer(Tlc tlc);
}

/// <summary>Téléconsultations de démo, cohérentes avec les autres services (compte rendu de P002 du service 3).</summary>
public static class DonneesDemo
{
    public static IEnumerable<Tlc> Teleconsultations(DateTime maintenant)
    {
        var debutPassee = maintenant.AddDays(-9);
        yield return new Tlc
        {
            PatientId = "P002", MedecinId = "M002", Motif = "Suivi BPCO : gêne respiratoire depuis 2 jours",
            Statut = Statuts.Terminee, CreeLe = debutPassee.AddHours(-1), Debut = debutPassee,
            Fin = debutPassee.AddSeconds(840), DureeSecondes = 840, Decision = "RAS",
            Notes = "Exacerbation légère de BPCO. Majoration du bronchodilatateur, surveillance de la SpO2 renforcée.",
        };
        yield return new Tlc
        {
            PatientId = "P002", MedecinId = "M002", Motif = "Contrôle après exacerbation de BPCO",
            Statut = Statuts.Planifiee, CreeLe = maintenant,
        };
    }
}

public sealed class DepotMemoire : IDepot
{
    private readonly Dictionary<string, Tlc> _lignes = [];
    private readonly object _verrou = new();
    private int _compteur;

    public string Nom => "memoire";

    public async Task<bool> Initialiser(bool donneesDemo, DateTime maintenant)
    {
        lock (_verrou) if (!donneesDemo || _lignes.Count > 0) return false;
        foreach (var t in DonneesDemo.Teleconsultations(maintenant)) await Creer(t);
        return true;
    }

    public Task<bool> Disponible() => Task.FromResult(true);

    public Task<Tlc> Creer(Tlc tlc)
    {
        lock (_verrou)
        {
            var copie = tlc.Copie();
            copie.Id = $"TLC-{++_compteur:D6}";
            _lignes[copie.Id] = copie;
            return Task.FromResult(copie.Copie());
        }
    }

    public Task<Tlc?> ParId(string id)
    {
        lock (_verrou) return Task.FromResult(_lignes.GetValueOrDefault(id)?.Copie());
    }

    public Task<Tlc?> ParCleIdempotence(string cle)
    {
        lock (_verrou) return Task.FromResult(_lignes.Values.FirstOrDefault(t => t.IdempotencyKey == cle)?.Copie());
    }

    public Task<IReadOnlyList<Tlc>> Lister(FiltresListe f)
    {
        lock (_verrou)
        {
            IReadOnlyList<Tlc> liste = _lignes.Values
                .Where(t => (f.PatientIds.Count == 0 || f.PatientIds.Contains(t.PatientId))
                            && (f.MedecinId is null || t.MedecinId == f.MedecinId) && (f.Statut is null || t.Statut == f.Statut))
                .OrderByDescending(t => t.CreeLe).ThenByDescending(t => t.Id, StringComparer.Ordinal)
                .Select(t => t.Copie()).ToList();
            return Task.FromResult(liste);
        }
    }

    public Task<Tlc> Enregistrer(Tlc tlc)
    {
        lock (_verrou)
        {
            _lignes[tlc.Id] = tlc.Copie();
            return Task.FromResult(tlc.Copie());
        }
    }
}

public sealed class DepotPostgres : IDepot, IAsyncDisposable
{
    private const string Schema = """
        CREATE SEQUENCE IF NOT EXISTS seq_teleconsultation;
        CREATE TABLE IF NOT EXISTS teleconsultation (
          id                   VARCHAR(20)  PRIMARY KEY,
          patient_id           VARCHAR(10)  NOT NULL,
          medecin_id           VARCHAR(10)  NOT NULL,
          rdv_id               VARCHAR(20),
          motif                TEXT         NOT NULL,
          statut               VARCHAR(12)  NOT NULL CHECK (statut IN ('PLANIFIEE', 'EN_COURS', 'TERMINEE')),
          cree_le              TIMESTAMPTZ  NOT NULL,
          debut                TIMESTAMPTZ,
          fin                  TIMESTAMPTZ,
          duree_secondes       INTEGER,
          notes                TEXT,
          decision             VARCHAR(30),
          notes_assistees_ia   BOOLEAN      NOT NULL DEFAULT FALSE,
          workflow_id          VARCHAR(60),
          idempotency_key      VARCHAR(128) UNIQUE,
          constantes_resume    JSONB
        );
        CREATE INDEX IF NOT EXISTS idx_tlc_patient ON teleconsultation (patient_id, cree_le DESC);
        """;

    private const string Colonnes = "patient_id, medecin_id, rdv_id, motif, statut, cree_le, debut, fin, duree_secondes, " +
                                    "notes, decision, notes_assistees_ia, workflow_id, idempotency_key, constantes_resume";

    private readonly NpgsqlDataSource _source;

    public DepotPostgres(string databaseUrl) =>
        _source = NpgsqlDataSource.Create(ChaineDeConnexion(databaseUrl));

    public string Nom => "postgres";

    /// <summary>postgresql://utilisateur:mdp@hote:5432/base (format commun à tous les services) → chaîne Npgsql.</summary>
    public static string ChaineDeConnexion(string url)
    {
        if (!url.StartsWith("postgres", StringComparison.OrdinalIgnoreCase)) return url;   // déjà au format Npgsql
        var uri = new Uri(url);
        var identifiants = uri.UserInfo.Split(':', 2);
        return new NpgsqlConnectionStringBuilder
        {
            Host = uri.Host,
            Port = uri.Port > 0 ? uri.Port : 5432,
            Username = Uri.UnescapeDataString(identifiants[0]),
            Password = identifiants.Length > 1 ? Uri.UnescapeDataString(identifiants[1]) : null,
            Database = uri.AbsolutePath.TrimStart('/'),
            MaxPoolSize = 5,
            // Pas de Kerberos sur le réseau interne : évite de charger libgssapi (absente de l'image aspnet)
            GssEncryptionMode = GssEncryptionMode.Disable,
        }.ConnectionString;
    }

    public async Task<bool> Initialiser(bool donneesDemo, DateTime maintenant)
    {
        for (var essai = 1; ; essai++)
        {
            try
            {
                await using var c = _source.CreateCommand("SELECT 1");
                await c.ExecuteScalarAsync();
                break;
            }
            catch (Exception e) when (essai < 20)
            {
                Journal.Warn($"PostgreSQL indisponible (essai {essai}/20)", new { erreur = e.Message });
                await Task.Delay(2000);
            }
            catch (Exception e)
            {
                throw new InvalidOperationException("PostgreSQL injoignable", e);
            }
        }
        await using (var schema = _source.CreateCommand(Schema)) await schema.ExecuteNonQueryAsync();
        await using var compte = _source.CreateCommand("SELECT count(*)::int FROM teleconsultation");
        var n = (int)(await compte.ExecuteScalarAsync())!;
        if (!donneesDemo || n > 0) return false;
        foreach (var t in DonneesDemo.Teleconsultations(maintenant)) await Creer(t);
        return true;
    }

    public async Task<bool> Disponible()
    {
        try
        {
            await using var c = _source.CreateCommand("SELECT 1");
            await c.ExecuteScalarAsync();
            return true;
        }
        catch
        {
            return false;
        }
    }

    private static void Parametres(NpgsqlCommand c, Tlc t)
    {
        void P(string nom, NpgsqlDbType type, object? valeur) =>
            c.Parameters.Add(new NpgsqlParameter(nom, type) { Value = valeur ?? DBNull.Value });
        P("patient_id", NpgsqlDbType.Varchar, t.PatientId);
        P("medecin_id", NpgsqlDbType.Varchar, t.MedecinId);
        P("rdv_id", NpgsqlDbType.Varchar, t.RdvId);
        P("motif", NpgsqlDbType.Text, t.Motif);
        P("statut", NpgsqlDbType.Varchar, t.Statut);
        P("cree_le", NpgsqlDbType.TimestampTz, t.CreeLe);
        P("debut", NpgsqlDbType.TimestampTz, t.Debut);
        P("fin", NpgsqlDbType.TimestampTz, t.Fin);
        P("duree_secondes", NpgsqlDbType.Integer, t.DureeSecondes);
        P("notes", NpgsqlDbType.Text, t.Notes);
        P("decision", NpgsqlDbType.Varchar, t.Decision);
        P("notes_assistees_ia", NpgsqlDbType.Boolean, t.NotesAssisteesIa);
        P("workflow_id", NpgsqlDbType.Varchar, t.WorkflowId);
        P("idempotency_key", NpgsqlDbType.Varchar, t.IdempotencyKey);
        P("constantes_resume", NpgsqlDbType.Jsonb,
            t.ConstantesResume is null ? null : JsonSerializer.Serialize(t.ConstantesResume, Json.Options));
    }

    private static Tlc Lire(NpgsqlDataReader l)
    {
        T? Ou<T>(string col) => l.IsDBNull(l.GetOrdinal(col)) ? default : l.GetFieldValue<T>(l.GetOrdinal(col));
        DateTime? Date(string col) => l.IsDBNull(l.GetOrdinal(col)) ? null : DateTime.SpecifyKind(l.GetDateTime(l.GetOrdinal(col)), DateTimeKind.Utc);
        var resume = Ou<string>("constantes_resume");
        return new Tlc
        {
            Id = l.GetString(l.GetOrdinal("id")),
            PatientId = l.GetString(l.GetOrdinal("patient_id")),
            MedecinId = l.GetString(l.GetOrdinal("medecin_id")),
            RdvId = Ou<string>("rdv_id"),
            Motif = l.GetString(l.GetOrdinal("motif")),
            Statut = l.GetString(l.GetOrdinal("statut")),
            CreeLe = Date("cree_le")!.Value,
            Debut = Date("debut"),
            Fin = Date("fin"),
            DureeSecondes = l.IsDBNull(l.GetOrdinal("duree_secondes")) ? null : l.GetInt32(l.GetOrdinal("duree_secondes")),
            Notes = Ou<string>("notes"),
            Decision = Ou<string>("decision"),
            NotesAssisteesIa = l.GetBoolean(l.GetOrdinal("notes_assistees_ia")),
            WorkflowId = Ou<string>("workflow_id"),
            IdempotencyKey = Ou<string>("idempotency_key"),
            ConstantesResume = resume is null ? null : JsonSerializer.Deserialize<ResumeConstantes>(resume, Json.Options),
        };
    }

    private async Task<List<Tlc>> Requete(NpgsqlCommand c)
    {
        await using var _ = c;
        await using var l = await c.ExecuteReaderAsync();
        var liste = new List<Tlc>();
        while (await l.ReadAsync()) liste.Add(Lire(l));
        return liste;
    }

    public async Task<Tlc> Creer(Tlc tlc)
    {
        var parametres = string.Join(", ", Colonnes.Split(", ").Select(c => "@" + c));
        var c = _source.CreateCommand(
            $"INSERT INTO teleconsultation (id, {Colonnes}) " +
            $"VALUES ('TLC-' || lpad(nextval('seq_teleconsultation')::text, 6, '0'), {parametres}) RETURNING *");
        Parametres(c, tlc);
        return (await Requete(c))[0];
    }

    public async Task<Tlc?> ParId(string id)
    {
        var c = _source.CreateCommand("SELECT * FROM teleconsultation WHERE id = @id");
        c.Parameters.AddWithValue("id", id);
        return (await Requete(c)).FirstOrDefault();
    }

    public async Task<Tlc?> ParCleIdempotence(string cle)
    {
        var c = _source.CreateCommand("SELECT * FROM teleconsultation WHERE idempotency_key = @cle");
        c.Parameters.AddWithValue("cle", cle);
        return (await Requete(c)).FirstOrDefault();
    }

    public async Task<IReadOnlyList<Tlc>> Lister(FiltresListe f)
    {
        var conditions = new List<string>();
        var c = _source.CreateCommand();
        if (f.PatientIds.Count > 0)
        {
            conditions.Add("patient_id = ANY(@patients)");
            c.Parameters.Add(new NpgsqlParameter("patients", NpgsqlDbType.Array | NpgsqlDbType.Text) { Value = f.PatientIds.ToArray() });
        }
        if (f.MedecinId is not null)
        {
            conditions.Add("medecin_id = @medecin");
            c.Parameters.AddWithValue("medecin", f.MedecinId);
        }
        if (f.Statut is not null)
        {
            conditions.Add("statut = @statut");
            c.Parameters.AddWithValue("statut", f.Statut);
        }
        var where = conditions.Count > 0 ? "WHERE " + string.Join(" AND ", conditions) : "";
        c.CommandText = $"SELECT * FROM teleconsultation {where} ORDER BY cree_le DESC, id DESC";
        return await Requete(c);
    }

    public async Task<Tlc> Enregistrer(Tlc tlc)
    {
        var affectations = string.Join(", ", Colonnes.Split(", ").Select(col => $"{col} = @{col}"));
        var c = _source.CreateCommand($"UPDATE teleconsultation SET {affectations} WHERE id = @id RETURNING *");
        Parametres(c, tlc);
        c.Parameters.AddWithValue("id", tlc.Id);
        return (await Requete(c))[0];
    }

    public ValueTask DisposeAsync() => _source.DisposeAsync();
}
