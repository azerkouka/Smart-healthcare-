package com.smarthealthcare.dpi.ws;

import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.io.ClassPathResource;
import org.springframework.ws.config.annotation.WsConfigurer;
import org.springframework.ws.server.EndpointInterceptor;
import org.springframework.ws.wsdl.wsdl11.SimpleWsdl11Definition;
import org.springframework.xml.xsd.SimpleXsdSchema;
import org.springframework.xml.xsd.XsdSchema;

import java.util.List;

/**
 * Configuration Spring Web Services, en approche contract-first :
 *  - le WSDL est servi TEL QUEL depuis contracts/soap (copié au build), il n'est pas
 *    généré depuis le code : GET /soap/dpi.wsdl ;
 *  - le XSD qu'il importe est servi sous /soap/dpi-cnam.xsd (le nom du bean donne l'URL) ;
 *  - chaque requête est validée contre le XSD avant d'atteindre l'endpoint.
 * Le MessageDispatcherServlet est monté sur /soap/* (spring.webservices.path).
 */
@Configuration
public class ConfigurationWebServices implements WsConfigurer {

    private final FabriqueFaute fabriqueFaute;

    public ConfigurationWebServices(FabriqueFaute fabriqueFaute) {
        this.fabriqueFaute = fabriqueFaute;
    }

    @Bean(name = "dpi")
    public SimpleWsdl11Definition dpi() {
        return new SimpleWsdl11Definition(new ClassPathResource("contrats/dpi-cnam.wsdl"));
    }

    @Bean(name = "dpi-cnam")
    public XsdSchema dpiCnam() {
        return new SimpleXsdSchema(new ClassPathResource("contrats/dpi-cnam.xsd"));
    }

    @Override
    public void addInterceptors(List<EndpointInterceptor> interceptors) {
        interceptors.add(new IntercepteurCorrelation());
        interceptors.add(new IntercepteurValidation(dpiCnam(), fabriqueFaute));
    }
}
