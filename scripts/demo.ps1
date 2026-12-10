# =============================================================================
# Pilotage de la démonstration de soutenance (Windows PowerShell).
#
#   .\scripts\demo.ps1 preparer      # AVANT la soutenance : base neuve, IA préchauffée, contrôles
#   .\scripts\demo.ps1 crise         # crise cardiaque de P001  → alerte ROUGE  → workflow A
#   .\scripts\demo.ps1 desaturation  # désaturation de P002     → alerte ORANGE → workflow B
#   .\scripts\demo.ps1 chute         # chute de P007            → alerte ROUGE  → workflow A
#   .\scripts\demo.ps1 tachycardie   # tachycardie de P005      → dégradation progressive
#   .\scripts\demo.ps1 normal        # tous les patients reviennent à la normale
#
#   Pour viser un autre patient : -Patient, par exemple
#     .\scripts\demo.ps1 crise -Patient P005
#     .\scripts\demo.ps1 normal -Patient P001      # un seul patient revient à la normale
#   Patients simulés par le capteur : P001, P002, P005, P007 (CAPTEUR_PATIENTS dans .env pour en ajouter)
#   .\scripts\demo.ps1 etat          # derniers workflows et santé (secours si l'écran ne suit pas)
#   .\scripts\demo.ps1 nettoyer      # termine les téléconsultations restées ouvertes (après une répétition)
#   .\scripts\demo.ps1 panne         # arrête le service de téléconsultation (démonstration de résilience)
#   .\scripts\demo.ps1 reparer       # le redémarre
#
# Tester chaque service séparément (affiche la requête et la réponse) :
#   .\scripts\demo.ps1 soap              # S1 : verifierDroitsCNAM, puis un SOAP Fault typé
#   .\scripts\demo.ps1 rest              # S2 : créneaux, profil, isolation d'un patient (403), pas de jeton (401)
#   .\scripts\demo.ps1 graphql           # S3 : fiche patient en une requête (4 sources) + compteurs DataLoader
#   .\scripts\demo.ps1 grpc              # S4 : dernières mesures (unaire) + 5 s de flux SuivreConstantes
#   .\scripts\demo.ps1 teleconsultation  # S5 : santé (source des constantes, IA locale) + téléconsultations
#
# Si l'exécution des scripts est bloquée :
#   powershell -ExecutionPolicy Bypass -File .\scripts\demo.ps1 <action>
# Voir docs/DEMO.md pour le déroulé complet.
# =============================================================================
param(
    [Parameter(Position = 0)]
    [ValidateSet('preparer', 'crise', 'desaturation', 'chute', 'tachycardie', 'normal', 'etat', 'nettoyer', 'panne', 'reparer',
                 'soap', 'rest', 'graphql', 'grpc', 'teleconsultation')]
    [string]$Action = 'etat',
    [ValidatePattern('^P[0-9]{3,6}$')]
    [string]$Patient,          # crise, desaturation, chute, tachycardie, normal : patient visé (sinon celui par défaut)
    [switch]$Oui,              # preparer : ne pas demander de confirmation
    [switch]$GarderDonnees     # preparer : ne pas repartir d'une base neuve
)

$ErrorActionPreference = 'Stop'
Set-Location (Split-Path -Parent $PSScriptRoot)

# Port de la Gateway : celui du fichier .env s'il existe (8088 si 8080 est pris), sinon 8080
$port = 8080
if (Test-Path .env) {
    $ligne = Select-String -Path .env -Pattern '^\s*GATEWAY_PORT\s*=\s*(\d+)' | Select-Object -First 1
    if ($ligne) { $port = [int]$ligne.Matches[0].Groups[1].Value }
}
$Gateway = "http://localhost:$port"
$Capteur = 'http://localhost:8090'

function Silencieux([scriptblock]$commande) {
    # PowerShell 5.1 : en mode Stop, les messages que docker écrit sur stderr seraient des erreurs fatales
    $ancien = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    try { & $commande *> $null } finally { $ErrorActionPreference = $ancien }
}

function ArgJson([string]$json) {
    # Windows PowerShell 5.1 transmet mal les guillemets aux programmes externes : il faut les échapper.
    # PowerShell 7.3 et plus les transmet correctement.
    if ($PSVersionTable.PSVersion.Major -ge 7) { return $json }
    return $json.Replace('"', '\"')
}

function Ecrire([string]$texte, [string]$couleur = 'Gray') { Write-Host $texte -ForegroundColor $couleur }

function Jeton([string]$compte) {
    (Invoke-RestMethod -Method Post -Uri "$Gateway/auth/login" -ContentType 'application/json' `
        -Body (@{ username = $compte; password = 'demo1234' } | ConvertTo-Json)).accessToken
}

function Scenario([string]$patient, [string]$scenario, [hashtable]$extra = @{}) {
    # Le capteur ne simule que certains patients : on vérifie avant d'injecter, avec un message clair
    $simules = @((Invoke-RestMethod -Uri "$Capteur/scenarios").patients | ForEach-Object { $_.patientId })
    if ($patient -notin $simules) {
        Ecrire "Le patient $patient n'a pas de capteur simulé. Patients disponibles : $($simules -join ', ')." Red
        Ecrire "(Pour en ajouter : CAPTEUR_PATIENTS=$($simules -join ','),$patient dans .env, puis « docker compose up -d capteur-simule ».)" DarkGray
        exit 1
    }
    $corps = @{ patientId = $patient; scenario = $scenario } + $extra | ConvertTo-Json
    Invoke-RestMethod -Method Post -Uri "$Capteur/scenarios" -ContentType 'application/json' -Body $corps | Out-Null
}

function Docker-Pret {
    Silencieux { docker info }
    if ($LASTEXITCODE -eq 0) { return }
    Ecrire 'Docker Desktop est arrêté : démarrage…' Yellow
    Start-Process 'C:\Program Files\Docker\Docker\Docker Desktop.exe'
    for ($i = 0; $i -lt 60; $i++) {
        Start-Sleep -Seconds 3
        Silencieux { docker info }
        if ($LASTEXITCODE -eq 0) { Ecrire 'Docker est prêt.' Green; return }
    }
    throw 'Docker Desktop ne répond pas après 3 minutes.'
}

function Attendre-Services {
    Ecrire 'Attente des services (jusqu''à 5 min)…'
    for ($i = 0; $i -lt 100; $i++) {
        $etats = docker compose ps --format '{{.Status}}'
        $sains = @($etats | Where-Object { $_ -match '\(healthy\)' }).Count
        if ($sains -ge 12 -and @($etats | Where-Object { $_ -match 'starting|unhealthy' }).Count -eq 0) {
            Ecrire "$sains services sains." Green; return
        }
        Start-Sleep -Seconds 3
    }
    docker compose ps
    throw 'Tous les services ne sont pas sains : voir « docker compose logs <service> ».'
}

function Nettoyer {
    # Un workflow B resté EN_ATTENTE (téléconsultation de répétition jamais terminée) bloquerait les
    # prochaines alertes du patient : un seul workflow actif par patient. On termine ces téléconsultations.
    $A = Jeton 'admin'
    $comptes = @{ M001 = 'dr.mejri'; M002 = 'dr.kooli'; M003 = 'dr.saidi'; M004 = 'dr.zouari'; M005 = 'dr.ferchichi' }
    # PowerShell 5.1 : Invoke-RestMethod passe un tableau JSON comme UN seul objet ; une variable intermédiaire
    # le déroule, pour que le filtre voie chaque workflow
    $tous = Invoke-RestMethod -Uri "$Gateway/orchestrator/workflows?limite=100" -Headers @{ Authorization = "Bearer $A" }
    $actifs = @($tous | ForEach-Object { $_ } | Where-Object { $_.statut -in 'EN_COURS', 'EN_ATTENTE' })
    if ($actifs.Count -eq 0) { Ecrire 'Aucun workflow en attente.' Green; return }
    $reponse = Invoke-RestMethod -Uri "$Gateway/teleconsultation/api/teleconsultations" -Headers @{ Authorization = "Bearer $A" }
    $tlcs = @($reponse | ForEach-Object { $_ })
    foreach ($w in $actifs) {
        foreach ($t in ($tlcs | Where-Object { $_.workflowId -eq $w.id -and $_.statut -ne 'TERMINEE' })) {
            $M = Jeton $comptes[$t.medecinId]
            Invoke-RestMethod -Method Post -Uri "$Gateway/teleconsultation/api/teleconsultations/$($t.id)/terminer" `
                -Headers @{ Authorization = "Bearer $M" } -ContentType 'application/json' `
                -Body '{"decision":"RAS","notes":"Clôture automatique après répétition"}' | Out-Null
            Ecrire "Téléconsultation $($t.id) terminée (workflow $($w.id) libéré)." Yellow
        }
    }
}

function Afficher-Etat {
    $A = Jeton 'admin'
    Ecrire "`nDerniers workflows :" Cyan
    foreach ($w in (Invoke-RestMethod -Uri "$Gateway/orchestrator/workflows?limite=5" -Headers @{ Authorization = "Bearer $A" })) {
        $ok = @($w.etapes | Where-Object { $_.statut -eq 'SUCCES' }).Count
        $couleur = switch -Regex ($w.statut) { '^TERMINE$' { 'Green' } 'EN_' { 'Yellow' } default { 'Red' } }
        Ecrire ("  {0}  patient {1}  {2,-28} {3}/{4} étapes réussies" -f $w.id, $w.patientId, $w.statut, $ok, $w.etapes.Count) $couleur
    }
    $sante = Invoke-RestMethod -Uri "$Gateway/orchestrator/sante" -Headers @{ Authorization = "Bearer $A" }
    $bas = @($sante.services | Where-Object { $_.statut -ne 'UP' })
    if ($bas.Count -eq 0) { Ecrire "`nSanté : tous les services sont UP." Green }
    else { $bas | ForEach-Object { Ecrire "`nSanté : $($_.service) = $($_.statut)" Red } }
}

switch ($Action) {
    'preparer' {
        Docker-Pret
        if (-not $GarderDonnees) {
            if (-not $Oui) {
                $r = Read-Host 'La base de démonstration va être EFFACÉE puis recréée (données de démo neuves). Continuer ? (o/n)'
                if ($r -notmatch '^[oOyY]') { Ecrire 'Annulé.' Yellow; return }
            }
            Ecrire 'Arrêt de la plateforme et suppression de la base…'
            Silencieux { docker compose down }
            Silencieux { docker volume rm smart-healthcare_donnees-postgres }
        }
        Ecrire 'Démarrage de la plateforme…'
        Silencieux { docker compose up -d }
        Attendre-Services
        Invoke-RestMethod -Method Post -Uri "$Capteur/scenarios/reinitialiser" | Out-Null
        Nettoyer
        Ecrire 'Préchauffage du modèle d''IA (reste chargé 2 h)…'
        Silencieux { docker compose exec -T ollama ollama run qwen2.5:3b 'Réponds OK' --keepalive 2h }
        Afficher-Etat
        Ecrire "`nPRÊT. Ouvrir 3 onglets sur $Gateway :" Green
        Ecrire '  onglet 1 : admin          (Workflows)'
        Ecrire '  onglet 2 : dr.kooli       (Tableau de bord)  ← médecin traitant de P002'
        Ecrire '  onglet 3 : patient.p002   (Accueil)'
        Ecrire '  mot de passe : demo1234'
    }
    'crise' {
        $p = if ($Patient) { $Patient } else { 'P001' }
        Scenario $p 'crise_cardiaque'
        Ecrire "Crise cardiaque injectée pour $p (FC 165, TAS 82) : alerte ROUGE → workflow A dans 1 à 2 s." Red
    }
    'desaturation' {
        $p = if ($Patient) { $Patient } else { 'P002' }
        Scenario $p 'desaturation' @{ spo2Cible = 92 }
        Ecrire "Désaturation injectée pour $p (SpO2 vers 92 %) : alerte ORANGE → workflow B (téléconsultation) en ≈ 13 s." Yellow
    }
    'chute' {
        $p = if ($Patient) { $Patient } else { 'P007' }
        Scenario $p 'chute'
        Ecrire "Chute injectée pour $p : alerte ROUGE → workflow A." Red
    }
    'tachycardie' {
        $p = if ($Patient) { $Patient } else { 'P005' }
        Scenario $p 'tachycardie'
        Ecrire "Tachycardie injectée pour $p : la fréquence cardiaque monte progressivement (le niveau dépend du score NEWS2 atteint)." Yellow
    }
    'normal' {
        if ($Patient) {
            Scenario $Patient 'normal'
            Ecrire "$Patient est revenu en scénario normal." Green
        } else {
            Invoke-RestMethod -Method Post -Uri "$Capteur/scenarios/reinitialiser" | Out-Null
            Ecrire 'Tous les patients sont revenus en scénario normal.' Green
        }
        Ecrire '(Les dossiers restés ROUGE ne redescendent que par « Réévaluer le niveau ».)'
    }
    'etat' { Afficher-Etat }
    'nettoyer' { Nettoyer }
    'panne' {
        Silencieux { docker compose stop teleconsultation }
        Ecrire 'Service de téléconsultation ARRÊTÉ : le tableau de bord continue en mode dégradé.' Red
    }
    'reparer' {
        Silencieux { docker compose start teleconsultation }
        for ($i = 0; $i -lt 30; $i++) {
            if ((docker compose ps teleconsultation --format '{{.Status}}') -match '\(healthy\)') { break }
            Start-Sleep -Seconds 2
        }
        Ecrire "Service de téléconsultation : $(docker compose ps teleconsultation --format '{{.Status}}')" Green
    }

    # ------------------------------------------------------------------------------------------
    # Un service à la fois : chaque commande montre la requête envoyée et la réponse reçue
    # ------------------------------------------------------------------------------------------
    'soap' {
        $J = Jeton 'dr.mejri'
        foreach ($cas in @(
                @{ fichier = 'tests\soap\01-verifier-droits-P001-ald.xml'; titre = 'verifierDroitsCNAM(P001, TS-SMUR) : patient en affection longue durée' },
                @{ fichier = 'tests\soap\03-fault-droits-fermes-P003.xml'; titre = 'verifierDroitsCNAM(P003) : droits fermés → SOAP Fault typé' })) {
            Ecrire "`n[S1 SOAP] $($cas.titre)" Cyan
            Ecrire "  POST $Gateway/soap/dpi   (enveloppe : $($cas.fichier))" DarkGray
            $corps = [IO.File]::ReadAllBytes((Resolve-Path $cas.fichier))
            # HttpWebRequest plutôt qu'Invoke-WebRequest : PowerShell 5.1 réduit le corps XML d'une réponse
            # d'erreur (le SOAP Fault, HTTP 500) à du texte brut, alors qu'on veut ses balises
            $requete = [Net.HttpWebRequest]::Create("$Gateway/soap/dpi")
            $requete.Method = 'POST'; $requete.ContentType = 'text/xml; charset=utf-8'
            $requete.Headers.Add('Authorization', "Bearer $J")
            $ecriture = $requete.GetRequestStream(); $ecriture.Write($corps, 0, $corps.Length); $ecriture.Close()
            try { $reponse = $requete.GetResponse() } catch [Net.WebException] { $reponse = $_.Exception.Response }
            $code = [int]$reponse.StatusCode
            $lecteur = New-Object IO.StreamReader($reponse.GetResponseStream(), [Text.Encoding]::UTF8)
            $xml = [xml]$lecteur.ReadToEnd(); $lecteur.Close(); $reponse.Close()
            Ecrire "  ← HTTP $code" $(if ($code -eq 200) { 'Green' } else { 'Yellow' })
            $ns = New-Object Xml.XmlNamespaceManager($xml.NameTable)
            $ns.AddNamespace('s', 'http://schemas.xmlsoap.org/soap/envelope/')
            $fault = $xml.SelectSingleNode('//s:Fault', $ns)
            if ($fault) {
                Ecrire "  faultstring : $($fault.SelectSingleNode('faultstring').InnerText)"
                Ecrire "  code métier : $($xml.SelectSingleNode("//*[local-name()='code']").InnerText)"
            } else {
                foreach ($champ in 'filiere', 'priseEnCharge', 'codeActe', 'tarifConventionnel', 'tauxRemboursement', 'motifTaux') {
                    $n = $xml.SelectSingleNode("//*[local-name()='$champ']")
                    if ($n) { Ecrire ("  {0,-20} {1}" -f $champ, $n.InnerText) }
                }
            }
        }
        Ecrire "`nContrat : $Gateway/soap/dpi.wsdl (public)" DarkGray
    }
    'rest' {
        $J = Jeton 'dr.mejri'; $P = Jeton 'patient.p001'
        Ecrire "`n[S2 REST] GET /api/creneaux?taille=3 : créneaux libres, paginés" Cyan
        $c = Invoke-RestMethod -Uri "$Gateway/api/creneaux?taille=3" -Headers @{ Authorization = "Bearer $J" }
        Ecrire "  ← 200 : page $($c.page)/$($c.pages), $($c.total) créneaux libres au total" Green
        $c.elements | ForEach-Object { Ecrire ("  {0}  {1}  {2}" -f $_.id, ([datetime]$_.debut).ToString('dd/MM HH:mm'), $_.medecinNom) }
        Ecrire "`n[S2 REST] GET /api/patients/P001/profil (connecté en patient.p001)" Cyan
        $pr = Invoke-RestMethod -Uri "$Gateway/api/patients/P001/profil" -Headers @{ Authorization = "Bearer $P" }
        Ecrire "  ← 200 : $($pr.prenom) $($pr.nom), $($pr.ville), médecin traitant $($pr.medecinTraitantId)" Green
        foreach ($essai in @(
                @{ titre = 'GET /api/patients/P002/profil (patient.p001 lit le dossier d''un autre patient)'; entetes = @{ Authorization = "Bearer $P" }; url = '/api/patients/P002/profil' },
                @{ titre = 'GET /api/medecins sans jeton (refusé par la Gateway)'; entetes = @{}; url = '/api/medecins' })) {
            Ecrire "`n[S2 REST] $($essai.titre)" Cyan
            try { Invoke-RestMethod -Uri "$Gateway$($essai.url)" -Headers $essai.entetes | Out-Null; Ecrire '  ← 200 (inattendu)' Red }
            catch {
                $probleme = $_.ErrorDetails.Message | ConvertFrom-Json
                Ecrire "  ← $([int]$_.Exception.Response.StatusCode) problem+json : $($probleme.title) : $($probleme.detail)" Yellow
            }
        }
        Ecrire "`nDocumentation interactive : http://localhost:8082/docs (Swagger)" DarkGray
    }
    'graphql' {
        $J = Jeton 'dr.mejri'
        $q = '{ patient(id: "P001") { nom prenom niveauRisque dernieresConstantes { frequenceCardiaque spo2 scoreNews2 } traitementEnCours { medicament } rendezVous { debut type } teleconsultations { statut } } }'
        Ecrire "`n[S3 GraphQL] POST /graphql : une seule requête pour toute la fiche de P001" Cyan
        Ecrire "  $q" DarkGray
        $corps = [Text.Encoding]::UTF8.GetBytes((@{ query = $q } | ConvertTo-Json))
        $r = Invoke-RestMethod -Method Post -Uri "$Gateway/graphql" -Body $corps -ContentType 'application/json; charset=utf-8' -Headers @{ Authorization = "Bearer $J" }
        $p = $r.data.patient; $c = $p.dernieresConstantes
        Ecrire "  ← $($p.prenom) $($p.nom), dossier $($p.niveauRisque)" Green
        Ecrire "    constantes (gRPC S4)        : FC $($c.frequenceCardiaque), SpO2 $($c.spo2) %, NEWS2 $($c.scoreNews2)"
        Ecrire "    traitement (base locale)    : $(($p.traitementEnCours.medicament) -join ', ')"
        Ecrire "    rendez-vous (REST S2)       : $(@($p.rendezVous).Count)"
        Ecrire "    téléconsultations (REST S5) : $(@($p.teleconsultations).Count)"
        $a = $r.extensions.appelsSources
        Ecrire "  extensions.appelsSources (DataLoader) : sql=$($a.sql) grpc=$($a.grpc) restPortail=$($a.restPortail) restTeleconsultation=$($a.restTeleconsultation)" Yellow
        Ecrire "`nÉditeur interactif : http://localhost:4000/graphql (Apollo Sandbox, onglet Headers : Authorization = Bearer <jeton>)" DarkGray
    }
    'grpc' {
        $S = (Invoke-RestMethod -Method Post -Uri "$Gateway/auth/jeton-service" -ContentType 'application/json' `
                -Body '{"clientId":"outil-demo","clientSecret":"demo-secret-outillage"}').accessToken
        $service = 'smarthealthcare.telemetrie.v1.TelemetrieMedicale'
        Ecrire "`n[S4 gRPC] $service/ObtenirDernieresMesures (unaire)" Cyan
        $ancien = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
        try {
            # PowerShell 5.1 retire les guillemets non échappés des arguments d'un programme externe
            # (et un pipe ajouterait un BOM que grpcurl refuse) : on échappe les guillemets du JSON
            $sortie = docker compose run --rm -T grpcurl -plaintext -H "authorization: Bearer $S" `
                -d (ArgJson '{"patient_ids":["P001","P002","P005","P007"]}') telemetrie-grpc:50051 "$service/ObtenirDernieresMesures" 2>$null
            $res = ($sortie -join "`n") | ConvertFrom-Json
            foreach ($id in 'P001', 'P002', 'P005', 'P007') {
                # grpcurl affiche les noms de champs du .proto (par_patient, frequence_cardiaque…)
                $m = $res.par_patient.$id
                if ($m) { Ecrire ("  {0}  FC {1,3}  SpO2 {2,3} %  NEWS2 {3,2}  {4}" -f $id, $m.frequence_cardiaque, $m.spo2, [int]$m.score_news2, ($m.niveau_risque -replace 'NIVEAU_RISQUE_', '')) Green }
            }
            Ecrire "`n[S4 gRPC] $service/SuivreConstantes(P001) : flux serveur pendant 5 s" Cyan
            $flux = docker compose run --rm -T grpcurl -plaintext -max-time 5 -H "authorization: Bearer $S" `
                -d (ArgJson '{"patient_id":"P001","inclure_derniere":true}') telemetrie-grpc:50051 "$service/SuivreConstantes" 2>$null
            $fcs = @(($flux -join "`n") | Select-String -Pattern '"frequence_cardiaque":\s*(\d+)' -AllMatches | ForEach-Object { $_.Matches } | ForEach-Object { $_.Groups[1].Value })
            Ecrire "  ← $($fcs.Count) mesures reçues en continu ; FC successives : $($fcs -join ', ')" Green
        } finally { $ErrorActionPreference = $ancien }
        Ecrire "`nAutres commandes grpcurl : tests\grpc\grpcurl.md (réflexion activée : list, describe)" DarkGray
    }
    'teleconsultation' {
        $J = Jeton 'dr.kooli'
        Ecrire "`n[S5 Téléconsultation] GET /teleconsultation/health" Cyan
        $h = Invoke-RestMethod -Uri "$Gateway/teleconsultation/health" -Headers @{ Authorization = "Bearer $J" }
        Ecrire "  ← $($h.statut) ; source des constantes : $($h.sourceConstantes) ; IA locale : $($h.iaLocale) ; salles actives : $($h.sallesActives)" Green
        Ecrire "`n[S5 Téléconsultation] GET /teleconsultation/api/teleconsultations (celles de dr.kooli)" Cyan
        $liste = Invoke-RestMethod -Uri "$Gateway/teleconsultation/api/teleconsultations" -Headers @{ Authorization = "Bearer $J" }
        @($liste | ForEach-Object { $_ }) | Select-Object -First 5 | ForEach-Object {
            $d = if ($_.dureeSecondes) { "$($_.dureeSecondes) s" } else { '—' }
            Ecrire ("  {0}  {1}  {2,-10} décision {3,-26} durée {4}" -f $_.id, $_.patientId, $_.statut, $(if ($_.decision) { $_.decision } else { '—' }), $d)
        }
        Ecrire "`nSignalisation WebRTC et notifications (Socket.IO) : contracts\asyncapi\teleconsultation.asyncapi.yaml" DarkGray
        Ecrire 'Vidéo : à montrer dans le navigateur (workflow B, .\scripts\demo.ps1 desaturation)' DarkGray
    }
}
