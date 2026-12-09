#!/usr/bin/env python3
"""Generate the ECDSA P-256 pack-signing keypair.

Defaults::

    private: F:\\GTSP\\GTSP-secrets\\pack-signing-key.pem   (PKCS#8 PEM, never commit)
    public:  F:\\GTSP\\GTSP-electron\\web\\pack-public.pem

Existing keys are left untouched unless ``--force`` is given.  If both files
exist and match, the command is a successful no-op.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
from pathlib import Path
from typing import Any, Dict, Optional

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec

import pack_common as pc


def generate_keypair(
    private_path: str | Path,
    public_path: str | Path,
    *,
    force: bool = False,
    key_id: str = pc.DEFAULT_KEY_ID,
) -> Dict[str, Any]:
    priv = Path(private_path).expanduser().resolve()
    pub = Path(public_path).expanduser().resolve()
    priv_exists = priv.exists()
    pub_exists = pub.exists()

    if (priv_exists or pub_exists) and not force:
        if priv_exists and pub_exists:
            private_key = pc.load_signing_key(priv)
            public_key = pc.load_verification_key(pub)
            if pc.keypair_matches(private_key, public_key):
                return {
                    "ok": True,
                    "created": False,
                    "reason": "keypair already exists and matches",
                    "privateKey": str(priv),
                    "publicKey": str(pub),
                    "keyId": key_id,
                }
            raise pc.PackError(
                f"existing keys do not match: {priv} / {pub} (use --force to regenerate)"
            )
        existing = priv if priv_exists else pub
        raise pc.PackError(f"key file already exists: {existing} (use --force to regenerate)")

    private_key = ec.generate_private_key(ec.SECP256R1())
    private_pem = private_key.private_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PrivateFormat.PKCS8,
        encryption_algorithm=serialization.NoEncryption(),
    )
    public_pem = private_key.public_key().public_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PublicFormat.SubjectPublicKeyInfo,
    )

    priv.parent.mkdir(parents=True, exist_ok=True)
    pub.parent.mkdir(parents=True, exist_ok=True)
    pc.atomic_write_bytes(priv, private_pem)
    try:
        os.chmod(priv, 0o600)
    except OSError:
        pass
    pc.atomic_write_bytes(pub, public_pem)

    fingerprint = hashlib.sha256(
        private_key.public_key().public_bytes(
            serialization.Encoding.DER,
            serialization.PublicFormat.SubjectPublicKeyInfo,
        )
    ).hexdigest()
    return {
        "ok": True,
        "created": True,
        "privateKey": str(priv),
        "publicKey": str(pub),
        "keyId": key_id,
        "fingerprintSha256": fingerprint,
    }


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--private-key", default=str(pc.DEFAULT_PRIVATE_KEY))
    parser.add_argument("--public-key", default=str(pc.DEFAULT_PUBLIC_KEY))
    parser.add_argument("--key-id", default=pc.DEFAULT_KEY_ID, help="informational key identifier")
    parser.add_argument("--force", action="store_true", help="regenerate and overwrite existing keys")
    parser.add_argument("--json", action="store_true")
    return parser


def main(argv: Optional[list[str]] = None) -> int:
    args = build_parser().parse_args(argv)
    try:
        result = generate_keypair(
            args.private_key,
            args.public_key,
            force=args.force,
            key_id=args.key_id,
        )
    except pc.PackError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1
    if args.json:
        print(json.dumps(result, ensure_ascii=False, indent=2))
    elif result.get("created"):
        print(f"generated pack signing keypair")
        print(f"  private: {result['privateKey']}")
        print(f"  public:  {result['publicKey']}")
        print(f"  keyId:   {result['keyId']}")
    else:
        print(f"keypair already exists and matches: {result['privateKey']} / {result['publicKey']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
