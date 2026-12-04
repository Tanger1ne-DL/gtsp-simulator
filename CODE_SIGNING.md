# Code signing policy

GTSP Simulator publishes code-only Windows and Android clients. This document
describes how release artifacts are built and signed.

## Official source

Only the following repository is the official source:

<https://github.com/Tanger1ne-DL/gtsp-simulator>

Forks and third-party builds are not signed by this project.

## Windows — SignPath Foundation (application pending)

We are applying to the [SignPath Foundation](https://signpath.org/) program for
free code signing of the open-source Windows build.

Required statement if approved:

> Free code signing provided by SignPath.io, certificate by SignPath Foundation

Status: **pending approval**. Current Windows releases are unsigned.

### What will be signed

- The NSIS installer `GTSP-<version>-Setup.exe`.
- The application executable and DLLs inside the installer that SignPath's
  artifact configuration covers.

Portable builds are not published in the GitHub Release. Resource packs are not
part of the code build and are never signed.

### Build and signing process

- Only GitHub Actions builds from this public repository are submitted for
  signing.
- The workflow is `.github/workflows/signpath.yml` and runs manually.
- The build injects the resource-pack content key from the repository secret
  `GTSP_PACK_CONTENT_KEY`; the key is never committed.
- The private code-signing key is held by SignPath in an HSM. This project does
  not possess or store it.
- Local developer builds are never signed or published.

### Team roles (single-maintainer project)

- **Authors** (commit access):
  - <https://github.com/Tanger1ne-DL>
- **Reviewers** (review required for external pull requests):
  - <https://github.com/Tanger1ne-DL>
  - Policy: external pull requests are reviewed by the maintainer before merge.
- **Approvers** (each signing request requires explicit approval):
  - <https://github.com/Tanger1ne-DL>
  - Policy: every signing request is approved manually by the maintainer.

## Android

The APK is signed with the project's own release keystore, not by SignPath.
The keystore and password are kept offline and are never committed. Losing the
keystore prevents future in-place APK updates.

## Resource packs

Resource packs contain third-party game data/artwork, are distributed
separately, and are not part of the signed code artifacts. See
`ASSETS_POLICY.md` and `THIRD_PARTY_NOTICES.md`.

## Privacy

See <https://tanger1ne-dl.github.io/gtsp-simulator/privacy.html>.
