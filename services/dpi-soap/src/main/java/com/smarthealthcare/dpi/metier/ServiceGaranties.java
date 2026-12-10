package com.smarthealthcare.dpi.metier;

import com.smarthealthcare.dpi.depot.PriseEnChargeDepot;
import com.smarthealthcare.dpi.domaine.CodeErreur;
import com.smarthealthcare.dpi.domaine.Filiere;
import com.smarthealthcare.dpi.domaine.LettreCle;
import com.smarthealthcare.dpi.domaine.PriseEnCharge;
import com.smarthealthcare.dpi.domaine.TauxPriseEnCharge;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;

/**
 * Opération SOAP comparerGaranties : différences de couverture entre deux régimes de
 * prise en charge. Cas d'usage : un assuré CNAM choisit sa filière chaque année et veut
 * savoir ce qu'il gagne ou perd en changeant.
 */
@Service
@Transactional(readOnly = true)
public class ServiceGaranties {

    private final PriseEnChargeDepot prisesEnCharge;

    public ServiceGaranties(PriseEnChargeDepot prisesEnCharge) {
        this.prisesEnCharge = prisesEnCharge;
    }

    public enum Avantage { A, B, EGAL }

    public record TauxLettre(LettreCle lettreCle, boolean couvert, BigDecimal taux) {
    }

    public record Garantie(String code, String libelle, Filiere filiere, boolean tiersPayant,
                           BigDecimal plafondAnnuel, List<TauxLettre> taux) {
    }

    public record Difference(String critere, LettreCle lettreCle, String valeurA, String valeurB, Avantage avantage) {
    }

    public record Comparaison(Garantie garantieA, Garantie garantieB, List<Difference> differences) {
    }

    public Comparaison comparer(String codeA, String codeB) {
        PriseEnCharge a = charger(codeA);
        PriseEnCharge b = charger(codeB);
        List<Difference> differences = new ArrayList<>();

        if (a.isTiersPayant() != b.isTiersPayant()) {
            differences.add(new Difference("TIERS_PAYANT", null, ouiNon(a.isTiersPayant()), ouiNon(b.isTiersPayant()),
                    a.isTiersPayant() ? Avantage.A : Avantage.B));
        }
        if (!memePlafond(a.getPlafondAnnuel(), b.getPlafondAnnuel())) {
            differences.add(new Difference("PLAFOND_ANNUEL", null, plafond(a.getPlafondAnnuel()),
                    plafond(b.getPlafondAnnuel()), meilleurPlafond(a.getPlafondAnnuel(), b.getPlafondAnnuel())));
        }
        for (LettreCle lettre : LettreCle.values()) {
            Optional<TauxPriseEnCharge> ta = a.tauxPour(lettre), tb = b.tauxPour(lettre);
            boolean ca = ta.map(TauxPriseEnCharge::isCouvert).orElse(false);
            boolean cb = tb.map(TauxPriseEnCharge::isCouvert).orElse(false);
            if (ca != cb) {
                differences.add(new Difference("COUVERTURE", lettre, couvert(ca), couvert(cb), ca ? Avantage.A : Avantage.B));
            } else if (ca) {
                BigDecimal xa = ta.get().getTaux(), xb = tb.get().getTaux();
                int cmp = xa.compareTo(xb);
                if (cmp != 0) {
                    differences.add(new Difference("TAUX", lettre, pourcentage(xa), pourcentage(xb),
                            cmp > 0 ? Avantage.A : Avantage.B));
                }
            }
        }
        return new Comparaison(versGarantie(a), versGarantie(b), differences);
    }

    private PriseEnCharge charger(String code) {
        return prisesEnCharge.findById(code).orElseThrow(() -> new ErreurMetierException(
                CodeErreur.PRISE_EN_CHARGE_INCONNUE, "Prise en charge inconnue : " + code));
    }

    private static Garantie versGarantie(PriseEnCharge p) {
        return new Garantie(p.getCode(), p.getLibelle(), p.getFiliere(), p.isTiersPayant(), p.getPlafondAnnuel(),
                p.getTaux().stream().map(t -> new TauxLettre(t.getLettreCle(), t.isCouvert(), t.getTaux())).toList());
    }

    private static boolean memePlafond(BigDecimal a, BigDecimal b) {
        return a == null ? b == null : b != null && a.compareTo(b) == 0;
    }

    /** L'absence de plafond est le meilleur cas ; sinon, le plafond le plus élevé l'emporte. */
    private static Avantage meilleurPlafond(BigDecimal a, BigDecimal b) {
        if (a == null) return Avantage.A;
        if (b == null) return Avantage.B;
        return a.compareTo(b) > 0 ? Avantage.A : Avantage.B;
    }

    private static String ouiNon(boolean v) { return v ? "oui" : "non"; }
    private static String couvert(boolean v) { return v ? "couvert" : "non couvert"; }
    private static String plafond(BigDecimal p) { return p == null ? "sans plafond" : p.toPlainString() + " TND"; }
    private static String pourcentage(BigDecimal t) { return t.stripTrailingZeros().toPlainString() + " %"; }
}
