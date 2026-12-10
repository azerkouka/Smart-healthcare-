# syntax=docker/dockerfile:1
# =============================================================================
# Service 1 : DPI et facturation CNAM (SOAP, Java 17 / Spring Boot / Spring-WS)
# Contexte de build : RACINE du dépôt (les classes JAXB et le WSDL viennent de contracts/)
#   docker build -f services/dpi-soap/Dockerfile .
# =============================================================================

# --- Étape 1 : build Maven (génération JAXB depuis le XSD, compilation, jar) ---
FROM maven:3.9-eclipse-temurin-17 AS build
WORKDIR /src
COPY contracts/soap /contracts/soap
COPY services/dpi-soap/pom.xml .
# Les dépendances sont téléchargées dans une couche à part (cache tant que le pom ne change pas)
RUN --mount=type=cache,target=/root/.m2 mvn -B -q -Dcontrats.dir=/contracts dependency:go-offline
COPY services/dpi-soap/src ./src
# Les tests sont exécutés hors de l'image (mvn test) : le build reste rapide et reproductible
RUN --mount=type=cache,target=/root/.m2 mvn -B -q -Dcontrats.dir=/contracts -DskipTests package

# --- Étape 2 : image d'exécution (JRE seul, utilisateur non root) ---
FROM eclipse-temurin:17-jre
RUN useradd --system --uid 10001 appli
WORKDIR /srv
COPY --from=build /src/target/dpi-soap.jar app.jar
USER appli
EXPOSE 8081
ENV JAVA_TOOL_OPTIONS="-XX:MaxRAMPercentage=75 -Duser.timezone=Africa/Tunis"
HEALTHCHECK --interval=10s --timeout=3s --start-period=40s --retries=5 \
  CMD curl -fs http://127.0.0.1:8081/health || exit 1
ENTRYPOINT ["java", "-jar", "app.jar"]
