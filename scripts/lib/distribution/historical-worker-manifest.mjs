// Data check of the Go worker that snapshots and archives of versions before
// 0.3.0-beta.143 carry: WORKER-MANIFEST.json and the bytes of the binary it names.
// It selects no worker and runs nothing. The worker itself was removed; earlier
// published snapshots are still verified in full before they are replaced.
import fs from "node:fs";
import path from "node:path";
import { sha256Hex as digest } from "../core/digest.mjs";
import { canonicalJson } from "../core/canonical-json.mjs";

// The versions those manifests state; both are fixed history.
const GO_WORKER_MANIFEST_VERSION = "0.1.0";
const WORKER_PROTOCOL_VERSION = "0.2.0";

const TARGETS = Object.freeze({
  "darwin-arm64": Object.freeze({ platform: "darwin", arch: "arm64", directory: "darwin-arm64", executable: "head-agent-worker" }),
  "darwin-x64": Object.freeze({ platform: "darwin", arch: "x64", directory: "darwin-x64", executable: "head-agent-worker" }),
  "linux-arm64": Object.freeze({ platform: "linux", arch: "arm64", directory: "linux-arm64", executable: "head-agent-worker" }),
  "linux-x64": Object.freeze({ platform: "linux", arch: "x64", directory: "linux-x64", executable: "head-agent-worker" }),
  "win32-x64": Object.freeze({ platform: "win32", arch: "x64", directory: "windows-x64", executable: "head-agent-worker.exe" }),
});
const OPERATION_PATTERN = /^[a-z][a-z0-9.-]{2,127}\.v[1-9][0-9]*$/;
const HASH_PATTERN = /^[a-f0-9]{64}$/;

const fail = (message, code, details = null) => {
  const error = new Error(message);
  error.code = code;
  if (details) error.details = details;
  throw error;
};

function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function assertFields(value, allowed, label) {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail(`${label} must be an object.`, "INVALID_GO_WORKER_MANIFEST");
  const keys = Object.keys(value);
  const unexpected = keys.filter((key) => !allowed.includes(key));
  const missing = allowed.filter((key) => !keys.includes(key));
  if (unexpected.length || missing.length)
    fail(`${label} fields are invalid.`, "INVALID_GO_WORKER_MANIFEST", { unexpected: unexpected.sort(), missing: missing.sort() });
}

function normalizedRelativePath(value, label) {
  if (typeof value !== "string" || !value || value.includes("\0") || value.includes("\\") || value.startsWith("/") || /^[A-Za-z]:/.test(value)) {
    fail(`${label} must be a normalized relative path.`, "INVALID_GO_WORKER_MANIFEST");
  }
  const normalized = path.posix.normalize(value);
  if (normalized !== value || normalized === "." || normalized === ".." || normalized.startsWith("../"))
    fail(`${label} escapes its manifest directory.`, "INVALID_GO_WORKER_MANIFEST");
  return value;
}

function targetFor(platform = process.platform, arch = process.arch, legacy = false) {
  const target = TARGETS[`${platform}-${arch}`];
  if (!target) fail(`Unsupported Go worker target: ${platform}-${arch}`, "GO_WORKER_TARGET_UNSUPPORTED");
  return legacy ? target : { ...target, executable: target.executable.replace("head-agent-", "lode-agent-") };
}

function inside(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
}

function withManifestIdentity(payload) {
  const manifestHash = digest(canonicalJson(payload));
  return { ...payload, manifestId: `go-worker-manifest-${manifestHash.slice(0, 24)}`, manifestHash };
}

export function validateGoWorkerManifest(manifest, { platform = process.platform, arch = process.arch } = {}) {
  assertFields(
    manifest,
    [
      "schemaVersion",
      "kind",
      "manifestVersion",
      "workerProtocolVersion",
      "target",
      "binary",
      "operations",
      "processModel",
      "authority",
      "manifestId",
      "manifestHash",
    ],
    "Go worker manifest",
  );
  const target = targetFor(platform, arch, manifest.kind === "HeadAgentWorkerManifest");
  assertFields(manifest.target, ["platform", "arch", "directory"], "Go worker manifest target");
  assertFields(manifest.binary, ["relativePath", "sha256", "size"], "Go worker manifest binary");
  assertFields(manifest.processModel, ["stdio", "descendants", "network", "projectWrites"], "Go worker manifest process model");
  assertFields(
    manifest.authority,
    ["kind", "instructionAuthority", "promotionAuthority", "controlAuthority", "mutatesProject", "mutatesCanon"],
    "Go worker manifest authority",
  );
  if (
    manifest.schemaVersion !== 1 ||
    !["HeadAgentWorkerManifest", "LodeAgentWorkerManifest"].includes(manifest.kind) ||
    manifest.manifestVersion !== GO_WORKER_MANIFEST_VERSION ||
    manifest.workerProtocolVersion !== WORKER_PROTOCOL_VERSION ||
    canonicalJson(manifest.target) !== canonicalJson({ platform: target.platform, arch: target.arch, directory: target.directory })
  ) {
    fail("Go worker manifest target or protocol is incompatible.", "GO_WORKER_MANIFEST_INCOMPATIBLE");
  }
  normalizedRelativePath(manifest.binary.relativePath, "binary.relativePath");
  if (
    manifest.binary.relativePath !== target.executable ||
    !HASH_PATTERN.test(manifest.binary.sha256) ||
    !Number.isInteger(manifest.binary.size) ||
    manifest.binary.size < 1
  )
    fail("Go worker binary identity is invalid.", "INVALID_GO_WORKER_MANIFEST");
  if (
    !Array.isArray(manifest.operations) ||
    manifest.operations.length === 0 ||
    canonicalJson([...manifest.operations].sort(compareText)) !== canonicalJson(manifest.operations) ||
    new Set(manifest.operations).size !== manifest.operations.length ||
    manifest.operations.some((operation) => !OPERATION_PATTERN.test(operation))
  )
    fail("Go worker operations are invalid.", "INVALID_GO_WORKER_MANIFEST");
  if (
    canonicalJson(manifest.processModel) !==
      canonicalJson({
        stdio: "single-request-single-response-json",
        descendants: "forbidden",
        network: "forbidden",
        projectWrites: "forbidden",
      }) ||
    canonicalJson(manifest.authority) !==
      canonicalJson({
        kind: "computation-only",
        instructionAuthority: false,
        promotionAuthority: false,
        controlAuthority: false,
        mutatesProject: false,
        mutatesCanon: false,
      })
  )
    fail("Go worker process or authority contract is invalid.", "INVALID_GO_WORKER_MANIFEST");
  const payload = { ...manifest };
  delete payload.manifestId;
  delete payload.manifestHash;
  const expected = withManifestIdentity(payload);
  if (expected.manifestId !== manifest.manifestId || expected.manifestHash !== manifest.manifestHash)
    fail("Go worker manifest digest verification failed.", "GO_WORKER_MANIFEST_DIGEST_MISMATCH");
  return manifest;
}

// Every refusal a carried worker of the running platform had while it was in use.
export function verifyCarriedGoWorker({ pluginRoot, platform = process.platform, arch = process.arch } = {}) {
  const root = path.resolve(pluginRoot);
  const manifestPath = path.join(root, "dist", targetFor(platform, arch).directory, "WORKER-MANIFEST.json");
  if (!inside(root, manifestPath)) fail("Go worker manifest must be beneath the plugin root.", "GO_WORKER_PATH_ESCAPE");
  const manifestStat = fs.lstatSync(manifestPath, { throwIfNoEntry: false });
  if (!manifestStat) fail("Go worker manifest is not installed.", "GO_WORKER_NOT_AVAILABLE");
  if (!manifestStat.isFile() || manifestStat.isSymbolicLink()) fail("Go worker manifest must be a regular non-symlink file.", "GO_WORKER_MANIFEST_UNSAFE");
  const realRoot = fs.realpathSync.native(root);
  const realManifest = fs.realpathSync.native(manifestPath);
  if (!inside(realRoot, realManifest)) fail("Go worker manifest resolves outside the plugin distribution root.", "GO_WORKER_PATH_ESCAPE");
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  } catch (error) {
    fail("Go worker manifest is not valid JSON.", "INVALID_GO_WORKER_MANIFEST", { cause: error.message });
  }
  validateGoWorkerManifest(manifest, { platform, arch });
  const manifestDirectory = path.dirname(manifestPath);
  const expectedTarget = targetFor(platform, arch);
  if (path.basename(manifestDirectory) !== expectedTarget.directory)
    fail("Go worker manifest is not in its target distribution directory.", "GO_WORKER_PATH_ESCAPE");
  const binaryPath = path.resolve(manifestDirectory, ...manifest.binary.relativePath.split("/"));
  if (!inside(root, binaryPath) || !inside(manifestDirectory, binaryPath))
    fail("Go worker binary escapes the plugin distribution root.", "GO_WORKER_PATH_ESCAPE");
  const binaryStat = fs.lstatSync(binaryPath, { throwIfNoEntry: false });
  if (!binaryStat?.isFile() || binaryStat.isSymbolicLink()) fail("Go worker binary is missing or unsafe.", "GO_WORKER_BINARY_MISSING");
  const realBinary = fs.realpathSync.native(binaryPath);
  if (!inside(realRoot, realBinary)) fail("Go worker binary resolves outside the plugin distribution root.", "GO_WORKER_PATH_ESCAPE");
  if (platform !== "win32" && (binaryStat.mode & 0o111) === 0) fail("Go worker binary is not executable.", "GO_WORKER_BINARY_NOT_EXECUTABLE");
  const bytes = fs.readFileSync(binaryPath);
  if (bytes.length !== manifest.binary.size || digest(bytes) !== manifest.binary.sha256)
    fail("Go worker binary integrity verification failed.", "GO_WORKER_BINARY_DIGEST_MISMATCH");
  return { manifest, manifestPath, binaryPath };
}
