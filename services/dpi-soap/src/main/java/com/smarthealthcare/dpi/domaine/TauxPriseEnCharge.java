package com.smarthealthcare.dpi.domaine;

import jakarta.persistence.Column;
import jakarta.persistence.Embeddable;
import jakarta.persistence.EmbeddedId;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.FetchType;
import jakarta.persistence.JoinColumn;
import jakarta.persistence.ManyToOne;
import jakarta.persistence.MapsId;
import jakarta.persistence.Table;

import java.io.Serializable;
import java.math.BigDecimal;
import java.util.Objects;

/** Taux de remboursement d'une lettre-clé dans une prise en charge. */
@Entity
@Table(name = "taux_prise_en_charge")
public class TauxPriseEnCharge {

    @EmbeddedId
    private Cle cle;

    @MapsId("codePriseEnCharge")
    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "code_prise_en_charge")
    private PriseEnCharge priseEnCharge;

    @Column(nullable = false)
    private boolean couvert;

    /** Pourcentage de 0 à 100. */
    @Column(nullable = false)
    private BigDecimal taux;

    protected TauxPriseEnCharge() {
    }

    public LettreCle getLettreCle() { return cle.lettreCle; }
    public boolean isCouvert() { return couvert; }
    public BigDecimal getTaux() { return taux; }

    @Embeddable
    public static class Cle implements Serializable {
        @Column(name = "code_prise_en_charge")
        private String codePriseEnCharge;

        @Enumerated(EnumType.STRING)
        @Column(name = "lettre_cle")
        private LettreCle lettreCle;

        protected Cle() {
        }

        @Override
        public boolean equals(Object o) {
            return o instanceof Cle c && Objects.equals(codePriseEnCharge, c.codePriseEnCharge) && lettreCle == c.lettreCle;
        }

        @Override
        public int hashCode() {
            return Objects.hash(codePriseEnCharge, lettreCle);
        }
    }
}
