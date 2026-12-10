package com.smarthealthcare.dpi.domaine;

/** État des droits de l'assuré auprès de la CNAM. */
public enum StatutDroits {
    OUVERTS,
    /** Par exemple : cotisations impayées. */
    FERMES,
    /** Suspension administrative temporaire. */
    SUSPENDUS
}
