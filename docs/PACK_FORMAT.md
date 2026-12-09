# Resource pack format

## Index

`index.json` is signed over its exact raw bytes (`index.sig`).

```json
{
  "schemaVersion": 1,
  "packId": "gtsp-main",
  "generatedAt": "2026-12-04T18:00:00+08:00",
  "latestPackVersion": 5,
  "packs": [
    {
      "packVersion": 5,
      "dataVersion": "V3_1_1",
      "versionLabel": "规程 上半版本 · 调整1.0.1",
      "notes": "",
      "minApp": {"electron": "1.0.0", "androidVersionCode": 220000000},
      "url": "Packs/gtsp-pack-v5-full.zip",
      "size": 106000000,
      "sha256": "..."
    }
  ],
  "deltas": [
    {
      "fromPackVersion": 4,
      "toPackVersion": 5,
      "url": "Packs/gtsp-pack-r4-to-r5-delta.zip",
      "size": 1500000,
      "sha256": "...",
      "basePackJsonSha256": "..."
    }
  ]
}
```

Relative URLs are resolved against the index URL.

## Full pack

Zip root:

```text
pack.json
pack.sig
data.js
data.json
assets/...
```

`pack.json`:

```json
{
  "schemaVersion": 1,
  "packFormat": 2,
  "packId": "gtsp-main",
  "encryption": {
    "alg": "AES-256-GCM",
    "format": "gtsp-enc-v1",
    "keyId": "gtsp-content-2026"
  },
  "type": "full",
  "packVersion": 5,
  "dataVersion": "V3_1_1",
  "versionLabel": "规程 上半版本 · 调整1.0.1",
  "builtAt": "2026-12-04T17:13:00+08:00",
  "minApp": {"electron": "1.0.0", "androidVersionCode": 220000000},
  "files": {
    "data.js": {"size": 692723, "sha256": "...", "encSize": 692751, "encSha256": "..."},
    "assets/operators/x.png": {"size": 123, "sha256": "...", "encSize": 151, "encSha256": "..."}
  },
  "totalBytes": 106000000,
  "fileCount": 1598
}
```

## Delta pack

```json
{
  "schemaVersion": 1,
  "packFormat": 2,
  "packId": "gtsp-main",
  "encryption": {
    "alg": "AES-256-GCM",
    "format": "gtsp-enc-v1",
    "keyId": "gtsp-content-2026"
  },
  "type": "delta",
  "fromPackVersion": 4,
  "toPackVersion": 5,
  "basePackJsonSha256": "...",
  "dataVersion": "V3_1_2",
  "versionLabel": "...",
  "minApp": {"electron": "1.0.0", "androidVersionCode": 220000000},
  "files": {"data.js": {"size": 694000, "sha256": "...", "encSize": 694028, "encSha256": "..."}},
  "target": {"data.js": {"size": 694000, "sha256": "..."}, "assets/...": {}},
  "deletes": ["assets/removed.png"],
  "totalBytes": 1200000,
  "fileCount": 3
}
```

Only changed/new payload files are in the delta zip. `target` is the complete
plaintext post-update file map. The client overlays `files` onto the current
effective map, applies `deletes`, and requires exact equality with `target`.

## Payload encryption

Every payload file (data.js, data.json, assets/**) is encrypted with
AES-256-GCM. File bytes are:

```text
[12-byte nonce][ciphertext][16-byte GCM tag]
```

- `size` / `sha256` describe the plaintext.
- `encSize` / `encSha256` describe the ciphertext.
- `target` maps contain plaintext `size` / `sha256` only.
- The PC local server and Android `LocalContentClient` decrypt per request in
  memory; no plaintext asset is written to disk.
- Content key: raw 32 bytes in `F:\GTSP\GTSP-secrets\pack-content-key.bin`; shipped as
  XOR-0xA7 `web/pack-key.bin` and injected at build time. It is never served to
  the page.
- Nonces are derived deterministically from HMAC-SHA256(key, plaintext) so
  release ZIPs are reproducible.
- A determined user can still extract the key from the client; this is
  obfuscation/anti-casual-reuse, not absolute DRM.

## Signatures

`pack.sig` / `index.sig`:

```json
{"keyId":"gtsp-pack-2026","alg":"ES256","sig":"base64-DER"}
```

- ECDSA P-256 + SHA-256.
- Signature is over the exact raw bytes of `pack.json` / `index.json`.
- Public key: `web/pack-public.pem`.
- Private key: `F:\GTSP\GTSP-secrets\pack-signing-key.pem` (never committed).

## Runtime state

`active.json`:

```json
{
  "schemaVersion": 1,
  "packVersion": 5,
  "dataVersion": "V3_1_1",
  "versionLabel": "...",
  "layers": ["base-1", "delta-1-2", "delta-2-3"],
  "activeLayer": "delta-2-3",
  "lastPackJsonSha256": "...",
  "effectiveSha256": "...",
  "activatedAt": "..."
}
```

`effective.json`:

```json
{
  "schemaVersion": 1,
  "packVersion": 5,
  "dataVersion": "V3_1_1",
  "versionLabel": "...",
  "layers": ["base-1", "delta-1-2"],
  "files": {
    "data.json": {"layer": "base-1", "size": 1, "sha256": "...", "encSize": 29, "encSha256": "..."},
    "assets/x.png": {"layer": "delta-1-2", "size": 1, "sha256": "...", "encSize": 29, "encSha256": "..."}
  }
}
```

Encrypted entries keep the plaintext `size`/`sha256` for target-map and
integrity checks, plus ciphertext `encSize`/`encSha256` for on-disk accounting.
Legacy `packFormat 1` entries without enc fields remain readable but are not
produced by the current tools.

Layer directories are under `packs/`:
`base-<packVersion>` and `delta-<from>-<to>`.

## Security rules

- Reject zip traversal/absolute paths/backslashes/symlinks/case collisions.
- Verify zip SHA-256, signature, every payload hash, and exact target map.
- Stage first, activate atomically, keep previous chain for rollback.
- Local unsigned imports require explicit user consent and still verify internal
  hashes.
