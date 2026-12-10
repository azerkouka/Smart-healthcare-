package com.smarthealthcare.dpi.domaine;

/** Filière de soins choisie par l'assuré CNAM (noms identiques à l'énumération du XSD). */
public enum Filiere {
    /** Soins dans les structures publiques, ticket modérateur. */
    PUBLIQUE,
    /** Médecin de famille dans le privé, tiers payant. */
    PRIVEE,
    /** Avance des frais, puis remboursement. */
    REMBOURSEMENT
}
