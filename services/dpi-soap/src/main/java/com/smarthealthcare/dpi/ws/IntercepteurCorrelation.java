package com.smarthealthcare.dpi.ws;

import com.smarthealthcare.dpi.ws.generated.Correlation;
import jakarta.xml.bind.JAXBContext;
import jakarta.xml.bind.JAXBException;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.slf4j.MDC;
import org.springframework.ws.context.MessageContext;
import org.springframework.ws.server.EndpointInterceptor;
import org.springframework.ws.soap.SoapHeader;
import org.springframework.ws.soap.SoapHeaderElement;
import org.springframework.ws.soap.SoapMessage;

import javax.xml.namespace.QName;
import java.util.Iterator;

/**
 * Lit l'en-tête SOAP dpi:Correlation propagé par l'orchestrateur, place le correlationId
 * dans le MDC (il apparaît donc dans chaque ligne de log JSON) et le renvoie dans l'en-tête
 * de la réponse. On peut ainsi suivre un workflow de bout en bout à travers les services.
 */
public class IntercepteurCorrelation implements EndpointInterceptor {

    static final QName EN_TETE = new QName(DossierPatientEndpoint.NS, "Correlation");
    private static final String CLE_MDC = "correlationId";
    private static final String ATTRIBUT = "dpi.correlation";
    private static final Logger journal = LoggerFactory.getLogger(IntercepteurCorrelation.class);

    private final JAXBContext contexteJaxb;

    public IntercepteurCorrelation() {
        try {
            this.contexteJaxb = JAXBContext.newInstance(Correlation.class);
        } catch (JAXBException e) {
            throw new IllegalStateException(e);
        }
    }

    @Override
    public boolean handleRequest(MessageContext contexte, Object endpoint) throws Exception {
        SoapHeader enTete = ((SoapMessage) contexte.getRequest()).getSoapHeader();
        if (enTete != null) {
            Iterator<SoapHeaderElement> elements = enTete.examineHeaderElements(EN_TETE);
            if (elements.hasNext()) {
                Correlation correlation = (Correlation) contexteJaxb.createUnmarshaller().unmarshal(elements.next().getSource());
                contexte.setProperty(ATTRIBUT, correlation);
                MDC.put(CLE_MDC, correlation.getCorrelationId());
                journal.debug("Requête corrélée {} (émetteur {})", correlation.getCorrelationId(), correlation.getEmetteur());
            }
        }
        return true;
    }

    @Override
    public boolean handleResponse(MessageContext contexte, Object endpoint) throws Exception {
        renvoyerEnTete(contexte);
        return true;
    }

    @Override
    public boolean handleFault(MessageContext contexte, Object endpoint) throws Exception {
        renvoyerEnTete(contexte);
        return true;
    }

    @Override
    public void afterCompletion(MessageContext contexte, Object endpoint, Exception ex) {
        MDC.remove(CLE_MDC);
    }

    private void renvoyerEnTete(MessageContext contexte) throws JAXBException {
        Object correlation = contexte.getProperty(ATTRIBUT);
        if (correlation != null && contexte.hasResponse()) {
            // JAXB écrit l'élément racine <dpi:Correlation> lui-même, directement dans l'en-tête
            SoapHeader enTete = ((SoapMessage) contexte.getResponse()).getSoapHeader();
            contexteJaxb.createMarshaller().marshal(correlation, enTete.getResult());
        }
    }
}
