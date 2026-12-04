# Assets Policy

This repository and the code-only installers produced from it contain **only
original application code and original UI assets**. They do not contain artwork,
game text, game data, icons, or other copyrighted material from Arknights,
Hypergryph, or PRTS.

Resource packs are built and distributed separately:

- They may contain copyrighted game artwork, text, names, and numeric data.
- They are not part of the MIT-licensed source repository.
- They are not included in the code-only Windows installer or Android APK.
- Redistribution of resource packs is subject to the rights of their owners.
- Resource-pack payloads are AES-256-GCM encrypted for casual-reuse protection;
  encryption does not grant any rights and is not absolute DRM.
- The app can download a pack from a user-configured URL or import a local zip.

`data.js`, `data.json`, `assets/`, resource-pack zips, APKs, installers,
keystores, and private signing keys are excluded from the public repository by
`.gitignore` and by the code-only build check.
