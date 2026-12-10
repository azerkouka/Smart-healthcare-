package com.smarthealthcare.dpi.domaine;

/** Codes d'erreur métier renvoyés dans le détail des SOAP Faults. */
public enum CodeErreur {
    PATIENT_INCONNU,
    DROITS_FERMES,
    ACTE_NON_COUVERT,
    ACTE_INCONNU,
    MEDECIN_INCONNU,
    PRISE_EN_CHARGE_INCONNUE,
    PERIODE_INVALIDE,
    REQUETE_INVALIDE
}
