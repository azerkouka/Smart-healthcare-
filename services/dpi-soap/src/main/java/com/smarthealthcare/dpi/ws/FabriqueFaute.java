package com.smarthealthcare.dpi.ws;

import com.smarthealthcare.dpi.ws.generated.CodeErreur;
import com.smarthealthcare.dpi.ws.generated.ErreurMetier;
import com.smarthealthcare.dpi.ws.generated.StatutDroits;
import jakarta.xml.bind.JAXBContext;
import jakarta.xml.bind.JAXBException;
import org.springframework.stereotype.Component;
import org.springframework.ws.context.MessageContext;
import org.springframework.ws.soap.SoapBody;
import org.springframework.ws.soap.SoapFault;
import org.springframework.ws.soap.SoapMessage;

import java.time.OffsetDateTime;
import java.util.Locale;

/**
 * Construit les SOAP Faults de la plateforme : un faultstring lisible et un détail
 * dpi:ErreurMetier typé (conforme au XSD), exploitable par le client sans analyser le texte.
 *  - erreurs métier et requêtes invalides : faultcode Client (la requête est en cause) ;
 *  - erreurs inattendues : faultcode Server (le service est en cause, un retry peut réussir).
 */
@Component
public class FabriqueFaute {

    private final JAXBContext contexteJaxb;

    public FabriqueFaute() throws JAXBException {
        this.contexteJaxb = JAXBContext.newInstance(ErreurMetier.class);
    }

    public void fauteClient(MessageContext contexte, com.smarthealthcare.dpi.domaine.CodeErreur code, String message,
                            String identifiantPatient, String codeActe,
                            com.smarthealthcare.dpi.domaine.StatutDroits statutDroits) {
        SoapBody corps = corpsVide(contexte);
        SoapFault faute = corps.addClientOrSenderFault(message, Locale.FRENCH);
        ErreurMetier detail = new ErreurMetier();
        detail.setCode(CodeErreur.fromValue(code.name()));
        detail.setMessage(message);
        if (statutDroits != null) {
            detail.setStatutDroits(StatutDroits.fromValue(statutDroits.name()));
        }
        detail.setIdentifiantPatient(identifiantPatient);
        detail.setCodeActe(codeActe);
        detail.setHorodatage(ConversionsXml.dateHeure(OffsetDateTime.now()));
        try {
            contexteJaxb.createMarshaller().marshal(detail, faute.addFaultDetail().getResult());
        } catch (JAXBException e) {
            throw new IllegalStateException("Impossible de sérialiser le détail du fault", e);
        }
    }

    public void fauteServeur(MessageContext contexte, String message) {
        corpsVide(contexte).addServerOrReceiverFault(message, Locale.FRENCH);
    }

    private static SoapBody corpsVide(MessageContext contexte) {
        // Si une réponse avait déjà été commencée, on la remplace par le fault
        contexte.clearResponse();
        return ((SoapMessage) contexte.getResponse()).getSoapBody();
    }
}
