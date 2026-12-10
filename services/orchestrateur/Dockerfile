# syntax=docker/dockerfile:1
# =============================================================================
# Orchestrateur (Python / FastAPI) : workflows A et B en mode codé
#   docker build -f services/orchestrateur/Dockerfile .
# =============================================================================
FROM python:3.12-slim AS build
# Réseau capricieux : plus de tentatives et un délai plus long avant d'abandonner un téléchargement
ENV PIP_RETRIES=10 PIP_DEFAULT_TIMEOUT=60 PIP_DISABLE_PIP_VERSION_CHECK=1
WORKDIR /src
COPY services/orchestrateur/requirements.txt .
RUN python -m venv /venv \
 && /venv/bin/pip install --no-cache-dir -r requirements.txt \
 && pip install --no-cache-dir grpcio-tools==1.85.4
COPY contracts/grpc /contracts/grpc
COPY services/orchestrateur/generer_stubs.py .
COPY services/orchestrateur/app ./app
# Stubs gRPC générés depuis le contrat partagé (comme le service 4)
RUN python generer_stubs.py --proto-dir /contracts/grpc --sortie app/pb

FROM python:3.12-slim
ENV PATH=/venv/bin:$PATH PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 CONTRATS_DIR=/contracts
RUN useradd --system --uid 10001 appli
COPY --from=build /venv /venv
WORKDIR /srv
COPY --from=build /src/app ./app
# Le client SOAP est construit depuis le WSDL et le XSD du contrat (contract-first)
COPY contracts/soap /contracts/soap
USER appli
EXPOSE 8000
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s --retries=3 \
  CMD python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8000/orchestrator/health',timeout=2).status==200 else 1)"
CMD ["uvicorn", "--factory", "app.main:creer_application", "--host", "0.0.0.0", "--port", "8000", "--no-access-log"]
