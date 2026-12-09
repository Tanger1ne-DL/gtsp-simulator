# Security

## Trust model

- Code package: MIT-licensed original code; no game assets/data.
- Resource packs: signed with an ECDSA P-256 project key; every payload file is
  SHA-256 hashed and the final effective map is compared exactly.
- Pack payloads are encrypted per file with AES-256-GCM. The client decrypts
  in memory and never writes plaintext assets to disk. This is an
  anti-casual-reuse measure, not absolute DRM: a determined user can extract the
  content key from the client, and the UI can still be screenshotted.
- Code-only installers/APKs contain no resource packs; the user downloads or
  imports a pack explicitly.
- Private pack signing key, AES content key, and Android release keystore live
  in `F:\GTSP\GTSP-secrets` and must never be committed or shipped unencrypted.

## Update verification

- `index.json` and `pack.json` are signed over their exact raw bytes.
- `pack.sig`/`index.sig` use ECDSA P-256 + SHA-256 and DER signatures.
- ZIP extraction rejects traversal, absolute paths, backslashes, symlinks,
  duplicate case-insensitive names, oversized entries, and suspicious
  compression ratios.
- Android APK updates additionally verify package name, version code, SHA-256,
  and the signing certificate of the installed app.
- The resource manager never executes JavaScript from a pack; the code build
  loads pack data through `data.json`.

## Local pack discovery

- PC first-run scan is limited to the app/portable directory, the user's
  Downloads/Desktop/Documents, and an optional folder chosen by the user.
- It enumerates `*.zip` names and reads only `pack.json`/`pack.sig` from each
  candidate, capped in size and entry count; the ECDSA signature must verify.
- It never uploads files, never scans unrelated document contents, and never
  writes to the candidates.
- Android cannot perform a general local scan under scoped storage; the SAF
  picker opens in Downloads and the user selects the pack explicitly.

## Local server

- Binds loopback only.
- Serves a fixed code allowlist and pack assets; no state-changing HTTP API.
- Rejects unexpected Host headers and path traversal.
- Serves `/pack-key.bin` as 404; the key is loaded by the server process only.
- No CORS by default.

## Electron hardening

- Context isolation enabled, Node integration disabled, webview tag disabled.
- Navigation and window-open limited to the local origin; external URLs go
  through the system browser after user action.
- Permission requests denied by default.
- Renderer crash/safe-mode recovery and rotated logs.

## Reporting

This is an unofficial fan project. Do not include copyrighted game assets in
security reports or public issues. Report code-only vulnerabilities privately to
the project maintainers once a repository/contact is configured.

## Signing

Windows builds in this environment are unsigned unless a certificate is
provided through SignPath/CI or `CSC_LINK`. Android APKs use a separate release
keystore; SignPath does not sign APKs.
