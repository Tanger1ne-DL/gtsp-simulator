# Architecture

## Split

```text
code package (MIT)                 resource pack (separate)
  Electron shell                     data.json / data.js
  local code server                  assets/**
  web UI + setup                     pack.json + pack.sig
  Android WebView APK                 index.json + index.sig
```

The code package never contains game images/data. The app is usable only after a
resource pack is downloaded or imported.

## PC

- Electron main starts a loopback static server on `127.0.0.1:18765`.
- The server serves code files from resources and pack files resolved through
  `runtime/effective.json`.
- BrowserWindow loads `http://127.0.0.1:18765/setup.html` when no pack is active,
  otherwise `/`.
- `data-loader.js` fetches `/data.json`, sets `window.AK_DATA`, and then loads
  `/app.js`.
- Resource packs are downloaded/imported by the main process via preload IPC.
- Pack activation stops/restarts the static server and reloads Chromium.
- electron-updater handles NSIS application updates; portable builds expose a
  manual download URL.

## Android

- WebView loads `https://gts.local/`; `shouldInterceptRequest` maps code assets
  and the active pack's effective map. File/universal access are disabled.
- `GTSPNative` bridge provides state/download/import/rollback/APK-update methods;
  `native-bridge.js` normalizes them to `window.GTSP`.
- The pack store uses the same layered overlay and signatures as PC.
- APK self-update downloads a code-only APK, verifies its hash and signer, and
  opens the system installer through a custom ContentProvider.
- APK updates preserve `filesDir` packs and WebView localStorage when the package
  name/signing key are stable.

## Update channels

| Change | PC | Android |
|---|---|---|
| Season/data | resource pack (delta/full) | resource pack (delta/full) |
| Feature/app | electron-updater / manual portable | new APK self-update |
| Core code package | GitHub/generic feed | `android.json` |

No update host is configured by default. Set URLs in setup/settings or build a
local release server for tests. The signing public key is pinned in code.
