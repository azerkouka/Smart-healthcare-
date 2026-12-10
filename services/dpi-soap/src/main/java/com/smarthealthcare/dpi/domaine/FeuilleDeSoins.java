package com.smarthealthcare.dpi.domaine;

import jakarta.persistence.CascadeType;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.FetchType;
import jakarta.persistence.Id;
import jakarta.persistence.JoinColumn;
import jakarta.persistence.ManyToOne;
import jakarta.persistence.OneToMany;
import jakarta.persistence.OrderBy;
import jakarta.persistence.PostLoad;
import jakarta.persistence.PostPersist;
import jakarta.persistence.Table;
import jakarta.persistence.Transient;
import org.springframework.data.domain.Persistable;

import java.math.BigDecimal;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.List;

/**
 * Feuille de soins émise et certifiée. Une fois émise, elle n'est plus modifiable
 * (aucun setter public) : c'est un document comptable.
 */
@Entity
@Table(name = "feuille_de_soins")
public class FeuilleDeSoins implements Persistable<String> {

    /** Numéro attribué par le service : FS-AAAA-NNNNNN. */
    @Id
    private String numero;

    @ManyToOne(fetch = FetchType.LAZY, optional = false)
    @JoinColumn(name = "patient_id")
    private Patient patient;

    @ManyToOne(fetch = FetchType.LAZY, optional = false)
    @JoinColumn(name = "medecin_id")
    private Medecin medecin;

    @Column(name = "numero_affilie", nullable = false)
    private String numeroAffilie;

    @Column(name = "date_emission", nullable = false)
    private OffsetDateTime dateEmission;

    @Column(name = "date_soins", nullable = false)
    private OffsetDateTime dateSoins;

    @Enumerated(EnumType.STRING)
    @Column(nullable = false)
    private Filiere filiere;

    @Column(name = "montant_total", nullable = false)
    private BigDecimal montantTotal;

    @Column(name = "part_cnam", nullable = false)
    private BigDecimal partCnam;

    @Column(name = "part_patient", nullable = false)
    private BigDecimal partPatient;

    @Column(name = "plafond_restant_apres")
    private BigDecimal plafondRestantApres;

    @Column(name = "reference_externe", unique = true)
    private String referenceExterne;

    @Column(nullable = false)
    private String empreinte;

    @OneToMany(mappedBy = "feuille", cascade = CascadeType.ALL, orphanRemoval = true)
    @OrderBy("ordre")
    private List<LigneFeuille> lignes = new ArrayList<>();

    @Transient
    private boolean nouvelle = true;

    protected FeuilleDeSoins() {
    }

    public FeuilleDeSoins(String numero, Patient patient, Medecin medecin, String numeroAffilie,
                          OffsetDateTime dateEmission, OffsetDateTime dateSoins, Filiere filiere,
                          BigDecimal montantTotal, BigDecimal partCnam, BigDecimal partPatient,
                          BigDecimal plafondRestantApres, String referenceExterne) {
        this.numero = numero;
        this.patient = patient;
        this.medecin = medecin;
        this.numeroAffilie = numeroAffilie;
        this.dateEmission = dateEmission;
        this.dateSoins = dateSoins;
        this.filiere = filiere;
        this.montantTotal = montantTotal;
        this.partCnam = partCnam;
        this.partPatient = partPatient;
        this.plafondRestantApres = plafondRestantApres;
        this.referenceExterne = referenceExterne;
    }

    public void ajouterLigne(LigneFeuille ligne) {
        ligne.rattacher(this, lignes.size() + 1);
        lignes.add(ligne);
    }

    /** L'empreinte est calculée une fois toutes les lignes ajoutées, juste avant l'enregistrement. */
    public void certifier(String empreinte) {
        this.empreinte = empreinte;
    }

    // Numéro attribué par l'application : on indique à Spring Data si l'entité est nouvelle,
    // sinon save() ferait un merge (SELECT inutile) au lieu d'un persist.
    @Override
    public String getId() { return numero; }

    @Override
    public boolean isNew() { return nouvelle; }

    @PostLoad
    @PostPersist
    void marquerExistante() { this.nouvelle = false; }

    public String getNumero() { return numero; }
    public Patient getPatient() { return patient; }
    public Medecin getMedecin() { return medecin; }
    public String getNumeroAffilie() { return numeroAffilie; }
    public OffsetDateTime getDateEmission() { return dateEmission; }
    public OffsetDateTime getDateSoins() { return dateSoins; }
    public Filiere getFiliere() { return filiere; }
    public BigDecimal getMontantTotal() { return montantTotal; }
    public BigDecimal getPartCnam() { return partCnam; }
    public BigDecimal getPartPatient() { return partPatient; }
    public BigDecimal getPlafondRestantApres() { return plafondRestantApres; }
    public String getReferenceExterne() { return referenceExterne; }
    public String getEmpreinte() { return empreinte; }
    public List<LigneFeuille> getLignes() { return lignes; }
}
