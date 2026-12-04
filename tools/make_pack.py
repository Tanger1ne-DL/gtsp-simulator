#!/usr/bin/env python3
"""Build a signed full GTSP resource pack.

The whitelisted source layout is::

    <source>/data.js
    <source>/data.json
    <source>/assets/**

Output (under the release root)::

    packs/gtsp-pack-v<version>-full.zip
    manifests/<version>/pack.json
    manifests/<version>/pack.sig

Example::

    uv run --with cryptography python tools/make_pack.py \
        --source "E:/GreyThroat's Stronghold Protocol Simulator" --version 1
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any, Dict, Optional

import pack_common as pc


def build_full_pack(
    source: str | Path,
    out: str | Path,
    *,
    version: Optional[int] = None,
    pack_id: str = pc.DEFAULT_PACK_ID,
    key_path: str | Path = pc.DEFAULT_PRIVATE_KEY,
    public_key_path: str | Path = pc.DEFAULT_PUBLIC_KEY,
    content_key_path: str | Path = pc.DEFAULT_CONTENT_KEY,
    key_id: str = pc.DEFAULT_KEY_ID,
    min_electron: str = pc.DEFAULT_MIN_APP["electron"],
    min_android_version_code: int = pc.DEFAULT_MIN_APP["androidVersionCode"],
    built_at: Optional[str] = None,
    notes: str = "",
    force: bool = False,
) -> Dict[str, Any]:
    source_path = Path(source).resolve()
    out_path = Path(out).resolve()
    if not source_path.is_dir():
        raise pc.PackError(f"source directory not found: {source_path}")

    private_key, _public_key = pc.require_matching_keypair(key_path, public_key_path)
    content_key = pc.load_content_key(content_key_path)

    _plain_map, source_paths = pc.build_file_map(source_path)
    files: Dict[str, Dict[str, Any]] = {}
    encrypted_payloads: Dict[str, bytes] = {}
    for rel in sorted(source_paths):
        entry, encrypted = pc.file_entry_encrypted(source_paths[rel], content_key)
        files[rel] = entry
        encrypted_payloads[rel] = encrypted
    meta = pc.read_data_meta(source_path)
    total_bytes, file_count = pc.totals(files)
    pack_version = version if version is not None else pc.next_pack_version(out_path)
    if pack_version < 1:
        raise pc.PackError("packVersion must be a positive integer")

    zip_path = out_path / "packs" / pc.pack_zip_name("full", pack_version)
    manifest_path = out_path / "manifests" / str(pack_version) / pc.PACK_JSON
    pc.guard_target_exists(zip_path, force, "pack zip")
    pc.guard_target_exists(manifest_path, force, "pack manifest")

    manifest: Dict[str, Any] = {
        "schemaVersion": pc.SCHEMA_VERSION,
        "packFormat": pc.PACK_FORMAT,
        "packId": pack_id,
        "type": "full",
        "encryption": {
            "alg": pc.ENCRYPTION_ALG,
            "format": pc.CONTENT_FORMAT,
            "keyId": pc.CONTENT_KEY_ID,
        },
        "packVersion": pack_version,
        "dataVersion": meta["dataVersion"],
        "versionLabel": meta["versionLabel"],
        "builtAt": built_at or pc.iso_now(),
        "minApp": {
            "electron": min_electron,
            "androidVersionCode": int(min_android_version_code),
        },
        "files": files,
        "totalBytes": total_bytes,
        "fileCount": file_count,
    }
    if notes:
        manifest["notes"] = notes

    raw = pc.json_bytes(manifest)
    sig = pc.sign_bytes(raw, private_key, key_id)

    entries: Dict[str, Any] = {pc.PACK_JSON: raw, pc.PACK_SIG: sig}
    for rel in files:
        entries[rel] = encrypted_payloads[rel]
    pc.write_deterministic_zip(zip_path, entries)
    pc.write_manifest_copy(out_path, pack_version, raw, sig)

    zip_size = zip_path.stat().st_size
    result = {
        "ok": True,
        "type": "full",
        "packId": pack_id,
        "packVersion": pack_version,
        "dataVersion": meta["dataVersion"],
        "versionLabel": meta["versionLabel"],
        "zip": str(zip_path),
        "zipSize": zip_size,
        "zipSha256": pc.sha256_file(zip_path),
        "packJsonSha256": pc.sha256_bytes(raw),
        "manifest": str(manifest_path),
        "fileCount": file_count,
        "totalBytes": total_bytes,
    }
    return result


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--source", required=True, help="directory containing data.js, data.json and assets/")
    parser.add_argument("--out", default=str(pc.DEFAULT_RELEASE_ROOT), help="release root (default: <repo>/release)")
    parser.add_argument("--version", type=int, default=None, help="packVersion (default: next unused integer)")
    parser.add_argument("--pack-id", default=pc.DEFAULT_PACK_ID)
    parser.add_argument("--key", default=str(pc.DEFAULT_PRIVATE_KEY), help="ECDSA P-256 private key PEM")
    parser.add_argument("--public-key", default=str(pc.DEFAULT_PUBLIC_KEY), help="ECDSA P-256 public key PEM")
    parser.add_argument("--content-key", default=str(pc.DEFAULT_CONTENT_KEY), help="32-byte AES content key")
    parser.add_argument("--key-id", default=pc.DEFAULT_KEY_ID)
    parser.add_argument("--min-electron", default=pc.DEFAULT_MIN_APP["electron"])
    parser.add_argument(
        "--min-android-version-code",
        type=int,
        default=pc.DEFAULT_MIN_APP["androidVersionCode"],
    )
    parser.add_argument("--built-at", default=None, help="override builtAt (for reproducible builds)")
    parser.add_argument("--notes", default="", help="optional release notes stored in pack.json")
    parser.add_argument("--force", action="store_true", help="overwrite an existing pack/manifest")
    parser.add_argument("--json", action="store_true", help="print a single JSON result object")
    return parser


def main(argv: Optional[list[str]] = None) -> int:
    args = build_parser().parse_args(argv)
    try:
        result = build_full_pack(
            args.source,
            args.out,
            version=args.version,
            pack_id=args.pack_id,
            key_path=args.key,
            public_key_path=args.public_key,
            content_key_path=args.content_key,
            key_id=args.key_id,
            min_electron=args.min_electron,
            min_android_version_code=args.min_android_version_code,
            built_at=args.built_at,
            notes=args.notes,
            force=args.force,
        )
    except pc.PackError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1
    if args.json:
        print(json.dumps(result, ensure_ascii=False, indent=2))
    else:
        print(f"full pack v{result['packVersion']} written: {result['zip']}")
        print(f"  size: {pc.human_bytes(result['zipSize'])}, files: {result['fileCount']}")
        print(f"  dataVersion: {result['dataVersion']} ({result['versionLabel']})")
        print(f"  manifest: {result['manifest']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
