#!/usr/bin/env python3
"""Build a signed layered delta pack from a base pack/manifest.

The delta contains only changed/new payload files, a complete ``target`` file
map, and a ``deletes`` list.  It is skipped (not published) when its ZIP is at
least ``--threshold`` (default 85%) of a full pack's size.

Example::

    uv run --with cryptography python tools/make_delta.py \
        --base-manifest release/manifests/1/pack.json \
        --source "E:/GreyThroat's Stronghold Protocol Simulator" \
        --to-version 2
"""
from __future__ import annotations

import argparse
import json
import sys
import tempfile
from pathlib import Path
from typing import Any, Dict, Optional

import pack_common as pc


def create_delta(
    source: str | Path,
    out: str | Path,
    *,
    base_manifest: str | Path,
    to_version: Optional[int] = None,
    key_path: str | Path = pc.DEFAULT_PRIVATE_KEY,
    public_key_path: str | Path = pc.DEFAULT_PUBLIC_KEY,
    content_key_path: str | Path = pc.DEFAULT_CONTENT_KEY,
    key_id: str = pc.DEFAULT_KEY_ID,
    min_electron: Optional[str] = None,
    min_android_version_code: Optional[int] = None,
    threshold: float = 0.85,
    full_pack: Optional[str | Path] = None,
    force: bool = False,
    notes: str = "",
) -> Dict[str, Any]:
    source_path = Path(source).resolve()
    out_path = Path(out).resolve()
    if not source_path.is_dir():
        raise pc.PackError(f"source directory not found: {source_path}")
    if not (0.0 < threshold <= 1.0):
        raise pc.PackError("--threshold must be in (0, 1]")

    base_raw, base_obj, base_map, base_zip = pc.load_base(base_manifest)
    from_version = pc.base_version(base_obj)
    pack_id = base_obj.get("packId", pc.DEFAULT_PACK_ID)
    target_version = to_version if to_version is not None else from_version + 1
    if target_version <= from_version:
        raise pc.PackError(
            f"toPackVersion ({target_version}) must be greater than base version ({from_version})"
        )

    private_key, _public_key = pc.require_matching_keypair(key_path, public_key_path)
    content_key = pc.load_content_key(content_key_path)

    new_map, source_paths = pc.build_file_map(source_path)
    meta = pc.read_data_meta(source_path)

    changed_plain: Dict[str, Dict[str, Any]] = {}
    for rel in sorted(new_map):
        if base_map.get(rel) != new_map[rel]:
            changed_plain[rel] = new_map[rel]
    deletes = sorted(set(base_map) - set(new_map))
    changed: Dict[str, Dict[str, Any]] = {}
    encrypted_payloads: Dict[str, bytes] = {}
    for rel, _entry in changed_plain.items():
        encrypted_entry, encrypted = pc.file_entry_encrypted(source_paths[rel], content_key)
        changed[rel] = encrypted_entry
        encrypted_payloads[rel] = encrypted

    if not changed and not deletes:
        return {
            "ok": True,
            "published": False,
            "reason": "no changes between base and source",
            "fromPackVersion": from_version,
            "toPackVersion": target_version,
        }

    payload_bytes, payload_count = pc.totals(changed_plain)
    target_bytes, target_count = pc.totals(new_map)

    base_min_app = base_obj.get("minApp", pc.DEFAULT_MIN_APP)
    if not isinstance(base_min_app, dict):
        base_min_app = pc.DEFAULT_MIN_APP
    effective_min_app = {
        "electron": min_electron
        if min_electron is not None
        else base_min_app.get("electron", pc.DEFAULT_MIN_APP["electron"]),
        "androidVersionCode": int(
            min_android_version_code
            if min_android_version_code is not None
            else base_min_app.get(
                "androidVersionCode", pc.DEFAULT_MIN_APP["androidVersionCode"]
            )
        ),
    }

    manifest: Dict[str, Any] = {
        "schemaVersion": pc.SCHEMA_VERSION,
        "packFormat": pc.PACK_FORMAT,
        "packId": pack_id,
        "type": "delta",
        "encryption": {
            "alg": pc.ENCRYPTION_ALG,
            "format": pc.CONTENT_FORMAT,
            "keyId": pc.CONTENT_KEY_ID,
        },
        "fromPackVersion": from_version,
        "toPackVersion": target_version,
        "basePackJsonSha256": pc.sha256_bytes(base_raw),
        "dataVersion": meta["dataVersion"],
        "versionLabel": meta["versionLabel"],
        "minApp": effective_min_app,
        "files": changed,
        "target": new_map,
        "deletes": deletes,
        "totalBytes": payload_bytes,
        "fileCount": payload_count,
    }
    if notes:
        manifest["notes"] = notes

    raw = pc.json_bytes(manifest)
    sig = pc.sign_bytes(raw, private_key, key_id)

    zip_path = (
        out_path
        / "packs"
        / pc.pack_zip_name("delta", target_version, from_version)
    )
    pc.guard_target_exists(zip_path, force, "delta zip")

    entries: Dict[str, Any] = {pc.PACK_JSON: raw, pc.PACK_SIG: sig}
    for rel in changed:
        entries[rel] = encrypted_payloads[rel]
    pc.write_deterministic_zip(zip_path, entries)
    delta_size = zip_path.stat().st_size

    reference_path: Optional[Path] = None
    probe_dir: Optional[tempfile.TemporaryDirectory] = None
    manifest_written = False
    try:
        if full_pack:
            candidate = Path(full_pack)
            if not candidate.is_file():
                raise pc.PackError(f"--full-pack not found: {candidate}")
            reference_path = candidate
        else:
            candidate = out_path / "packs" / pc.pack_zip_name("full", target_version)
            if candidate.is_file():
                reference_path = candidate
            else:
                reference_path = pc.find_full_pack(out_path, pack_id=pack_id)
        if reference_path is not None:
            full_size = reference_path.stat().st_size
        else:
            probe_dir = tempfile.TemporaryDirectory(prefix="gtsp-full-probe-")
            probe = Path(probe_dir.name) / "probe.zip"
            entries_full: Dict[str, Any] = {pc.PACK_JSON: raw, pc.PACK_SIG: sig}
            for rel in new_map:
                entries_full[rel] = source_paths[rel]
            pc.write_deterministic_zip(probe, entries_full)
            full_size = probe.stat().st_size
            probe.unlink(missing_ok=True)

        ratio = delta_size / full_size if full_size else 1.0
        if ratio >= threshold and not force:
            zip_path.unlink(missing_ok=True)
            return {
                "ok": True,
                "published": False,
                "reason": "delta is not smaller than the configured full-pack threshold",
                "fromPackVersion": from_version,
                "toPackVersion": target_version,
                "deltaSize": delta_size,
                "fullSize": full_size,
                "ratio": round(ratio, 4),
                "threshold": threshold,
                "payloadFileCount": payload_count,
                "deletes": len(deletes),
            }

        manifest_path = pc.write_manifest_copy(
            out_path, target_version, raw, sig, delta_from=from_version
        )
        manifest_written = True
    except BaseException:
        if not manifest_written:
            zip_path.unlink(missing_ok=True)
        raise
    finally:
        if probe_dir is not None:
            probe_dir.cleanup()

    result = {
        "ok": True,
        "published": True,
        "type": "delta",
        "packId": pack_id,
        "fromPackVersion": from_version,
        "toPackVersion": target_version,
        "dataVersion": meta["dataVersion"],
        "versionLabel": meta["versionLabel"],
        "zip": str(zip_path),
        "zipSize": delta_size,
        "zipSha256": pc.sha256_file(zip_path),
        "packJsonSha256": pc.sha256_bytes(raw),
        "basePackJsonSha256": manifest["basePackJsonSha256"],
        "manifest": str(manifest_path),
        "payloadFileCount": payload_count,
        "payloadBytes": payload_bytes,
        "targetFileCount": target_count,
        "targetBytes": target_bytes,
        "deletes": deletes,
        "ratio": round(ratio, 4),
        "fullReference": str(reference_path) if reference_path else "probe",
    }
    return result


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--source", required=True, help="new source directory")
    parser.add_argument("--out", default=str(pc.DEFAULT_RELEASE_ROOT))
    parser.add_argument(
        "--base-manifest",
        "--base-pack",
        dest="base_manifest",
        required=True,
        help="base pack.json (full or delta manifest) or a base pack ZIP",
    )
    parser.add_argument("--to-version", type=int, default=None, help="target packVersion (default: base+1)")
    parser.add_argument("--key", default=str(pc.DEFAULT_PRIVATE_KEY))
    parser.add_argument("--public-key", default=str(pc.DEFAULT_PUBLIC_KEY))
    parser.add_argument("--content-key", default=str(pc.DEFAULT_CONTENT_KEY))
    parser.add_argument("--key-id", default=pc.DEFAULT_KEY_ID)
    parser.add_argument("--min-electron", default=None)
    parser.add_argument("--min-android-version-code", type=int, default=None)
    parser.add_argument("--threshold", type=float, default=0.85, help="skip when delta/full >= this ratio")
    parser.add_argument("--full-pack", default=None, help="full ZIP used for the size comparison")
    parser.add_argument("--force", action="store_true", help="publish even when >= threshold, or overwrite")
    parser.add_argument("--notes", default="")
    parser.add_argument("--json", action="store_true")
    return parser


def main(argv: Optional[list[str]] = None) -> int:
    args = build_parser().parse_args(argv)
    try:
        result = create_delta(
            args.source,
            args.out,
            base_manifest=args.base_manifest,
            to_version=args.to_version,
            key_path=args.key,
            public_key_path=args.public_key,
            content_key_path=args.content_key,
            key_id=args.key_id,
            min_electron=args.min_electron,
            min_android_version_code=args.min_android_version_code,
            threshold=args.threshold,
            full_pack=args.full_pack,
            force=args.force,
            notes=args.notes,
        )
    except pc.PackError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1
    if args.json:
        print(json.dumps(result, ensure_ascii=False, indent=2))
    else:
        if result.get("published"):
            print(
                f"delta pack r{result['fromPackVersion']} -> r{result['toPackVersion']} written: "
                f"{result['zip']}"
            )
            print(
                f"  size: {pc.human_bytes(result['zipSize'])} "
                f"({result['payloadFileCount']} payload files, {len(result['deletes'])} deletes)"
            )
        else:
            print(f"delta not published: {result['reason']}")
            if "ratio" in result:
                print(
                    f"  delta={pc.human_bytes(result['deltaSize'])} "
                    f"full={pc.human_bytes(result['fullSize'])} ratio={result['ratio']:.2%}"
                )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
