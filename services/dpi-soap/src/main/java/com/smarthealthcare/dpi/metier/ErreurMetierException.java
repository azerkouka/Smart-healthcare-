package com.smarthealthcare.dpi.metier;

import com.smarthealthcare.dpi.domaine.CodeErreur;
import com.smarthealthcare.dpi.domaine.StatutDroits;

/**
 * Refus métier. Il est converti en SOAP Fault (faultcode Client) avec un détail
 * dpi:ErreurMetier typé, ce qui permet au consommateur d'agir selon le code.
 */
public class ErreurMetierException extends RuntimeException {

    private final CodeErreur code;
    private final String identifiantPatient;
    private final String codeActe;
    private final StatutDroits statutDroits;

    public ErreurMetierException(CodeErreur code, String message, String identifiantPatient, String codeActe,
                                 StatutDroits statutDroits) {
        super(message);
        this.code = code;
        this.identifiantPatient = identifiantPatient;
        this.codeActe = codeActe;
        this.statutDroits = statutDroits;
    }

    public ErreurMetierException(CodeErreur code, String message, String identifiantPatient, String codeActe) {
        this(code, message, identifiantPatient, codeActe, null);
    }

    public ErreurMetierException(CodeErreur code, String message) {
        this(code, message, null, null, null);
    }

    public CodeErreur getCode() { return code; }
    public String getIdentifiantPatient() { return identifiantPatient; }
    public String getCodeActe() { return codeActe; }
    public StatutDroits getStatutDroits() { return statutDroits; }
}
