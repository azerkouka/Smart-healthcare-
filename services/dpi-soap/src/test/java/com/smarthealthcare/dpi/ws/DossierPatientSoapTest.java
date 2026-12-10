package com.smarthealthcare.dpi.ws;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.MethodOrderer;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Order;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestMethodOrder;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.test.context.ActiveProfiles;

import java.time.LocalDate;
import java.time.OffsetDateTime;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * Tests d'intégration de bout en bout : application Spring Boot démarrée sur un port
 * aléatoire, base H2 migrée par Flyway, données de démo générées, et vraies requêtes
 * SOAP sur HTTP. Chaque réponse est revalidée contre le XSD du contrat.
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@ActiveProfiles("test")
class DossierPatientSoapTest {

    @LocalServerPort
    int port;

    ClientSoap soap;

    @BeforeEach
    void init() {
        soap = new ClientSoap(port);
    }

    static String verifier(String patient, String acte) {
        return "<dpi:VerifierDroitsCNAMRequest><dpi:identifiantPatient>%s</dpi:identifiantPatient><dpi:codeActe>%s</dpi:codeActe></dpi:VerifierDroitsCNAMRequest>"
                .formatted(patient, acte);
    }

    static String emettre(String patient, String medecin, String reference, String... actes) {
        StringBuilder a = new StringBuilder();
        for (String acte : actes) {
            a.append("<dpi:acte><dpi:codeActe>").append(acte).append("</dpi:codeActe></dpi:acte>");
        }
        String ref = reference == null ? "" : "<dpi:referenceExterne>" + reference + "</dpi:referenceExterne>";
        return "<dpi:EmettreFeuilleDeSoinsRequest><dpi:identifiantPatient>%s</dpi:identifiantPatient><dpi:medecinId>%s</dpi:medecinId><dpi:actes>%s</dpi:actes>%s</dpi:EmettreFeuilleDeSoinsRequest>"
                .formatted(patient, medecin, a, ref);
    }

    /** Vérifie un SOAP Fault : HTTP 500 (SOAP 1.1), faultcode Client et code métier attendu. */
    static void assertFault(ClientSoap.Reponse r, String codeAttendu) throws Exception {
        assertThat(r.estUnFault()).as("fault attendu, reçu : %s", r.brut()).isTrue();
        assertThat(r.statut()).isEqualTo(500);
        assertThat(r.texte("//faultcode")).endsWith(":Client");
        assertThat(r.texte("//dpi:ErreurMetier/dpi:code")).isEqualTo(codeAttendu);
        r.validerContreLeXsd();
    }

    // =====================================================================================
    @Nested
    @DisplayName("Contrat : WSDL et XSD servis tels quels")
    class Contrat {
        @Test
        void wsdlServiAvecAdresseReecrite() throws Exception {
            String wsdl = soap.obtenir("/soap/dpi.wsdl");
            var doc = ClientSoap.parser(wsdl);
            assertThat(doc.getDocumentElement().getAttribute("name")).isEqualTo("DossierPatientCNAM");
            // transformWsdlLocations : l'adresse pointe vers le port réellement appelé
            assertThat(wsdl).contains("http://localhost:" + port + "/soap/dpi");
            assertThat(wsdl).contains("verifierDroitsCNAM").contains("emettreFeuilleDeSoins")
                    .contains("consulterHistorique").contains("comparerGaranties");
        }

        @Test
        void xsdImporteServi() throws Exception {
            String xsd = soap.obtenir("/soap/dpi-cnam.xsd");
            assertThat(xsd).contains("targetNamespace=\"http://smart-healthcare.local/dpi/v1\"")
                    .contains("VerifierDroitsCNAMRequest");
        }

        @Test
        void healthUp() throws Exception {
            assertThat(soap.obtenir("/health")).contains("\"status\":\"UP\"");
        }
    }

    // =====================================================================================
    @Nested
    @DisplayName("verifierDroitsCNAM")
    class VerifierDroits {
        @Test
        @DisplayName("P006 filière publique : 80 %, sans plafond")
        void standardPublic() throws Exception {
            var r = soap.appeler(verifier("P006", "C"));
            assertThat(r.statut()).isEqualTo(200);
            assertThat(r.texte("//dpi:filiere")).isEqualTo("PUBLIQUE");
            assertThat(r.texte("//dpi:tauxRemboursement")).isEqualTo("80.00");
            assertThat(r.texte("//dpi:motifTaux")).isEqualTo("STANDARD");
            assertThat(r.texte("//dpi:tarifConventionnel")).isEqualTo("45.000");
            assertThat(r.compter("//dpi:plafondRestant")).isZero();
            r.validerContreLeXsd();
        }

        @Test
        @DisplayName("P001 en ALD : 100 %")
        void ald() throws Exception {
            var r = soap.appeler(verifier("P001", "TS-SMUR"));
            assertThat(r.texte("//dpi:tauxRemboursement")).isEqualTo("100.00");
            assertThat(r.texte("//dpi:motifTaux")).isEqualTo("ALD");
            r.validerContreLeXsd();
        }

        @Test
        @DisplayName("P009 : ALD expirée → taux standard 50 % de la filière remboursement")
        void aldExpiree() throws Exception {
            var r = soap.appeler(verifier("P009", "CS"));
            assertThat(r.texte("//dpi:tauxRemboursement")).isEqualTo("50.00");
            assertThat(r.texte("//dpi:motifTaux")).isEqualTo("STANDARD");
            assertThat(r.texte("//dpi:plafondAnnuel")).isEqualTo("600.000");
        }

        @Test
        @DisplayName("Fault PATIENT_INCONNU")
        void patientInconnu() throws Exception {
            assertFault(soap.appeler(verifier("P999", "C")), "PATIENT_INCONNU");
        }

        @Test
        @DisplayName("Fault DROITS_FERMES (P003, statut FERMES)")
        void droitsFermes() throws Exception {
            var r = soap.appeler(verifier("P003", "C"));
            assertFault(r, "DROITS_FERMES");
            assertThat(r.texte("//dpi:ErreurMetier/dpi:statutDroits")).isEqualTo("FERMES");
            assertThat(r.texte("//faultstring")).contains("P003");
        }

        @Test
        @DisplayName("Fault DROITS_FERMES (P008, statut SUSPENDUS)")
        void droitsSuspendus() throws Exception {
            var r = soap.appeler(verifier("P008", "C"));
            assertFault(r, "DROITS_FERMES");
            assertThat(r.texte("//dpi:ErreurMetier/dpi:statutDroits")).isEqualTo("SUSPENDUS");
        }

        @Test
        @DisplayName("Fault ACTE_NON_COUVERT : téléconsultation en filière remboursement (P005)")
        void acteNonCouvert() throws Exception {
            var r = soap.appeler(verifier("P005", "TLC"));
            assertFault(r, "ACTE_NON_COUVERT");
            assertThat(r.texte("//dpi:ErreurMetier/dpi:codeActe")).isEqualTo("TLC");
        }

        @Test
        @DisplayName("Fault ACTE_INCONNU")
        void acteInconnu() throws Exception {
            assertFault(soap.appeler(verifier("P006", "ZZZ")), "ACTE_INCONNU");
        }

        @Test
        @DisplayName("Fault REQUETE_INVALIDE : identifiant non conforme au pattern du XSD")
        void requeteInvalideXsd() throws Exception {
            var r = soap.appeler(verifier("12", "C"));
            assertFault(r, "REQUETE_INVALIDE");
            assertThat(r.texte("//faultstring")).contains("XSD");
        }

        @Test
        @DisplayName("En-tête de corrélation renvoyé dans la réponse")
        void correlation() throws Exception {
            var r = soap.appeler(verifier("P006", "C"), "WF-A-test-123");
            assertThat(r.texte("/soap:Envelope/soap:Header/dpi:Correlation/dpi:correlationId")).isEqualTo("WF-A-test-123");
        }
    }

    // =====================================================================================
    @Nested
    @DisplayName("Plafond annuel (P004, filière privée) : vérification puis émission")
    @TestMethodOrder(MethodOrderer.OrderAnnotation.class)
    class Plafond {
        @Test
        @Order(1)
        @DisplayName("558,600 TND consommés sur 600 par l'historique de démo")
        void plafondPresqueAtteint() throws Exception {
            var r = soap.appeler(verifier("P004", "CS"));
            assertThat(r.texte("//dpi:plafondAnnuel")).isEqualTo("600.000");
            assertThat(r.texte("//dpi:plafondConsomme")).isEqualTo("558.600");
            assertThat(r.texte("//dpi:plafondRestant")).isEqualTo("41.400");
        }

        @Test
        @Order(2)
        @DisplayName("CS 60 TND à 80 % = 48 dus, mais plafonnés à 41,400")
        void emissionPlafonnee() throws Exception {
            var r = soap.appeler(emettre("P004", "M003", "TEST-PLAFOND", "CS"));
            assertThat(r.texte("//dpi:feuilleDeSoins/dpi:partCNAM")).isEqualTo("41.400");
            assertThat(r.texte("//dpi:feuilleDeSoins/dpi:partPatient")).isEqualTo("18.600");
            assertThat(r.texte("//dpi:plafondRestantApres")).isEqualTo("0.000");
            r.validerContreLeXsd();
        }
    }

    // =====================================================================================
    @Nested
    @DisplayName("emettreFeuilleDeSoins")
    class Emettre {
        @Test
        @DisplayName("P006 : C (45) + K-ECG (20) à 80 % → 52 CNAM, 13 ticket modérateur, feuille certifiée")
        void nominal() throws Exception {
            var r = soap.appeler(emettre("P006", "M003", null, "C", "K-ECG"));
            assertThat(r.statut()).isEqualTo(200);
            assertThat(r.texte("//dpi:numero")).matches("FS-\\d{4}-\\d{6}");
            assertThat(r.compter("//dpi:ligne")).isEqualTo(2);
            assertThat(r.texte("//dpi:ligne[2]/dpi:montant")).isEqualTo("20.000");
            assertThat(r.texte("//dpi:feuilleDeSoins/dpi:montantTotal")).isEqualTo("65.000");
            assertThat(r.texte("//dpi:feuilleDeSoins/dpi:partCNAM")).isEqualTo("52.000");
            assertThat(r.texte("//dpi:feuilleDeSoins/dpi:partPatient")).isEqualTo("13.000");
            assertThat(r.texte("//dpi:certificat/dpi:empreinte")).matches("[0-9a-f]{64}");
            assertThat(r.texte("//dpi:certificat/dpi:algorithme")).isEqualTo("SHA-256");
            r.validerContreLeXsd();
        }

        @Test
        @DisplayName("Idempotence : même referenceExterne → même feuille, aucun doublon")
        void idempotence() throws Exception {
            var r1 = soap.appeler(emettre("P007", "M005", "WF-A-IDEMPOTENT", "TS-SMUR", "K-ECG"));
            var r2 = soap.appeler(emettre("P007", "M005", "WF-A-IDEMPOTENT", "TS-SMUR", "K-ECG"));
            assertThat(r2.texte("//dpi:numero")).isEqualTo(r1.texte("//dpi:numero"));
            assertThat(r2.texte("//dpi:empreinte")).isEqualTo(r1.texte("//dpi:empreinte"));
            // P007 est en ALD : transport SMUR + ECG à 100 %
            assertThat(r1.texte("//dpi:feuilleDeSoins/dpi:partPatient")).isEqualTo("0.000");
        }

        @Test
        @DisplayName("Fault REQUETE_INVALIDE : referenceExterne déjà utilisée pour un autre assuré")
        void referenceReutilisee() throws Exception {
            soap.appeler(emettre("P006", "M003", "REF-UNIQUE-1", "C"));
            assertFault(soap.appeler(emettre("P010", "M003", "REF-UNIQUE-1", "C")), "REQUETE_INVALIDE");
        }

        @Test
        @DisplayName("Faults DROITS_FERMES, ACTE_NON_COUVERT et MEDECIN_INCONNU à l'émission")
        void refus() throws Exception {
            assertFault(soap.appeler(emettre("P003", "M003", null, "C")), "DROITS_FERMES");
            assertFault(soap.appeler(emettre("P005", "M003", null, "TLC")), "ACTE_NON_COUVERT");
            assertFault(soap.appeler(emettre("P006", "M999", null, "C")), "MEDECIN_INCONNU");
        }

        @Test
        @DisplayName("Fault REQUETE_INVALIDE : feuille sans acte (rejetée par le XSD)")
        void sansActe() throws Exception {
            String corps = "<dpi:EmettreFeuilleDeSoinsRequest><dpi:identifiantPatient>P006</dpi:identifiantPatient>"
                    + "<dpi:medecinId>M003</dpi:medecinId><dpi:actes/></dpi:EmettreFeuilleDeSoinsRequest>";
            assertFault(soap.appeler(corps), "REQUETE_INVALIDE");
        }

        @Test
        @DisplayName("Fault REQUETE_INVALIDE : date de soins dans le futur")
        void dateFuture() throws Exception {
            String demain = OffsetDateTime.now().plusDays(1).toString();
            String corps = "<dpi:EmettreFeuilleDeSoinsRequest><dpi:identifiantPatient>P006</dpi:identifiantPatient>"
                    + "<dpi:medecinId>M003</dpi:medecinId><dpi:dateSoins>" + demain + "</dpi:dateSoins>"
                    + "<dpi:actes><dpi:acte><dpi:codeActe>C</dpi:codeActe></dpi:acte></dpi:actes></dpi:EmettreFeuilleDeSoinsRequest>";
            assertFault(soap.appeler(corps), "REQUETE_INVALIDE");
        }
    }

    // =====================================================================================
    @Nested
    @DisplayName("consulterHistorique")
    class Historique {
        static String consulter(String patient, LocalDate debut, LocalDate fin) {
            return "<dpi:ConsulterHistoriqueRequest><dpi:identifiantPatient>%s</dpi:identifiantPatient><dpi:dateDebut>%s</dpi:dateDebut><dpi:dateFin>%s</dpi:dateFin></dpi:ConsulterHistoriqueRequest>"
                    .formatted(patient, debut, fin);
        }

        @Test
        @DisplayName("P001 sur 2 ans : 4 actes en ALD (tout à 100 %), ALD listée, document certifié")
        void historiqueCertifie() throws Exception {
            LocalDate aujourdhui = LocalDate.now();
            var r = soap.appeler(consulter("P001", aujourdhui.minusYears(2), aujourdhui));
            assertThat(r.statut()).isEqualTo(200);
            assertThat(r.texte("//dpi:nom")).isEqualTo("Ben Salah");
            assertThat(r.texte("//dpi:ald/dpi:code")).isEqualTo("ALD-05");
            assertThat(r.compter("//dpi:actes/dpi:acte")).isGreaterThanOrEqualTo(4);
            assertThat(r.texte("//dpi:totalPartCNAM")).isEqualTo(r.texte("//dpi:totalMontant"));
            assertThat(r.texte("//dpi:certificat/dpi:empreinte")).matches("[0-9a-f]{64}");
            r.validerContreLeXsd();
        }

        @Test
        @DisplayName("Fault PERIODE_INVALIDE : début après fin")
        void periodeInvalide() throws Exception {
            assertFault(soap.appeler(consulter("P001", LocalDate.of(2026, 6, 1), LocalDate.of(2026, 1, 1))), "PERIODE_INVALIDE");
        }

        @Test
        @DisplayName("Fault PATIENT_INCONNU")
        void patientInconnu() throws Exception {
            assertFault(soap.appeler(consulter("P999", LocalDate.of(2026, 1, 1), LocalDate.of(2026, 6, 1))), "PATIENT_INCONNU");
        }
    }

    // =====================================================================================
    @Nested
    @DisplayName("comparerGaranties")
    class Garanties {
        static String comparer(String a, String b) {
            return "<dpi:ComparerGarantiesRequest><dpi:priseEnChargeA>%s</dpi:priseEnChargeA><dpi:priseEnChargeB>%s</dpi:priseEnChargeB></dpi:ComparerGarantiesRequest>"
                    .formatted(a, b);
        }

        @Test
        @DisplayName("Publique vs remboursement : tiers payant, plafond, TLC non couverte, taux 80/50")
        void publiqueVsRemboursement() throws Exception {
            var r = soap.appeler(comparer("PEC-PUB", "PEC-REMB"));
            assertThat(r.statut()).isEqualTo(200);
            assertThat(r.compter("//dpi:difference")).isEqualTo(9);
            assertThat(r.texte("//dpi:difference[dpi:critere='COUVERTURE']/dpi:lettreCle")).isEqualTo("TLC");
            assertThat(r.texte("//dpi:difference[dpi:critere='PLAFOND_ANNUEL']/dpi:valeurA")).isEqualTo("sans plafond");
            assertThat(r.texte("//dpi:difference[dpi:critere='TAUX' and dpi:lettreCle='C']/dpi:valeurB")).isEqualTo("50 %");
            assertThat(r.compter("//dpi:difference[dpi:avantage='B']")).isZero();
            r.validerContreLeXsd();
        }

        @Test
        @DisplayName("Publique vs privée : plafond + 4 lettres-clés à 50 % en privé")
        void publiqueVsPrivee() throws Exception {
            var r = soap.appeler(comparer("PEC-PUB", "PEC-PRIV"));
            assertThat(r.compter("//dpi:difference")).isEqualTo(5);
            assertThat(r.compter("//dpi:difference[dpi:critere='TIERS_PAYANT']")).isZero();
        }

        @Test
        @DisplayName("Fault PRISE_EN_CHARGE_INCONNUE")
        void inconnue() throws Exception {
            assertFault(soap.appeler(comparer("PEC-PUB", "PEC-XYZ")), "PRISE_EN_CHARGE_INCONNUE");
        }
    }
}
