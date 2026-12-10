"""Le capteur réutilise les stubs générés du service (app/pb) : une seule génération, un seul descripteur."""
from app.pb import pb2, pb2_grpc  # noqa: F401
