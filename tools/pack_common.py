"""Shared helpers for GTSP resource-pack tooling.

All pack/index signatures are raw-byte ECDSA P-256 (SHA-256) signatures in DER
form, wrapped in a small JSON envelope::

    {"keyId": "gtsp-pack-2026", "alg": "ES256", "sig": "<base64 DER>"}

The signed bytes are exactly the bytes written to ``pack.json`` / ``index.json``;
no JSON canonicalisation is performed by verifiers.

Run the tools through uv so the cryptography dependency is available::

    uv run --with cryptography python tools/make_pack.py --help
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import re
import shutil
import stat
import sys
import tempfile
import zipfile
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, Iterable, List, Mapping, Optional, Sequence, Tuple

try:  # cryptography is supplied by `uv run --with cryptography`
    from cryptography.exceptions import InvalidSignature
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import ec
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
except ImportError as exc:  # pragma: no cover - exercised only when dependency missing
    raise SystemExit(
        "cryptography is required; run this as "
        "`uv run --with cryptography python <script>`"
    ) from exc

SCHEMA_VERSION = 1
PACK_FORMAT = 2
ENCRYPTION_ALG = "AES-256-GCM"
CONTENT_FORMAT = "gtsp-enc-v1"
CONTENT_KEY_ID = "gtsp-content-2026"
CONTENT_KEY_XOR = 0xA7
DEFAULT_PACK_ID = "gtsp-main"
DEFAULT_KEY_ID = "gtsp-pack-2026"
DEFAULT_MIN_APP: Dict[str, Any] = {
    "electron": "1.0.0",
    "androidVersionCode": 220000000,
}
PACK_JSON = "pack.json"
PACK_SIG = "pack.sig"
INDEX_JSON = "index.json"
INDEX_SIG = "index.sig"
ZIP_DATE_TIME = (1980, 1, 1, 0, 0, 0)
CHUNK_SIZE = 1024 * 1024
MAX_SOURCE_FILES = 200_000

REPO_ROOT = Path(__file__).resolve().parents[1]
DEFAULT_PRIVATE_KEY = Path(
    os.environ.get("GTSP_PACK_SIGNING_KEY")
    or (REPO_ROOT.parent / "GTSP-secrets" / "pack-signing-key.pem")
)
DEFAULT_PUBLIC_KEY = Path(
    os.environ.get("GTSP_PACK_PUBLIC_KEY")
    or (REPO_ROOT / "web" / "pack-public.pem")
)
DEFAULT_CONTENT_KEY = Path(
    os.environ.get("GTSP_PACK_CONTENT_KEY_FILE")
    or (REPO_ROOT.parent / "GTSP-secrets" / "pack-content-key.bin")
)
DEFAULT_RELEASE_ROOT = REPO_ROOT / "release"

_SHA256_RE = re.compile(r"^[0-9a-f]{64}$")
_DRIVE_RE = re.compile(r"^[A-Za-z]:")


class PackError(Exception):
    """A user-facing validation or build error."""


# ---------------------------------------------------------------------------
# JSON / hashing helpers
# ---------------------------------------------------------------------------


def json_bytes(obj: Any) -> bytes:
    """Serialise an object deterministically to the bytes that get signed."""
    return (
        json.dumps(obj, ensure_ascii=False, indent=2, sort_keys=True) + "\n"
    ).encode("utf-8")


def parse_json_bytes(raw: bytes, what: str = "JSON") -> Any:
    try:
        return json.loads(raw.decode("utf-8-sig"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise PackError(f"{what} is not valid UTF-8 JSON: {exc}") from exc


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def sha256_file(path: os.PathLike | str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(CHUNK_SIZE), b""):
            h.update(chunk)
    return h.hexdigest()


def file_entry(path: os.PathLike | str) -> Dict[str, Any]:
    p = Path(path)
    st = p.stat()
    digest = sha256_file(p)
    if p.stat().st_size != st.st_size:
        raise PackError(f"file changed while hashing: {p}")
    return {"size": st.st_size, "sha256": digest}


def load_content_key(path: os.PathLike | str = DEFAULT_CONTENT_KEY) -> bytes:
    p = Path(path)
    if not p.is_file():
        raise PackError(f"content key not found: {p}")
    key = p.read_bytes()
    if len(key) != 32:
        raise PackError(f"content key must be 32 bytes, got {len(key)}")
    return key


def _aesgcm(key: bytes) -> AESGCM:
    if not isinstance(key, (bytes, bytearray)) or len(key) != 32:
        raise PackError("AES-256-GCM requires a 32-byte key")
    return AESGCM(bytes(key))


def encrypt_bytes(plain: bytes, key: bytes) -> bytes:
    # Deterministic nonce: same plaintext + key -> same ciphertext (reproducible
    # release hashes). Different content yields a different nonce; GCM nonce
    # reuse is limited to identical plaintext, which reveals nothing new.
    nonce = hmac.new(bytes(key), plain, hashlib.sha256).digest()[:12]
    return nonce + _aesgcm(key).encrypt(nonce, plain, None)


def decrypt_bytes(encrypted: bytes, key: bytes) -> bytes:
    if len(encrypted) < 12 + 16:
        raise PackError("encrypted payload is too short")
    nonce = encrypted[:12]
    try:
        return _aesgcm(key).decrypt(nonce, encrypted[12:], None)
    except Exception as exc:
        raise PackError(f"payload decryption failed: {exc}") from exc


def file_entry_encrypted(
    path: os.PathLike | str,
    key: bytes,
) -> Tuple[Dict[str, Any], bytes]:
    """Return (plaintext manifest entry + ciphertext fields, encrypted bytes)."""
    plain = Path(path).read_bytes()
    entry = {"size": len(plain), "sha256": sha256_bytes(plain)}
    encrypted = encrypt_bytes(plain, key)
    entry["encSize"] = len(encrypted)
    entry["encSha256"] = sha256_bytes(encrypted)
    return entry, encrypted


def iso_now() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def human_bytes(n: int) -> str:
    value = float(n)
    for unit in ("B", "KiB", "MiB", "GiB", "TiB"):
        if value < 1024.0 or unit == "TiB":
            return f"{value:.1f} {unit}" if unit != "B" else f"{int(value)} B"
        value /= 1024.0
    return f"{n} B"


def atomic_write_bytes(path: os.PathLike | str, data: bytes) -> None:
    dest = Path(path)
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_name(dest.name + f".tmp{os.getpid()}")
    try:
        with open(tmp, "wb") as fh:
            fh.write(data)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp, dest)
    except BaseException:
        try:
            tmp.unlink()
        except OSError:
            pass
        raise


def atomic_write_json(path: os.PathLike | str, obj: Any) -> bytes:
    raw = json_bytes(obj)
    atomic_write_bytes(path, raw)
    return raw


# ---------------------------------------------------------------------------
# Path validation
# ---------------------------------------------------------------------------


def validate_arcname(name: str) -> None:
    """Reject absolute, traversal, backslash, and empty path components."""
    if not isinstance(name, str) or not name:
        raise PackError("empty path in archive/manifest")
    if "\x00" in name:
        raise PackError(f"NUL byte in path: {name!r}")
    if name.startswith("/") or name.startswith("\\"):
        raise PackError(f"absolute path in archive/manifest: {name!r}")
    if "\\" in name:
        raise PackError(f"backslash path separator is not allowed: {name!r}")
    if _DRIVE_RE.match(name):
        raise PackError(f"drive-qualified path is not allowed: {name!r}")
    parts = name.split("/")
    if any(part in ("", ".", "..") for part in parts):
        raise PackError(f"unsafe path in archive/manifest: {name!r}")


def validate_file_map(
    obj: Any,
    what: str = "files",
    *,
    allow_enc: bool = False,
) -> Dict[str, Dict[str, Any]]:
    if not isinstance(obj, dict):
        raise PackError(f"{what} must be an object")
    result: Dict[str, Dict[str, Any]] = {}
    for name, entry in obj.items():
        validate_arcname(name)
        if not isinstance(entry, dict):
            raise PackError(f"{what}.{name} must be an object")
        size = entry.get("size")
        digest = entry.get("sha256")
        if not isinstance(size, int) or isinstance(size, bool) or size < 0:
            raise PackError(f"{what}.{name}.size must be a non-negative integer")
        if not isinstance(digest, str) or not _SHA256_RE.match(digest):
            raise PackError(f"{what}.{name}.sha256 must be 64 lowercase hex chars")
        allowed = {"size", "sha256"}
        if allow_enc:
            allowed |= {"encSize", "encSha256"}
            enc_size = entry.get("encSize")
            enc_digest = entry.get("encSha256")
            if enc_size is not None or enc_digest is not None:
                if not isinstance(enc_size, int) or isinstance(enc_size, bool) or enc_size < 28:
                    raise PackError(f"{what}.{name}.encSize must be at least 28")
                if not isinstance(enc_digest, str) or not _SHA256_RE.match(enc_digest):
                    raise PackError(f"{what}.{name}.encSha256 must be 64 lowercase hex chars")
        extra = set(entry) - allowed
        if extra:
            raise PackError(f"{what}.{name} has unknown fields: {sorted(extra)}")
        result[name] = {"size": size, "sha256": digest}
    return result


def totals(file_map: Mapping[str, Mapping[str, Any]]) -> Tuple[int, int]:
    return sum(int(v["size"]) for v in file_map.values()), len(file_map)


# ---------------------------------------------------------------------------
# Source scanning
# ---------------------------------------------------------------------------


def _walk_dir(root: Path, current: Path, prefix: str, files: Dict[str, Path], visited: set[str]) -> None:
    real = os.path.realpath(current)
    if real in visited:
        raise PackError(f"symlink/junction loop while scanning: {current}")
    visited.add(real)
    try:
        entries = sorted(os.scandir(current), key=lambda e: e.name)
    except OSError as exc:
        raise PackError(f"cannot scan {current}: {exc}") from exc
    for entry in entries:
        rel = f"{prefix}/{entry.name}" if prefix else entry.name
        try:
            if entry.is_dir(follow_symlinks=True):
                _walk_dir(root, Path(entry.path), rel, files, visited)
            elif entry.is_file(follow_symlinks=True):
                validate_arcname(rel)
                files[rel] = Path(entry.path)
        except OSError as exc:
            raise PackError(f"cannot read {entry.path}: {exc}") from exc
        if len(files) > MAX_SOURCE_FILES:
            raise PackError(f"source contains more than {MAX_SOURCE_FILES} files")


def scan_source(source: os.PathLike | str) -> Dict[str, Path]:
    """Return the whitelisted source map: data.js, data.json, assets/**."""
    root = Path(source).resolve()
    if not root.is_dir():
        raise PackError(f"source directory not found: {root}")
    files: Dict[str, Path] = {}
    for required in ("data.js", "data.json"):
        path = root / required
        if not path.is_file():
            raise PackError(f"source is missing required file: {path}")
        files[required] = path
    assets = root / "assets"
    if assets.is_dir():
        _walk_dir(root, assets, "assets", files, set())
    elif assets.exists():
        raise PackError(f"source assets path is not a directory: {assets}")
    return dict(sorted(files.items()))


def read_data_meta(source: os.PathLike | str) -> Dict[str, str]:
    path = Path(source) / "data.json"
    obj = parse_json_bytes(path.read_bytes(), "data.json")
    meta = obj.get("meta") if isinstance(obj, dict) else None
    if not isinstance(meta, dict):
        raise PackError("data.json has no meta object")
    version = meta.get("version")
    label = meta.get("versionLabel") or version
    if not isinstance(version, str) or not version.strip():
        raise PackError("data.json meta.version is missing")
    return {"dataVersion": version, "versionLabel": str(label)}


def build_file_map(source: os.PathLike | str) -> Tuple[Dict[str, Dict[str, Any]], Dict[str, Path]]:
    paths = scan_source(source)
    result: Dict[str, Dict[str, Any]] = {}
    for rel in sorted(paths):
        result[rel] = file_entry(paths[rel])
    return result, paths


# ---------------------------------------------------------------------------
# Keys and signatures
# ---------------------------------------------------------------------------


def load_signing_key(path: os.PathLike | str) -> ec.EllipticCurvePrivateKey:
    data = Path(path).read_bytes()
    try:
        key = serialization.load_pem_private_key(data, password=None)
    except (ValueError, TypeError) as exc:
        raise PackError(f"cannot load private key {path}: {exc}") from exc
    if not isinstance(key, ec.EllipticCurvePrivateKey) or key.curve.name != "secp256r1":
        raise PackError(f"private key {path} is not an ECDSA P-256 key")
    return key


def load_verification_key(path: os.PathLike | str) -> ec.EllipticCurvePublicKey:
    data = Path(path).read_bytes()
    try:
        key = serialization.load_pem_public_key(data)
    except (ValueError, TypeError) as exc:
        raise PackError(f"cannot load public key {path}: {exc}") from exc
    if not isinstance(key, ec.EllipticCurvePublicKey) or key.curve.name != "secp256r1":
        raise PackError(f"public key {path} is not an ECDSA P-256 key")
    return key


def keypair_matches(private_key: ec.EllipticCurvePrivateKey, public_key: ec.EllipticCurvePublicKey) -> bool:
    a = private_key.public_key().public_bytes(
        serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo
    )
    b = public_key.public_bytes(
        serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo
    )
    return a == b


def require_matching_keypair(private_path: os.PathLike | str, public_path: os.PathLike | str):
    private_key = load_signing_key(private_path)
    public_key = load_verification_key(public_path)
    if not keypair_matches(private_key, public_key):
        raise PackError(
            f"private key {private_path} does not match public key {public_path}"
        )
    return private_key, public_key


def _signing_algorithm():
    """Use RFC 6979 deterministic ECDSA when cryptography supports it.

    Deterministic signatures make the whole pack ZIP byte-reproducible for the
    same key and manifest.  Older cryptography releases fall back to a random
    nonce; the signature format is unchanged either way.
    """
    try:
        return ec.ECDSA(hashes.SHA256(), deterministic_signing=True)
    except TypeError:  # pragma: no cover - older cryptography
        return ec.ECDSA(hashes.SHA256())


def sign_bytes(data: bytes, private_key: ec.EllipticCurvePrivateKey, key_id: str) -> bytes:
    signature = private_key.sign(data, _signing_algorithm())
    envelope = {
        "keyId": key_id,
        "alg": "ES256",
        "sig": base64.b64encode(signature).decode("ascii"),
    }
    return json_bytes(envelope)


def verify_signature_bytes(
    data: bytes,
    signature_bytes: bytes,
    public_key: ec.EllipticCurvePublicKey,
    expected_key_id: Optional[str] = None,
) -> Dict[str, Any]:
    envelope = parse_json_bytes(signature_bytes, "signature file")
    if not isinstance(envelope, dict):
        raise PackError("signature file must contain a JSON object")
    key_id = envelope.get("keyId")
    alg = envelope.get("alg")
    encoded = envelope.get("sig")
    if not isinstance(key_id, str) or not key_id:
        raise PackError("signature envelope is missing keyId")
    if alg != "ES256":
        raise PackError(f"unsupported signature algorithm: {alg!r}")
    if not isinstance(encoded, str):
        raise PackError("signature envelope is missing sig")
    if expected_key_id and key_id != expected_key_id:
        raise PackError(
            f"signature keyId mismatch: expected {expected_key_id!r}, got {key_id!r}"
        )
    try:
        signature = base64.b64decode(encoded, validate=True)
    except (ValueError, TypeError) as exc:
        raise PackError(f"signature is not valid base64: {exc}") from exc
    try:
        public_key.verify(signature, data, ec.ECDSA(hashes.SHA256()))
    except InvalidSignature as exc:
        raise PackError("signature verification failed") from exc
    return envelope


# ---------------------------------------------------------------------------
# Deterministic ZIP writing / safe ZIP reading
# ---------------------------------------------------------------------------


def write_deterministic_zip(
    dest: os.PathLike | str,
    entries: Mapping[str, bytes | bytearray | os.PathLike | str],
    *,
    compresslevel: int = 6,
) -> None:
    """Write a stable ZIP (sorted names, fixed 1980 timestamps, no extras)."""
    target = Path(dest)
    target.parent.mkdir(parents=True, exist_ok=True)
    tmp = target.with_name(target.name + f".tmp{os.getpid()}")
    try:
        with zipfile.ZipFile(tmp, "w", allowZip64=True, compresslevel=compresslevel) as zf:
            for name in sorted(entries):
                validate_arcname(name)
                info = zipfile.ZipInfo(name, date_time=ZIP_DATE_TIME)
                info.compress_type = zipfile.ZIP_DEFLATED
                info.create_system = 0
                info.external_attr = (0o100644 & 0xFFFF) << 16
                payload = entries[name]
                if isinstance(payload, (bytes, bytearray)):
                    zf.writestr(info, bytes(payload))
                else:
                    with open(payload, "rb") as src, zf.open(info, "w") as out:
                        shutil.copyfileobj(src, out, CHUNK_SIZE)
        os.replace(tmp, target)
    except BaseException:
        try:
            tmp.unlink()
        except OSError:
            pass
        raise


def inspect_zip(
    path: os.PathLike | str,
    *,
    max_entries: int = 50_000,
    max_entry_uncompressed: int = 1 << 30,
    max_total_uncompressed: int = 4 << 30,
    max_ratio: int = 1000,
) -> Dict[str, zipfile.ZipInfo]:
    """Validate ZIP safety and return name -> ZipInfo."""
    target = Path(path)
    try:
        zf = zipfile.ZipFile(target)
    except (OSError, zipfile.BadZipFile) as exc:
        raise PackError(f"cannot open ZIP {target}: {exc}") from exc
    with zf:
        infos = zf.infolist()
        if len(infos) > max_entries:
            raise PackError(f"ZIP has too many entries ({len(infos)} > {max_entries})")
        result: Dict[str, zipfile.ZipInfo] = {}
        seen_case: set[str] = set()
        total = 0
        for info in infos:
            name = info.filename
            if info.is_dir():
                raise PackError(f"directory entries are not allowed in packs: {name!r}")
            validate_arcname(name)
            mode = (info.external_attr >> 16) & 0xFFFF
            if mode and stat.S_ISLNK(mode):
                raise PackError(f"symlink entry is not allowed: {name!r}")
            if info.flag_bits & 0x1:
                raise PackError(f"encrypted ZIP entry is not allowed: {name!r}")
            if info.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED):
                raise PackError(f"unsupported ZIP compression for {name!r}")
            folded = name.lower()
            if folded in seen_case:
                raise PackError(f"duplicate (case-insensitive) ZIP entry: {name!r}")
            seen_case.add(folded)
            if info.file_size > max_entry_uncompressed:
                raise PackError(f"ZIP entry too large: {name!r}")
            if (
                info.file_size > 1 << 20
                and info.compress_size > 0
                and info.file_size / info.compress_size > max_ratio
            ):
                raise PackError(f"suspicious compression ratio (zip bomb): {name!r}")
            total += info.file_size
            if total > max_total_uncompressed:
                raise PackError("ZIP uncompressed size limit exceeded")
            result[name] = info
        return result


def read_pack_zip(path: os.PathLike | str) -> Tuple[bytes, Dict[str, Any], bytes, Dict[str, zipfile.ZipInfo]]:
    infos = inspect_zip(path)
    if PACK_JSON not in infos:
        raise PackError(f"ZIP is missing {PACK_JSON}")
    if PACK_SIG not in infos:
        raise PackError(f"ZIP is missing {PACK_SIG}")
    with zipfile.ZipFile(path) as zf:
        raw = zf.read(PACK_JSON)
        sig = zf.read(PACK_SIG)
    obj = parse_json_bytes(raw, PACK_JSON)
    if not isinstance(obj, dict):
        raise PackError(f"{PACK_JSON} must contain a JSON object")
    return raw, obj, sig, infos


def verify_payload_hashes(
    zip_path: os.PathLike | str,
    infos: Mapping[str, zipfile.ZipInfo],
    file_map: Mapping[str, Mapping[str, Any]],
    *,
    content_key: Optional[bytes] = None,
) -> None:
    expected = set(file_map)
    actual = set(infos) - {PACK_JSON, PACK_SIG}
    missing = sorted(expected - actual)
    extra = sorted(actual - expected)
    if missing or extra:
        details: List[str] = []
        if missing:
            details.append(f"missing payload: {missing[:8]}")
        if extra:
            details.append(f"unexpected payload: {extra[:8]}")
        raise PackError("ZIP payload does not match manifest (" + "; ".join(details) + ")")
    with zipfile.ZipFile(zip_path) as zf:
        for name in sorted(expected):
            raw = zf.read(name)
            entry = file_map[name]
            if entry.get("encSha256") is not None:
                if content_key is None:
                    raise PackError(f"content key is required to verify encrypted payload {name}")
                if len(raw) != entry.get("encSize"):
                    raise PackError(
                        f"encrypted size mismatch for {name}: zip={len(raw)} manifest={entry.get('encSize')}"
                    )
                if sha256_bytes(raw) != entry.get("encSha256"):
                    raise PackError(f"encrypted sha256 mismatch for {name}")
                plain = decrypt_bytes(raw, content_key)
            else:
                plain = raw
            if len(plain) != entry["size"]:
                raise PackError(
                    f"size mismatch for {name}: payload={len(plain)} manifest={entry['size']}"
                )
            digest = sha256_bytes(plain)
            if digest != entry["sha256"]:
                raise PackError(f"sha256 mismatch for {name}: payload={digest}")


# ---------------------------------------------------------------------------
# Manifest helpers
# ---------------------------------------------------------------------------


def base_version(obj: Mapping[str, Any]) -> int:
    kind = obj.get("type")
    if kind == "full":
        value = obj.get("packVersion")
    elif kind == "delta":
        value = obj.get("toPackVersion")
    else:
        raise PackError(f"unknown pack type: {kind!r}")
    if not isinstance(value, int) or isinstance(value, bool):
        raise PackError("pack version missing or not an integer")
    return value


def effective_map(obj: Mapping[str, Any]) -> Dict[str, Dict[str, Any]]:
    kind = obj.get("type")
    if kind == "full":
        return validate_file_map(obj.get("files"), "files", allow_enc=True)
    if kind == "delta":
        return validate_file_map(obj.get("target"), "target")
    raise PackError(f"unknown pack type: {kind!r}")


def load_base(
    path: os.PathLike | str,
) -> Tuple[bytes, Dict[str, Any], Dict[str, Dict[str, Any]], Optional[Path]]:
    """Load a base full/delta pack from a ZIP or a manifest JSON file."""
    p = Path(path)
    if p.is_dir():
        p = p / PACK_JSON
    if not p.is_file():
        raise PackError(f"base manifest/pack not found: {p}")
    if zipfile.is_zipfile(p):
        raw, obj, _sig, infos = read_pack_zip(p)
        file_map = effective_map(obj)
        return raw, obj, file_map, p
    raw = p.read_bytes()
    obj = parse_json_bytes(raw, str(p))
    if not isinstance(obj, dict):
        raise PackError(f"{p} must contain a JSON object")
    return raw, obj, effective_map(obj), None


def pack_zip_name(kind: str, version: int, from_version: Optional[int] = None) -> str:
    if kind == "full":
        return f"gtsp-pack-v{version}-full.zip"
    if kind == "delta":
        if from_version is None:
            raise PackError("delta pack name requires from_version")
        return f"gtsp-pack-r{from_version}-to-r{version}-delta.zip"
    raise PackError(f"unknown pack kind: {kind}")


def next_pack_version(out: os.PathLike | str) -> int:
    root = Path(out)
    versions: List[int] = []
    pack_dir = root / "packs"
    if pack_dir.is_dir():
        for p in pack_dir.glob("*.zip"):
            match = re.search(r"-v(\d+)-full\.zip$", p.name)
            if match:
                versions.append(int(match.group(1)))
            match = re.search(r"-to-r(\d+)-delta\.zip$", p.name)
            if match:
                versions.append(int(match.group(1)))
    manifests = root / "manifests"
    if manifests.is_dir():
        for child in manifests.iterdir():
            if child.is_dir() and child.name.isdigit():
                versions.append(int(child.name))
    return max(versions, default=0) + 1


def write_manifest_copy(
    out: os.PathLike | str,
    version: int,
    raw: bytes,
    sig: bytes,
    *,
    delta_from: Optional[int] = None,
) -> Path:
    root = Path(out) / "manifests" / str(version)
    if delta_from is None:
        name = PACK_JSON
    else:
        name = f"delta-from-{delta_from}.json"
    path = root / name
    atomic_write_bytes(path, raw)
    sig_name = "pack.sig" if delta_from is None else f"delta-from-{delta_from}.sig"
    atomic_write_bytes(root / sig_name, sig)
    return path


def find_full_pack(
    out: os.PathLike | str,
    *,
    pack_id: Optional[str] = None,
    version: Optional[int] = None,
) -> Optional[Path]:
    pack_dir = Path(out) / "packs"
    if not pack_dir.is_dir():
        return None
    candidates: List[Tuple[int, Path]] = []
    for p in sorted(pack_dir.glob("*.zip")):
        try:
            _raw, obj, _sig, _infos = read_pack_zip(p)
        except PackError:
            continue
        if obj.get("type") != "full":
            continue
        if pack_id and obj.get("packId") != pack_id:
            continue
        pv = obj.get("packVersion")
        if not isinstance(pv, int):
            continue
        if version is not None and pv != version:
            continue
        candidates.append((pv, p))
    if not candidates:
        return None
    candidates.sort(key=lambda item: item[0], reverse=True)
    return candidates[0][1]


def validate_min_app(value: Any) -> Dict[str, Any]:
    if not isinstance(value, dict):
        raise PackError("minApp must be an object")
    electron = value.get("electron")
    android = value.get("androidVersionCode")
    if not isinstance(electron, str) or not electron:
        raise PackError("minApp.electron must be a non-empty string")
    if not isinstance(android, int) or isinstance(android, bool) or android < 0:
        raise PackError("minApp.androidVersionCode must be a non-negative integer")
    return {"electron": electron, "androidVersionCode": android}


def guard_target_exists(path: os.PathLike | str, force: bool, what: str) -> None:
    p = Path(path)
    if p.exists() and not force:
        raise PackError(f"{what} already exists: {p} (use --force to overwrite)")
