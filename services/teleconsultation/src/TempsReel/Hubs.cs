// Temps réel par SignalR (ASP.NET Core), conformément au contrat AsyncAPI :
//  - hub /teleconsultation/hubs/salle         : signalisation WebRTC (join, signal, leave) et constantes (vitals) ;
//  - hub /teleconsultation/hubs/notifications : liens envoyés au médecin et au patient (teleconsultation-planifiee…).
//
// Le serveur ne relaie QUE la signalisation (offres et réponses SDP, candidats ICE) :
// l'audio et la vidéo circulent en pair-à-pair entre les deux navigateurs (WebRTC).
using System.Collections.Concurrent;
using System.Text.Json;
using Microsoft.AspNetCore.SignalR;
using SmartHealthcare.Teleconsultation.Constantes;
using SmartHealthcare.Teleconsultation.Domaine;

namespace SmartHealthcare.Teleconsultation.TempsReel;

/// <summary>Connexions SignalR ouvertes : permet d'évincer l'ancienne connexion d'un utilisateur qui revient.</summary>
public sealed class ConnexionsActives
{
    private readonly ConcurrentDictionary<string, HubCallerContext> _connexions = new();
    public void Ajouter(HubCallerContext c) => _connexions[c.ConnectionId] = c;
    public void Retirer(string id) => _connexions.TryRemove(id, out _);
    public void Interrompre(string id)
    {
        if (_connexions.TryRemove(id, out var c)) c.Abort();
    }
}

public static class Groupes
{
    public static string Salle(string tlcId) => $"tlc:{tlcId}";
    public static string Utilisateur(string id) => $"user:{id}";
}

/// <summary>Base commune : l'identité (tirée du JWT) est établie une fois, à la connexion.</summary>
public abstract class HubIdentifie(IdentificateurConnexion identificateur) : Hub
{
    protected Utilisateur Moi => (Utilisateur)Context.Items["identite"]!;

    public override async Task OnConnectedAsync()
    {
        // Déjà contrôlée par le middleware à la négociation ; revérifiée ici pour chaque transport
        try
        {
            Context.Items["identite"] = await identificateur.Identifier(Context.GetHttpContext()!);
        }
        catch (ErreurMetier e)
        {
            throw new HubException($"{e.Code} : {e.Message}");
        }
        await base.OnConnectedAsync();
    }

    /// <summary>
    /// « Qui suis-je ? » : rôle et identifiant tirés du JWT. SignalR traite les appels d'une connexion
    /// dans l'ordre, APRÈS OnConnectedAsync : la réponse garantit aussi que l'abonnement est actif.
    /// </summary>
    [HubMethodName("identite")]
    public object QuiSuisJe() => new { role = Moi.Role, id = Moi.Id };
}

public sealed class NotificationsHub(IdentificateurConnexion identificateur) : HubIdentifie(identificateur)
{
    // Chaque utilisateur écoute son propre groupe user:<patientId|medecinId>
    public override async Task OnConnectedAsync()
    {
        await base.OnConnectedAsync();
        await Groups.AddToGroupAsync(Context.ConnectionId, Groupes.Utilisateur(Moi.Id!));
    }
}

public sealed class SalleHub(
    IdentificateurConnexion identificateur, ServiceTeleconsultations service, RegistreSalles salles,
    GestionnaireConstantes constantes, ConnexionsActives connexions, Config config, IHubContext<SalleHub> contexte)
    : HubIdentifie(identificateur)
{
    public override async Task OnConnectedAsync()
    {
        await base.OnConnectedAsync();
        connexions.Ajouter(Context);
    }

    public override async Task OnDisconnectedAsync(Exception? exception)
    {
        connexions.Retirer(Context.ConnectionId);
        await Quitter("DECONNEXION");
        await base.OnDisconnectedAsync(exception);
    }

    private async Task<object> SignalerErreur(string code, string message)
    {
        var erreur = new { code, message };
        await Clients.Caller.SendAsync("erreur", erreur);
        return new { ok = false, erreur };
    }

    /// <summary>
    /// Entrée en salle. Le rôle vient du JWT, jamais du message. Retourne l'accusé
    /// (<c>{ ok: true, …joined }</c> ou <c>{ ok: false, erreur }</c>) et émet aussi « joined » ou « erreur ».
    /// </summary>
    public async Task<object> Join(JsonElement message)
    {
        var moi = Moi;
        try
        {
            var tlcId = Json.Texte(Json.Champ(message, "teleconsultationId"))
                        ?? throw new ErreurMetier(400, "TELECONSULTATION_INCONNUE", "teleconsultationId attendu");
            var tlc = await service.Obtenir(tlcId);
            if (tlc.Statut == Statuts.Terminee)
                throw ErreurMetier.Conflit("TELECONSULTATION_TERMINEE", $"La téléconsultation {tlcId} est terminée");
            if (!Identite.AutoriseDans(moi, tlc))
                throw ErreurMetier.AccesRefuse($"{moi.Id} ne participe pas à la téléconsultation {tlcId}");

            var entree = salles.Rejoindre(tlcId, moi.Role, Context.ConnectionId, moi.Id!);
            if (entree.Remplace is not null) connexions.Interrompre(entree.Remplace);
            await Groups.AddToGroupAsync(Context.ConnectionId, Groupes.Salle(tlcId));

            if (entree.PairPresent && tlc.Statut == Statuts.Planifiee) tlc = await service.Demarrer(tlcId);
            var groupe = Groupes.Salle(tlcId);
            constantes.Demarrer(tlcId, tlc.PatientId, v => _ = contexte.Clients.Group(groupe).SendAsync("vitals", v), tlc.WorkflowId);

            var joined = new
            {
                teleconsultationId = tlcId, role = moi.Role, initiateur = moi.Role == "MEDECIN",
                pairPresent = entree.PairPresent, statut = tlc.Statut, iceServers = config.IceServers,
            };
            await Clients.Caller.SendAsync("joined", joined);
            await Clients.OthersInGroup(groupe).SendAsync("peer-joined", new { role = moi.Role });
            Journal.Info("Participant entré en salle", new { teleconsultationId = tlcId, role = moi.Role, userId = moi.Id, statut = tlc.Statut });
            return new
            {
                ok = true, joined.teleconsultationId, joined.role, joined.initiateur, joined.pairPresent, joined.statut, joined.iceServers,
            };
        }
        catch (ErreurMetier e)
        {
            return await SignalerErreur(e.Code, e.Message);
        }
    }

    private static bool SignalValide(JsonElement s)
    {
        if (s.ValueKind != JsonValueKind.Object) return false;
        return Json.Texte(Json.Champ(s, "type")) switch
        {
            "offer" or "answer" => Json.Texte(Json.Champ(s, "sdp")) is { Length: > 0 and < 100_000 },
            "ice" => Json.Champ(s, "candidate") is { ValueKind: JsonValueKind.Object },
            _ => false,
        };
    }

    /// <summary>Offre / réponse SDP ou candidat ICE, relayé à l'autre participant uniquement.</summary>
    public async Task Signal(JsonElement signal)
    {
        var place = salles.OccupationDe(Context.ConnectionId);
        if (place is null)
        {
            await SignalerErreur("NON_AUTORISE", "Rejoindre la salle avant de signaler");
            return;
        }
        if (!SignalValide(signal))
        {
            await SignalerErreur("SIGNAL_INVALIDE", "Signal attendu : offer/answer (sdp) ou ice (candidate)");
            return;
        }
        var type = Json.Texte(Json.Champ(signal, "type"))!;
        // Le médecin est l'initiateur : lui seul crée l'offre
        if (type == "offer" && place.Role != "MEDECIN")
        {
            await SignalerErreur("SIGNAL_INVALIDE", "Seul le médecin crée l'offre WebRTC");
            return;
        }
        if (salles.AutreParticipant(place.TlcId, place.Role) is { } destinataire)
        {
            var relaye = new Dictionary<string, object> { ["type"] = type };
            if (Json.Texte(Json.Champ(signal, "sdp")) is { Length: > 0 } sdp) relaye["sdp"] = sdp;
            if (Json.Champ(signal, "candidate") is { ValueKind: JsonValueKind.Object } candidat) relaye["candidate"] = candidat;
            relaye["de"] = place.Role;
            await Clients.Client(destinataire).SendAsync("signal", relaye);
        }
    }

    public Task Leave() => Quitter("QUITTE");

    private async Task Quitter(string raison)
    {
        var sortie = salles.Quitter(Context.ConnectionId);
        if (sortie is null) return;
        var groupe = Groupes.Salle(sortie.TlcId);
        await Groups.RemoveFromGroupAsync(Context.ConnectionId, groupe);
        await contexte.Clients.Group(groupe).SendAsync("peer-left", new { role = sortie.Role, raison });
        if (sortie.SalleVide)
        {
            // Plus personne : on arrête le flux de constantes en conservant son résumé
            try { await service.MemoriserResume(sortie.TlcId, constantes.Arreter(sortie.TlcId)); }
            catch (Exception e) { Journal.Warn("Résumé des constantes non enregistré", new { teleconsultationId = sortie.TlcId, erreur = e.Message }); }
        }
    }
}

/// <summary>Branche les événements du cycle de vie (création, fin) sur les deux hubs.</summary>
public sealed class DiffusionTempsReel(
    ServiceTeleconsultations service, RegistreSalles salles,
    IHubContext<SalleHub> salle, IHubContext<NotificationsHub> notifications)
{
    public void Brancher()
    {
        service.SurCreation(async tlc =>
        {
            var (lienPatient, lienMedecin) = service.Liens(tlc);
            object Notification(string lien) => new
            {
                teleconsultationId = tlc.Id, patientId = tlc.PatientId, medecinId = tlc.MedecinId, motif = tlc.Motif,
                creeLe = Json.Iso(tlc.CreeLe), lien,
            };
            await notifications.Clients.Group(Groupes.Utilisateur(tlc.PatientId)).SendAsync("teleconsultation-planifiee", Notification(lienPatient));
            await notifications.Clients.Group(Groupes.Utilisateur(tlc.MedecinId)).SendAsync("teleconsultation-planifiee", Notification(lienMedecin));
        });

        service.SurFin(async tlc =>
        {
            var fin = new { teleconsultationId = tlc.Id, decision = tlc.Decision, dureeSecondes = tlc.DureeSecondes };
            var groupe = Groupes.Salle(tlc.Id);
            await salle.Clients.Group(groupe).SendAsync("call-ended", fin);
            foreach (var connexion in salles.Vider(tlc.Id)) await salle.Groups.RemoveFromGroupAsync(connexion, groupe);
            await notifications.Clients.Groups(Groupes.Utilisateur(tlc.PatientId), Groupes.Utilisateur(tlc.MedecinId))
                .SendAsync("teleconsultation-terminee", fin);
        });
    }
}
