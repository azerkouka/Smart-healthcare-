package com.smarthealthcare.dpi.domaine;

/** Origine du taux de remboursement appliqué à une ligne d'acte. */
public enum MotifTaux {
    /** Taux de la prise en charge (80 % ou 50 %), soumis au plafond annuel. */
    STANDARD,
    /** Affection longue durée : 100 %, hors plafond. */
    ALD
}
