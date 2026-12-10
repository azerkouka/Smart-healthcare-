"""Génère les stubs Python gRPC depuis le contrat partagé contracts/grpc/telemetrie.proto.

Usage :
    python generer_stubs.py                         # en local (contrat à ../../contracts/grpc)
    python generer_stubs.py --proto-dir /contracts/grpc   # au build Docker
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

import grpc_tools
from grpc_tools import protoc

ICI = Path(__file__).resolve().parent


def main() -> int:
    parseur = argparse.ArgumentParser(description=__doc__)
    parseur.add_argument("--proto-dir", default=str(ICI.parent.parent / "contracts" / "grpc"))
    parseur.add_argument("--sortie", default=str(ICI / "app" / "pb"))
    args = parseur.parse_args()

    proto = Path(args.proto_dir) / "telemetrie.proto"
    if not proto.exists():
        print(f"Contrat introuvable : {proto}", file=sys.stderr)
        return 1
    # Les .proto Google (timestamp.proto…) sont embarqués dans grpc_tools
    inclusions_google = Path(grpc_tools.__file__).parent / "_proto"
    code = protoc.main([
        "protoc",
        f"-I{args.proto_dir}",
        f"-I{inclusions_google}",
        f"--python_out={args.sortie}",
        f"--pyi_out={args.sortie}",
        f"--grpc_python_out={args.sortie}",
        str(proto),
    ])
    if code == 0:
        print(f"Stubs générés dans {args.sortie}")
    return code


if __name__ == "__main__":
    sys.exit(main())
