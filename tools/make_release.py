#!/usr/bin/env python3
"""Assemble the GTSP distribution tree and checksums.

This script is deliberately tolerant of missing Electron/APK artifacts so it can
be run incrementally while the installers are still being built.  It copies:

    PC/            installers, blockmaps, latest.yml
    Android/       APK + signed android.json
    ResourcePacks/ index.json/index.sig + Packs/*.zip
    Manifests/     pack.json copies
    Tools/         release-server.js + start-release-server.bat
    README/LICENSE/THIRD_PARTY_NOTICES (when present)
    CHECKSUMS.sha256

Example::

    uv run --with cryptography python tools/make_release.py
    uv run --with cryptography python tools/make_release.py --no-copy-apk --dist-root D:/tmp/gtsp-dist
"""
from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import pack_common as pc

DEFAULT_DIST_ROOT = Path(r"E:\GreyThroat's Stronghold Protocol Simulator\GT's SP Simulator")
CHECKSUMS_NAME = "CHECKSUMS.sha256"


def read_app_version(repo: Path) -> str:
    package = repo / "package.json"
    if not package.is_file():
        return "1.0.0"
    try:
        obj = json.loads(package.read_text(encoding="utf-8"))
        version = obj.get("version")
        if isinstance(version, str) and version:
            return version
    except (OSError, json.JSONDecodeError):
        pass
    return "1.0.0"


def default_android_version_code() -> int:
    """Match android/build_apk.ps1: seconds since 2020-01-01."""
    return int((datetime.now() - datetime(2020, 1, 1)).total_seconds())


def _find_aapt2(repo: Path) -> Optional[str]:
    direct = shutil.which("aapt2") or shutil.which("aapt2.exe")
    if direct:
        return direct
    sdk_roots = [
        os.environ.get("ANDROID_HOME"),
        os.environ.get("ANDROID_SDK_ROOT"),
        str(repo / "_android_sdk"),
        str(Path(os.environ.get("LOCALAPPDATA", "")) / "Android" / "Sdk"),
        r"C:\Android\Sdk",
    ]
    for root in sdk_roots:
        if not root:
            continue
        build_tools = Path(root) / "build-tools"
        if not build_tools.is_dir():
            continue
        for candidate in sorted(build_tools.glob("*/aapt2.exe"), reverse=True):
            if candidate.is_file():
                return str(candidate)
    return None


def read_apk_badging(apk: Path, repo: Path) -> Tuple[Optional[int], Optional[str], Optional[str]]:
    """Best-effort versionCode/versionName extraction via aapt2."""
    aapt2 = _find_aapt2(repo)
    if not aapt2:
        return None, None, "aapt2 not found"
    try:
        completed = subprocess.run(
            [aapt2, "dump", "badging", str(apk)],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=60,
        )
    except (OSError, subprocess.SubprocessError) as exc:
        return None, None, f"aapt2 failed: {exc}"
    if completed.returncode != 0:
        return None, None, f"aapt2 exited {completed.returncode}"
    output = completed.stdout
    code_match = re.search(r"versionCode='(\d+)'", output)
    name_match = re.search(r"versionName='([^']*)'", output)
    code = int(code_match.group(1)) if code_match else None
    name = name_match.group(1) if name_match else None
    return code, name, None


def discover_apk(repo: Path, release_root: Path, explicit: Optional[str]) -> Optional[Path]:
    if explicit:
        path = Path(explicit)
        if not path.is_file():
            raise pc.PackError(f"--apk not found: {path}")
        return path.resolve()

    candidates: List[Path] = []
    for pattern in (
        release_root / "android" / "*.apk",
        repo / "android" / "*.apk",
        repo / "android" / "out" / "*.apk",
        repo / "dist" / "*.apk",
    ):
        candidates.extend(p for p in pattern.parent.glob(pattern.name) if p.is_file())
    excluded = re.compile(r"(unsigned|unaligned|base|debug)", re.IGNORECASE)
    candidates = [p for p in candidates if not excluded.search(p.name)]
    if not candidates:
        return None
    candidates.sort(key=lambda p: p.stat().st_mtime, reverse=True)
    return candidates[0].resolve()


def copy_file(src: Path, dest: Path, report: Dict[str, Any]) -> None:
    if src.resolve() == dest.resolve():
        report["skipped"].append(f"{dest} (source == destination)")
        return
    dest.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(src, dest)
    report["copied"].append(dest)


CHECKSUM_DIRS = ("PC", "Android", "ResourcePacks", "Manifests", "Tools")


def write_checksums(dist_root: Path, top_level_files: Optional[List[str]] = None) -> Path:
    """Checksum release subdirectories plus explicitly copied top-level docs.

    The distribution root may still contain the legacy portable app while the
    new layout is assembled incrementally, so unrelated root files are ignored.
    """
    files: List[Path] = []
    for dirname in CHECKSUM_DIRS:
        directory = dist_root / dirname
        if directory.is_dir():
            files.extend(path for path in directory.rglob("*") if path.is_file())
    for name in top_level_files or []:
        path = dist_root / name
        if path.is_file():
            files.append(path)
    lines: List[str] = []
    for path in sorted(set(files)):
        if path.name == CHECKSUMS_NAME:
            continue
        rel = path.relative_to(dist_root).as_posix()
        lines.append(f"{pc.sha256_file(path)}  {rel}")
    target = dist_root / CHECKSUMS_NAME
    pc.atomic_write_bytes(target, ("\n".join(lines) + ("\n" if lines else "")).encode("utf-8"))
    return target


def make_release(
    *,
    repo: str | Path = pc.REPO_ROOT,
    release_root: str | Path = pc.DEFAULT_RELEASE_ROOT,
    dist_root: str | Path = DEFAULT_DIST_ROOT,
    dist_input: Optional[str | Path] = None,
    apk: Optional[str | Path] = None,
    app_version: Optional[str] = None,
    android_version_code: Optional[int] = None,
    android_version_name: Optional[str] = None,
    notes: str = "",
    mandatory: bool = False,
    copy_apk: bool = True,
    key_path: str | Path = pc.DEFAULT_PRIVATE_KEY,
    public_key_path: str | Path = pc.DEFAULT_PUBLIC_KEY,
    key_id: str = pc.DEFAULT_KEY_ID,
) -> Dict[str, Any]:
    repo_path = Path(repo).resolve()
    release = Path(release_root).resolve()
    dist = Path(dist_root).resolve()
    input_root = Path(dist_input).resolve() if dist_input else repo_path / "dist"
    version = app_version or read_app_version(repo_path)

    report: Dict[str, Any] = {
        "ok": True,
        "appVersion": version,
        "releaseRoot": str(release),
        "distRoot": str(dist),
        "copied": [],
        "skipped": [],
        "warnings": [],
        "missing": [],
    }
    dist.mkdir(parents=True, exist_ok=True)

    # ---- PC artifacts -----------------------------------------------------
    pc_dir = dist / "PC"
    pc_dir.mkdir(parents=True, exist_ok=True)
    pc_copied = 0
    if input_root.is_dir():
        for pattern in ("*.exe", "*.blockmap", "latest*.yml"):
            for source in sorted(input_root.glob(pattern)):
                if source.is_file():
                    copy_file(source, pc_dir / source.name, report)
                    pc_copied += 1
    else:
        report["warnings"].append(f"PC build input not found: {input_root}")
    latest_yml = pc_dir / "latest.yml"
    if not latest_yml.exists():
        placeholder = (
            "# Placeholder generated by make_release.py.\n"
            "# Replace with electron-builder's dist/latest.yml when installers exist.\n"
            f"version: {version}\n"
            "files: []\n"
            'path: ""\n'
            'sha512: ""\n'
            f"releaseDate: '{pc.iso_now()}'\n"
        )
        pc.atomic_write_bytes(latest_yml, placeholder.encode("utf-8"))
        report["warnings"].append("latest.yml was not found; wrote a placeholder")
    report["pcFiles"] = pc_copied

    # ---- Android ----------------------------------------------------------
    apk_path = discover_apk(repo_path, release, str(apk) if apk else None)
    report["android"] = None
    if apk_path is not None and copy_apk:
        detected_code, detected_name, badging_warning = read_apk_badging(apk_path, repo_path)
        if badging_warning:
            report["warnings"].append(badging_warning)
        code = android_version_code if android_version_code is not None else detected_code
        name = android_version_name or detected_name or version
        if code is None:
            code = default_android_version_code()
            report["warnings"].append(
                "android versionCode was not supplied and could not be read from the APK; "
                f"using build-time formula value {code}"
            )
        android_dir = dist / "Android"
        android_dir.mkdir(parents=True, exist_ok=True)
        apk_dest = android_dir / f"GTSP-{name}.apk"
        copy_file(apk_path, apk_dest, report)
        android_obj = {
            "versionCode": int(code),
            "versionName": name,
            "apkUrl": apk_dest.name,
            "size": apk_dest.stat().st_size,
            "sha256": pc.sha256_file(apk_dest),
            "notes": notes,
            "mandatory": bool(mandatory),
        }
        raw = pc.json_bytes(android_obj)
        android_json = android_dir / "android.json"
        pc.atomic_write_bytes(android_json, raw)
        private_key, _public = pc.require_matching_keypair(key_path, public_key_path)
        pc.atomic_write_bytes(android_dir / "android.json.sig", pc.sign_bytes(raw, private_key, key_id))
        report["android"] = android_obj
    elif apk_path is None:
        report["missing"].append("APK (no release APK found)")
        report["warnings"].append("no APK found; Android/ and android.json were not updated")
    else:
        report["warnings"].append("APK found but --no-copy-apk was set")

    # ---- Resource packs ---------------------------------------------------
    resource_dir = dist / "ResourcePacks"
    packs_dir = resource_dir / "Packs"
    packs_dir.mkdir(parents=True, exist_ok=True)
    index_sources = [release / pc.INDEX_JSON, release / "Manifests" / pc.INDEX_JSON]
    index_source = next((p for p in index_sources if p.is_file()), None)
    pack_copied = 0
    if index_source is not None:
        copy_file(index_source, resource_dir / pc.INDEX_JSON, report)
        sig_source = index_source.with_name(pc.INDEX_SIG)
        if sig_source.is_file():
            copy_file(sig_source, resource_dir / pc.INDEX_SIG, report)
        else:
            report["warnings"].append(f"index signature missing: {sig_source}")
    else:
        report["missing"].append("pack index (run make_index.py)")
        report["warnings"].append("pack index not found; ResourcePacks/index.json was not written")

    for source in sorted((release / "packs").glob("*.zip")) if (release / "packs").is_dir() else []:
        copy_file(source, packs_dir / source.name, report)
        pack_copied += 1
    if pack_copied == 0:
        report["missing"].append("pack ZIPs")
        report["warnings"].append("no pack ZIPs found under release/packs")
    report["packFiles"] = pack_copied

    # ---- Manifests --------------------------------------------------------
    manifests_src = release / "manifests"
    manifests_dest = dist / "Manifests"
    manifests_dest.mkdir(parents=True, exist_ok=True)
    manifest_copied = 0
    if manifests_src.is_dir():
        for source in sorted(manifests_src.rglob("*")):
            if not source.is_file():
                continue
            rel = source.relative_to(manifests_src)
            if rel.as_posix() in (pc.INDEX_JSON, pc.INDEX_SIG):
                continue  # copied explicitly below (the dirs coincide on Windows)
            copy_file(source, manifests_dest / rel, report)
            manifest_copied += 1
    index_manifest = release / "Manifests" / pc.INDEX_JSON
    if index_manifest.is_file():
        copy_file(index_manifest, manifests_dest / pc.INDEX_JSON, report)
        sig_manifest = index_manifest.with_name(pc.INDEX_SIG)
        if sig_manifest.is_file():
            copy_file(sig_manifest, manifests_dest / pc.INDEX_SIG, report)
    report["manifestFiles"] = manifest_copied

    # ---- Tools ------------------------------------------------------------
    tools_dir = dist / "Tools"
    tools_dir.mkdir(parents=True, exist_ok=True)
    server_source = repo_path / "tools" / "release-server.js"
    if server_source.is_file():
        copy_file(server_source, tools_dir / "release-server.js", report)
    else:
        report["warnings"].append("tools/release-server.js not found")
    bat = (
        "@echo off\r\n"
        "setlocal\r\n"
        'cd /d "%~dp0.."\r\n'
        'node "%~dp0release-server.js" --root "%~dp0..\\ResourcePacks" --port 8780\r\n'
        "endlocal\r\n"
    )
    pc.atomic_write_bytes(tools_dir / "start-release-server.bat", bat.encode("utf-8"))

    # ---- Documentation ----------------------------------------------------
    top_level_files: List[str] = []
    for name in ("README.md", "LICENSE", "THIRD_PARTY_NOTICES.md", "ASSETS_POLICY.md"):
        source = repo_path / name
        if name == "README.md":
            distribution_readme = repo_path / "docs" / "DISTRIBUTION_README.md"
            # The public doc must not contain the Baidu share URL/code. A
            # gitignored local copy is used for the actual distribution when
            # the publisher has one.
            local_readme = repo_path / "docs" / "DISTRIBUTION_README.local.md"
            if local_readme.is_file():
                distribution_readme = local_readme
            if distribution_readme.is_file():
                source = distribution_readme
        if source.is_file():
            copy_file(source, dist / name, report)
            top_level_files.append(name)
        else:
            report["warnings"].append(f"documentation not found: {name}")

    # ---- Checksums --------------------------------------------------------
    checksums = write_checksums(dist, top_level_files)
    report["checksums"] = str(checksums)
    report["checksumCount"] = sum(
        1 for line in checksums.read_text(encoding="utf-8").splitlines() if line
    )
    report["copied"] = sorted({str(p) for p in report["copied"]})
    report["skipped"] = sorted(set(report["skipped"]))
    return report


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--repo", default=str(pc.REPO_ROOT))
    parser.add_argument("--release-root", default=str(pc.DEFAULT_RELEASE_ROOT))
    parser.add_argument("--dist-root", default=str(DEFAULT_DIST_ROOT))
    parser.add_argument("--dist-input", default=None, help="electron-builder output dir (default: <repo>/dist)")
    parser.add_argument("--apk", default=None, help="explicit release APK path")
    parser.add_argument("--app-version", default=None)
    parser.add_argument("--android-version-code", type=int, default=None)
    parser.add_argument("--android-version-name", default=None)
    parser.add_argument("--notes", default="")
    parser.add_argument("--mandatory", action="store_true")
    parser.add_argument("--no-copy-apk", action="store_true", help="do not publish an APK/android.json")
    parser.add_argument("--key", default=str(pc.DEFAULT_PRIVATE_KEY))
    parser.add_argument("--public-key", default=str(pc.DEFAULT_PUBLIC_KEY))
    parser.add_argument("--key-id", default=pc.DEFAULT_KEY_ID)
    parser.add_argument("--json", action="store_true")
    return parser


def main(argv: Optional[list[str]] = None) -> int:
    args = build_parser().parse_args(argv)
    try:
        report = make_release(
            repo=args.repo,
            release_root=args.release_root,
            dist_root=args.dist_root,
            dist_input=args.dist_input,
            apk=args.apk,
            app_version=args.app_version,
            android_version_code=args.android_version_code,
            android_version_name=args.android_version_name,
            notes=args.notes,
            mandatory=args.mandatory,
            copy_apk=not args.no_copy_apk,
            key_path=args.key,
            public_key_path=args.public_key,
            key_id=args.key_id,
        )
    except (pc.PackError, OSError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1
    if args.json:
        print(json.dumps(report, ensure_ascii=False, indent=2))
    else:
        print(f"release assembled: {report['distRoot']}")
        print(
            f"  copied files: {len(report['copied'])}, "
            f"packs: {report['packFiles']}, manifests: {report['manifestFiles']}"
        )
        if report.get("android"):
            android = report["android"]
            print(
                f"  android: {android['apkUrl']} "
                f"(versionCode {android['versionCode']}, {pc.human_bytes(android['size'])})"
            )
        if report["warnings"]:
            print("  warnings:")
            for warning in report["warnings"]:
                print(f"    - {warning}")
        print(f"  checksums: {report['checksums']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
