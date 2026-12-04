#!/usr/bin/env python3
"""Test-only helpers for mutating synthetic pack fixtures.

Never touches game assets.  Used by test/pack_tooling.test.js.
"""
from __future__ import annotations

import argparse
import json
import sys
import zipfile
from pathlib import Path

TOOLS = Path(__file__).resolve().parents[1] / "tools"
sys.path.insert(0, str(TOOLS))

import pack_common as pc  # noqa: E402


def read_entries(zip_path: Path) -> dict[str, bytes]:
    with zipfile.ZipFile(zip_path) as zf:
        return {info.filename: zf.read(info.filename) for info in zf.infolist()}


def write_entries(zip_path: Path, entries: dict[str, bytes]) -> None:
    with zipfile.ZipFile(zip_path, "w", allowZip64=True) as zf:
        for name in sorted(entries):
            zf.writestr(name, entries[name])


def mutate(args: argparse.Namespace) -> int:
    entries = read_entries(Path(args.input))
    if pc.PACK_JSON not in entries or pc.PACK_SIG not in entries:
        raise SystemExit("fixture is missing pack.json/pack.sig")
    manifest = pc.parse_json_bytes(entries[pc.PACK_JSON], "pack.json")
    payload_names = sorted(set(entries) - {pc.PACK_JSON, pc.PACK_SIG})
    resign = False

    if args.mode == "target":
        target = manifest.get("target")
        if not isinstance(target, dict) or not target:
            raise SystemExit("fixture pack has no target map")
        path = sorted(target)[0]
        original = target[path]["sha256"]
        target[path]["sha256"] = "0" * 64 if original != "0" * 64 else "1" * 64
        resign = True
    elif args.mode == "deletes":
        deletes = manifest.setdefault("deletes", [])
        deletes.append("assets/does-not-exist.txt")
        resign = True
    elif args.mode == "payload":
        if not payload_names:
            raise SystemExit("fixture pack has no payload entries")
        name = payload_names[0]
        entries[name] = entries[name] + b"tampered"
    elif args.mode == "manifest":
        manifest["packId"] = "tampered-pack-id"
    else:
        raise SystemExit(f"unknown mode: {args.mode}")

    raw = pc.json_bytes(manifest)
    if resign:
        private_key = pc.load_signing_key(args.key)
        entries[pc.PACK_JSON] = raw
        entries[pc.PACK_SIG] = pc.sign_bytes(raw, private_key, args.key_id)
    elif args.mode == "manifest":
        entries[pc.PACK_JSON] = raw
    write_entries(Path(args.output), entries)
    print(json.dumps({"ok": True, "mode": args.mode, "output": args.output}))
    return 0


def zip_slip(args: argparse.Namespace) -> int:
    out = Path(args.output)
    with zipfile.ZipFile(out, "w") as zf:
        zf.writestr("pack.json", b"{}")
        zf.writestr("pack.sig", b"{}")
        zf.writestr("../evil.txt", b"zip-slip")
    print(json.dumps({"ok": True, "output": str(out)}))
    return 0


def inspect(args: argparse.Namespace) -> int:
    with zipfile.ZipFile(args.zip) as zf:
        raw = zf.read(args.member)
    obj = json.loads(raw.decode("utf-8-sig"))
    print(json.dumps(obj, ensure_ascii=False, indent=2))
    return 0


def verify_sig(args: argparse.Namespace) -> int:
    public_key = pc.load_verification_key(args.public_key)
    envelope = pc.verify_signature_bytes(
        Path(args.data).read_bytes(),
        Path(args.signature).read_bytes(),
        public_key,
    )
    print(json.dumps({"ok": True, "keyId": envelope.get("keyId")}))
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)

    mutate_parser = sub.add_parser("mutate")
    mutate_parser.add_argument("--input", required=True)
    mutate_parser.add_argument("--output", required=True)
    mutate_parser.add_argument("--key", required=True)
    mutate_parser.add_argument("--key-id", default=pc.DEFAULT_KEY_ID)
    mutate_parser.add_argument(
        "--mode",
        required=True,
        choices=["target", "deletes", "payload", "manifest"],
    )
    mutate_parser.set_defaults(func=mutate)

    slip_parser = sub.add_parser("zip-slip")
    slip_parser.add_argument("--output", required=True)
    slip_parser.set_defaults(func=zip_slip)

    inspect_parser = sub.add_parser("inspect")
    inspect_parser.add_argument("--zip", required=True)
    inspect_parser.add_argument("--member", default="pack.json")
    inspect_parser.set_defaults(func=inspect)

    sig_parser = sub.add_parser("verify-sig")
    sig_parser.add_argument("--data", required=True)
    sig_parser.add_argument("--signature", required=True)
    sig_parser.add_argument("--public-key", required=True)
    sig_parser.set_defaults(func=verify_sig)

    args = parser.parse_args()
    return args.func(args)


if __name__ == "__main__":
    raise SystemExit(main())
