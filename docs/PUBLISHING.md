# Publishing and signing checklist

This repository is code-only. Never commit resource packs, `data.json`,
`data.js`, `web/assets/`, APKs, installers, private signing keys, keystores, or
the AES content key.

## Current status (2026-12-05)

- Public repo: <https://github.com/Tanger1ne-DL/gtsp-simulator>
- Download page: <https://tanger1ne-dl.github.io/gtsp-simulator/>
- Release `v1.0.1`: Setup + APK + metadata only (no Portable, no resource pack).
  Adds the Baidu resource-pack helper.
- `GTSP_PACK_CONTENT_KEY` Actions secret: configured.
- `GTSP_PACK_SHARE_JSON` Actions secret: configure before CI release builds so
  the Baidu button is included; it is not committed to the public repo.
- CI: passing.
- SignPath: application **submitted 2026-12-05** via the official form
  (reCAPTCHA completed manually; Mullvad VPN used for access). Awaiting manual
  review, typically 1–2 weeks. Watch `2257706570@qq.com`, including the spam
  folder.
- Local verification: release Setup was downloaded from GitHub, SHA-256 matched,
  installed, launched, and loaded the resource pack; the downloaded APK was
  installed on an emulator and launched successfully.

## 1. Preflight

```powershell
cd F:\GTSP-electron
npm test
node tools\check_code_only.js --dist-root dist --apk android\GTSP-1.0.0.apk
git status --short
```

Expected: tests pass, code-only check passes, and no `pack-key.bin`, pack,
keystore, or game data is staged.

## 2. Create the public GitHub repository

- Public repository, default branch `main`.
- MIT license (already present).
- The repository must contain only this code tree.
- Do **not** create a public GitHub repository for `ResourcePacks`. Publish it
  separately on a controlled net disk/private link. Hosting the full game-data
  pack publicly is a copyright/DMCA risk, and the pack ZIP is over GitHub's
  100 MiB file limit anyway.
- Binaries (Setup/Portable/APK) also exceed 100 MiB; attach them to a GitHub
  **Release**, not the source tree.

```powershell
git remote add origin https://github.com/<USER>/<REPO>.git
git push -u origin main
```

## 3. Create the first release

Tag `v1.0.0`, then attach:

- `PC\GTSP-1.0.0-Setup.exe`
- `PC\GTSP-1.0.0-Setup.exe.blockmap`
- `PC\GTSP-1.0.0-Portable.exe`
- `PC\latest.yml`
- `Android\GTSP-1.0.0.apk`
- `Android\android.json` / `android.json.sig`
- `CHECKSUMS.sha256`

The release page should explain: code-only; resource pack is downloaded
separately; pack is free, not for resale/commercial use; non-official fan tool;
PRTS/Hypergryph attribution; Android needs unknown-sources permission; PC
SmartScreen warning until signed.

## 4. GitHub Actions secrets

Only for the maintainer's release builds:

| Secret | Meaning |
|---|---|
| `GTSP_PACK_CONTENT_KEY` | base64 of the raw 32-byte AES key; injects `web/pack-key.bin` |
| `SIGNPATH_API_TOKEN` | SignPath token after approval |
| `SIGNPATH_ORGANIZATION_ID` | SignPath organization |
| `SIGNPATH_PROJECT_SLUG` | SignPath project |
| `SIGNPATH_SIGNING_POLICY_SLUG` | SignPath signing policy |
| `SIGNPATH_ARTIFACT_CONFIGURATION_SLUG` | SignPath artifact configuration |

Generate the content-key secret locally:

```powershell
[Convert]::ToBase64String([IO.File]::ReadAllBytes("F:\GTSP-secrets\pack-content-key.bin"))
```

Never commit `.github` secrets or the Android keystore. The Android release
keystore and the resource-pack ECDSA private key stay in `F:\GTSP-secrets`.

## 5. SignPath Foundation application

Apply at <https://signpath.org/apply.html> after the public repo and a
downloadable release exist. Enable two-factor authentication on the GitHub
account first; SignPath requires it.

Supply:

- repository URL: `https://github.com/Tanger1ne-DL/gtsp-simulator`;
- homepage/download page: `https://tanger1ne-dl.github.io/gtsp-simulator/`;
- download URL: `https://github.com/Tanger1ne-DL/gtsp-simulator/releases/latest`;
- privacy policy: `https://tanger1ne-dl.github.io/gtsp-simulator/privacy.html`;
- MIT license and short project description;
- statement that the code package contains no game assets or data;
- explanation that resource packs are separate and not signed by SignPath;
- build instructions (GitHub Actions, unsigned artifacts).

The form also asks for the applicant's first name, last name, and email, plus
category, description, reputation, maintainer type, build system, and discovery
channel. It uses reCAPTCHA, so submit it interactively.

SignPath requires an OSI-approved license, public source, active releases, no
proprietary components, and ownership of the build. Approval is not guaranteed
for a fan project based on a commercial game, even with code/assets separated.
Do not claim affiliation with Hypergryph or PRTS.

SignPath signs the Windows code (inner exe/DLLs + installer). It does **not**
sign the Android APK. The APK continues to use the project's release keystore.

## 6. Android signing

The existing APK is signed with `F:\GTSP-secrets\android-release.keystore`.
Keep that file and password backed up offline. Losing it prevents future APK
updates for installed users. Never upload it to GitHub.

## 7. Update URLs

After the release exists, configure:

- PC pack index: URL of the signed `index.json`;
- PC app feed: URL of `latest.yml` (GitHub Releases or generic HTTPS);
- Android manifest: URL of signed `android.json`.

Keep the resource-pack index on a separate controlled host. The app verifies
the fixed ECDSA public key, so do not replace `web/pack-public.pem` at runtime.

## 8. Before publishing a new version

1. Rebuild data/pack with publisher tools; sign and encrypt.
2. Bump app version / Android versionCode monotonically.
3. Rebuild PC + APK with `GTSP_PACK_CONTENT_KEY`.
4. Run `verify_pack.py`, `check_code_only.js`, and `npm test`.
5. Regenerate `CHECKSUMS.sha256` and `latest.yml`.
6. Publish code artifacts; publish the pack separately.
