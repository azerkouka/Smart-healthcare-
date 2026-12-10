package com.smarthealthcare.dpi.ws;

import org.w3c.dom.Document;
import org.w3c.dom.Node;
import org.w3c.dom.NodeList;

import javax.xml.XMLConstants;
import javax.xml.namespace.NamespaceContext;
import javax.xml.parsers.DocumentBuilderFactory;
import javax.xml.transform.dom.DOMSource;
import javax.xml.validation.Schema;
import javax.xml.validation.SchemaFactory;
import javax.xml.xpath.XPathConstants;
import javax.xml.xpath.XPathFactory;
import java.io.ByteArrayInputStream;
import java.net.URI;
import java.net.URL;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.util.Iterator;

/**
 * Petit client SOAP 1.1 de test : il envoie de vraies requêtes HTTP au service démarré,
 * exactement comme le fera l'orchestrateur (zeep), et interroge la réponse en XPath.
 */
final class ClientSoap {

    static final String NS = "http://smart-healthcare.local/dpi/v1";
    private static final Schema SCHEMA;

    static {
        try {
            URL xsd = ClientSoap.class.getClassLoader().getResource("contrats/dpi-cnam.xsd");
            SCHEMA = SchemaFactory.newInstance(XMLConstants.W3C_XML_SCHEMA_NS_URI).newSchema(xsd);
        } catch (Exception e) {
            throw new ExceptionInInitializerError(e);
        }
    }

    record Reponse(int statut, Document document, String brut) {

        String texte(String xpath) {
            try {
                return (String) xpathFactory().evaluate(xpath, document, XPathConstants.STRING);
            } catch (Exception e) {
                throw new IllegalStateException(e);
            }
        }

        int compter(String xpath) {
            try {
                return ((NodeList) xpathFactory().evaluate(xpath, document, XPathConstants.NODESET)).getLength();
            } catch (Exception e) {
                throw new IllegalStateException(e);
            }
        }

        boolean estUnFault() {
            return compter("/soap:Envelope/soap:Body/soap:Fault") == 1;
        }

        /** Valide le contenu du Body contre le XSD du contrat (réponse normale ou détail du fault). */
        void validerContreLeXsd() throws Exception {
            String chemin = estUnFault() ? "/soap:Envelope/soap:Body/soap:Fault/detail/dpi:ErreurMetier"
                                         : "/soap:Envelope/soap:Body/*[1]";
            Node charge = (Node) xpathFactory().evaluate(chemin, document, XPathConstants.NODE);
            SCHEMA.newValidator().validate(new DOMSource(charge));
        }
    }

    private final HttpClient http = HttpClient.newHttpClient();
    private final String url;

    ClientSoap(int port) {
        this.url = "http://localhost:" + port + "/soap/dpi";
    }

    Reponse appeler(String corps) throws Exception {
        return appeler(corps, null);
    }

    Reponse appeler(String corps, String correlationId) throws Exception {
        String enTete = correlationId == null ? "" :
                "<dpi:Correlation><dpi:correlationId>" + correlationId + "</dpi:correlationId>"
                        + "<dpi:emetteur>test</dpi:emetteur></dpi:Correlation>";
        String enveloppe = """
                <soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:dpi="%s">
                  <soapenv:Header>%s</soapenv:Header>
                  <soapenv:Body>%s</soapenv:Body>
                </soapenv:Envelope>""".formatted(NS, enTete, corps);
        HttpRequest requete = HttpRequest.newBuilder(URI.create(url))
                .header("Content-Type", "text/xml; charset=utf-8")
                .header("SOAPAction", "\"\"")
                .POST(HttpRequest.BodyPublishers.ofString(enveloppe, StandardCharsets.UTF_8))
                .build();
        HttpResponse<String> reponse = http.send(requete, HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
        return new Reponse(reponse.statusCode(), parser(reponse.body()), reponse.body());
    }

    String obtenir(String chemin) throws Exception {
        return http.send(HttpRequest.newBuilder(URI.create(url.replace("/soap/dpi", chemin))).GET().build(),
                HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8)).body();
    }

    static Document parser(String xml) throws Exception {
        DocumentBuilderFactory f = DocumentBuilderFactory.newInstance();
        f.setNamespaceAware(true);
        return f.newDocumentBuilder().parse(new ByteArrayInputStream(xml.getBytes(StandardCharsets.UTF_8)));
    }

    private static javax.xml.xpath.XPath xpathFactory() {
        javax.xml.xpath.XPath xp = XPathFactory.newInstance().newXPath();
        xp.setNamespaceContext(new NamespaceContext() {
            public String getNamespaceURI(String prefixe) {
                return switch (prefixe) {
                    case "soap" -> "http://schemas.xmlsoap.org/soap/envelope/";
                    case "dpi" -> NS;
                    case "wsdl" -> "http://schemas.xmlsoap.org/wsdl/";
                    case "wsoap" -> "http://schemas.xmlsoap.org/wsdl/soap/";
                    case "xs" -> "http://www.w3.org/2001/XMLSchema";
                    default -> XMLConstants.NULL_NS_URI;
                };
            }
            public String getPrefix(String uri) { return null; }
            public Iterator<String> getPrefixes(String uri) { return null; }
        });
        return xp;
    }
}
