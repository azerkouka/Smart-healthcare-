package com.smarthealthcare.dpi.ws;

import com.auth0.jwt.JWT;
import com.auth0.jwt.algorithms.Algorithm;
import org.junit.jupiter.api.Test;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.test.context.ActiveProfiles;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Instant;
import java.time.temporal.ChronoUnit;

import static org.assertj.core.api.Assertions.assertThat;

/** Authentification JWT des appels SOAP (secret configuré : contexte Spring dédié). */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT,
        properties = "dpi.securite.jwt-secret=" + SecuriteSoapTest.SECRET)
@ActiveProfiles("test")
class SecuriteSoapTest {

    static final String SECRET = "secret-de-test-suffisamment-long-pour-hs256";

    @LocalServerPort
    int port;

    private final HttpClient http = HttpClient.newHttpClient();

    static String jeton(String role, String secret, long expireDansSecondes) {
        return JWT.create().withIssuer("smart-healthcare-auth").withAudience("smart-healthcare").withSubject("test")
                .withClaim("role", role).withIssuedAt(Instant.now())
                .withExpiresAt(Instant.now().plus(expireDansSecondes, ChronoUnit.SECONDS))
                .sign(Algorithm.HMAC256(secret));
    }

    private HttpResponse<String> appeler(String jeton) throws Exception {
        String corps = """
                <soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:dpi="http://smart-healthcare.local/dpi/v1">
                  <soapenv:Body><dpi:VerifierDroitsCNAMRequest><dpi:identifiantPatient>P001</dpi:identifiantPatient>
                  <dpi:codeActe>C</dpi:codeActe></dpi:VerifierDroitsCNAMRequest></soapenv:Body></soapenv:Envelope>""";
        HttpRequest.Builder r = HttpRequest.newBuilder(URI.create("http://localhost:" + port + "/soap/dpi"))
                .header("Content-Type", "text/xml; charset=utf-8").POST(HttpRequest.BodyPublishers.ofString(corps));
        if (jeton != null) {
            r.header("Authorization", "Bearer " + jeton);
        }
        return http.send(r.build(), HttpResponse.BodyHandlers.ofString());
    }

    @Test
    void sansJeton401EnSoapFault() throws Exception {
        HttpResponse<String> r = appeler(null);
        assertThat(r.statusCode()).isEqualTo(401);
        assertThat(r.body()).contains("<faultcode>SOAP-ENV:Client</faultcode>").contains("jeton JWT absent");
        assertThat(r.headers().firstValue("WWW-Authenticate")).hasValueSatisfying(v -> assertThat(v).startsWith("Bearer"));
    }

    @Test
    void jetonFalsifieOuExpire401() throws Exception {
        assertThat(appeler(jeton("ADMIN", "un-autre-secret-assez-long-pour-hs256-xx", 3600)).statusCode()).isEqualTo(401);
        assertThat(appeler(jeton("ADMIN", SECRET, -120)).body()).contains("jeton expiré");
    }

    @Test
    void patient403() throws Exception {
        HttpResponse<String> r = appeler(jeton("PATIENT", SECRET, 3600));
        assertThat(r.statusCode()).isEqualTo(403);
        assertThat(r.body()).contains("réservés aux soignants");
    }

    @Test
    void soignantsEtServicesAutorises() throws Exception {
        for (String role : new String[]{"MEDECIN", "ADMIN", "SYSTEME"}) {
            HttpResponse<String> r = appeler(jeton(role, SECRET, 3600));
            assertThat(r.statusCode()).as(role).isEqualTo(200);
            assertThat(r.body()).contains("VerifierDroitsCNAMResponse");
        }
    }

    @Test
    void contratEtSanteRestentPublics() throws Exception {
        for (String chemin : new String[]{"/soap/dpi.wsdl", "/soap/dpi-cnam.xsd", "/health"}) {
            HttpResponse<String> r = http.send(HttpRequest.newBuilder(URI.create("http://localhost:" + port + chemin)).GET().build(),
                    HttpResponse.BodyHandlers.ofString());
            assertThat(r.statusCode()).as(chemin).isEqualTo(200);
        }
    }
}
