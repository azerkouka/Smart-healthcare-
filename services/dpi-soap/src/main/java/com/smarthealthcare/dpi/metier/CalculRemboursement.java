package com.smarthealthcare.dpi.metier;

import com.smarthealthcare.dpi.domaine.LettreCle;
import com.smarthealthcare.dpi.domaine.MotifTaux;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.util.ArrayList;
import java.util.List;

/**
 * Calcul du remboursement CNAM : logique pure, sans base de données ni Spring,
 * donc entièrement testable unitairement.
 *
 * <ol>
 *   <li>montant = coefficient × valeur de la lettre-clé × quantité (arrondi au millime) ;</li>
 *   <li>patient en ALD : taux 100 %, montant hors plafond ;</li>
 *   <li>sinon : part CNAM = min(montant × taux, plafond restant), le plafond étant consommé
 *       ligne après ligne, dans l'ordre de la feuille ;</li>
 *   <li>part patient (ticket modérateur) = montant − part CNAM.</li>
 * </ol>
 */
public final class CalculRemboursement {

    public static final BigDecimal CENT = new BigDecimal("100");
    private static final int MILLIMES = 3;

    private CalculRemboursement() {
    }

    /** Une ligne à calculer, avec le taux de la prise en charge pour sa lettre-clé. */
    public record LigneDemandee(String codeActe, String libelle, LettreCle lettreCle, BigDecimal coefficient,
                                BigDecimal valeurLettre, int quantite, BigDecimal tauxPriseEnCharge) {
    }

    public record LigneCalculee(LigneDemandee demande, BigDecimal montant, BigDecimal taux, MotifTaux motif,
                                BigDecimal partCnam, BigDecimal partPatient) {
    }

    /**
     * @param plafondRestantApres null si la prise en charge n'a pas de plafond
     */
    public record Resultat(List<LigneCalculee> lignes, BigDecimal montantTotal, BigDecimal partCnam,
                           BigDecimal partPatient, BigDecimal plafondRestantApres) {
    }

    /**
     * @param ald            le patient a une affection longue durée active
     * @param plafondRestant reste du plafond annuel ; null si la prise en charge n'a pas de plafond
     */
    public static Resultat calculer(List<LigneDemandee> demandes, boolean ald, BigDecimal plafondRestant) {
        if (demandes == null || demandes.isEmpty()) {
            throw new IllegalArgumentException("au moins un acte est requis");
        }
        BigDecimal restant = plafondRestant == null ? null : plafondRestant.max(BigDecimal.ZERO);
        List<LigneCalculee> lignes = new ArrayList<>();
        BigDecimal total = zero(), totalCnam = zero();

        for (LigneDemandee d : demandes) {
            if (d.quantite() <= 0) {
                throw new IllegalArgumentException("quantité invalide : " + d.quantite());
            }
            BigDecimal montant = millimes(d.coefficient().multiply(d.valeurLettre()).multiply(BigDecimal.valueOf(d.quantite())));
            BigDecimal taux;
            MotifTaux motif;
            BigDecimal partCnam;
            if (ald) {
                taux = CENT.setScale(2);
                motif = MotifTaux.ALD;
                partCnam = montant;                                  // 100 %, sans toucher au plafond
            } else {
                taux = d.tauxPriseEnCharge().setScale(2, RoundingMode.HALF_UP);
                motif = MotifTaux.STANDARD;
                BigDecimal brut = millimes(montant.multiply(taux).divide(CENT));
                if (restant != null) {
                    partCnam = brut.min(restant);
                    restant = restant.subtract(partCnam);
                } else {
                    partCnam = brut;
                }
            }
            BigDecimal partPatient = montant.subtract(partCnam);
            lignes.add(new LigneCalculee(d, montant, taux, motif, partCnam, partPatient));
            total = total.add(montant);
            totalCnam = totalCnam.add(partCnam);
        }
        return new Resultat(List.copyOf(lignes), total, totalCnam, total.subtract(totalCnam),
                restant == null ? null : millimes(restant));
    }

    static BigDecimal millimes(BigDecimal valeur) {
        return valeur.setScale(MILLIMES, RoundingMode.HALF_UP);
    }

    private static BigDecimal zero() {
        return BigDecimal.ZERO.setScale(MILLIMES);
    }
}
