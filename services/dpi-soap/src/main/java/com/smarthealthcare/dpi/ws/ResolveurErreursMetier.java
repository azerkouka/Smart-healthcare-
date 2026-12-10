package com.smarthealthcare.dpi.ws;

import com.smarthealthcare.dpi.metier.ErreurMetierException;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.core.Ordered;
import org.springframework.stereotype.Component;
import org.springframework.ws.context.MessageContext;
import org.springframework.ws.server.EndpointExceptionResolver;

/** Convertit toute exception levée par un endpoint en SOAP Fault (jamais de trace Java renvoyée au client). */
@Component
public class ResolveurErreursMetier implements EndpointExceptionResolver, Ordered {

    private static final Logger journal = LoggerFactory.getLogger(ResolveurErreursMetier.class);

    private final FabriqueFaute fabriqueFaute;

    public ResolveurErreursMetier(FabriqueFaute fabriqueFaute) {
        this.fabriqueFaute = fabriqueFaute;
    }

    @Override
    public boolean resolveException(MessageContext contexte, Object endpoint, Exception ex) {
        if (ex instanceof ErreurMetierException e) {
            journal.warn("Refus métier {} : {}", e.getCode(), e.getMessage());
            fabriqueFaute.fauteClient(contexte, e.getCode(), e.getMessage(), e.getIdentifiantPatient(),
                    e.getCodeActe(), e.getStatutDroits());
        } else {
            journal.error("Erreur inattendue dans le service DPI", ex);
            fabriqueFaute.fauteServeur(contexte, "Erreur interne du service DPI, réessayez plus tard");
        }
        return true;
    }

    @Override
    public int getOrder() {
        return Ordered.HIGHEST_PRECEDENCE;
    }
}
