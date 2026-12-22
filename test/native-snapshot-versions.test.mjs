import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { canonicalJson } from "../scripts/lib/core/canonical-json.mjs";
import { sha256Hex } from "../scripts/lib/core/digest.mjs";
import { buildClaudeMarketplaceSnapshot, verifyClaudeMarketplaceSnapshot } from "../scripts/lib/distribution/claude-marketplace.mjs";
import { buildCodexMarketplaceSnapshot, verifyCodexMarketplaceSnapshot } from "../scripts/lib/distribution/codex-marketplace.mjs";
import { stageDistributionRelease } from "../scripts/lib/distribution/distribution-lifecycle.mjs";
import { validateGoWorkerManifest, verifyCarriedGoWorker } from "../scripts/lib/distribution/historical-worker-manifest.mjs";
import { verifyNativeBundleOverlay, verifyNativeOverlay } from "../scripts/lib/distribution/native-artifact-delivery.mjs";
import { createProcessSupervisorManifest } from "../scripts/lib/runtime/runtime-process-supervisor.mjs";
import { createArcadeDbNativeBridgeManifest } from "../scripts/lib/world/arcadedb-native-bridge.mjs";
import { skipReason } from "./helpers/native-fixtures.mjs";

// Versions before 0.3.0-beta.143 carry a Go worker in every native target. A
// marketplace publication verifies the snapshot it replaces with the new code, on
// main's push only, so both shapes are proven here.
const EARLIER = "0.3.0-beta.142";
const CURRENT = "0.3.0-beta.143";
const COMMIT = "a".repeat(40);
const TARGETS = [
  ["darwin", "arm64", "darwin-arm64", "darwin", "arm64"],
  ["darwin", "x64", "darwin-x64", "darwin", "amd64"],
  ["linux", "arm64", "linux-arm64", "linux", "arm64"],
  ["linux", "x64", "linux-x64", "linux", "amd64"],
  ["win32", "x64", "windows-x64", "windows", "amd64"],
].map(([platform, arch, directory, goos, goarch]) => ({ platform, arch, directory, goos, goarch, suffix: platform === "win32" ? ".exe" : "" }));
const host = TARGETS.find(({ platform, arch }) => platform === process.platform && arch === process.arch);
const foreign = TARGETS.find((target) => target !== host);

function temporaryRoot(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "lode-native-snapshot-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  return root;
}

const writeJson = (file, value) => fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));

function identified(payload) {
  const manifestHash = sha256Hex(canonicalJson(payload));
  return { ...payload, manifestId: `go-worker-manifest-${manifestHash.slice(0, 24)}`, manifestHash };
}

// The manifest the released generator wrote for a worker, as data.
function workerManifest(target, bytes, { family = "lode" } = {}) {
  return identified({
    schemaVersion: 1,
    kind: family === "head" ? "HeadAgentWorkerManifest" : "LodeAgentWorkerManifest",
    manifestVersion: "0.1.0",
    workerProtocolVersion: "0.2.0",
    target: { platform: target.platform, arch: target.arch, directory: target.directory },
    binary: { relativePath: `${family}-agent-worker${target.suffix}`, sha256: sha256Hex(bytes), size: bytes.length },
    operations: ["worker.health.v1"],
    processModel: { stdio: "single-request-single-response-json", descendants: "forbidden", network: "forbidden", projectWrites: "forbidden" },
    authority: {
      kind: "computation-only",
      instructionAuthority: false,
      promotionAuthority: false,
      controlAuthority: false,
      mutatesProject: false,
      mutatesCanon: false,
    },
  });
}

function addWorker(directory, target) {
  const bytes = Buffer.from(`fixture worker ${target.directory}\n`);
  fs.writeFileSync(path.join(directory, `lode-agent-worker${target.suffix}`), bytes, { mode: 0o755 });
  writeJson(path.join(directory, "WORKER-MANIFEST.json"), workerManifest(target, bytes));
}

function writeTarget(pluginRoot, target, { version, worker }) {
  const directory = path.join(pluginRoot, "dist", target.directory);
  fs.mkdirSync(directory, { recursive: true });
  const options = { platform: target.platform, arch: target.arch, manifestDirectory: directory };
  const supervisor = path.join(directory, `lode-agent-supervisor${target.suffix}`);
  const bridge = path.join(directory, `lode-agent-arcadedb-bridge${target.suffix}`);
  fs.writeFileSync(supervisor, "fixture supervisor\n", { mode: 0o755 });
  fs.writeFileSync(bridge, "fixture bridge\n", { mode: 0o755 });
  writeJson(path.join(directory, "SUPERVISOR-MANIFEST.json"), createProcessSupervisorManifest({ ...options, binaryFile: supervisor }));
  writeJson(path.join(directory, "ARCADEDB-BRIDGE-MANIFEST.json"), createArcadeDbNativeBridgeManifest({ ...options, binaryFile: bridge }));
  writeJson(path.join(directory, "BUILD-METADATA.json"), { version, commit: COMMIT, goos: target.goos, goarch: target.goarch, cgoEnabled: false });
  if (worker) addWorker(directory, target);
  return directory;
}

function writeBundle(root, { version, worker }) {
  for (const target of TARGETS) writeTarget(root, target, { version, worker });
  return root;
}

// The parts of the source a snapshot cannot be built without. The documents, the Go
// source and most modules add only copying time here.
function copySource(destination) {
  const root = path.resolve(import.meta.dirname, "..");
  const heavy = ["core", "distribution", "runtime", "session", "storage", "worker", "world"].map((layer) => path.join(root, "scripts", "lib", layer));
  for (const entry of [".codex-plugin", ".mcp.json", "LICENSE", "assets", "compat", "hooks", "package.json", "scripts", "skills"]) {
    fs.cpSync(path.join(root, entry), path.join(destination, entry), { recursive: true, filter: (file) => !heavy.includes(file) });
  }
}

const refused = (code) => (error) => error.code === code;

test("marketplace snapshots verify in the shape of their own version, for Codex and Claude", (t) => {
  const root = temporaryRoot(t);
  const releases = [
    { version: EARLIER, worker: true },
    { version: CURRENT, worker: false },
  ];
  for (const { version, worker } of releases) {
    const source = path.join(root, `source-${version}`);
    copySource(source);
    for (const file of ["package.json", ".codex-plugin/plugin.json"]) writeJson(path.join(source, file), { ...readJson(path.join(source, file)), version });
    const native = writeBundle(path.join(root, `native-${version}`), { version, worker });
    // The same source with the other version's shape, under a release manifest that
    // lists exactly those files, so that only the native check can refuse it.
    const wrongSource = path.join(root, `wrong-source-${version}`);
    copySource(wrongSource);
    for (const file of ["package.json", ".codex-plugin/plugin.json"]) fs.copyFileSync(path.join(source, file), path.join(wrongSource, file));
    writeBundle(wrongSource, { version, worker: !worker });
    const wrongRelease = path.join(root, `wrong-release-${version}`);
    stageDistributionRelease({ sourceRoot: wrongSource, destinationRoot: wrongRelease, includeNativeDist: true });
    for (const [provider, build, verify, manifestFile] of [
      ["codex", buildCodexMarketplaceSnapshot, verifyCodexMarketplaceSnapshot, "distribution-manifest.json"],
      ["claude", buildClaudeMarketplaceSnapshot, verifyClaudeMarketplaceSnapshot, ".lode-source-distribution-manifest.json"],
    ]) {
      const snapshot = path.join(root, `${provider}-${version}`);
      build({ sourceRoot: source, outputRoot: snapshot, nativeOverlayRoot: native });
      const verified = verify({ root: snapshot, requireNativeBundle: true });
      assert.equal(verified.pluginVersion, version, provider);
      assert.equal(verified.nativeTargetCount, 5, provider);
      const dist = path.join(snapshot, "plugins", verified.pluginName, "dist");
      for (const { directory } of TARGETS) assert.equal(fs.existsSync(path.join(dist, directory, "WORKER-MANIFEST.json")), worker, `${provider} ${directory}`);

      fs.rmSync(dist, { recursive: true });
      fs.cpSync(path.join(wrongRelease, "dist"), dist, { recursive: true });
      const manifest = path.join(path.dirname(dist), manifestFile);
      assert.ok(fs.existsSync(manifest), manifestFile);
      fs.copyFileSync(path.join(wrongRelease, "distribution-manifest.json"), manifest);
      const wrongShape = (error) => error.code === "NATIVE_OVERLAY_INVALID" && /exact verified target file set/.test(error.message);
      assert.throws(() => verify({ root: snapshot, requireNativeBundle: true }), wrongShape, `${provider} ${version} with the other shape`);
    }
  }
});

test("the version selects the file set and the files present never do", (t) => {
  const root = temporaryRoot(t);
  // Compared by precedence: beta.99 is earlier than beta.143, beta.1000 and the release are later.
  for (const [version, worker] of [
    ["0.3.0-beta.12+codex.20260907233130", true],
    ["0.3.0-beta.99", true],
    [EARLIER, true],
    [CURRENT, false],
    ["0.3.0-beta.143+build.1", false],
    ["0.3.0-beta.1000", false],
    ["0.3.0-beta.1430", false],
    ["0.3.0", false],
  ]) {
    const matching = writeBundle(path.join(root, `matching-${version}`), { version, worker });
    assert.equal(verifyNativeBundleOverlay({ pluginRoot: matching, version }).targets.length, 5, version);
    const other = writeBundle(path.join(root, `other-${version}`), { version, worker: !worker });
    assert.throws(() => verifyNativeBundleOverlay({ pluginRoot: other, version }), refused("NATIVE_OVERLAY_INVALID"), version);
    // Without a caller's version the target's own build metadata selects the shape.
    for (const target of TARGETS) {
      assert.doesNotThrow(() => verifyNativeOverlay({ pluginRoot: matching, platform: target.platform, arch: target.arch }));
      assert.throws(() => verifyNativeOverlay({ pluginRoot: other, platform: target.platform, arch: target.arch }), refused("NATIVE_OVERLAY_INVALID"));
    }
  }
  for (const version of [EARLIER, CURRENT]) {
    const mixed = writeBundle(path.join(root, `mixed-${version}`), { version, worker: false });
    addWorker(path.join(mixed, "dist", foreign.directory), foreign);
    assert.throws(() => verifyNativeBundleOverlay({ pluginRoot: mixed, version }), refused("NATIVE_OVERLAY_INVALID"), version);
  }
  const unreadable = writeBundle(path.join(root, "unreadable"), { version: CURRENT, worker: false });
  fs.writeFileSync(path.join(unreadable, "dist", foreign.directory, "BUILD-METADATA.json"), "{");
  assert.throws(
    () => verifyNativeOverlay({ pluginRoot: unreadable, platform: foreign.platform, arch: foreign.arch }),
    refused("NATIVE_BUILD_METADATA_INVALID"),
  );
  assert.throws(() => verifyNativeBundleOverlay({ pluginRoot: unreadable, version: "not-a-version" }), refused("NATIVE_VERSION_INVALID"));
});

test("the bundle identity holds a worker manifest id per target only when the version carries a worker", (t) => {
  const root = temporaryRoot(t);
  for (const [version, worker] of [
    [EARLIER, true],
    [CURRENT, false],
  ]) {
    const pluginRoot = writeBundle(path.join(root, version), { version, worker });
    const id = (directory, name) => readJson(path.join(pluginRoot, "dist", directory, name)).manifestId;
    const identity = {
      protocolVersion: "0.1.0",
      kind: "LodeAgentNativeBundle",
      version,
      buildCommit: COMMIT,
      targets: TARGETS.map(({ platform, arch, directory }) => ({
        platform,
        arch,
        targetDirectory: directory,
        buildCommit: COMMIT,
        ...(worker ? { workerManifestId: id(directory, "WORKER-MANIFEST.json") } : {}),
        supervisorManifestId: id(directory, "SUPERVISOR-MANIFEST.json"),
        arcadedbBridgeManifestId: id(directory, "ARCADEDB-BRIDGE-MANIFEST.json"),
      })),
      authorityEffect: "none",
    };
    const verified = verifyNativeBundleOverlay({ pluginRoot, version });
    assert.deepEqual(verified, { ...identity, nativeBundleId: `native-bundle-${sha256Hex(canonicalJson(identity)).slice(0, 24)}` });
  }
});

// Each case changes one thing about a carried worker that verified before the change.
// The overlay compares another platform's bytes itself, under its own code.
const refusals = [
  ["a changed byte", "GO_WORKER_BINARY_DIGEST_MISMATCH", "NATIVE_OVERLAY_INVALID", ({ binary }) => fs.writeFileSync(binary, fs.readFileSync(binary).fill(120))],
  ["another size", "GO_WORKER_BINARY_DIGEST_MISMATCH", "NATIVE_OVERLAY_INVALID", ({ binary }) => fs.appendFileSync(binary, "x")],
  ["a manifest that is not JSON", "INVALID_GO_WORKER_MANIFEST", "NATIVE_OVERLAY_INVALID", ({ manifest }) => fs.writeFileSync(manifest, "{")],
  [
    "a manifest changed after it was identified",
    "GO_WORKER_MANIFEST_DIGEST_MISMATCH",
    "GO_WORKER_MANIFEST_DIGEST_MISMATCH",
    ({ manifest }) => writeJson(manifest, { ...readJson(manifest), manifestHash: "0".repeat(64) }),
  ],
  [
    "a binary path outside the target",
    "INVALID_GO_WORKER_MANIFEST",
    "INVALID_GO_WORKER_MANIFEST",
    ({ manifest }) => {
      const { manifestId: _id, manifestHash: _hash, ...payload } = readJson(manifest);
      writeJson(manifest, identified({ ...payload, binary: { ...payload.binary, relativePath: "../lode-agent-worker" } }));
    },
  ],
  [
    "the manifest of another target",
    "GO_WORKER_MANIFEST_INCOMPATIBLE",
    "GO_WORKER_MANIFEST_INCOMPATIBLE",
    ({ manifest, target, binary }) => {
      const other = TARGETS.find((candidate) => candidate !== target);
      writeJson(manifest, workerManifest(other, fs.readFileSync(binary)));
    },
  ],
];

test("a carried worker keeps every refusal, for the running platform and for the others", (t) => {
  assert.ok(host, "This test runs on a supported platform.");
  const root = temporaryRoot(t);
  for (const target of [host, foreign]) {
    for (const [index, [what, hostCode, foreignCode, change]] of refusals.entries()) {
      const pluginRoot = path.join(root, `${target.directory}-${index}`);
      const directory = writeTarget(pluginRoot, target, { version: EARLIER, worker: true });
      const options = { pluginRoot, platform: target.platform, arch: target.arch };
      assert.doesNotThrow(() => verifyNativeOverlay({ ...options, version: EARLIER }));
      change({ target, manifest: path.join(directory, "WORKER-MANIFEST.json"), binary: path.join(directory, `lode-agent-worker${target.suffix}`) });
      const code = target === host ? hostCode : foreignCode;
      assert.throws(() => verifyNativeOverlay({ ...options, version: EARLIER }), refused(code), `${target.directory}: ${what}`);
      if (target === host) assert.throws(() => verifyCarriedGoWorker(options), refused(code), what);
    }
  }
});

test("a carried worker outside its directory, missing or without an executable bit is refused", (t) => {
  const root = temporaryRoot(t);
  const options = (pluginRoot) => ({ pluginRoot, platform: host.platform, arch: host.arch });
  const file = (pluginRoot, name) => path.join(pluginRoot, "dist", host.directory, name);
  const worker = `lode-agent-worker${host.suffix}`;

  assert.throws(() => verifyCarriedGoWorker(options(path.join(root, "absent"))), refused("GO_WORKER_NOT_AVAILABLE"));
  assert.throws(() => verifyCarriedGoWorker({ pluginRoot: root, platform: "plan9", arch: "x64" }), refused("GO_WORKER_TARGET_UNSUPPORTED"));

  const missing = path.join(root, "missing");
  writeTarget(missing, host, { version: EARLIER, worker: true });
  fs.rmSync(file(missing, worker));
  assert.throws(() => verifyCarriedGoWorker(options(missing)), refused("GO_WORKER_BINARY_MISSING"));

  // A dist folder that is a link out of the plugin root.
  const outside = path.join(root, "outside");
  writeTarget(outside, host, { version: EARLIER, worker: true });
  const escaping = path.join(root, "escaping");
  fs.mkdirSync(escaping);
  fs.symlinkSync(path.join(outside, "dist"), path.join(escaping, "dist"), process.platform === "win32" ? "junction" : "dir");
  assert.throws(() => verifyCarriedGoWorker(options(escaping)), refused("GO_WORKER_PATH_ESCAPE"));
  assert.throws(() => verifyNativeOverlay({ ...options(escaping), version: EARLIER }), refused("GO_WORKER_PATH_ESCAPE"));

  if (process.platform !== "win32") {
    const plain = path.join(root, "plain");
    writeTarget(plain, host, { version: EARLIER, worker: true });
    fs.chmodSync(file(plain, worker), 0o644);
    assert.throws(() => verifyCarriedGoWorker(options(plain)), refused("GO_WORKER_BINARY_NOT_EXECUTABLE"));
    assert.throws(() => verifyNativeOverlay({ ...options(plain), version: EARLIER }), refused("GO_WORKER_BINARY_NOT_EXECUTABLE"));
  }
});

test("a carried worker or manifest that is a link is refused", (t) => {
  const root = temporaryRoot(t);
  for (const [name, code] of [
    ["WORKER-MANIFEST.json", "GO_WORKER_MANIFEST_UNSAFE"],
    [`lode-agent-worker${host.suffix}`, "GO_WORKER_BINARY_MISSING"],
  ]) {
    const pluginRoot = path.join(root, code);
    const directory = writeTarget(pluginRoot, host, { version: EARLIER, worker: true });
    const real = path.join(pluginRoot, name);
    fs.renameSync(path.join(directory, name), real);
    try {
      fs.symlinkSync(real, path.join(directory, name), "file");
    } catch (error) {
      if (error.code !== "EPERM") throw error;
      t.skip(skipReason.hostLimit("this account may not create a file link"));
      return;
    }
    const options = { pluginRoot, platform: host.platform, arch: host.arch };
    assert.throws(() => verifyCarriedGoWorker(options), refused(code));
    assert.throws(() => verifyNativeOverlay({ ...options, version: EARLIER }), refused("NATIVE_OVERLAY_INVALID"));
  }
});

test("the manifest check accepts both manifest families of earlier versions", () => {
  for (const target of TARGETS) {
    for (const family of ["lode", "head"]) {
      const manifest = workerManifest(target, Buffer.from("x"), { family });
      assert.equal(validateGoWorkerManifest(manifest, target), manifest);
      assert.throws(() => validateGoWorkerManifest({ ...manifest, extra: true }, target), refused("INVALID_GO_WORKER_MANIFEST"));
    }
  }
});
