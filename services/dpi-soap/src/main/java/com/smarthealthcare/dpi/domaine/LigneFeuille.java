package com.smarthealthcare.dpi.domaine;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.FetchType;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.JoinColumn;
import jakarta.persistence.ManyToOne;
import jakarta.persistence.Table;

import java.math.BigDecimal;

/**
 * Ligne d'acte d'une feuille de soins. Le libellé, le coefficient et la valeur de la
 * lettre sont copiés au moment de l'émission : si la nomenclature change plus tard,
 * la feuille reste fidèle au tarif appliqué ce jour-là.
 */
@Entity
@Table(name = "ligne_feuille")
public class LigneFeuille {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @ManyToOne(fetch = FetchType.LAZY, optional = false)
    @JoinColumn(name = "numero_feuille")
    private FeuilleDeSoins feuille;

    @Column(nullable = false)
    private int ordre;

    @Column(name = "code_acte", nullable = false)
    private String codeActe;

    @Column(nullable = false)
    private String libelle;

    @Enumerated(EnumType.STRING)
    @Column(name = "lettre_cle", nullable = false)
    private LettreCle lettreCle;

    @Column(nullable = false)
    private BigDecimal coefficient;

    @Column(name = "valeur_lettre", nullable = false)
    private BigDecimal valeurLettre;

    @Column(nullable = false)
    private int quantite;

    @Column(nullable = false)
    private BigDecimal montant;

    @Column(nullable = false)
    private BigDecimal taux;

    @Enumerated(EnumType.STRING)
    @Column(name = "motif_taux", nullable = false)
    private MotifTaux motifTaux;

    @Column(name = "part_cnam", nullable = false)
    private BigDecimal partCnam;

    @Column(name = "part_patient", nullable = false)
    private BigDecimal partPatient;

    protected LigneFeuille() {
    }

    public LigneFeuille(String codeActe, String libelle, LettreCle lettreCle, BigDecimal coefficient,
                        BigDecimal valeurLettre, int quantite, BigDecimal montant, BigDecimal taux,
                        MotifTaux motifTaux, BigDecimal partCnam, BigDecimal partPatient) {
        this.codeActe = codeActe;
        this.libelle = libelle;
        this.lettreCle = lettreCle;
        this.coefficient = coefficient;
        this.valeurLettre = valeurLettre;
        this.quantite = quantite;
        this.montant = montant;
        this.taux = taux;
        this.motifTaux = motifTaux;
        this.partCnam = partCnam;
        this.partPatient = partPatient;
    }

    void rattacher(FeuilleDeSoins feuille, int ordre) {
        this.feuille = feuille;
        this.ordre = ordre;
    }

    public FeuilleDeSoins getFeuille() { return feuille; }
    public int getOrdre() { return ordre; }
    public String getCodeActe() { return codeActe; }
    public String getLibelle() { return libelle; }
    public LettreCle getLettreCle() { return lettreCle; }
    public BigDecimal getCoefficient() { return coefficient; }
    public BigDecimal getValeurLettre() { return valeurLettre; }
    public int getQuantite() { return quantite; }
    public BigDecimal getMontant() { return montant; }
    public BigDecimal getTaux() { return taux; }
    public MotifTaux getMotifTaux() { return motifTaux; }
    public BigDecimal getPartCnam() { return partCnam; }
    public BigDecimal getPartPatient() { return partPatient; }
}
