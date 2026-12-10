package com.smarthealthcare.dpi.domaine;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.FetchType;
import jakarta.persistence.Id;
import jakarta.persistence.OneToMany;
import jakarta.persistence.OrderBy;
import jakarta.persistence.Table;

import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;

/** Régime de prise en charge (garantie) : taux par lettre-clé, plafond annuel, tiers payant. */
@Entity
@Table(name = "prise_en_charge")
public class PriseEnCharge {

    @Id
    private String code;

    @Column(nullable = false)
    private String libelle;

    @Enumerated(EnumType.STRING)
    @Column(nullable = false)
    private Filiere filiere;

    @Column(name = "tiers_payant", nullable = false)
    private boolean tiersPayant;

    /** Null : pas de plafond annuel. */
    @Column(name = "plafond_annuel")
    private BigDecimal plafondAnnuel;

    @OneToMany(mappedBy = "priseEnCharge", fetch = FetchType.EAGER)
    @OrderBy("cle.lettreCle")
    private List<TauxPriseEnCharge> taux = new ArrayList<>();

    protected PriseEnCharge() {
    }

    public Optional<TauxPriseEnCharge> tauxPour(LettreCle lettreCle) {
        return taux.stream().filter(t -> t.getLettreCle() == lettreCle).findFirst();
    }

    /** Un acte est couvert si sa lettre-clé figure dans le barème avec couvert = vrai. */
    public boolean couvre(LettreCle lettreCle) {
        return tauxPour(lettreCle).map(TauxPriseEnCharge::isCouvert).orElse(false);
    }

    public boolean aUnPlafond() {
        return plafondAnnuel != null;
    }

    public String getCode() { return code; }
    public String getLibelle() { return libelle; }
    public Filiere getFiliere() { return filiere; }
    public boolean isTiersPayant() { return tiersPayant; }
    public BigDecimal getPlafondAnnuel() { return plafondAnnuel; }
    public List<TauxPriseEnCharge> getTaux() { return taux; }
}
