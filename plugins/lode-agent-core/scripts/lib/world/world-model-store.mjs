import { verifyLooseSnapshotAddress } from "./snapshot-backend-reclamation.mjs";
import { withSnapshotReferences, withSnapshotReferencesAsync } from "./snapshot-reference-lifetime.mjs";
import { SHARED_DOMAIN_LAYOUT, CHUNKED_CODE_LAYOUT, createSnapshotComposition, hydrateSnapshotEntry } from "./snapshot-domain-bundles.mjs";
import { GitSnapshotStore } from "./git-snapshot-store.mjs";
import { storedSnapshotLocation, readSnapshotFile, storedFileBytes, writeStoredSnapshot, listStoredSnapshotIds } from "./snapshot-storage-codec.mjs";
import fs from "node:fs";
import path from "node:path";
import { formatForVerifiedOwner, projectOwnsRecordedRoot } from "../storage/project-storage-format.mjs";
import { failWith } from "../core/errors.mjs";
import { sha256Hex } from "../core/digest.mjs";
import { atomicWriteText as atomicWrite } from "../core/fs-atomic.mjs";

export const WORLD_MODEL_STORE_ADAPTER_VERSION = "0.1.0";
export const WORLD_MODEL_STORAGE_CONTRACT = "replaceable-rebuildable-materialized-view";

const REQUIRED_METHODS = ["describe", "readPointer", "readSnapshot", "writePointer", "writeSnapshot", "listSnapshotIds"];

const fail = failWith("WORLD_MODEL_STORE_ERROR");

const json = (value) => `${JSON.stringify(value, null, 2)}\n`;

function snapshotId(value) {
  if (typeof value !== "string" || !/^world-model-[a-f0-9]{24}$/.test(value)) {
    fail("World Model snapshot id is invalid.", "INVALID_WORLD_MODEL_ID");
  }
  return value;
}

function parseDocument(file, label, onBytes = null) {
  try {
    const read = file.endsWith(".json.gz") ? readSnapshotFile(file) : { bytes: storedFileBytes(file) },
      document = "document" in read ? read.document : JSON.parse(read.bytes.toString("utf8"));
    onBytes?.(read.bytes);
    return document;
  } catch (error) {
    // Corrupt encoding is a document error; operational failures keep their code.
    if (file.endsWith(".json.gz") && error.code && error.code !== "INVALID_SNAPSHOT_ENCODING") throw error;
    fail(`${label} is invalid JSON: ${error.message}`, "INVALID_WORLD_MODEL_STORE_DOCUMENT");
  }
}

export function assertWorldModelStoreAdapter(adapter) {
  if (!adapter || typeof adapter !== "object") fail("A WorldModelStoreAdapter object is required.", "INVALID_WORLD_MODEL_STORE_ADAPTER");
  if (adapter.adapterVersion !== WORLD_MODEL_STORE_ADAPTER_VERSION) {
    fail(`WorldModelStoreAdapter version must be ${WORLD_MODEL_STORE_ADAPTER_VERSION}.`, "INCOMPATIBLE_WORLD_MODEL_STORE_ADAPTER");
  }
  for (const method of REQUIRED_METHODS)
    if (typeof adapter[method] !== "function") {
      fail(`WorldModelStoreAdapter is missing ${method}().`, "INVALID_WORLD_MODEL_STORE_ADAPTER");
    }
  const descriptor = adapter.describe();
  if (!descriptor || typeof descriptor.adapterKind !== "string" || !descriptor.adapterKind.trim()) {
    fail("WorldModelStoreAdapter descriptor requires adapterKind.", "INVALID_WORLD_MODEL_STORE_ADAPTER");
  }
  if (descriptor.authority !== "derived-evidence-only") {
    fail("WorldModelStoreAdapter must declare derived-evidence-only authority.", "INVALID_WORLD_MODEL_STORE_AUTHORITY");
  }
  if (descriptor.rebuildable !== true || descriptor.uniqueAuthority !== false) {
    fail("WorldModelStoreAdapter must be rebuildable and must not be unique authority.", "INVALID_WORLD_MODEL_STORE_AUTHORITY");
  }
  return adapter;
}

export class LocalJsonWorldModelStoreAdapter {
  constructor({ projectRoot, storage = null, snapshotEncoding = "gzip", snapshotLayout, gitOptions = {} }) {
    if (typeof projectRoot !== "string" || !projectRoot.trim()) fail("Local JSON adapter requires projectRoot.", "WORLD_MODEL_STORE_ROOT_REQUIRED");
    this.projectRoot = path.resolve(projectRoot);
    this.storage = storage;
    // Layout selection is not ownership verification. Unowned lower adapters
    // retain their whole-document contract; compositions still recheck owner.
    if (snapshotLayout === undefined) snapshotLayout = projectOwnsRecordedRoot(storage, this.projectRoot) ? CHUNKED_CODE_LAYOUT : "whole";
    if (!["whole", SHARED_DOMAIN_LAYOUT, CHUNKED_CODE_LAYOUT].includes(snapshotLayout)) fail("Unknown snapshot layout.", "INVALID_SNAPSHOT_LAYOUT");
    this.snapshotLayout = snapshotLayout;
    this.snapshotEncoding = snapshotEncoding;
    this.gitOptions = gitOptions;
    this.gitStore = () => new GitSnapshotStore({ projectRoot: this.projectRoot, storage: this.storage, ...this.gitOptions });
    this.adapterVersion = WORLD_MODEL_STORE_ADAPTER_VERSION;
  }

  describe() {
    return {
      contract: WORLD_MODEL_STORAGE_CONTRACT,
      adapterKind: "local-json",
      adapterVersion: this.adapterVersion,
      authority: "derived-evidence-only",
      rebuildable: true,
      uniqueAuthority: false,
      ...(this.snapshotLayout !== "whole" ? { snapshotLayout: this.snapshotLayout } : {}),
      remote: false,
      durable: true,
    };
  }

  pointerLocation() {
    return path.join(this.projectRoot, formatForVerifiedOwner(this.storage).directory, "world-model", "current.json");
  }

  snapshotLocation(worldModelId) {
    return storedSnapshotLocation(
      this.projectRoot,
      path.join(this.projectRoot, formatForVerifiedOwner(this.storage).directory, "world-model", "snapshots", `${snapshotId(worldModelId)}.json`),
      this.snapshotEncoding,
    );
  }

  readPointer() {
    const location = this.pointerLocation();
    if (!fs.existsSync(location)) return null;
    return { location, document: parseDocument(location, "World Model pointer") };
  }

  // onStoredBytes is told the path and digest of every file this read used. A read
  // from the Git store names none.
  async readSnapshot(worldModelId, { onStoredBytes = null } = {}) {
    const location = this.snapshotLocation(worldModelId);
    const onBytes = onStoredBytes
      ? (bytes) => onStoredBytes({ path: path.relative(this.projectRoot, location).replaceAll("\\", "/"), digest: sha256Hex(bytes) })
      : null;
    const entry = fs.existsSync(location)
      ? { location, document: parseDocument(location, "World Model snapshot", onBytes) }
      : this.storage?.projectFile
        ? await this.gitStore().read(worldModelId)
        : null;
    return hydrateSnapshotEntry({ root: this.projectRoot, storage: this.storage, entry, onStoredBytes });
  }

  async writeSnapshot(worldModelId, document) {
    return withSnapshotReferencesAsync({ root: this.projectRoot, storage: this.storage }, () => this.#writeSnapshotUnderLifetime(worldModelId, document));
  }

  async #writeSnapshotUnderLifetime(worldModelId, document) {
    const existing = await this.readSnapshot(worldModelId);
    if (existing) return { ...existing, created: false };
    // The storage adapter also accepts opaque documents; only complete typed
    // snapshots use the default composition. Their Core verifier is unchanged.
    if ([SHARED_DOMAIN_LAYOUT, CHUNKED_CODE_LAYOUT].includes(this.snapshotLayout) && document.temporalProvenanceGraph?.kind === "GraphSnapshot") {
      document = createSnapshotComposition({ root: this.projectRoot, storage: this.storage, document, layout: this.snapshotLayout }).document;
    }
    const written = writeStoredSnapshot({
      root: this.projectRoot,
      jsonFile: path.join(this.projectRoot, formatForVerifiedOwner(this.storage).directory, "world-model", "snapshots", `${snapshotId(worldModelId)}.json`),
      document,
      encoding: this.snapshotEncoding,
      readDocument: (file) => parseDocument(file, "World Model snapshot"),
    });
    return hydrateSnapshotEntry({ root: this.projectRoot, storage: this.storage, entry: written });
  }

  // Refuses a pointer whose snapshot files are not there, cannot be read or hold another
  // World. The Graph pointer moves before this one, so a build asks for it before either does.
  verifyPointerTargets(document) {
    withSnapshotReferences({ root: this.projectRoot, storage: this.storage }, () => this.#verifyPointerTargetsUnderLifetime(document));
  }

  #verifyPointerTargetsUnderLifetime(document) {
    // Revalidate precomputed exact targets after admission. No asynchronous
    // pointer conversion or new Product semantic gate. Mixed Git is retained
    // by collection and does not require a synchronous Git subprocess here.
    const gitDirectory = path.join(this.projectRoot, formatForVerifiedOwner(this.storage).directory, "snapshot-objects.git");
    for (const target of [document.worldModelId, document.previousWorldModelId]) {
      if (!target) continue;
      const targetFile = this.snapshotLocation(target);
      if (!fs.existsSync(targetFile)) {
        // This is a synchronous address revalidation under the active lifetime.
        // Unsupported Git layouts retain their GC exclusion rather than adding a semantic preparation gate.
        if (fs.existsSync(gitDirectory) && verifyLooseSnapshotAddress({ root: this.projectRoot, storage: this.storage, id: target })) continue;
        throw Object.assign(new Error("Snapshot pointer target is missing."), { code: "SNAPSHOT_POINTER_TARGET_MISSING" });
      }
      const original = parseDocument(targetFile, "Snapshot pointer target");
      if (original?.worldModelId !== target)
        throw Object.assign(new Error("Snapshot pointer target identity changed."), { code: "SNAPSHOT_POINTER_TARGET_MISMATCH" });
    }
  }

  writePointer(document) {
    return withSnapshotReferences({ root: this.projectRoot, storage: this.storage }, () => {
      this.#verifyPointerTargetsUnderLifetime(document);
      const location = this.pointerLocation();
      atomicWrite(location, json(document));
      return { location, document };
    });
  }

  async listSnapshotIds() {
    const directory = path.join(this.projectRoot, formatForVerifiedOwner(this.storage).directory, "world-model", "snapshots");
    return [
      ...new Set([
        ...listStoredSnapshotIds(this.projectRoot, directory, "world-model"),
        ...(this.storage?.projectFile ? await this.gitStore().list("world-model") : []),
      ]),
    ].sort();
  }
}

export function createWorldModelStoreAdapter({ projectRoot, adapter = null, storage = null } = {}) {
  return assertWorldModelStoreAdapter(adapter || new LocalJsonWorldModelStoreAdapter({ projectRoot, storage }));
}

// Local-only discovery never selects configured external storage or creates a store.
export function createLocalReadOnlyWorldModelStoreAdapter(options = {}) {
  const adapter = new LocalJsonWorldModelStoreAdapter(options);
  adapter.writePointer = adapter.writeSnapshot = () => fail("Historical discovery is read only.", "WORLD_MODEL_STORE_READ_ONLY");
  return adapter;
}
