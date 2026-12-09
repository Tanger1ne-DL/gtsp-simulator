# SignPath Foundation preparation

## Short answer

The project now has a public source repository, an MIT license, a public
download page, and a GitHub Release. The SignPath Foundation application is
being prepared; approval is not guaranteed.

Current status:

- Public repository: <https://github.com/Tanger1ne-DL/gtsp-simulator>
- Download page: <https://tanger1ne-dl.github.io/gtsp-simulator/>
- License: MIT (`LICENSE`).
- Release: `v1.0.0`, code-only Setup + APK.
- Open blocker: the GitHub account must enable two-factor authentication
  before applying.
- The original fan app contained Arknights/PRTS artwork and game data. Those are
  excluded from the code repo/installers and live in separate resource packs,
  which is required for a clean signed artifact.
- A fan project for a commercial game may still face IP/trademark review even
  when art/data are excluded. SignPath signing does not grant rights to the
  game IP.

## SignPath Foundation conditions (summary)

From SignPath Foundation's published terms:

- No malware or unwanted programs.
- OSI-approved open-source license for all components; no commercial
  dual-licensing.
- No proprietary/non-open-source components (system libraries excepted).
- Actively maintained.
- Already released in the form to be signed.
- Functionality documented on a download page or app store entry.
- The team must own the source/build and sign only its own binaries.
- The Foundation certificate is issued to the Foundation (publisher shown as
  SignPath Foundation), with HSM-held private key and policy constraints.

## What this repository does for eligibility

- MIT `LICENSE` for code.
- No `assets/`, `data.js`, `data.json`, resource packs, APKs, installers,
  keystores, private pack-signing key, or the AES content key in the repo
  (`.gitignore` + code-only build check). CI injects the content key and Android
  keystore from secrets for release builds.
- Neutral original app icon, not GreyThroat artwork.
- Separate Android Java source/build scripts.
- CI builds only from public source; resource packs are built/hosted separately.

## Integration plan

1. Create a public GitHub repository containing only this code tree.
2. Add a public README/download page and a release (unsigned).
3. Apply at <https://signpath.org/> with repository URL, download page, and
   project description.
4. After approval, add the SignPath GitHub Action secrets:
   - `SIGNPATH_API_TOKEN`
   - organization/project/policy/artifact-configuration identifiers
5. Sign the inner `GTSP-Simulator.exe`/DLLs and then the NSIS installer/portable
   executable. Electron's nested binaries must be covered by the artifact
   configuration.
6. Keep Android APK signing separate with `F:\GTSP\GTSP-secrets\android-release.keystore`.

The CI workflow in `.github/workflows/signpath.yml` is a template and is skipped
when secrets are absent.

## Encryption key in the signed build

The signed client must contain the AES content key to decrypt resource packs.
That key is a secret injected at build time (`web/pack-key.bin`), not committed.
It can still be extracted from a signed client by a determined user; encryption
is anti-casual-reuse, not absolute DRM. SignPath signs the code; it does not make
the key or the resource packs secret.

## Local builds

Unsigned local builds are supported:

```powershell
$env:CSC_IDENTITY_AUTO_DISCOVERY = "false"
npm run build:pc
```

SmartScreen may warn until the binary has a trusted signature/reputation.
