package com.smarthealthcare.dpi.metier;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HexFormat;

/**
 * Certification simulée des documents émis : empreinte SHA-256 d'une représentation
 * canonique du contenu. Toute modification d'un montant, d'un acte ou d'une date
 * change l'empreinte, ce qui rend une altération détectable.
 * (Dans un vrai SI, on signerait avec un certificat X.509, par exemple via XML-DSig.)
 */
public final class Certification {

    public static final String EMETTEUR = "CNAM - Simulateur DPI Smart Healthcare";
    public static final String ALGORITHME = "SHA-256";

    private Certification() {
    }

    public static String empreinte(String contenuCanonique) {
        try {
            byte[] hash = MessageDigest.getInstance(ALGORITHME).digest(contenuCanonique.getBytes(StandardCharsets.UTF_8));
            return HexFormat.of().formatHex(hash);
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-256 indisponible", e);
        }
    }
}
