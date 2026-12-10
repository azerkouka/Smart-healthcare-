# syntax=docker/dockerfile:1
# Service d'authentification (JWT) — docker build -f services/auth/Dockerfile .
FROM python:3.12-slim AS build
# Réseau capricieux : plus de tentatives et un délai plus long avant d'abandonner un téléchargement
ENV PIP_RETRIES=10 PIP_DEFAULT_TIMEOUT=60 PIP_DISABLE_PIP_VERSION_CHECK=1
COPY services/auth/requirements.txt /tmp/requirements.txt
RUN python -m venv /venv && /venv/bin/pip install --no-cache-dir -r /tmp/requirements.txt

FROM python:3.12-slim
ENV PATH=/venv/bin:$PATH PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1
RUN useradd --system --uid 10001 appli
COPY --from=build /venv /venv
WORKDIR /srv
COPY services/auth/app ./app
USER appli
EXPOSE 8001
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s --retries=3 \
  CMD python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8001/auth/health',timeout=2).status==200 else 1)"
CMD ["uvicorn", "--factory", "app.main:creer_application", "--host", "0.0.0.0", "--port", "8001", "--no-access-log"]
