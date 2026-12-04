#!/usr/bin/env python3
"""Build the signed pack index from ``release/packs``.

The index is written to ``release/Manifests/index.json`` as required, and an
identical copy is written to ``release/index.json`` so the release server can
serve it at the release root.  Pack URLs are relative (``Packs/<file>``) as
defined in docs/PACK_FORMAT.md.
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import pack_common as pc


def build_index(
    out: str | Path,
    *,
    key_path: str | Path = pc.DEFAULT_PRIVATE_KEY,
    public_key_path: str | Path = pc.DEFAULT_PUBLIC_KEY,
    key_id: str = pc.DEFAULT_KEY_ID,
    pack_id: str = pc.DEFAULT_PACK_ID,
    keep: int = 5,
    generated_at: Optional[str] = None,
    verify_payload: bool = False,
) -> Dict[str, Any]:
    out_path = Path(out).resolve()
    pack_dir = out_path / "packs"
    if not pack_dir.is_dir():
        raise pc.PackError(f"pack directory not found: {pack_dir}")
    if keep < 1:
        raise pc.PackError("--keep must be at least 1")

    private_key, public_key = pc.require_matching_keypair(key_path, public_key_path)

    full_packs: List[Dict[str, Any]] = []
    delta_packs: List[Dict[str, Any]] = []
    full_by_version: Dict[int, Dict[str, Any]] = {}
    delta_by_pair: Dict[Tuple[int, int], Dict[str, Any]] = {}
    skipped: List[str] = []

    for zip_path in sorted(pack_dir.glob("*.zip")):
        raw, obj, sig, infos = pc.read_pack_zip(zip_path)
        pc.verify_signature_bytes(raw, sig, public_key, expected_key_id=None)
        if obj.get("schemaVersion") != pc.SCHEMA_VERSION:
            raise pc.PackError(f"{zip_path.name}: unsupported schemaVersion")
        if obj.get("packFormat") != pc.PACK_FORMAT:
            raise pc.PackError(f"{zip_path.name}: unsupported packFormat")
        if obj.get("packId") != pack_id:
            skipped.append(f"{zip_path.name} (packId {obj.get('packId')!r})")
            continue
        kind = obj.get("type")
        if kind not in ("full", "delta"):
            raise pc.PackError(f"{zip_path.name}: unknown pack type {kind!r}")
        pc.effective_map(obj)
        if verify_payload:
            raw_files = obj.get("files")
            pc.validate_file_map(raw_files, "files", allow_enc=True)
            pc.verify_payload_hashes(
                zip_path, infos, raw_files, content_key=pc.load_content_key()
            )

        stat = zip_path.stat()
        common = {
            "url": f"Packs/{zip_path.name}",
            "size": stat.st_size,
            "sha256": pc.sha256_file(zip_path),
        }
        if kind == "full":
            version = obj.get("packVersion")
            if not isinstance(version, int) or isinstance(version, bool) or version < 1:
                raise pc.PackError(f"{zip_path.name}: invalid packVersion")
            if version in full_by_version:
                raise pc.PackError(f"duplicate full pack for version {version}")
            entry = {
                "packVersion": version,
                "dataVersion": obj.get("dataVersion", ""),
                "versionLabel": obj.get("versionLabel", ""),
                "notes": obj.get("notes", ""),
                "minApp": pc.validate_min_app(obj.get("minApp")),
                **common,
            }
            full_packs.append(entry)
            full_by_version[version] = {
                "entry": entry,
                "raw": raw,
                "json": obj,
                "map": pc.effective_map(obj),
            }
        else:
            from_version = obj.get("fromPackVersion")
            to_version = obj.get("toPackVersion")
            if (
                not isinstance(from_version, int)
                or isinstance(from_version, bool)
                or not isinstance(to_version, int)
                or isinstance(to_version, bool)
                or from_version < 1
                or to_version <= from_version
            ):
                raise pc.PackError(f"{zip_path.name}: invalid from/to pack versions")
            pair = (from_version, to_version)
            if pair in delta_by_pair:
                raise pc.PackError(
                    f"duplicate delta pack r{from_version} -> r{to_version}"
                )
            base_hash = obj.get("basePackJsonSha256")
            if not isinstance(base_hash, str) or len(base_hash) != 64:
                raise pc.PackError(f"{zip_path.name}: invalid basePackJsonSha256")
            raw_deletes = obj.get("deletes", [])
            if not isinstance(raw_deletes, list) or any(
                not isinstance(item, str) for item in raw_deletes
            ):
                raise pc.PackError(f"{zip_path.name}: deletes must be an array of paths")
            for deleted in raw_deletes:
                pc.validate_arcname(deleted)
            entry = {
                "fromPackVersion": from_version,
                "toPackVersion": to_version,
                **common,
                "basePackJsonSha256": base_hash,
            }
            delta_packs.append(entry)
            delta_by_pair[pair] = {
                "entry": entry,
                "raw": raw,
                "json": obj,
                "map": pc.effective_map(obj),
            }

    if not full_packs and not delta_packs:
        raise pc.PackError(f"no packs found in {pack_dir}")

    # Deltas may chain (r1->r2, r2->r3, ...).  A base layer can be either an
    # indexed full pack or an earlier delta layer whose target version matches.
    for (from_version, to_version), delta in delta_by_pair.items():
        delta_layers = {
            pair[1]: layer for pair, layer in delta_by_pair.items()
        }
        obj = delta["json"]
        target_map = delta["map"]
        base_layer = full_by_version.get(from_version) or delta_layers.get(from_version)
        target_full = full_by_version.get(to_version)
        if base_layer is not None:
            expected = pc.sha256_bytes(base_layer["raw"])
            if delta["entry"]["basePackJsonSha256"] != expected:
                raise pc.PackError(
                    f"delta r{from_version}->r{to_version}: basePackJsonSha256 "
                    "does not match the indexed base layer"
                )
            applied = dict(base_layer["map"])
            for deleted in obj.get("deletes", []):
                if deleted not in applied:
                    raise pc.PackError(
                        f"delta r{from_version}->r{to_version}: delete path is not "
                        f"present in the base layer: {deleted}"
                    )
                del applied[deleted]
            payload = pc.validate_file_map(obj.get("files"), "files", allow_enc=True)
            applied.update(payload)
            if applied != target_map:
                raise pc.PackError(
                    f"delta r{from_version}->r{to_version}: applying payload to the "
                    "base layer does not reproduce target"
                )
        if target_full is not None and target_map != target_full["map"]:
            raise pc.PackError(
                f"delta r{from_version}->r{to_version}: target map does not "
                f"match full pack v{to_version}"
            )

    latest_versions = [entry["packVersion"] for entry in full_packs]
    latest_versions += [entry["toPackVersion"] for entry in delta_packs]
    latest_pack_version = max(latest_versions)
    cutoff = latest_pack_version - keep + 1
    latest_full_version = max(
        (entry["packVersion"] for entry in full_packs), default=None
    )

    # Keep the newest full pack even when the delta chain has moved past the
    # retention window, so a fresh install always has a full baseline.
    retained_full = sorted(
        (
            entry
            for entry in full_packs
            if entry["packVersion"] >= cutoff
            or entry["packVersion"] == latest_full_version
        ),
        key=lambda entry: entry["packVersion"],
    )
    retained_delta = sorted(
        (entry for entry in delta_packs if entry["toPackVersion"] >= cutoff),
        key=lambda entry: (entry["toPackVersion"], entry["fromPackVersion"]),
    )

    index_obj: Dict[str, Any] = {
        "schemaVersion": pc.SCHEMA_VERSION,
        "packId": pack_id,
        "generatedAt": generated_at or pc.iso_now(),
        "latestPackVersion": latest_pack_version,
        "packs": retained_full,
        "deltas": retained_delta,
    }
    raw = pc.json_bytes(index_obj)
    sig = pc.sign_bytes(raw, private_key, key_id)

    index_path = out_path / "Manifests" / pc.INDEX_JSON
    pc.atomic_write_bytes(index_path, raw)
    pc.atomic_write_bytes(index_path.with_name(pc.INDEX_SIG), sig)
    root_index = out_path / pc.INDEX_JSON
    pc.atomic_write_bytes(root_index, raw)
    pc.atomic_write_bytes(root_index.with_name(pc.INDEX_SIG), sig)

    return {
        "ok": True,
        "packId": pack_id,
        "latestPackVersion": latest_pack_version,
        "packs": len(retained_full),
        "deltas": len(retained_delta),
        "skipped": skipped,
        "index": str(index_path),
        "indexRootCopy": str(root_index),
        "indexSha256": pc.sha256_bytes(raw),
        "signature": pc.INDEX_SIG,
    }


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--out", default=str(pc.DEFAULT_RELEASE_ROOT))
    parser.add_argument("--key", default=str(pc.DEFAULT_PRIVATE_KEY))
    parser.add_argument("--public-key", default=str(pc.DEFAULT_PUBLIC_KEY))
    parser.add_argument("--key-id", default=pc.DEFAULT_KEY_ID)
    parser.add_argument("--pack-id", default=pc.DEFAULT_PACK_ID)
    parser.add_argument("--keep", type=int, default=5, help="retain packs for the last N versions")
    parser.add_argument("--generated-at", default=None, help="override generatedAt")
    parser.add_argument("--verify-payload", action="store_true", help="re-hash every payload entry")
    parser.add_argument("--json", action="store_true")
    return parser


def main(argv: Optional[list[str]] = None) -> int:
    args = build_parser().parse_args(argv)
    try:
        result = build_index(
            args.out,
            key_path=args.key,
            public_key_path=args.public_key,
            key_id=args.key_id,
            pack_id=args.pack_id,
            keep=args.keep,
            generated_at=args.generated_at,
            verify_payload=args.verify_payload,
        )
    except pc.PackError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1
    if args.json:
        print(json.dumps(result, ensure_ascii=False, indent=2))
    else:
        print(
            f"index written: {result['index']} "
            f"(latest v{result['latestPackVersion']}, "
            f"{result['packs']} full, {result['deltas']} deltas)"
        )
        if result["skipped"]:
            print(f"  skipped: {', '.join(result['skipped'])}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
