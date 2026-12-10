package com.smarthealthcare.dpi.domaine;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

/** Médecin connu de l'assurance (identifiant partagé : M001…). */
@Entity
@Table(name = "medecin")
public class Medecin {

    @Id
    private String identifiant;

    @Column(nullable = false)
    private String nom;

    @Column(nullable = false)
    private String prenom;

    @Column(nullable = false)
    private String specialite;

    @Column(nullable = false)
    private boolean conventionne;

    protected Medecin() {
    }

    public String getIdentifiant() { return identifiant; }
    public String getNom() { return nom; }
    public String getPrenom() { return prenom; }
    public String getSpecialite() { return specialite; }
    public boolean isConventionne() { return conventionne; }
}
