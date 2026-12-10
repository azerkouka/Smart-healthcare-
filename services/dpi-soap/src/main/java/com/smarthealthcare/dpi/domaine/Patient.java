package com.smarthealthcare.dpi.domaine;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.OneToMany;
import jakarta.persistence.OrderBy;
import jakarta.persistence.Table;

import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;

/** Vue administrative du patient dans le DPI (état civil de référence). */
@Entity
@Table(name = "patient")
public class Patient {

    /** Identifiant unique patient (IUP) partagé par la plateforme : P001… */
    @Id
    private String identifiant;

    @Column(nullable = false)
    private String nom;

    @Column(nullable = false)
    private String prenom;

    @Column(name = "date_naissance", nullable = false)
    private LocalDate dateNaissance;

    @Column(nullable = false, length = 1)
    private String sexe;

    @OneToMany(mappedBy = "patient")
    @OrderBy("dateDebut")
    private List<AffectionLongueDuree> affectionsLongueDuree = new ArrayList<>();

    protected Patient() {
    }

    /** Affections longue durée en cours à la date donnée. */
    public boolean aUneAldActive(LocalDate date) {
        return affectionsLongueDuree.stream().anyMatch(a -> a.estActive(date));
    }

    public String getIdentifiant() { return identifiant; }
    public String getNom() { return nom; }
    public String getPrenom() { return prenom; }
    public LocalDate getDateNaissance() { return dateNaissance; }
    public String getSexe() { return sexe; }
    public List<AffectionLongueDuree> getAffectionsLongueDuree() { return affectionsLongueDuree; }
}
