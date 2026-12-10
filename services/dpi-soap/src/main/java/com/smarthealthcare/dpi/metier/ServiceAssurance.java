package com.smarthealthcare.dpi.metier;

import com.smarthealthcare.dpi.depot.ActeNomenclatureDepot;
import com.smarthealthcare.dpi.depot.AffiliationDepot;
import com.smarthealthcare.dpi.depot.FeuilleDeSoinsDepot;
import com.smarthealthcare.dpi.domaine.ActeNomenclature;
import com.smarthealthcare.dpi.domaine.Affiliation;
import com.smarthealthcare.dpi.domaine.CodeErreur;
import com.smarthealthcare.dpi.domaine.Filiere;
import com.smarthealthcare.dpi.domaine.MotifTaux;
import com.smarthealthcare.dpi.domaine.PriseEnCharge;
import com.smarthealthcare.dpi.domaine.StatutDroits;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.math.BigDecimal;
import java.time.Clock;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.time.ZoneId;

/**
 * Règles d'assurance partagées : droits, couverture des actes, plafond annuel.
 * Opération SOAP associée : verifierDroitsCNAM.
 */
@Service
@Transactional(readOnly = true)
public class ServiceAssurance {

    private final AffiliationDepot affiliations;
    private final ActeNomenclatureDepot actes;
    private final FeuilleDeSoinsDepot feuilles;
    private final Clock horloge;

    public ServiceAssurance(AffiliationDepot affiliations, ActeNomenclatureDepot actes,
                            FeuilleDeSoinsDepot feuilles, Clock horloge) {
        this.affiliations = affiliations;
        this.actes = actes;
        this.feuilles = feuilles;
        this.horloge = horloge;
    }

    /** Réponse de verifierDroitsCNAM (plafond* null si la prise en charge n'a pas de plafond). */
    public record ResultatVerification(String patientId, String numeroAffilie, Filiere filiere,
                                       String codePriseEnCharge, LocalDate dateFinDroits,
                                       String codeActe, String libelleActe, BigDecimal tarifConventionnel,
                                       BigDecimal taux, MotifTaux motifTaux,
                                       BigDecimal plafondAnnuel, BigDecimal plafondConsomme, BigDecimal plafondRestant) {
    }

    /**
     * Ordre des contrôles : patient connu, acte connu, droits ouverts, acte couvert.
     * Une requête mal formée est rejetée avant tout jugement sur les droits.
     */
    public ResultatVerification verifierDroits(String patientId, String codeActe) {
        LocalDate aujourdhui = LocalDate.now(horloge);
        Affiliation affiliation = affiliation(patientId);
        ActeNomenclature acte = acte(codeActe, patientId);
        controlerDroits(affiliation, aujourdhui);
        controlerCouverture(affiliation, acte);

        PriseEnCharge pec = affiliation.getPriseEnCharge();
        boolean ald = affiliation.getPatient().aUneAldActive(aujourdhui);
        BigDecimal taux = ald ? CalculRemboursement.CENT : pec.tauxPour(acte.getLettreCle()).orElseThrow().getTaux();

        BigDecimal consomme = null, restant = null;
        if (pec.aUnPlafond()) {
            consomme = plafondConsomme(patientId, aujourdhui.getYear());
            restant = pec.getPlafondAnnuel().subtract(consomme).max(BigDecimal.ZERO);
        }
        return new ResultatVerification(patientId, affiliation.getNumeroAffilie(), affiliation.getFiliere(),
                pec.getCode(), affiliation.getDateFinDroits(), acte.getCode(), acte.getLibelle(),
                acte.tarifConventionnel(), taux.setScale(2), ald ? MotifTaux.ALD : MotifTaux.STANDARD,
                pec.getPlafondAnnuel(), consomme, restant);
    }

    // --- Briques réutilisées par la facturation ---------------------------------------------

    public Affiliation affiliation(String patientId) {
        return affiliations.findByPatientId(patientId).orElseThrow(() -> patientInconnu(patientId));
    }

    public static ErreurMetierException patientInconnu(String patientId) {
        return new ErreurMetierException(CodeErreur.PATIENT_INCONNU,
                "Aucun assuré ne correspond à l'identifiant " + patientId, patientId, null);
    }

    public ActeNomenclature acte(String codeActe, String patientId) {
        return actes.findById(codeActe).orElseThrow(() -> new ErreurMetierException(CodeErreur.ACTE_INCONNU,
                "Acte absent de la nomenclature : " + codeActe, patientId, codeActe));
    }

    public void controlerDroits(Affiliation affiliation, LocalDate date) {
        if (!affiliation.droitsOuverts(date)) {
            String patientId = affiliation.getPatient().getIdentifiant();
            StatutDroits statut = affiliation.getStatutDroits() == StatutDroits.OUVERTS
                    ? StatutDroits.FERMES                      // droits OUVERTS mais date de fin dépassée
                    : affiliation.getStatutDroits();
            throw new ErreurMetierException(CodeErreur.DROITS_FERMES,
                    "Droits CNAM " + (statut == StatutDroits.SUSPENDUS ? "suspendus" : "fermés") + " pour l'assuré " + patientId
                            + " (fin de droits : " + affiliation.getDateFinDroits() + ")",
                    patientId, null, statut);
        }
    }

    public void controlerCouverture(Affiliation affiliation, ActeNomenclature acte) {
        PriseEnCharge pec = affiliation.getPriseEnCharge();
        if (!pec.couvre(acte.getLettreCle())) {
            throw new ErreurMetierException(CodeErreur.ACTE_NON_COUVERT,
                    "L'acte " + acte.getCode() + " (" + acte.getLibelle() + ") n'est pas couvert par la prise en charge "
                            + pec.getCode(), affiliation.getPatient().getIdentifiant(), acte.getCode());
        }
    }

    /** Somme des parts CNAM au taux STANDARD sur l'année civile (fuseau Africa/Tunis). */
    public BigDecimal plafondConsomme(String patientId, int annee) {
        return feuilles.sommePartCnam(patientId, MotifTaux.STANDARD, debutAnnee(annee), debutAnnee(annee + 1))
                .setScale(3);
    }

    public OffsetDateTime debutAnnee(int annee) {
        return LocalDate.of(annee, 1, 1).atStartOfDay(zone()).toOffsetDateTime();
    }

    public ZoneId zone() {
        return horloge.getZone();
    }
}
