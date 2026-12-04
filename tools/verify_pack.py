#!/usr/bin/env python3
"""Verify GTSP resource packs and indexes.

Examples::

    uv run --with cryptography python tools/verify_pack.py --pack release/packs/gtsp-pack-v1-full.zip
    uv run --with cryptography python tools/verify_pack.py \
        --pack release/packs/gtsp-pack-r1-to-r2-delta.zip \
        --base-manifest release/manifests/1/pack.json
    uv run --with cryptography python tools/verify_pack.py \
        --index release/Manifests/index.json --packs-dir release/packs

``--fixture`` runs a self-contained synthetic end-to-end test (no game assets).
"""
from __future__ import annotations

import argparse
import json
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path
from typing import Any, Dict, List, Mapping, Optional, Tuple

import pack_common as pc


def _diff_maps(expected: Mapping[str, Any], actual: Mapping[str, Any]) -> str:
    expected_keys = set(expected)
    actual_keys = set(actual)
    missing = sorted(expected_keys - actual_keys)
    extra = sorted(actual_keys - expected_keys)
    changed = sorted(
        path
        for path in expected_keys & actual_keys
        if expected[path] != actual[path]
    )
    parts: List[str] = []
    if missing:
        parts.append(f"missing={missing[:5]}")
    if extra:
        parts.append(f"extra={extra[:5]}")
    if changed:
        parts.append(f"different={changed[:5]}")
    return ", ".join(parts) if parts else "no differences"


def verify_pack_with_key(
    pack_path: str | Path,
    public_key,
    *,
    base_path: Optional[str | Path] = None,
    expected_key_id: Optional[str] = None,
    content_key: Optional[bytes] = None,
) -> Dict[str, Any]:
    path = Path(pack_path)
    raw, obj, sig, infos = pc.read_pack_zip(path)
    envelope = pc.verify_signature_bytes(raw, sig, public_key, expected_key_id)

    if obj.get("schemaVersion") != pc.SCHEMA_VERSION:
        raise pc.PackError(f"unsupported schemaVersion: {obj.get('schemaVersion')!r}")
    if obj.get("packFormat") != pc.PACK_FORMAT:
        raise pc.PackError(f"unsupported packFormat: {obj.get('packFormat')!r}")
    enc_meta = obj.get("encryption")
    if not isinstance(enc_meta, dict):
        raise pc.PackError("pack.json is missing encryption metadata")
    if enc_meta.get("alg") != pc.ENCRYPTION_ALG or enc_meta.get("format") != pc.CONTENT_FORMAT:
        raise pc.PackError(f"unsupported encryption metadata: {enc_meta!r}")
    if content_key is None:
        content_key = pc.load_content_key()
    pack_id = obj.get("packId")
    if not isinstance(pack_id, str) or not pack_id:
        raise pc.PackError("pack.json is missing packId")
    kind = obj.get("type")
    if kind not in ("full", "delta"):
        raise pc.PackError(f"unknown pack type: {kind!r}")
    pc.validate_min_app(obj.get("minApp"))

    raw_files = obj.get("files")
    files = pc.validate_file_map(raw_files, "files", allow_enc=True)
    for name, entry in raw_files.items():
        if entry.get("encSha256") is None or entry.get("encSize") is None:
            raise pc.PackError(f"pack payload is not encrypted: {name}")
    total_bytes, file_count = pc.totals(files)
    if obj.get("totalBytes") != total_bytes:
        raise pc.PackError(
            f"manifest totalBytes mismatch: declared={obj.get('totalBytes')!r} actual={total_bytes}"
        )
    if obj.get("fileCount") != file_count:
        raise pc.PackError(
            f"manifest fileCount mismatch: declared={obj.get('fileCount')!r} actual={file_count}"
        )
    pc.verify_payload_hashes(path, infos, raw_files, content_key=content_key)

    result: Dict[str, Any] = {
        "ok": True,
        "path": str(path),
        "packId": pack_id,
        "type": kind,
        "keyId": envelope.get("keyId"),
        "packJsonSha256": pc.sha256_bytes(raw),
        "zipSha256": pc.sha256_file(path),
        "fileCount": file_count,
        "totalBytes": total_bytes,
        "dataVersion": obj.get("dataVersion"),
        "versionLabel": obj.get("versionLabel"),
        "payloadVerified": True,
    }

    if kind == "full":
        result["packVersion"] = obj.get("packVersion")
        if not isinstance(result["packVersion"], int) or result["packVersion"] < 1:
            raise pc.PackError("full pack has invalid packVersion")
        result["targetVerified"] = True
        return result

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
        raise pc.PackError("delta pack has invalid from/to versions")
    target = pc.validate_file_map(obj.get("target"), "target")
    raw_deletes = obj.get("deletes")
    if not isinstance(raw_deletes, list) or any(not isinstance(item, str) for item in raw_deletes):
        raise pc.PackError("delta deletes must be an array of paths")
    deletes = list(raw_deletes)
    if len(set(deletes)) != len(deletes):
        raise pc.PackError("delta deletes contains duplicate paths")
    for name in deletes:
        pc.validate_arcname(name)
        if name in target:
            raise pc.PackError(f"deleted path also appears in target: {name}")
        if name in files:
            raise pc.PackError(f"path is both changed payload and deleted: {name}")
    for name, entry in files.items():
        if target.get(name) != {"size": entry["size"], "sha256": entry["sha256"]}:
            raise pc.PackError(f"payload entry {name} does not match target entry")

    result.update(
        {
            "fromPackVersion": from_version,
            "toPackVersion": to_version,
            "basePackJsonSha256": obj.get("basePackJsonSha256"),
            "deleteCount": len(deletes),
            "targetFileCount": len(target),
            "baseVerified": False,
            "targetVerified": True,
        }
    )

    if base_path is not None:
        base_raw, base_obj, base_map, base_zip = pc.load_base(base_path)
        if base_obj.get("packId") != pack_id:
            raise pc.PackError(
                f"base packId mismatch: base={base_obj.get('packId')!r} delta={pack_id!r}"
            )
        base_version = pc.base_version(base_obj)
        if base_version != from_version:
            raise pc.PackError(
                f"delta fromPackVersion ({from_version}) does not match base pack version "
                f"({base_version})"
            )
        actual_base_hash = pc.sha256_bytes(base_raw)
        if obj.get("basePackJsonSha256") != actual_base_hash:
            raise pc.PackError(
                "basePackJsonSha256 does not match the supplied base pack.json"
            )
        applied = dict(base_map)
        for name in deletes:
            if name not in applied:
                raise pc.PackError(f"delete path is not present in the base pack: {name}")
            del applied[name]
        applied.update(files)
        if applied != target:
            raise pc.PackError(
                "target map mismatch after applying delta: " + _diff_maps(target, applied)
            )
        result["baseVerified"] = True
        result["basePath"] = str(base_zip or Path(base_path))
    else:
        result["baseWarning"] = "no base pack supplied; target map was not reconstructed"

    return result


def _resolve_index_url(index_path: Path, url: str, packs_dir: Optional[Path]) -> Path:
    if not isinstance(url, str) or not url:
        raise pc.PackError("index entry has an empty url")
    if "\\" in url:
        raise pc.PackError(f"index url must use forward slashes: {url!r}")
    if url.startswith("/") or ":" in url.split("/", 1)[0]:
        raise pc.PackError(f"index url must be relative: {url!r}")
    parts = url.split("/")
    if any(part in ("", ".", "..") for part in parts):
        raise pc.PackError(f"unsafe index url: {url!r}")

    candidates: List[Path] = []
    if packs_dir is not None:
        candidates.append(Path(packs_dir) / url)
        candidates.append(Path(packs_dir) / parts[-1])
    index_dir = index_path.parent
    candidates.append(index_dir / url)
    candidates.append(index_dir.parent / url)
    candidates.append(index_dir / parts[-1])
    for candidate in candidates:
        if candidate.is_file():
            return candidate
    raise pc.PackError(f"index url not found on disk: {url!r}")


def _manifest_candidates(manifests_dir: Path, version: int) -> List[Path]:
    directory = manifests_dir / str(version)
    if not directory.is_dir():
        return []
    return [path for path in sorted(directory.glob("*.json")) if path.is_file()]


def _select_base_by_hash(candidates: List[Path], expected_hash: str) -> Optional[Path]:
    for candidate in candidates:
        try:
            raw, _obj, _file_map, _zip = pc.load_base(candidate)
        except pc.PackError:
            continue
        if pc.sha256_bytes(raw) == expected_hash:
            return candidate
    return None


def verify_index(
    index_path: str | Path,
    *,
    public_key_path: str | Path = pc.DEFAULT_PUBLIC_KEY,
    packs_dir: Optional[str | Path] = None,
    manifests_dir: Optional[str | Path] = None,
    expected_key_id: Optional[str] = None,
) -> Dict[str, Any]:
    path = Path(index_path)
    if not path.is_file():
        raise pc.PackError(f"index not found: {path}")
    sig_path = path.with_name(pc.INDEX_SIG)
    if not sig_path.is_file():
        raise pc.PackError(f"index signature not found: {sig_path}")
    raw = path.read_bytes()
    sig = sig_path.read_bytes()
    public_key = pc.load_verification_key(public_key_path)
    envelope = pc.verify_signature_bytes(raw, sig, public_key, expected_key_id)
    obj = pc.parse_json_bytes(raw, "index.json")
    if not isinstance(obj, dict):
        raise pc.PackError("index.json must contain a JSON object")
    if obj.get("schemaVersion") != pc.SCHEMA_VERSION:
        raise pc.PackError(f"index has unsupported schemaVersion: {obj.get('schemaVersion')!r}")
    pack_id = obj.get("packId")
    if not isinstance(pack_id, str) or not pack_id:
        raise pc.PackError("index is missing packId")
    latest = obj.get("latestPackVersion")
    if not isinstance(latest, int) or isinstance(latest, bool) or latest < 1:
        raise pc.PackError("index has invalid latestPackVersion")
    packs = obj.get("packs")
    deltas = obj.get("deltas")
    if not isinstance(packs, list) or not isinstance(deltas, list):
        raise pc.PackError("index packs/deltas must be arrays")

    pdir = Path(packs_dir).resolve() if packs_dir else None
    mdir = Path(manifests_dir).resolve() if manifests_dir else None

    full_paths: Dict[int, Path] = {}
    full_results: Dict[int, Dict[str, Any]] = {}
    full_entries: Dict[int, Dict[str, Any]] = {}
    versions: List[int] = []

    for entry in packs:
        if not isinstance(entry, dict):
            raise pc.PackError("index packs entries must be objects")
        version = entry.get("packVersion")
        if not isinstance(version, int) or isinstance(version, bool) or version < 1:
            raise pc.PackError("index full entry has invalid packVersion")
        if version in full_paths:
            raise pc.PackError(f"index lists duplicate full pack v{version}")
        zip_path = _resolve_index_url(path, entry.get("url"), pdir)
        stat = zip_path.stat()
        if entry.get("size") != stat.st_size:
            raise pc.PackError(f"index size mismatch for {zip_path.name}")
        if entry.get("sha256") != pc.sha256_file(zip_path):
            raise pc.PackError(f"index sha256 mismatch for {zip_path.name}")
        result = verify_pack_with_key(
            zip_path, public_key, expected_key_id=None
        )
        if result["type"] != "full" or result["packVersion"] != version:
            raise pc.PackError(f"index full v{version} points at a different pack")
        if entry.get("dataVersion") != result["dataVersion"]:
            raise pc.PackError(f"index dataVersion mismatch for full v{version}")
        if entry.get("versionLabel") != result["versionLabel"]:
            raise pc.PackError(f"index versionLabel mismatch for full v{version}")
        if entry.get("packId", pack_id) != pack_id:
            raise pc.PackError(f"index full v{version} packId mismatch")
        full_paths[version] = zip_path
        full_results[version] = result
        full_entries[version] = entry
        versions.append(version)

    prepared_deltas: List[Dict[str, Any]] = []
    seen_pairs: set[Tuple[int, int]] = set()
    for entry in deltas:
        if not isinstance(entry, dict):
            raise pc.PackError("index deltas entries must be objects")
        from_version = entry.get("fromPackVersion")
        to_version = entry.get("toPackVersion")
        if (
            not isinstance(from_version, int)
            or isinstance(from_version, bool)
            or not isinstance(to_version, int)
            or isinstance(to_version, bool)
            or from_version < 1
            or to_version <= from_version
        ):
            raise pc.PackError("index delta entry has invalid from/to versions")
        pair = (from_version, to_version)
        if pair in seen_pairs:
            raise pc.PackError(f"index lists duplicate delta r{from_version}->r{to_version}")
        seen_pairs.add(pair)
        zip_path = _resolve_index_url(path, entry.get("url"), pdir)
        stat = zip_path.stat()
        if entry.get("size") != stat.st_size:
            raise pc.PackError(f"index size mismatch for {zip_path.name}")
        if entry.get("sha256") != pc.sha256_file(zip_path):
            raise pc.PackError(f"index sha256 mismatch for {zip_path.name}")
        base_hash = entry.get("basePackJsonSha256")
        if not isinstance(base_hash, str) or len(base_hash) != 64:
            raise pc.PackError(
                f"index basePackJsonSha256 invalid for r{from_version}->r{to_version}"
            )
        prepared_deltas.append(
            {
                "entry": entry,
                "from": from_version,
                "to": to_version,
                "zip": zip_path,
                "baseHash": base_hash,
            }
        )

    # A delta may extend a full pack or an earlier delta layer.  Multiple
    # deltas can share the same target version but have different bases.
    delta_paths_by_to: Dict[int, List[Path]] = {}
    for item in prepared_deltas:
        delta_paths_by_to.setdefault(item["to"], []).append(item["zip"])
    delta_results: List[Dict[str, Any]] = []
    for item in prepared_deltas:
        from_version = item["from"]
        to_version = item["to"]
        zip_path = item["zip"]
        entry = item["entry"]

        candidates: List[Path] = []
        if from_version in full_paths:
            candidates.append(full_paths[from_version])
        if from_version in delta_paths_by_to:
            candidates.extend(delta_paths_by_to[from_version])
        if mdir is not None:
            candidates.extend(_manifest_candidates(mdir, from_version))
        base_path = _select_base_by_hash(candidates, item["baseHash"])
        if base_path is None and candidates:
            raise pc.PackError(
                f"index delta r{from_version}->r{to_version}: no available base layer "
                "matches basePackJsonSha256"
            )

        result = verify_pack_with_key(
            zip_path, public_key, base_path=base_path, expected_key_id=None
        )
        if result["type"] != "delta":
            raise pc.PackError(f"index delta r{from_version}->r{to_version} is not a delta")
        if result["fromPackVersion"] != from_version or result["toPackVersion"] != to_version:
            raise pc.PackError(f"index delta r{from_version}->r{to_version} version mismatch")
        if entry.get("basePackJsonSha256") != result["basePackJsonSha256"]:
            raise pc.PackError(
                f"index basePackJsonSha256 mismatch for r{from_version}->r{to_version}"
            )
        if to_version in full_results:
            # Re-open target manifest map for exact comparison.
            _raw, target_obj, _sig, _infos = pc.read_pack_zip(full_paths[to_version])
            _raw_d, delta_obj, _sig_d, _infos_d = pc.read_pack_zip(zip_path)
            if pc.effective_map(delta_obj) != pc.effective_map(target_obj):
                raise pc.PackError(
                    f"delta r{from_version}->r{to_version} target does not match full v{to_version}"
                )
        delta_results.append(result)
        versions.append(to_version)

    if not full_results and not delta_results:
        raise pc.PackError("index contains no packs")
    expected_latest = max(versions)
    if latest != expected_latest:
        raise pc.PackError(
            f"index latestPackVersion={latest} but newest referenced version is {expected_latest}"
        )

    return {
        "ok": True,
        "path": str(path),
        "packId": pack_id,
        "latestPackVersion": latest,
        "keyId": envelope.get("keyId"),
        "indexSha256": pc.sha256_bytes(raw),
        "fullPacks": len(packs),
        "deltas": len(deltas),
        "verifiedPacks": len(full_results) + len(delta_results),
        "verifyPayload": True,
    }


# ---------------------------------------------------------------------------
# Built-in synthetic fixture self-test
# ---------------------------------------------------------------------------


def _write_fixture_source(root: Path, *, version: str, label: str, data_js: str, assets: Dict[str, bytes]) -> None:
    root.mkdir(parents=True, exist_ok=True)
    (root / "data.js").write_text(data_js, encoding="utf-8")
    (root / "data.json").write_text(
        json.dumps(
            {
                "meta": {
                    "title": "fixture",
                    "version": version,
                    "versionLabel": label,
                }
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    for rel, data in assets.items():
        target = root / "assets" / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)


def _run_fixture_self_test(as_json: bool = False) -> int:
    tools_dir = Path(__file__).resolve().parent
    python = sys.executable
    steps: List[str] = []
    try:
        with tempfile.TemporaryDirectory(prefix="gtsp-verify-fixture-") as tmp:
            root = Path(tmp)
            key = root / "fixture-key.pem"
            pub = root / "fixture-pub.pem"
            subprocess.run(
                [
                    python,
                    str(tools_dir / "keygen_pack.py"),
                    "--private-key",
                    str(key),
                    "--public-key",
                    str(pub),
                    "--json",
                ],
                check=True,
                capture_output=True,
                text=True,
                encoding="utf-8",
            )
            steps.append("keygen")

            src1 = root / "src1"
            src2 = root / "src2"
            _write_fixture_source(
                src1,
                version="V1",
                label="fixture v1",
                data_js="globalThis.FIXTURE='v1';\n",
                assets={"a.txt": b"alpha", "nested/b.bin": b"bravo"},
            )
            _write_fixture_source(
                src2,
                version="V2",
                label="fixture v2",
                data_js="globalThis.FIXTURE='v2';\n",
                assets={"a.txt": b"alpha", "nested/c.bin": b"charlie"},
            )
            release = root / "release"
            subprocess.run(
                [
                    python,
                    str(tools_dir / "make_pack.py"),
                    "--source",
                    str(src1),
                    "--out",
                    str(release),
                    "--version",
                    "1",
                    "--built-at",
                    "2026-01-01T00:00:00+00:00",
                    "--key",
                    str(key),
                    "--public-key",
                    str(pub),
                    "--json",
                ],
                check=True,
                capture_output=True,
                text=True,
                encoding="utf-8",
            )
            steps.append("make_pack")

            full_zip = release / "packs" / "gtsp-pack-v1-full.zip"
            public_key = pc.load_verification_key(pub)
            full_result = verify_pack_with_key(full_zip, public_key)
            if full_result["fileCount"] != 4:
                raise pc.PackError("fixture full pack fileCount mismatch")
            steps.append("verify_full")

            subprocess.run(
                [
                    python,
                    str(tools_dir / "make_delta.py"),
                    "--source",
                    str(src2),
                    "--out",
                    str(release),
                    "--base-manifest",
                    str(release / "manifests" / "1" / "pack.json"),
                    "--to-version",
                    "2",
                    "--full-pack",
                    str(full_zip),
                    "--force",
                    "--key",
                    str(key),
                    "--public-key",
                    str(pub),
                    "--json",
                ],
                check=True,
                capture_output=True,
                text=True,
                encoding="utf-8",
            )
            steps.append("make_delta")

            delta_zip = release / "packs" / "gtsp-pack-r1-to-r2-delta.zip"
            delta_result = verify_pack_with_key(
                delta_zip,
                public_key,
                base_path=release / "manifests" / "1" / "pack.json",
            )
            if not delta_result["baseVerified"]:
                raise pc.PackError("fixture delta base was not verified")
            if delta_result["deleteCount"] != 1:
                raise pc.PackError("fixture delta delete count mismatch")
            steps.append("verify_delta")

            # Tamper: alter a payload byte without re-signing.
            bad_zip = root / "bad.zip"
            with zipfile.ZipFile(delta_zip) as src_zip, zipfile.ZipFile(bad_zip, "w") as dst_zip:
                for info in src_zip.infolist():
                    data = src_zip.read(info.filename)
                    if info.filename not in (pc.PACK_JSON, pc.PACK_SIG):
                        data = data + b"tampered"
                    dst_zip.writestr(info, data)
            try:
                verify_pack_with_key(
                    bad_zip,
                    public_key,
                    base_path=release / "manifests" / "1" / "pack.json",
                )
            except pc.PackError:
                steps.append("tamper_rejected")
            else:
                raise pc.PackError("tampered fixture pack was accepted")

            # Zip-slip fixture must be rejected before signature handling.
            slip = root / "slip.zip"
            with zipfile.ZipFile(slip, "w") as zf:
                zf.writestr("../evil.txt", b"nope")
            try:
                verify_pack_with_key(slip, public_key)
            except pc.PackError:
                steps.append("zip_slip_rejected")
            else:
                raise pc.PackError("zip-slip fixture was accepted")

        result = {"ok": True, "fixture": "synthetic", "steps": steps}
        if as_json:
            print(json.dumps(result, ensure_ascii=False, indent=2))
        else:
            print("fixture self-test passed: " + ", ".join(steps))
        return 0
    except (pc.PackError, subprocess.CalledProcessError, OSError) as exc:
        print(f"fixture self-test failed: {exc}", file=sys.stderr)
        return 1


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--pack", help="full or delta pack ZIP to verify")
    source.add_argument("--index", help="index.json to verify")
    source.add_argument("--fixture", action="store_true", help="run the synthetic self-test")
    parser.add_argument(
        "--base-manifest",
        "--base-pack",
        dest="base",
        default=None,
        help="base pack.json/manifest or base ZIP for delta target reconstruction",
    )
    parser.add_argument("--public-key", default=str(pc.DEFAULT_PUBLIC_KEY))
    parser.add_argument("--key-id", default=None, help="require this signature keyId")
    parser.add_argument("--packs-dir", default=None, help="override pack ZIP lookup for --index")
    parser.add_argument("--manifests-dir", default=None, help="manifest fallback for --index")
    parser.add_argument("--json", action="store_true")
    return parser


def main(argv: Optional[list[str]] = None) -> int:
    args = build_parser().parse_args(argv)
    try:
        if args.fixture:
            return _run_fixture_self_test(as_json=args.json)
        if args.pack:
            public_key = pc.load_verification_key(args.public_key)
            result = verify_pack_with_key(
                args.pack,
                public_key,
                base_path=args.base,
                expected_key_id=args.key_id,
            )
        else:
            result = verify_index(
                args.index,
                public_key_path=args.public_key,
                packs_dir=args.packs_dir,
                manifests_dir=args.manifests_dir,
                expected_key_id=args.key_id,
            )
    except pc.PackError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1
    if args.json:
        print(json.dumps(result, ensure_ascii=False, indent=2))
    else:
        if args.pack:
            print(
                f"OK {result['type']} pack: {result['path']} "
                f"(packId={result['packId']}, payload files={result['fileCount']})"
            )
            if result["type"] == "delta":
                print(
                    f"  r{result['fromPackVersion']} -> r{result['toPackVersion']}, "
                    f"deletes={result['deleteCount']}, target files={result['targetFileCount']}, "
                    f"baseVerified={result['baseVerified']}"
                )
        else:
            print(
                f"OK index: {result['path']} (latest v{result['latestPackVersion']}, "
                f"{result['fullPacks']} full, {result['deltas']} deltas)"
            )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
