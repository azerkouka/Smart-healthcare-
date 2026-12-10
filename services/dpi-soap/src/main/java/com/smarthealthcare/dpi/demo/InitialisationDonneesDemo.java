package com.smarthealthcare.dpi.demo;

import com.smarthealthcare.dpi.depot.FeuilleDeSoinsDepot;
import com.smarthealthcare.dpi.metier.ServiceFacturation;
import com.smarthealthcare.dpi.metier.ServiceFacturation.ActeDemande;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.stereotype.Component;

import java.time.Clock;
import java.time.Duration;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.List;

/**
 * Historique de démo, généré au premier démarrage (base vide) par le VRAI service de
 * facturation : montants, taux, consommation de plafond et empreintes sont calculés par la
 * logique métier, et non saisis à la main. Les dates sont relatives à « aujourd'hui », si
 * bien que la démo reste cohérente quel que soit le jour de la soutenance.
 *
 * Cas notable : P004 (filière privée, plafond 600 TND) a consommé 558,600 TND cette année.
 * Il ne reste que 41,400 TND, donc une consultation spécialiste (48 TND de part CNAM)
 * est plafonnée.
 */
@Component
@ConditionalOnProperty(name = "dpi.demo.donnees", havingValue = "true", matchIfMissing = true)
public class InitialisationDonneesDemo implements ApplicationRunner {

    private static final Logger journal = LoggerFactory.getLogger(InitialisationDonneesDemo.class);

    private final ServiceFacturation facturation;
    private final FeuilleDeSoinsDepot feuilles;
    private final Clock horloge;

    public InitialisationDonneesDemo(ServiceFacturation facturation, FeuilleDeSoinsDepot feuilles, Clock horloge) {
        this.facturation = facturation;
        this.feuilles = feuilles;
        this.horloge = horloge;
    }

    private record Visite(String patientId, String medecinId, OffsetDateTime date, List<ActeDemande> actes) {
    }

    @Override
    public void run(ApplicationArguments args) {
        if (feuilles.count() > 0) {
            journal.info("Historique déjà présent : initialisation de démo ignorée");
            return;
        }
        List<Visite> visites = new ArrayList<>();
        // P001 : cardiopathie en ALD → tout à 100 %
        visites.add(visite("P001", "M003", ilYa(300), "C"));
        visites.add(visite("P001", "M001", ilYa(120), "CS", "K-ECG"));
        visites.add(visite("P001", "M001", ilYa(30), "B-TROPO"));
        // P002 : BPCO en ALD, filière privée
        visites.add(visite("P002", "M002", ilYa(200), "CS", "Z-THORAX"));
        visites.add(visite("P002", "M002", ilYa(60), "CS"));
        visites.add(visite("P002", "M002", ilYa(20), "TLC"));
        // P004 : 15 visites cette année → 558,600 TND de part CNAM consommés sur 600
        String[] actesP004 = {"CS", "CS", "Z-THORAX", "CS", "B-TROPO", "CS", "CS", "B-TROPO",
                "CS", "Z-THORAX", "CS", "CS", "B-TROPO", "CS", "CS"};
        for (int i = 0; i < actesP004.length; i++) {
            visites.add(visite("P004", "M003", dansAnneeEnCours(i, actesP004.length), actesP004[i]));
        }
        // Autres patients aux droits ouverts
        visites.add(visite("P005", "M003", ilYa(90), "C"));
        visites.add(visite("P005", "M001", ilYa(45), "K-ECG"));
        visites.add(visite("P006", "M003", ilYa(150), "C"));
        visites.add(visite("P007", "M005", ilYa(80), "C", "CS"));
        visites.add(visite("P009", "M001", ilYa(100), "CS"));
        visites.add(visite("P009", "M001", ilYa(40), "Z-THORAX"));
        visites.add(visite("P010", "M003", ilYa(70), "C"));

        int n = 0;
        for (Visite v : visites) {
            n++;
            facturation.emettre(new ServiceFacturation.DemandeFeuille(v.patientId(), v.medecinId(), v.date(),
                    v.actes(), String.format("DEMO-%03d", n)));
        }
        journal.info("Historique de démo créé : {} feuilles de soins", n);
    }

    private static Visite visite(String patientId, String medecinId, OffsetDateTime date, String... actes) {
        return new Visite(patientId, medecinId, date, java.util.Arrays.stream(actes).map(a -> new ActeDemande(a, 1)).toList());
    }

    private OffsetDateTime ilYa(int jours) {
        return OffsetDateTime.now(horloge).minusDays(jours).withHour(10).withMinute(0).withSecond(0).withNano(0);
    }

    /** i-ème date (sur n) répartie entre le 1er janvier de l'année en cours et maintenant. */
    private OffsetDateTime dansAnneeEnCours(int i, int n) {
        OffsetDateTime maintenant = OffsetDateTime.now(horloge);
        OffsetDateTime debut = LocalDate.of(maintenant.getYear(), 1, 1).atTime(9, 0).atZone(horloge.getZone()).toOffsetDateTime();
        long secondes = Duration.between(debut, maintenant).getSeconds();
        return debut.plusSeconds(secondes * (i + 1) / (n + 1));
    }
}
