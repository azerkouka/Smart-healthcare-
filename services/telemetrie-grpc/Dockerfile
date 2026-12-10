# syntax=docker/dockerfile:1
# =============================================================================
# Service 4 : Télémétrie gRPC (+ capteur virtuel, même image, autre commande)
# Contexte de build : RACINE du dépôt (pour accéder à contracts/)
#   docker build -f services/telemetrie-grpc/Dockerfile .
# =============================================================================

# --- Étape 1 : dépendances et génération des stubs depuis le contrat partagé ---
FROM python:3.12-slim AS build
# Réseau capricieux : plus de tentatives et un délai plus long avant d'abandonner un téléchargement
ENV PIP_RETRIES=10 PIP_DEFAULT_TIMEOUT=60 PIP_DISABLE_PIP_VERSION_CHECK=1
WORKDIR /src
COPY services/telemetrie-grpc/requirements.txt .
RUN python -m venv /venv \
 && /venv/bin/pip install --no-cache-dir -r requirements.txt \
 && pip install --no-cache-dir grpcio-tools==1.85.4
COPY contracts/grpc /contracts/grpc
COPY services/telemetrie-grpc/generer_stubs.py .
COPY services/telemetrie-grpc/app ./app
COPY services/telemetrie-grpc/capteur ./capteur
RUN python generer_stubs.py --proto-dir /contracts/grpc --sortie app/pb

# --- Étape 2 : image d'exécution minimale (sans grpcio-tools ni compilateur) ---
FROM python:3.12-slim
ENV PATH=/venv/bin:$PATH \
    PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1
RUN useradd --system --uid 10001 appli
COPY --from=build /venv /venv
WORKDIR /srv
COPY --from=build /src/app ./app
COPY --from=build /src/capteur ./capteur
USER appli
EXPOSE 50051 8084 8090
HEALTHCHECK --interval=10s --timeout=3s --start-period=15s --retries=3 \
  CMD python -c "import os,urllib.request,sys; p=os.getenv('HTTP_PORT','8084'); sys.exit(0 if urllib.request.urlopen(f'http://127.0.0.1:{p}/health',timeout=2).status==200 else 1)"
CMD ["python", "-m", "app.main"]
