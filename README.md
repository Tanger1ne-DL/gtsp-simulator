# GTSP Simulator

GTSP Simulator is the code-only desktop/Android shell for the GreyThroat
Stronghold Protocol simulator. The repository contains original application
code, not game artwork or game data.

- Download: <https://github.com/Tanger1ne-DL/gtsp-simulator/releases/latest>
- Download page: <https://tanger1ne-dl.github.io/gtsp-simulator/>
- Privacy policy: <https://tanger1ne-dl.github.io/gtsp-simulator/privacy.html>
- Code signing policy: [`CODE_SIGNING.md`](CODE_SIGNING.md)

The app is split into two independent parts:

- **Code package**: Electron Windows app / Android WebView APK. Small, MIT
  licensed, no Arknights/PRTS art or data.
- **Resource pack**: `data.json`, `data.js`, and `assets/**`. Downloaded or
  imported separately. Resource packs are not part of the code repository or
  code-only installers.

Without a resource pack the app shows a resource manager. It never ships with
game assets. Resource pack payloads are AES-256-GCM encrypted; the PC server and
Android WebView decrypt them per request in memory.

## What is implemented

### PC (Electron)

- x64 and arm64 NSIS installers and portable builds.
- Fixed local code server on `127.0.0.1:18765`; stable localStorage origin.
- First-run resource manager: automatically scans the app folder, its
  distribution folder, Downloads, Desktop, and Documents for signed local
  packs; a folder picker covers other locations. Download a signed pack or
  import a local zip manually at any time.
- Signed full/delta resource packs, layered overlay, per-file SHA-256,
  ECDSA P-256 signatures, per-file AES-256-GCM encryption with in-memory
  decryption, atomic activation and rollback.
- In-app update panel for both resource packs and application updates.
- Single instance, window state, tray, menu, logs, crash recovery.
- electron-updater for installed NSIS builds; portable builds show a manual
  download path.

### Android

- Plain SDK WebView app, no Gradle/AndroidX, minSdk 24, targetSdk 35.
- Virtual `https://gts.local/` origin served by `shouldInterceptRequest`, so
  localStorage is stable and file access can stay disabled.
- Resource pack download/import/hot update and rollback; the import picker
  opens in Downloads. Android scoped storage prevents a general full-disk scan,
  so auto-discovery is PC-only.
- APK self-update: signed manifest, SHA-256, package/signature verification,
  custom `ContentProvider`, system install prompt, unknown-sources flow.
- Code-only APK target: under 5 MB.

## Requirements

- Node.js 20+ (tested with 24.20)
- npm 10+
- Python via `uv` for pack tooling (`uv` available)
- Android SDK build-tools 35.0.0 + platform android-35 + JDK for APK builds
- Windows for Electron packaging

## Development

```powershell
cd F:\GTSP\GTSP-electron
npm install
npm run dev
```

No pack installed? The Electron window shows `setup.html`. Import a pack zip or
configure a pack index URL.

Web-only smoke test without Electron:

```powershell
uv run python -m http.server 8899 --directory .\web
# serve data.json/assets separately only for local testing
```

Do not commit `data.json`, `data.js`, or any game assets to `web/`.

## Resource pack tools

The publisher source is the existing full simulator folder (data + assets):

`E:\GreyThroat's Stronghold Protocol Simulator`

Private keys are kept in `F:\GTSP\GTSP-secrets` and are never committed.

```powershell
uv run --with cryptography python tools\make_pack.py --source "E:\GreyThroat's Stronghold Protocol Simulator" --version 2
uv run --with cryptography python tools\make_delta.py --base-manifest release\manifests\2\pack.json --source "E:\GreyThroat's Stronghold Protocol Simulator" --to-version 3
uv run --with cryptography python tools\make_index.py
uv run --with cryptography python tools\verify_pack.py --pack release\packs\gtsp-pack-v2-full.zip
node tools\release-server.js --root release --port 8780
```

The pack index and pack manifests are signed with an ECDSA P-256 key. The
public key is `web/pack-public.pem`; the private key is only in
`F:\GTSP\GTSP-secrets\pack-signing-key.pem`.

Payload files are AES-256-GCM encrypted (`packFormat 2`). The raw 32-byte key
lives in `F:\GTSP\GTSP-secrets\pack-content-key.bin`; the client ships an XOR-0xA7
copy at `web/pack-key.bin` (excluded from the public repo). The server and
Android WebView decrypt per request in memory; direct unzip only yields
ciphertext.

Pack tools read the key from that default path, or from the file named by
`GTSP_PACK_CONTENT_KEY_FILE`. The CI secret `GTSP_PACK_CONTENT_KEY` is a
base64-encoded raw key used only by the client-key injection step; it is not a
file path.

## CI content-key injection

Public release builds must not commit `web/pack-key.bin`. Store the raw 32-byte
key as a base64 secret named `GTSP_PACK_CONTENT_KEY`:

```powershell
[Convert]::ToBase64String([IO.File]::ReadAllBytes("F:\GTSP\GTSP-secrets\pack-content-key.bin"))
```

The CI workflows decode the secret, XOR each byte with `0xA7`, and write
`web/pack-key.bin` before packaging. A build without that file can run but
cannot decrypt resource packs, so CI fails fast instead of producing a broken
client. The Android build script also requires the key and verifies it against
`F:\GTSP\GTSP-secrets\pack-content-key.bin` when that file is present.

The optional `GTSP_PACK_SHARE_JSON` secret injects `web/pack-share.json`
(provider, URL, extraction code, expected file name/size). If it is absent,
release workflows warn and build without the Baidu button.

## Build PC

```powershell
$env:ELECTRON_MIRROR = "https://npmmirror.com/mirrors/electron/"
$env:ELECTRON_BUILDER_BINARIES_MIRROR = "https://npmmirror.com/mirrors/electron-builder-binaries/"
$env:CSC_IDENTITY_AUTO_DISCOVERY = "false"
npm run build:pc
```

`build:pc` / `build:x64` / `build:arm64` / `pack` first run
`tools/check_pack_key.js` and refuse to package without a 32-byte
`web/pack-key.bin` (or with one that does not match the injected secret).

Outputs are in `dist/`. Artifact names are ASCII:

- `GTSP-1.0.0-Setup.exe` — universal NSIS installer (x64 + arm64)
- `GTSP-1.0.0-Portable.exe` — universal portable (x64 + arm64)
- `GTSP-1.0.0-x64-Setup.exe` / `GTSP-1.0.0-x64-Portable.exe` — x64 only
- `GTSP-1.0.0-arm64-Setup.exe` / `GTSP-1.0.0-arm64-Portable.exe` — arm64 only

The distribution uses the universal installer and universal portable. Generate
the updater manifest from the universal installer:

```powershell
node tools\make_latest_yml.js dist\GTSP-1.0.0-Setup.exe 1.0.0 dist\latest.yml
```

Unsigned builds work but Windows SmartScreen warns. Signing is not configured
in this environment.

## Build Android

```powershell
powershell -ExecutionPolicy Bypass -File .\android\build_apk.ps1 `
  -AppDir F:\GTSP\GTSP-electron `
  -Sdk "F:\...\c7873094-5ddc-421a-b3a6-f47f7e5c5604\_android_sdk" `
  -Keystore F:\GTSP\GTSP-secrets\android-release.keystore `
  -StorePass (Get-Content F:\GTSP\GTSP-secrets\android-keystore-password.txt -Raw).Trim() `
  -KeyPass (Get-Content F:\GTSP\GTSP-secrets\android-keystore-password.txt -Raw).Trim() `
  -Alias gtsp-release `
  -VersionCode 220000008 `
  -VersionName 1.0.0
```

`-VersionCode` is optional; when omitted the build script uses a monotonic value
stored in `android/.version-code` (starting above 220000000). Release builds
must keep using the same keystore forever, or installed users cannot update.

The new APK uses a **release keystore**. The old debug-signed APK cannot be
updated in place; uninstall it once. Back up `F:\GTSP\GTSP-secrets`; losing the
keystore prevents future APK updates.

## Distribution

The distribution folder is assembled by `tools\make_release.py`:

```text
E:\GreyThroat's Stronghold Protocol Simulator\GT's SP Simulator\
  PC\GTSP-1.0.0-Setup.exe          (x64 + arm64 installer)
  PC\GTSP-1.0.0-Setup.exe.blockmap
  PC\GTSP-1.0.0-Portable.exe       (x64 + arm64 portable)
  PC\latest.yml
  Android\GTSP-1.0.0.apk / android.json / android.json.sig
  ResourcePacks\index.json / index.sig / Packs\gtsp-pack-v2-full.zip
  Manifests\2\pack.json / pack.sig + index files
  Tools\release-server.js / start-release-server.bat
  README.md / LICENSE / THIRD_PARTY_NOTICES.md / CHECKSUMS.sha256
```

To use the distribution offline:

1. Install `PC\GTSP-1.0.0-Setup.exe` (or run the portable exe).
2. On first launch, either import `ResourcePacks\Packs\gtsp-pack-v2-full.zip`
   directly, or run `Tools\start-release-server.bat`, then set the resource
   index URL to `http://127.0.0.1:8780/index.json` and download.
3. For Android, copy `Android\GTSP-1.0.0.apk` to the device and install it.
   Import the same resource pack zip through the in-app file picker.

Point the in-app resource index at `ResourcePacks/index.json` (not the archival
`Manifests/index.json`), because pack URLs are relative to the ResourcePacks
root.

## Local pack discovery

On PC, first-run setup automatically looks for `gtsp-pack-*.zip` in the app
directory, a portable/distribution directory, Downloads, Desktop, and Documents.
It reads only `pack.json`/`pack.sig` from each zip, verifies the ECDSA
signature, and lists the pack for one-click import. If the pack is elsewhere,
"选择文件夹查找" scans an explicitly chosen folder. Nothing is uploaded and no
file contents outside those two zip members are read. Scanning local files for
this purpose is normal local file access; it does not grant rights to the
resource-pack artwork, which remains subject to the original rights holder.

`ResourcePacks` is intentionally separate: it may contain copyrighted game
assets, while the code installers/APK do not. Read `ASSETS_POLICY.md`.

## Baidu resource-pack helper

The setup page and the in-app update panel can show a "从百度网盘获取资源包"
button. It opens a Baidu share link with the extraction code prefilled, then
watches Downloads on PC and offers to import the downloaded ZIP automatically.

On Android, Baidu's mobile share page force-launches the Baidu Netdisk app
(`bdnetdisk://`); without that app the browser stops at
`ERR_UNKNOWN_URL_SCHEME`. The client checks for `com.baidu.netdisk` before
opening: if it is missing, it explains the requirement in a native dialog,
copies the link/extraction code to the clipboard, and offers the official
Baidu Netdisk download page instead of a dead browser tab. After downloading
the ZIP in the app (or copying it from a PC/QQ group), the user imports it with
the existing "从下载文件夹导入资源包" picker.

The share URL/code lives in `web/pack-share.json`, which is gitignored. Local
release builds read it from that file; CI release builds inject it from the
`GTSP_PACK_SHARE_JSON` repository secret. Without the file/secret the button is
hidden, so the public source tree never contains the share link.

## Update model

- Small season/data changes: resource pack update, no reinstall.
- PC feature changes: electron-updater (GitHub Releases or generic HTTPS feed).
- Android feature changes: new code-only APK downloaded and installed.
- No GitHub repository/token is configured yet; update URLs are placeholders.
  A local release server is included for end-to-end tests.
- Manifest URL fields are editable in the setup/resource manager. The signing
  public key is fixed in code and cannot be changed from the UI.

## SignPath

The code repo is structured to be public-repo-ready: MIT license, neutral
original icon, no game assets/data. SignPath Foundation still requires a public
repository, OSI license, active maintenance, a download page, and no proprietary
components. A fan project for a commercial game may still face IP/trademark
review even when art/data are excluded. See `docs/SIGNPATH.md`.

Local builds are unsigned until a certificate/SignPath integration is added.
The SignPath Foundation application is pending; see `CODE_SIGNING.md` for the
signing policy and `docs/PUBLISHING.md` for the repository/release checklist.
The download page states that Windows signing is being applied for through the
SignPath Foundation. If approved, signed artifacts will be built only by GitHub
Actions from this repository.

## Data sources and attribution

Resource packs are built by the publisher from the PRTS gamedata mirror
(`torappu.prts.wiki`) and PRTS Wiki pages/images, then selected, transformed,
and packaged by this project's tooling. PRTS is an independent wiki; the
project is not affiliated with or endorsed by PRTS or Hypergryph. Attribution
does not grant rights to the underlying game data or artwork; those remain
subject to the original rights holders' terms. See `THIRD_PARTY_NOTICES.md`.

## License

MIT for the code. Arknights/PRTS assets are not included and are not covered by
this license. See `ASSETS_POLICY.md` and `THIRD_PARTY_NOTICES.md`.
