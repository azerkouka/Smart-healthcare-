"""Stubs Protocol Buffers / gRPC générés depuis contracts/grpc/telemetrie.proto.

Les fichiers telemetrie_pb2*.py ne sont PAS versionnés : ils sont générés par
`python generer_stubs.py` en local, et au build de l'image Docker.

Le code généré par grpc_tools fait `import telemetrie_pb2` en import absolu :
on ajoute donc ce dossier au sys.path. Ensuite, on importe toujours les stubs
via ce paquet, pour éviter de charger deux fois le même descripteur protobuf.
"""
import os
import sys

_ICI = os.path.dirname(os.path.abspath(__file__))
if _ICI not in sys.path:
    sys.path.insert(0, _ICI)

try:
    import telemetrie_pb2 as pb2  # noqa: E402
    import telemetrie_pb2_grpc as pb2_grpc  # noqa: E402
except ModuleNotFoundError as e:  # pragma: no cover
    raise ModuleNotFoundError(
        "Stubs gRPC absents : exécutez `python generer_stubs.py` dans services/telemetrie-grpc"
    ) from e

__all__ = ["pb2", "pb2_grpc"]
