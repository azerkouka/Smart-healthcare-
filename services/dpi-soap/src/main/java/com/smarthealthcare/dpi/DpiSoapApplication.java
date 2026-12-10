package com.smarthealthcare.dpi;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.context.annotation.Bean;

import java.time.Clock;
import java.time.ZoneId;

/** Service 1 : Dossier Patient Informatisé et facturation assurance CNAM (SOAP). */
@SpringBootApplication
public class DpiSoapApplication {

    public static void main(String[] args) {
        SpringApplication.run(DpiSoapApplication.class, args);
    }

    /**
     * Horloge injectable : le fuseau Africa/Tunis définit l'année civile du plafond et
     * les bornes des périodes d'historique. Les tests peuvent la remplacer par une horloge fixe.
     */
    @Bean
    public Clock horloge(@Value("${dpi.fuseau-horaire:Africa/Tunis}") String fuseau) {
        return Clock.system(ZoneId.of(fuseau));
    }
}
