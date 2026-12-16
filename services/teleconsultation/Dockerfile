# syntax=docker/dockerfile:1
# =============================================================================
# Service 5 : Téléconsultation — C# / ASP.NET Core (.NET 10 LTS)
#   REST + signalisation WebRTC SignalR + constantes gRPC (client généré du .proto) + brouillon IA locale
#   docker build -f services/teleconsultation/Dockerfile .
# =============================================================================
FROM mcr.microsoft.com/dotnet/sdk:10.0.404 AS construction
WORKDIR /depot
# Le client gRPC est généré au build depuis le contrat partagé (../../../contracts/grpc)
COPY contracts/grpc contracts/grpc
COPY services/teleconsultation/global.json services/teleconsultation/
COPY services/teleconsultation/src/Teleconsultation.csproj services/teleconsultation/src/
RUN dotnet restore services/teleconsultation/src/Teleconsultation.csproj
COPY services/teleconsultation/src services/teleconsultation/src
RUN dotnet publish services/teleconsultation/src/Teleconsultation.csproj -c Release --no-restore -o /publication

FROM mcr.microsoft.com/dotnet/aspnet:10.0.15
# ASPNETCORE_HTTP_PORTS vidé : le port vient de PORT (Kestrel configuré par le code)
ENV PORT=3000 \
    ASPNETCORE_HTTP_PORTS= \
    DOTNET_CLI_TELEMETRY_OPTOUT=1
WORKDIR /app
COPY --from=construction /publication .
# Utilisateur non privilégié fourni par l'image officielle
USER $APP_UID
EXPOSE 3000
# Image sans curl : le binaire du service sert lui-même de sonde (--sonde → GET /teleconsultation/health)
HEALTHCHECK --interval=10s --timeout=5s --start-period=20s --retries=3 \
  CMD ["dotnet", "/app/Teleconsultation.dll", "--sonde"]
ENTRYPOINT ["dotnet", "/app/Teleconsultation.dll"]
