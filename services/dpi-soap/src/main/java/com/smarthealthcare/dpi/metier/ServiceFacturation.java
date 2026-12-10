package com.smarthealthcare.dpi.metier;

import com.smarthealthcare.dpi.depot.AffiliationDepot;
import com.smarthealthcare.dpi.depot.FeuilleDeSoinsDepot;
import com.smarthealthcare.dpi.depot.MedecinDepot;
import com.smarthealthcare.dpi.domaine.ActeNomenclature;
import com.smarthealthcare.dpi.domaine.Affiliation;
import com.smarthealthcare.dpi.domaine.CodeErreur;
import com.smarthealthcare.dpi.domaine.FeuilleDeSoins;
import com.smarthealthcare.dpi.domaine.Filiere;
import com.smarthealthcare.dpi.domaine.LettreCle;
import com.smarthealthcare.dpi.domaine.LigneFeuille;
import com.smarthealthcare.dpi.domaine.Medecin;
import com.smarthealthcare.dpi.domaine.MotifTaux;
import com.smarthealthcare.dpi.domaine.PriseEnCharge;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.math.BigDecimal;
import java.time.Clock;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.stream.Collectors;

/** Opération SOAP emettreFeuilleDeSoins : calcul, numérotation, certification et enregistrement. */
@Service
public class ServiceFacturation {

    private static final Logger journal = LoggerFactory.getLogger(ServiceFacturation.class);
    /** Tolérance d'horloge entre l'appelant et le service pour une date de soins « maintenant ». */
    private static final long TOLERANCE_FUTUR_MINUTES = 5;

    private final ServiceAssurance assurance;
    private final AffiliationDepot affiliations;
    private final MedecinDepot medecins;
    private final FeuilleDeSoinsDepot feuilles;
    private final Clock horloge;

    public ServiceFacturation(ServiceAssurance assurance, AffiliationDepot affiliations, MedecinDepot medecins,
                              FeuilleDeSoinsDepot feuilles, Clock horloge) {
        this.assurance = assurance;
        this.affiliations = affiliations;
        this.medecins = medecins;
        this.feuilles = feuilles;
        this.horloge = horloge;
    }

    public record ActeDemande(String codeActe, int quantite) {
    }

    /** @param dateSoins null : maintenant ; referenceExterne null : pas d'idempotence */
    public record DemandeFeuille(String patientId, String medecinId, OffsetDateTime dateSoins,
                                 List<ActeDemande> actes, String referenceExterne) {
    }

    public record LigneEmise(String codeActe, String libelle, LettreCle lettreCle, BigDecimal coefficient,
                             BigDecimal valeurLettre, int quantite, BigDecimal montant, BigDecimal taux,
                             MotifTaux motifTaux, BigDecimal partCnam, BigDecimal partPatient) {
    }

    public record FeuilleEmise(String numero, OffsetDateTime dateEmission, OffsetDateTime dateSoins,
                               String patientId, String numeroAffilie, Filiere filiere, String medecinId,
                               List<LigneEmise> lignes, BigDecimal montantTotal, BigDecimal partCnam,
                               BigDecimal partPatient, BigDecimal plafondRestantApres, String referenceExterne,
                               String empreinte) {
    }

    @Transactional
    public FeuilleEmise emettre(DemandeFeuille demande) {
        String patientId = demande.patientId();

        // Verrou sur l'affiliation : les émissions concurrentes d'un même assuré sont sérialisées
        // (cohérence du plafond et de l'idempotence).
        Affiliation affiliation = affiliations.verrouillerParPatientId(patientId)
                .orElseThrow(() -> ServiceAssurance.patientInconnu(patientId));

        // Idempotence : rejouer la même référence renvoie la feuille déjà émise (retries de l'orchestrateur)
        if (demande.referenceExterne() != null) {
            Optional<FeuilleDeSoins> existante = feuilles.findByReferenceExterne(demande.referenceExterne());
            if (existante.isPresent()) {
                FeuilleDeSoins f = existante.get();
                if (!f.getPatient().getIdentifiant().equals(patientId)) {
                    throw new ErreurMetierException(CodeErreur.REQUETE_INVALIDE,
                            "La référence externe " + demande.referenceExterne() + " est déjà utilisée pour un autre assuré",
                            patientId, null);
                }
                journal.info("Feuille {} renvoyée (référence {} déjà traitée)", f.getNumero(), demande.referenceExterne());
                return versFeuilleEmise(f);
            }
        }

        Medecin medecin = medecins.findById(demande.medecinId()).orElseThrow(() -> new ErreurMetierException(
                CodeErreur.MEDECIN_INCONNU, "Médecin inconnu : " + demande.medecinId(), patientId, null));

        OffsetDateTime maintenant = OffsetDateTime.now(horloge);
        OffsetDateTime dateSoins = demande.dateSoins() != null ? demande.dateSoins() : maintenant;
        if (dateSoins.isAfter(maintenant.plusMinutes(TOLERANCE_FUTUR_MINUTES))) {
            throw new ErreurMetierException(CodeErreur.REQUETE_INVALIDE,
                    "La date de soins ne peut pas être dans le futur : " + dateSoins, patientId, null);
        }
        LocalDate jourSoins = dateSoins.atZoneSameInstant(assurance.zone()).toLocalDate();

        // Les droits s'apprécient à la date des soins
        assurance.controlerDroits(affiliation, jourSoins);
        PriseEnCharge pec = affiliation.getPriseEnCharge();
        List<CalculRemboursement.LigneDemandee> aCalculer = new ArrayList<>();
        for (ActeDemande a : demande.actes()) {
            ActeNomenclature acte = assurance.acte(a.codeActe(), patientId);
            assurance.controlerCouverture(affiliation, acte);
            aCalculer.add(new CalculRemboursement.LigneDemandee(acte.getCode(), acte.getLibelle(), acte.getLettreCle(),
                    acte.getCoefficient(), acte.getValeurLettre(), a.quantite(),
                    pec.tauxPour(acte.getLettreCle()).orElseThrow().getTaux()));
        }

        boolean ald = affiliation.getPatient().aUneAldActive(jourSoins);
        BigDecimal plafondRestant = pec.aUnPlafond()
                ? pec.getPlafondAnnuel().subtract(assurance.plafondConsomme(patientId, jourSoins.getYear())).max(BigDecimal.ZERO)
                : null;
        CalculRemboursement.Resultat calcul = CalculRemboursement.calculer(aCalculer, ald, plafondRestant);

        String numero = String.format("FS-%d-%06d", maintenant.atZoneSameInstant(assurance.zone()).getYear(),
                feuilles.prochainNumero());
        FeuilleDeSoins feuille = new FeuilleDeSoins(numero, affiliation.getPatient(), medecin,
                affiliation.getNumeroAffilie(), maintenant, dateSoins, affiliation.getFiliere(), calcul.montantTotal(),
                calcul.partCnam(), calcul.partPatient(), calcul.plafondRestantApres(), demande.referenceExterne());
        for (CalculRemboursement.LigneCalculee l : calcul.lignes()) {
            CalculRemboursement.LigneDemandee d = l.demande();
            feuille.ajouterLigne(new LigneFeuille(d.codeActe(), d.libelle(), d.lettreCle(), d.coefficient(),
                    d.valeurLettre(), d.quantite(), l.montant(), l.taux(), l.motif(), l.partCnam(), l.partPatient()));
        }
        feuille.certifier(Certification.empreinte(contenuCanonique(feuille)));
        feuilles.save(feuille);
        journal.info("Feuille {} émise pour {} : total {} TND, part CNAM {}, part patient {}",
                numero, patientId, calcul.montantTotal(), calcul.partCnam(), calcul.partPatient());
        return versFeuilleEmise(feuille);
    }

    /** Représentation canonique et stable de la feuille, base de l'empreinte SHA-256. */
    static String contenuCanonique(FeuilleDeSoins f) {
        String lignes = f.getLignes().stream()
                .map(l -> String.join(";", l.getCodeActe(), String.valueOf(l.getQuantite()),
                        l.getMontant().toPlainString(), l.getTaux().toPlainString(),
                        l.getPartCnam().toPlainString(), l.getPartPatient().toPlainString()))
                .collect(Collectors.joining(","));
        return String.join("|", f.getNumero(), f.getNumeroAffilie(), f.getPatient().getIdentifiant(),
                f.getMedecin().getIdentifiant(), DateTimeFormatter.ISO_INSTANT.format(f.getDateSoins()),
                f.getFiliere().name(), lignes, f.getMontantTotal().toPlainString(),
                f.getPartCnam().toPlainString(), f.getPartPatient().toPlainString());
    }

    private static FeuilleEmise versFeuilleEmise(FeuilleDeSoins f) {
        List<LigneEmise> lignes = f.getLignes().stream()
                .map(l -> new LigneEmise(l.getCodeActe(), l.getLibelle(), l.getLettreCle(), l.getCoefficient(),
                        l.getValeurLettre(), l.getQuantite(), l.getMontant(), l.getTaux(), l.getMotifTaux(),
                        l.getPartCnam(), l.getPartPatient()))
                .toList();
        return new FeuilleEmise(f.getNumero(), f.getDateEmission(), f.getDateSoins(), f.getPatient().getIdentifiant(),
                f.getNumeroAffilie(), f.getFiliere(), f.getMedecin().getIdentifiant(), lignes, f.getMontantTotal(),
                f.getPartCnam(), f.getPartPatient(), f.getPlafondRestantApres(), f.getReferenceExterne(),
                f.getEmpreinte());
    }
}
