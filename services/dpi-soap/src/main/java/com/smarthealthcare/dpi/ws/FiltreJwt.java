package com.smarthealthcare.dpi.ws;

import com.auth0.jwt.JWT;
import com.auth0.jwt.JWTVerifier;
import com.auth0.jwt.algorithms.Algorithm;
import com.auth0.jwt.exceptions.JWTVerificationException;
import com.auth0.jwt.exceptions.TokenExpiredException;
import com.auth0.jwt.interfaces.DecodedJWT;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.slf4j.MDC;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.Set;

/**
 * Authentification des appels SOAP par JWT (HS256, secret partagé avec le service d'authentification).
 *
 * <ul>
 *   <li>Défense en profondeur : le jeton est revérifié ici, même derrière la Gateway.</li>
 *   <li>Le DPI et la facturation sont réservés aux soignants et aux services de la plateforme :
 *       MEDECIN, ADMIN, SYSTEME. Un PATIENT reçoit 403.</li>
 *   <li>Le contrat (GET du WSDL et du XSD) et /health restent publics : un consommateur doit pouvoir
 *       lire le contrat avant de s'authentifier.</li>
 *   <li>Un refus est renvoyé sous forme de SOAP Fault (faultcode Client), avec le statut HTTP 401 ou 403.</li>
 * </ul>
 * Sans secret configuré (développement, tests historiques), le filtre est inactif.
 */
@Component
public class FiltreJwt extends OncePerRequestFilter {

    private static final Logger journal = LoggerFactory.getLogger(FiltreJwt.class);
    private static final Set<String> ROLES_AUTORISES = Set.of("MEDECIN", "ADMIN", "SYSTEME");

    private final JWTVerifier verificateur;

    public FiltreJwt(@Value("${dpi.securite.jwt-secret:}") String secret) {
        this.verificateur = secret == null || secret.isBlank() ? null
                : JWT.require(Algorithm.HMAC256(secret))
                     .withAudience("smart-healthcare")
                     .withIssuer("smart-healthcare-auth", "smart-healthcare-service")
                     .acceptLeeway(30)
                     .build();
        if (verificateur == null) {
            journal.warn("JWT_SECRET absent : authentification SOAP désactivée (mode développement)");
        }
    }

    @Override
    protected boolean shouldNotFilter(HttpServletRequest requete) {
        return verificateur == null || !"POST".equals(requete.getMethod()) || !requete.getRequestURI().startsWith("/soap");
    }

    @Override
    protected void doFilterInternal(HttpServletRequest requete, HttpServletResponse reponse, FilterChain chaine)
            throws ServletException, IOException {
        String entete = requete.getHeader("Authorization");
        if (entete == null || !entete.regionMatches(true, 0, "Bearer ", 0, 7)) {
            refuser(reponse, 401, "Non authentifié : jeton JWT absent (en-tête Authorization: Bearer …)");
            return;
        }
        DecodedJWT jeton;
        try {
            jeton = verificateur.verify(entete.substring(7).trim());
        } catch (TokenExpiredException e) {
            refuser(reponse, 401, "Non authentifié : jeton expiré");
            return;
        } catch (JWTVerificationException e) {
            refuser(reponse, 401, "Non authentifié : jeton invalide");
            return;
        }
        String role = jeton.getClaim("role").asString();
        if (!ROLES_AUTORISES.contains(role)) {
            refuser(reponse, 403, "Accès refusé : le dossier patient et la facturation sont réservés aux soignants");
            return;
        }
        MDC.put("utilisateur", jeton.getSubject());
        try {
            chaine.doFilter(requete, reponse);
        } finally {
            MDC.remove("utilisateur");
        }
    }

    private static void refuser(HttpServletResponse reponse, int statut, String message) throws IOException {
        journal.warn("Appel SOAP refusé ({}) : {}", statut, message);
        reponse.setStatus(statut);
        if (statut == 401) {
            reponse.setHeader("WWW-Authenticate", "Bearer realm=\"smart-healthcare\"");
        }
        reponse.setContentType("text/xml;charset=UTF-8");
        String echappe = message.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;");
        reponse.getOutputStream().write(("""
                <SOAP-ENV:Envelope xmlns:SOAP-ENV="http://schemas.xmlsoap.org/soap/envelope/">
                  <SOAP-ENV:Body>
                    <SOAP-ENV:Fault>
                      <faultcode>SOAP-ENV:Client</faultcode>
                      <faultstring xml:lang="fr">%s</faultstring>
                    </SOAP-ENV:Fault>
                  </SOAP-ENV:Body>
                </SOAP-ENV:Envelope>""".formatted(echappe)).getBytes(StandardCharsets.UTF_8));
    }
}
