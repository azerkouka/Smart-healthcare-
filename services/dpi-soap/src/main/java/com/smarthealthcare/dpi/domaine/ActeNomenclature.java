package com.smarthealthcare.dpi.domaine;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.math.BigDecimal;
import java.math.RoundingMode;

/** Acte du catalogue conventionnel, coté en lettre-clé × coefficient. */
@Entity
@Table(name = "acte_nomenclature")
public class ActeNomenclature {

    @Id
    private String code;

    @Column(nullable = false)
    private String libelle;

    @Enumerated(EnumType.STRING)
    @Column(name = "lettre_cle", nullable = false)
    private LettreCle lettreCle;

    @Column(nullable = false)
    private BigDecimal coefficient;

    /** Valeur monétaire de la lettre-clé, en TND. */
    @Column(name = "valeur_lettre", nullable = false)
    private BigDecimal valeurLettre;

    protected ActeNomenclature() {
    }

    /** Tarif conventionnel unitaire = coefficient × valeur de la lettre-clé. */
    public BigDecimal tarifConventionnel() {
        return coefficient.multiply(valeurLettre).setScale(3, RoundingMode.HALF_UP);
    }

    public String getCode() { return code; }
    public String getLibelle() { return libelle; }
    public LettreCle getLettreCle() { return lettreCle; }
    public BigDecimal getCoefficient() { return coefficient; }
    public BigDecimal getValeurLettre() { return valeurLettre; }
}
