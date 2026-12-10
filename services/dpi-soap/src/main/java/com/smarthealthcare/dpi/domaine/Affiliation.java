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
import jakarta.persistence.OneToOne;
import jakarta.persistence.Table;

import java.time.LocalDate;

/** Affiliation CNAM d'un patient : numéro d'affilié, filière, prise en charge et état des droits. */
@Entity
@Table(name = "affiliation")
public class Affiliation {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @OneToOne(fetch = FetchType.LAZY, optional = false)
    @JoinColumn(name = "patient_id", unique = true)
    private Patient patient;

    /** Format 12345678/00 : matricule de l'assuré social / rang de l'ayant droit. */
    @Column(name = "numero_affilie", nullable = false, unique = true)
    private String numeroAffilie;

    @Enumerated(EnumType.STRING)
    @Column(nullable = false)
    private Filiere filiere;

    @ManyToOne(fetch = FetchType.LAZY, optional = false)
    @JoinColumn(name = "code_prise_en_charge")
    private PriseEnCharge priseEnCharge;

    @Enumerated(EnumType.STRING)
    @Column(name = "statut_droits", nullable = false)
    private StatutDroits statutDroits;

    @Column(name = "date_fin_droits", nullable = false)
    private LocalDate dateFinDroits;

    protected Affiliation() {
    }

    /** Les droits sont ouverts si le statut est OUVERTS et que la date de fin n'est pas dépassée. */
    public boolean droitsOuverts(LocalDate date) {
        return statutDroits == StatutDroits.OUVERTS && !date.isAfter(dateFinDroits);
    }

    public Patient getPatient() { return patient; }
    public String getNumeroAffilie() { return numeroAffilie; }
    public Filiere getFiliere() { return filiere; }
    public PriseEnCharge getPriseEnCharge() { return priseEnCharge; }
    public StatutDroits getStatutDroits() { return statutDroits; }
    public LocalDate getDateFinDroits() { return dateFinDroits; }
}
