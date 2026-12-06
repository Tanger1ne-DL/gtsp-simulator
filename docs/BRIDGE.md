# GTSP native bridge contract

`web/native-bridge.js` normalizes Electron preload and Android `GTSPNative` to one
`window.GTSP` object. All methods return Promises. Android Java methods return JSON
strings and are wrapped by `native-bridge.js`.

## Methods

```ts
window.GTSP.getState(): Promise<State>
window.GTSP.checkPack(): Promise<State>
window.GTSP.downloadPack(url?: string): Promise<State>
window.GTSP.importPack(): Promise<State>
window.GTSP.rollbackPack(): Promise<State>
window.GTSP.checkAppUpdate(): Promise<State>
window.GTSP.downloadAppUpdate(): Promise<State>
window.GTSP.installAppUpdate(): Promise<State>
window.GTSP.setSettings(patch: object): Promise<State>
window.GTSP.openExternal(url: string): Promise<{ ok?: boolean; mode?: string }>
window.GTSP.openLogs(): Promise<void>
```

Long operations only start a background task and return immediately. The UI polls
`getState()` every ~700 ms while the update modal is open or `busy` is true.

## State

```json
{
  "platform": "electron",
  "appVersion": "1.0.0",
  "hasPack": true,
  "packVersion": 5,
  "dataVersion": "V3_1_1",
  "versionLabel": "规程 上半版本 · 调整1.0.1",
  "canRollback": true,
  "busy": false,
  "phase": "idle",
  "percent": 0,
  "message": "",
  "error": "",
  "latestPackVersion": 5,
  "latestDataVersion": "V3_1_1",
  "packUpdateAvailable": false,
  "packNotes": "",
  "settings": {
    "packIndexUrl": "",
    "appUpdateUrl": "",
    "androidManifestUrl": ""
  },
  "appUpdate": {
    "available": false,
    "version": "",
    "notes": "",
    "downloaded": false,
    "canInstall": false,
    "manualUrl": ""
  },
  "portable": false
}
```

`phase`: `idle | checking | downloading | verifying | applying | done | error`.
`percent` is 0..100. `error` is user-facing Chinese text.

After a pack is activated the native layer may reload the page itself; the UI simply
shows completion. After an app update is installed the process restarts.
