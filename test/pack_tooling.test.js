"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const REPO_ROOT = path.resolve(__dirname, "..");
const TOOLS = path.join(REPO_ROOT, "tools");
const FIXTURE_UTILS = path.join(__dirname, "fixture_utils.py");
const BUILT_AT = "2026-01-01T00:00:00+00:00";
let testContentKeyFile = "";

function pythonCommand(script, args) {
  const resolved = path.isAbsolute(script) ? script : path.join(TOOLS, script);
  if (process.env.GTSP_PYTHON) {
    return { command: process.env.GTSP_PYTHON, args: [resolved, ...args] };
  }
  return {
    command: process.env.UV || "uv",
    args: [
      "run",
      "--python",
      "3.12",
      "--no-project",
      "--with",
      "cryptography",
      "python",
      resolved,
      ...args,
    ],
  };
}

function runPy(script, args, { expectFailure = false } = {}) {
  const invocation = pythonCommand(script, args);
  const result = spawnSync(invocation.command, invocation.args, {
    encoding: "utf8",
    env: {
      ...process.env,
      PYTHONDONTWRITEBYTECODE: "1",
      ...(testContentKeyFile ? { GTSP_PACK_CONTENT_KEY_FILE: testContentKeyFile } : {}),
    },
    maxBuffer: 64 * 1024 * 1024,
    timeout: 300000,
  });
  if (result.error) throw result.error;
  if (!expectFailure && result.status !== 0) {
    throw new Error(
      `command failed (${result.status}): ${script} ${args.join(" ")}\n` +
        `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`
    );
  }
  return result;
}

function runJson(script, args) {
  const result = runPy(script, args);
  return JSON.parse(result.stdout);
}

function expectFailure(script, args, pattern) {
  const result = runPy(script, args, { expectFailure: true });
  assert.notEqual(result.status, 0, `expected failure: ${script} ${args.join(" ")}`);
  if (pattern) assert.match(result.stderr, pattern);
  return result;
}

function inspectPack(zipPath, member = "pack.json") {
  return JSON.parse(
    runPy(FIXTURE_UTILS, ["inspect", "--zip", zipPath, "--member", member]).stdout
  );
}

function writeSource(root, { version, label, dataJs, assets }) {
  fs.mkdirSync(path.join(root, "assets"), { recursive: true });
  fs.writeFileSync(path.join(root, "data.js"), dataJs, "utf8");
  fs.writeFileSync(
    path.join(root, "data.json"),
    JSON.stringify({ meta: { title: "fixture", version, versionLabel: label } }),
    "utf8"
  );
  for (const [rel, data] of Object.entries(assets)) {
    const target = path.join(root, "assets", rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, data);
  }
}

function sha256File(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

test("synthetic pack / delta / index / release lifecycle", async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gtsp-pack-tooling-"));
  try {
    testContentKeyFile = path.join(tmp, "fixture-content-key.bin");
    fs.writeFileSync(testContentKeyFile, crypto.randomBytes(32));
    const key = path.join(tmp, "fixture-key.pem");
    const pub = path.join(tmp, "fixture-pub.pem");
    const src1 = path.join(tmp, "src1");
    const src2 = path.join(tmp, "src2");
    const src3 = path.join(tmp, "src3");
    const src4 = path.join(tmp, "src4");
    const release = path.join(tmp, "release");
    const release2 = path.join(tmp, "release-deterministic");

    const big1 = crypto.randomBytes(65536);
    const big2 = crypto.randomBytes(65536);
    const big3 = crypto.randomBytes(65536);

    writeSource(src1, {
      version: "V1",
      label: "fixture v1",
      dataJs: "globalThis.FIXTURE='v1';\n",
      assets: {
        "a.txt": Buffer.from("alpha"),
        "big.bin": big1,
        "nested/b.bin": Buffer.from("bravo"),
      },
    });
    writeSource(src2, {
      version: "V2",
      label: "fixture v2",
      dataJs: "globalThis.FIXTURE='v2';\n",
      assets: {
        "a.txt": Buffer.from("alpha"),
        "big.bin": big1,
        "nested/c.bin": Buffer.from("charlie"),
      },
    });
    writeSource(src3, {
      version: "V3",
      label: "fixture v3",
      dataJs: "globalThis.FIXTURE='v3';\n",
      assets: {
        "a.txt": Buffer.from("alpha-v3"),
        "big.bin": big3,
        "nested/c.bin": Buffer.from("charlie-v3"),
      },
    });
    writeSource(src4, {
      version: "V4",
      label: "fixture v4",
      dataJs: "globalThis.FIXTURE='v4';\n",
      assets: {
        "a.txt": Buffer.from("alpha-v3"),
        "big.bin": big3,
        "nested/c.bin": Buffer.from("charlie-v3"),
      },
    });

    const keygen = runJson("keygen_pack.py", [
      "--private-key",
      key,
      "--public-key",
      pub,
      "--json",
    ]);
    assert.equal(keygen.ok, true);
    assert.equal(keygen.created, true);

    const keygenAgain = runJson("keygen_pack.py", [
      "--private-key",
      key,
      "--public-key",
      pub,
      "--json",
    ]);
    assert.equal(keygenAgain.created, false);

    const fixtureSelfTest = runJson("verify_pack.py", ["--fixture", "--json"]);
    assert.equal(fixtureSelfTest.ok, true);

    let full1;
    let delta;
    let full2;
    let index;

    await t.test("full pack is signed, hashed and deterministic", () => {
      const common = [
        "--source",
        src1,
        "--out",
        release,
        "--version",
        "1",
        "--built-at",
        BUILT_AT,
        "--key",
        key,
        "--public-key",
        pub,
        "--json",
      ];
      full1 = runJson("make_pack.py", common);
      assert.equal(full1.ok, true);
      assert.equal(full1.packVersion, 1);
      assert.equal(full1.dataVersion, "V1");
      assert.equal(full1.fileCount, 5);
      assert.match(full1.zip, /gtsp-pack-v1-full\.zip$/);

      const manifest = inspectPack(full1.zip);
      assert.equal(manifest.schemaVersion, 1);
      assert.equal(manifest.packFormat, 2);
      assert.equal(manifest.encryption.alg, "AES-256-GCM");
      assert.equal(manifest.packId, "gtsp-main");
      assert.equal(manifest.type, "full");
      assert.equal(manifest.packVersion, 1);
      assert.equal(manifest.dataVersion, "V1");
      assert.equal(manifest.versionLabel, "fixture v1");
      assert.equal(manifest.builtAt, BUILT_AT);
      assert.equal(manifest.fileCount, 5);
      assert.ok(manifest.files["data.js"]);
      assert.ok(manifest.files["data.json"]);
      assert.ok(manifest.files["assets/a.txt"]);
      assert.ok(manifest.files["assets/big.bin"]);
      assert.ok(manifest.files["assets/nested/b.bin"]);
      assert.equal(
        manifest.totalBytes,
        Object.values(manifest.files).reduce((sum, entry) => sum + entry.size, 0)
      );

      const sig = inspectPack(full1.zip, "pack.sig");
      assert.equal(sig.alg, "ES256");
      assert.equal(sig.keyId, "gtsp-pack-2026");
      assert.ok(sig.sig.length > 40);

      const verified = runJson("verify_pack.py", [
        "--pack",
        full1.zip,
        "--public-key",
        pub,
        "--json",
      ]);
      assert.equal(verified.ok, true);
      assert.equal(verified.payloadVerified, true);
      assert.equal(verified.fileCount, 5);

      const second = runJson("make_pack.py", [
        "--source",
        src1,
        "--out",
        release2,
        "--version",
        "1",
        "--built-at",
        BUILT_AT,
        "--key",
        key,
        "--public-key",
        pub,
        "--json",
      ]);
      assert.equal(
        sha256File(second.zip),
        sha256File(full1.zip),
        "deterministic ZIP should be byte-identical"
      );
      assert.deepEqual(
        fs.readFileSync(second.manifest),
        fs.readFileSync(full1.manifest),
        "pack.json bytes should be identical"
      );

      expectFailure(
        "make_pack.py",
        [
          "--source",
          src1,
          "--out",
          release,
          "--version",
          "1",
          "--built-at",
          BUILT_AT,
          "--key",
          key,
          "--public-key",
          pub,
        ],
        /already exists/
      );
    });

    await t.test("delta contains only changed payload, deletes and full target", () => {
      delta = runJson("make_delta.py", [
        "--source",
        src2,
        "--out",
        release,
        "--base-manifest",
        path.join(release, "manifests", "1", "pack.json"),
        "--to-version",
        "2",
        "--key",
        key,
        "--public-key",
        pub,
        "--json",
      ]);
      assert.equal(delta.published, true);
      assert.equal(delta.fromPackVersion, 1);
      assert.equal(delta.toPackVersion, 2);
      assert.equal(delta.payloadFileCount, 3);
      assert.deepEqual(delta.deletes, ["assets/nested/b.bin"]);
      assert.match(delta.zip, /gtsp-pack-r1-to-r2-delta\.zip$/);

      const manifest = inspectPack(delta.zip);
      assert.equal(manifest.type, "delta");
      assert.equal(manifest.fromPackVersion, 1);
      assert.equal(manifest.toPackVersion, 2);
      assert.equal(manifest.schemaVersion, 1);
      assert.equal(manifest.packFormat, 2);
      assert.equal(manifest.encryption.alg, "AES-256-GCM");
      assert.equal(manifest.dataVersion, "V2");
      assert.deepEqual(Object.keys(manifest.files).sort(), [
        "assets/nested/c.bin",
        "data.js",
        "data.json",
      ]);
      assert.deepEqual(manifest.deletes, ["assets/nested/b.bin"]);
      assert.equal(manifest.target["assets/a.txt"].sha256, inspectPack(full1.zip).files["assets/a.txt"].sha256);
      assert.equal(manifest.target["assets/nested/b.bin"], undefined);
      assert.ok(manifest.target["assets/nested/c.bin"]);
      assert.ok(manifest.target["assets/big.bin"]);
      assert.equal(manifest.fileCount, 3);
      assert.equal(
        manifest.totalBytes,
        Object.values(manifest.files).reduce((sum, entry) => sum + entry.size, 0)
      );
      assert.equal(
        manifest.basePackJsonSha256,
        sha256File(path.join(release, "manifests", "1", "pack.json"))
      );

      const verified = runJson("verify_pack.py", [
        "--pack",
        delta.zip,
        "--base-manifest",
        path.join(release, "manifests", "1", "pack.json"),
        "--public-key",
        pub,
        "--json",
      ]);
      assert.equal(verified.ok, true);
      assert.equal(verified.baseVerified, true);
      assert.equal(verified.deleteCount, 1);
      assert.equal(verified.targetFileCount, 5);

      const verifiedFromZip = runJson("verify_pack.py", [
        "--pack",
        delta.zip,
        "--base-pack",
        full1.zip,
        "--public-key",
        pub,
        "--json",
      ]);
      assert.equal(verifiedFromZip.baseVerified, true);
    });

    await t.test("full v2 and signed index", () => {
      full2 = runJson("make_pack.py", [
        "--source",
        src2,
        "--out",
        release,
        "--version",
        "2",
        "--built-at",
        BUILT_AT,
        "--key",
        key,
        "--public-key",
        pub,
        "--json",
      ]);
      assert.equal(full2.packVersion, 2);

      index = runJson("make_index.py", [
        "--out",
        release,
        "--key",
        key,
        "--public-key",
        pub,
        "--json",
      ]);
      assert.equal(index.ok, true);
      assert.equal(index.latestPackVersion, 2);
      assert.equal(index.packs, 2);
      assert.equal(index.deltas, 1);

      const indexObj = JSON.parse(
        fs.readFileSync(path.join(release, "Manifests", "index.json"), "utf8")
      );
      assert.equal(indexObj.schemaVersion, 1);
      assert.equal(indexObj.packId, "gtsp-main");
      assert.equal(indexObj.latestPackVersion, 2);
      assert.equal(indexObj.packs.length, 2);
      assert.equal(indexObj.deltas.length, 1);
      assert.ok(indexObj.packs.every((entry) => entry.url.startsWith("Packs/")));
      assert.match(indexObj.deltas[0].url, /gtsp-pack-r1-to-r2-delta\.zip$/);
      assert.ok(fs.existsSync(path.join(release, "Manifests", "index.sig")));
      assert.ok(fs.existsSync(path.join(release, "index.json")));
      assert.ok(fs.existsSync(path.join(release, "index.sig")));

      const verified = runJson("verify_pack.py", [
        "--index",
        path.join(release, "Manifests", "index.json"),
        "--packs-dir",
        path.join(release, "packs"),
        "--public-key",
        pub,
        "--json",
      ]);
      assert.equal(verified.ok, true);
      assert.equal(verified.latestPackVersion, 2);
      assert.equal(verified.fullPacks, 2);
      assert.equal(verified.deltas, 1);

      const verifiedRoot = runJson("verify_pack.py", [
        "--index",
        path.join(release, "index.json"),
        "--packs-dir",
        path.join(release, "packs"),
        "--public-key",
        pub,
        "--json",
      ]);
      assert.equal(verifiedRoot.ok, true);
    });

    await t.test("tamper, target mismatch, deletes and zip-slip are rejected", () => {
      const badPayload = path.join(tmp, "bad-payload.zip");
      runJson(FIXTURE_UTILS, [
        "mutate",
        "--input",
        full1.zip,
        "--output",
        badPayload,
        "--key",
        key,
        "--mode",
        "payload",
      ]);
      expectFailure(
        "verify_pack.py",
        ["--pack", badPayload, "--public-key", pub],
        /sha256 mismatch|size mismatch/
      );

      const badTarget = path.join(tmp, "bad-target.zip");
      runJson(FIXTURE_UTILS, [
        "mutate",
        "--input",
        delta.zip,
        "--output",
        badTarget,
        "--key",
        key,
        "--mode",
        "target",
      ]);
      expectFailure(
        "verify_pack.py",
        [
          "--pack",
          badTarget,
          "--base-manifest",
          path.join(release, "manifests", "1", "pack.json"),
          "--public-key",
          pub,
        ],
        /target map mismatch/
      );

      const badDeletes = path.join(tmp, "bad-deletes.zip");
      runJson(FIXTURE_UTILS, [
        "mutate",
        "--input",
        delta.zip,
        "--output",
        badDeletes,
        "--key",
        key,
        "--mode",
        "deletes",
      ]);
      expectFailure(
        "verify_pack.py",
        [
          "--pack",
          badDeletes,
          "--base-manifest",
          path.join(release, "manifests", "1", "pack.json"),
          "--public-key",
          pub,
        ],
        /delete path is not present/
      );

      const badManifest = path.join(tmp, "bad-manifest.zip");
      runJson(FIXTURE_UTILS, [
        "mutate",
        "--input",
        full1.zip,
        "--output",
        badManifest,
        "--key",
        key,
        "--mode",
        "manifest",
      ]);
      expectFailure(
        "verify_pack.py",
        ["--pack", badManifest, "--public-key", pub],
        /signature verification failed/
      );

      const slip = path.join(tmp, "zip-slip.zip");
      runJson(FIXTURE_UTILS, ["zip-slip", "--output", slip]);
      expectFailure(
        "verify_pack.py",
        ["--pack", slip, "--public-key", pub],
        /unsafe path|absolute path|backslash/
      );

      const tamperDir = path.join(tmp, "index-tamper");
      fs.mkdirSync(tamperDir, { recursive: true });
      const tamperedIndex = JSON.parse(
        fs.readFileSync(path.join(release, "Manifests", "index.json"), "utf8")
      );
      tamperedIndex.latestPackVersion = 99;
      fs.writeFileSync(
        path.join(tamperDir, "index.json"),
        JSON.stringify(tamperedIndex),
        "utf8"
      );
      fs.copyFileSync(
        path.join(release, "Manifests", "index.sig"),
        path.join(tamperDir, "index.sig")
      );
      expectFailure(
        "verify_pack.py",
        [
          "--index",
          path.join(tamperDir, "index.json"),
          "--packs-dir",
          path.join(release, "packs"),
          "--public-key",
          pub,
        ],
        /signature verification failed/
      );
    });

    await t.test("oversized delta is skipped at the 85% threshold", () => {
      const skipped = runJson("make_delta.py", [
        "--source",
        src3,
        "--out",
        release,
        "--base-manifest",
        path.join(release, "manifests", "1", "pack.json"),
        "--to-version",
        "3",
        "--key",
        key,
        "--public-key",
        pub,
        "--json",
      ]);
      assert.equal(skipped.ok, true);
      assert.equal(skipped.published, false);
      assert.match(skipped.reason, /threshold/);
      assert.ok(skipped.ratio >= 0.85, `unexpected ratio ${skipped.ratio}`);
      assert.equal(
        fs.existsSync(path.join(release, "packs", "gtsp-pack-r1-to-r3-delta.zip")),
        false
      );
    });

    await t.test("release assembly is checksummed and tolerant of missing APK", () => {
      const distInput = path.join(tmp, "dist-input");
      fs.mkdirSync(distInput, { recursive: true });
      fs.writeFileSync(path.join(distInput, "GTSP-1.0.0-x64-Setup.exe"), "fake installer");
      fs.writeFileSync(path.join(distInput, "GTSP-1.0.0-x64-Setup.exe.blockmap"), "fake blockmap");
      fs.writeFileSync(path.join(distInput, "latest.yml"), "version: 1.0.0\nfiles: []\n");
      const fakeApk = path.join(tmp, "fake-release.apk");
      fs.writeFileSync(fakeApk, crypto.randomBytes(4096));

      const distOut = path.join(tmp, "dist-out");
      const releaseReport = runJson("make_release.py", [
        "--release-root",
        release,
        "--dist-root",
        distOut,
        "--dist-input",
        distInput,
        "--apk",
        fakeApk,
        "--app-version",
        "1.0.0",
        "--android-version-code",
        "220000123",
        "--android-version-name",
        "1.0.0",
        "--key",
        key,
        "--public-key",
        pub,
        "--json",
      ]);
      assert.equal(releaseReport.ok, true);
      assert.ok(fs.existsSync(path.join(distOut, "PC", "GTSP-1.0.0-x64-Setup.exe")));
      assert.equal(
        fs.readFileSync(path.join(distOut, "PC", "latest.yml"), "utf8"),
        "version: 1.0.0\nfiles: []\n"
      );
      const androidJsonPath = path.join(distOut, "Android", "android.json");
      const androidJson = JSON.parse(fs.readFileSync(androidJsonPath, "utf8"));
      assert.equal(androidJson.versionCode, 220000123);
      assert.equal(androidJson.versionName, "1.0.0");
      assert.equal(androidJson.apkUrl, "GTSP-1.0.0.apk");
      assert.equal(androidJson.size, 4096);
      assert.equal(androidJson.sha256, sha256File(fakeApk));
      assert.equal(androidJson.mandatory, false);
      const sigCheck = runJson(FIXTURE_UTILS, [
        "verify-sig",
        "--data",
        androidJsonPath,
        "--signature",
        path.join(distOut, "Android", "android.json.sig"),
        "--public-key",
        pub,
      ]);
      assert.equal(sigCheck.ok, true);

      assert.ok(fs.existsSync(path.join(distOut, "ResourcePacks", "index.json")));
      assert.ok(fs.existsSync(path.join(distOut, "ResourcePacks", "index.sig")));
      const packedZips = fs
        .readdirSync(path.join(distOut, "ResourcePacks", "Packs"))
        .filter((name) => name.endsWith(".zip"));
      assert.equal(packedZips.length, 3);
      assert.ok(fs.existsSync(path.join(distOut, "Manifests", "1", "pack.json")));
      assert.ok(fs.existsSync(path.join(distOut, "Manifests", "2", "pack.json")));
      assert.ok(fs.existsSync(path.join(distOut, "Tools", "release-server.js")));
      assert.ok(fs.existsSync(path.join(distOut, "Tools", "start-release-server.bat")));

      const checksumLines = fs
        .readFileSync(path.join(distOut, "CHECKSUMS.sha256"), "utf8")
        .trim()
        .split(/\r?\n/);
      assert.ok(checksumLines.length >= 5);
      for (const line of checksumLines) {
        const match = /^([0-9a-f]{64})  (.+)$/.exec(line);
        assert.ok(match, `bad checksum line: ${line}`);
        assert.equal(match[1], sha256File(path.join(distOut, match[2])));
      }

      const emptyRelease = path.join(tmp, "empty-release");
      const emptyInput = path.join(tmp, "empty-dist-input");
      const distEmpty = path.join(tmp, "dist-empty");
      fs.mkdirSync(emptyRelease, { recursive: true });
      fs.mkdirSync(emptyInput, { recursive: true });
      const tolerant = runJson("make_release.py", [
        "--release-root",
        emptyRelease,
        "--dist-root",
        distEmpty,
        "--dist-input",
        emptyInput,
        "--app-version",
        "1.0.0",
        "--no-copy-apk",
        "--json",
      ]);
      assert.equal(tolerant.ok, true);
      assert.ok(
        fs
          .readFileSync(path.join(distEmpty, "PC", "latest.yml"), "utf8")
          .startsWith("# Placeholder")
      );
      assert.ok(fs.existsSync(path.join(distEmpty, "CHECKSUMS.sha256")));
    });

    await t.test("layered delta chain verifies against delta-layer bases", () => {
      const delta23 = runJson("make_delta.py", [
        "--source",
        src3,
        "--out",
        release,
        "--base-manifest",
        path.join(release, "manifests", "2", "pack.json"),
        "--to-version",
        "3",
        "--force",
        "--key",
        key,
        "--public-key",
        pub,
        "--json",
      ]);
      assert.equal(delta23.published, true);

      const delta34 = runJson("make_delta.py", [
        "--source",
        src4,
        "--out",
        release,
        "--base-manifest",
        path.join(release, "manifests", "3", "delta-from-2.json"),
        "--to-version",
        "4",
        "--key",
        key,
        "--public-key",
        pub,
        "--json",
      ]);
      assert.equal(delta34.published, true);
      assert.equal(delta34.payloadFileCount, 2);

      const chainedIndex = runJson("make_index.py", [
        "--out",
        release,
        "--key",
        key,
        "--public-key",
        pub,
        "--json",
      ]);
      assert.equal(chainedIndex.latestPackVersion, 4);
      assert.equal(chainedIndex.packs, 2);
      assert.equal(chainedIndex.deltas, 3);

      const verified = runJson("verify_pack.py", [
        "--index",
        path.join(release, "Manifests", "index.json"),
        "--packs-dir",
        path.join(release, "packs"),
        "--manifests-dir",
        path.join(release, "manifests"),
        "--public-key",
        pub,
        "--json",
      ]);
      assert.equal(verified.ok, true);
      assert.equal(verified.latestPackVersion, 4);
      assert.equal(verified.deltas, 3);

      const indexObj = JSON.parse(
        fs.readFileSync(path.join(release, "index.json"), "utf8")
      );
      assert.deepEqual(
        indexObj.deltas.map((entry) => [entry.fromPackVersion, entry.toPackVersion]),
        [
          [1, 2],
          [2, 3],
          [3, 4],
        ]
      );
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
