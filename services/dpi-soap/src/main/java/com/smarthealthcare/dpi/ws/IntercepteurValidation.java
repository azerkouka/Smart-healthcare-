package com.smarthealthcare.dpi.ws;

import com.smarthealthcare.dpi.domaine.CodeErreur;
import org.springframework.ws.context.MessageContext;
import org.springframework.ws.soap.server.endpoint.interceptor.PayloadValidatingInterceptor;
import org.springframework.xml.xsd.XsdSchema;
import org.xml.sax.SAXParseException;

import java.util.Arrays;
import java.util.stream.Collectors;

/**
 * Validation de chaque requête contre le XSD du contrat, AVANT l'endpoint : un identifiant
 * mal formé, un acte manquant ou une date invalide sont rejetés par le contrat lui-même
 * (c'est la force du « contrat strict » SOAP). Les réponses sont aussi validées, et toute
 * non-conformité est journalisée : le service vérifie qu'il respecte son propre contrat.
 */
public class IntercepteurValidation extends PayloadValidatingInterceptor {

    private final FabriqueFaute fabriqueFaute;

    public IntercepteurValidation(XsdSchema schema, FabriqueFaute fabriqueFaute) {
        this.fabriqueFaute = fabriqueFaute;
        setXsdSchema(schema);
        setValidateRequest(true);
        setValidateResponse(true);
        try {
            afterPropertiesSet();
        } catch (Exception e) {
            throw new IllegalStateException("Schéma XSD invalide", e);
        }
    }

    @Override
    protected boolean handleRequestValidationErrors(MessageContext contexte, SAXParseException[] erreurs) {
        String detail = Arrays.stream(erreurs).map(SAXParseException::getMessage).collect(Collectors.joining(" ; "));
        fabriqueFaute.fauteClient(contexte, CodeErreur.REQUETE_INVALIDE,
                "Requête non conforme au contrat XSD : " + detail, null, null, null);
        return false;
    }
}
