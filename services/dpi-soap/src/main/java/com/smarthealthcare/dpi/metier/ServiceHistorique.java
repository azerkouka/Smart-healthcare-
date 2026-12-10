package com.smarthealthcare.dpi.metier;

import com.smarthealthcare.dpi.depot.FeuilleDeSoinsDepot;
import com.smarthealthcare.dpi.depot.PatientDepot;
import com.smarthealthcare.dpi.domaine.CodeErreur;
import com.smarthealthcare.dpi.domaine.LettreCle;
import com.smarthealthcare.dpi.domaine.LigneFeuille;
import com.smarthealthcare.dpi.domaine.Patient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.math.BigDecimal;
import java.time.Clock;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.List;
import java.util.stream.Collectors;

/** Opération SOAP consulterHistorique : historique certifié des actes sur une période. */
@Service
@Transactional(readOnly = true)
public class ServiceHistorique {

    /** Borne de sécurité : on ne sert pas un historique de plus de 10 ans en une seule réponse. */
    static final int DUREE_MAX_ANNEES = 10;

    private final PatientDepot patients;
    private final FeuilleDeSoinsDepot feuilles;
    private final Clock horloge;

    public ServiceHistorique(PatientDepot patients, FeuilleDeSoinsDepot feuilles, Clock horloge) {
        this.patients = patients;
        this.feuilles = feuilles;
        this.horloge = horloge;
    }

    public record Ald(String code, String libelle, LocalDate dateDebut, LocalDate dateFin) {
    }

    public record ActeHistorise(OffsetDateTime dateSoins, String numeroFeuille, String codeActe, String libelle,
                                LettreCle lettreCle, BigDecimal coefficient, int quantite, BigDecimal montant,
                                BigDecimal partCnam, BigDecimal partPatient, String medecinId) {
    }

    public record Historique(String patientId, String nom, String prenom, LocalDate dateNaissance,
                             LocalDate debut, LocalDate fin, List<Ald> affections, List<ActeHistorise> actes,
                             BigDecimal totalMontant, BigDecimal totalPartCnam,
                             OffsetDateTime dateCertification, String empreinte) {
    }

    public Historique consulter(String patientId, LocalDate debut, LocalDate fin) {
        if (debut.isAfter(fin)) {
            throw new ErreurMetierException(CodeErreur.PERIODE_INVALIDE,
                    "La date de début (" + debut + ") est postérieure à la date de fin (" + fin + ")", patientId, null);
        }
        if (debut.plusYears(DUREE_MAX_ANNEES).isBefore(fin)) {
            throw new ErreurMetierException(CodeErreur.PERIODE_INVALIDE,
                    "Période trop longue : " + DUREE_MAX_ANNEES + " ans maximum", patientId, null);
        }
        Patient patient = patients.findById(patientId).orElseThrow(() -> ServiceAssurance.patientInconnu(patientId));

        ZoneId zone = horloge.getZone();
        List<LigneFeuille> lignes = feuilles.lignesDeLaPeriode(patientId,
                debut.atStartOfDay(zone).toOffsetDateTime(), fin.plusDays(1).atStartOfDay(zone).toOffsetDateTime());

        List<ActeHistorise> actes = lignes.stream().map(l -> new ActeHistorise(
                l.getFeuille().getDateSoins().atZoneSameInstant(zone).toOffsetDateTime(), l.getFeuille().getNumero(),
                l.getCodeActe(), l.getLibelle(), l.getLettreCle(), l.getCoefficient(), l.getQuantite(), l.getMontant(),
                l.getPartCnam(), l.getPartPatient(), l.getFeuille().getMedecin().getIdentifiant())).toList();
        List<Ald> affections = patient.getAffectionsLongueDuree().stream()
                .map(a -> new Ald(a.getCode(), a.getLibelle(), a.getDateDebut(), a.getDateFin())).toList();

        BigDecimal total = actes.stream().map(ActeHistorise::montant).reduce(BigDecimal.ZERO.setScale(3), BigDecimal::add);
        BigDecimal totalCnam = actes.stream().map(ActeHistorise::partCnam).reduce(BigDecimal.ZERO.setScale(3), BigDecimal::add);

        // Certification du document renvoyé : toute altération du contenu change l'empreinte
        String canonique = String.join("|", patientId, debut.toString(), fin.toString(),
                actes.stream().map(a -> String.join(";", a.numeroFeuille(), DateTimeFormatter.ISO_INSTANT.format(a.dateSoins()),
                        a.codeActe(), String.valueOf(a.quantite()), a.montant().toPlainString(), a.partCnam().toPlainString()))
                        .collect(Collectors.joining(",")),
                total.toPlainString(), totalCnam.toPlainString());

        return new Historique(patientId, patient.getNom(), patient.getPrenom(), patient.getDateNaissance(), debut, fin,
                affections, actes, total, totalCnam, OffsetDateTime.now(horloge), Certification.empreinte(canonique));
    }
}
