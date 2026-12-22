// Writers of retired snapshot representations, kept for tests only. Lode still
// reads the private Git store, domain-bundles-v1 and zstd bundles, and storage
// GC still collects them; nothing shipped writes them. These fixtures produce
// the same bytes the removed adapter options produced, so the kept readers and
// GC are tested against real historical storage.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import zlib from "node:zlib";
import { failCode as fail } from "../../scripts/lib/core/errors.mjs";
import { atomicCreateArtifact, renamePath } from "../../scripts/lib/core/fs-atomic.mjs";
import { sha256Hex as hash } from "../../scripts/lib/core/digest.mjs";
import { canonicalJson } from "../../scripts/lib/core/canonical-json.mjs";
import { formatForVerifiedOwner } from "../../scripts/lib/storage/project-storage-format.mjs";
import { withProjectMutationAsync } from "../../scripts/lib/storage/project-mutation-lock.mjs";
import { GitSnapshotStore } from "../../scripts/lib/world/git-snapshot-store.mjs";
import { LocalJsonWorldModelStoreAdapter } from "../../scripts/lib/world/world-model-store.mjs";
import { LocalJsonGraphProjectionAdapter } from "../../scripts/lib/world/graph-projection-adapter.mjs";
import { createSnapshotComposition, hydrateSnapshotEntry, DOMAIN_BUNDLE_LAYOUT, SHARED_DOMAIN_LAYOUT } from "../../scripts/lib/world/snapshot-domain-bundles.mjs";
import { SNAPSHOT_STORAGE_LIMITS, safeSnapshotPath, writeStoredSnapshot } from "../../scripts/lib/world/snapshot-storage-codec.mjs";
import { withSnapshotReferencesAsync } from "../../scripts/lib/world/snapshot-reference-lifetime.mjs";

const OID = /^[a-f0-9]{64}$/;

export class HistoricalGitSnapshotStore extends GitSnapshotStore {
  async ensure(context) {
    return withProjectMutationAsync({ root: this.root, storage: this.storage, scope: "snapshot-store-init" }, async () => {
      if (this.checkOwner(context.deadline)) return;
      const staging = this.directory + "." + crypto.randomUUID() + ".staging";
      safeSnapshotPath(this.root, staging);
      try {
        // The same bounded runner, addressed at the staging repository.
        const target = Object.create(this, { directory: { value: staging } });
        await target.invoke(["init", "--bare", "--object-format=sha256", "--template="], context, { maxBytes: 8192 });
        atomicCreateArtifact(path.join(staging, ".gitignore"), "# Retained local snapshot objects; not disposable cache.\n*\n!.gitignore\n");
        atomicCreateArtifact(path.join(staging, "lode-owner.json"), JSON.stringify(this.owner) + "\n");
        renamePath(staging, this.directory);
      } finally {
        if (fs.existsSync(staging)) {
          safeSnapshotPath(this.root, staging);
          fs.rmSync(staging, { recursive: true });
        }
      }
      this.checkOwner(context.deadline);
    });
  }
  async write(id, document) {
    return withSnapshotReferencesAsync({ root: this.root, storage: this.storage }, () => this.writeUnderLifetime(id, document));
  }
  async object256(args, context, options) {
    const oid = (await this.invoke(args, context, { ...options, maxBytes: 128 })).toString("ascii").trim();
    if (!OID.test(oid)) fail("SNAPSHOT_GIT_OBJECT_ID_INVALID");
    return oid;
  }
  async writeUnderLifetime(id, document) {
    const context = this.context();
    this.ref(id);
    if (document.projectId !== this.storage.projectId || (document.worldModelId || document.graphSnapshotId) !== id) fail("SNAPSHOT_GIT_IDENTITY_MISMATCH");
    const bytes = Buffer.from(JSON.stringify(document) + "\n");
    if (bytes.length > SNAPSHOT_STORAGE_LIMITS.decodedBytes) fail("SNAPSHOT_STORAGE_LIMIT");
    await this.ensure(context);
    const existing = await this.read(id, context);
    if (existing) {
      if (hash(Buffer.from(JSON.stringify(existing.document) + "\n")) !== hash(bytes)) fail("SNAPSHOT_GIT_IMMUTABLE_CONFLICT");
      return { ...existing, created: false };
    }
    const objectId = await this.object256(["hash-object", "-w", "--stdin"], context, { input: bytes });
    const metadata = {
      schemaVersion: 1,
      projectId: this.storage.projectId,
      storeId: this.storeId,
      snapshotId: id,
      objectFormat: "sha256",
      objectId,
      encoding: "utf8-json",
      byteLength: bytes.length,
      rawSha256: hash(bytes),
    };
    const metadataOid = await this.object256(["hash-object", "-w", "--stdin"], context, { input: JSON.stringify(metadata) + "\n" });
    const tree = await this.object256(["mktree"], context, {
      input: "100644 blob " + metadataOid + "\tmetadata.json\n100644 blob " + objectId + "\tsnapshot.json\n",
    });
    try {
      await this.invoke(["update-ref", this.ref(id), tree, "0".repeat(64)], context, { maxBytes: 8192 });
    } catch (error) {
      if (error.code !== "SNAPSHOT_GIT_COMMAND_FAILED") throw error;
      const winner = await this.read(id, context);
      if (winner && winner.snapshotStorage.rawSha256 === metadata.rawSha256) return { ...winner, created: false };
      fail("SNAPSHOT_GIT_IMMUTABLE_CONFLICT");
    }
    return { ...(await this.read(id, context)), created: true };
  }
}

const v1Producer = { name: "lode-domain-bundle", version: "0.1.0" };
const bundleDirectory = (root, storage) => path.join(root, formatForVerifiedOwner(storage).directory, "snapshot-bundles");

// domain-bundles-v1 differs from v2 only in where the graph parts live: v1
// stores them in one more bundle. Its other bundles are the v2 ones.
export function createDomainBundlesV1({ root, storage, document, encoding = "gzip" }) {
  const directory = bundleDirectory(root, storage);
  const before = new Set(fs.existsSync(directory) ? fs.readdirSync(directory) : []);
  const composition = createSnapshotComposition({ root, storage, document, layout: SHARED_DOMAIN_LAYOUT }).document;
  const store = (raw, domain) => {
    const sha256 = hash(raw);
    const file = path.join(directory, sha256 + (encoding === "zstd" ? ".json.zst" : ".json.gz"));
    if (!fs.existsSync(file)) atomicCreateArtifact(file, encoding === "zstd" ? zlib.zstdCompressSync(raw) : zlib.gzipSync(raw));
    return {
      kind: "SnapshotDomainBundle",
      schemaVersion: 1,
      projectId: storage.projectId,
      domain,
      producer: v1Producer,
      sha256,
      byteLength: raw.length,
      encoding,
      address: path.relative(root, file).replaceAll("\\", "/"),
    };
  };
  const recode = (ref) => {
    if (!ref || encoding === "gzip") return ref;
    const file = path.join(root, ref.address);
    const next = store(zlib.gunzipSync(fs.readFileSync(file)), ref.domain);
    if (!before.has(path.basename(file))) fs.unlinkSync(file);
    return next;
  };
  const code = recode(composition.code);
  const payload = { ...composition.graph, code: recode(composition.graph.code) };
  const bundle = { kind: "SnapshotDomainBundle", schemaVersion: 1, projectId: storage.projectId, domain: "graph-composition", producer: v1Producer, payload };
  return { ...composition, schemaVersion: 1, producer: v1Producer, code, graph: store(Buffer.from(canonicalJson(bundle) + "\n"), "graph-composition") };
}

const historicalAdapter = (Base) =>
  class extends Base {
    constructor({ snapshotEncoding = "gzip", snapshotLayout, bundleEncoding = "gzip", ...options }) {
      const git = snapshotEncoding === "git",
        v1 = snapshotLayout === DOMAIN_BUNDLE_LAYOUT;
      super({ ...options, snapshotEncoding: git ? "gzip" : snapshotEncoding, snapshotLayout: v1 || (git && snapshotLayout === undefined) ? "whole" : snapshotLayout });
      this.historical = { git, v1, bundleEncoding };
    }
    describe() {
      return {
        ...super.describe(),
        ...(this.historical.git ? { adapterKind: "local-git-snapshot-candidate" } : {}),
        ...(this.historical.v1 ? { snapshotLayout: DOMAIN_BUNDLE_LAYOUT } : {}),
      };
    }
    async writeSnapshot(id, document) {
      const { git, v1, bundleEncoding } = this.historical;
      if (!git && !v1) return super.writeSnapshot(id, document);
      const root = this.projectRoot,
        storage = this.storage;
      return withSnapshotReferencesAsync({ root, storage }, async () => {
        const existing = await this.readSnapshot(id);
        if (existing) return { ...existing, created: false };
        const stored = v1 ? createDomainBundlesV1({ root, storage, document, encoding: bundleEncoding }) : document;
        const entry = git
          ? await new HistoricalGitSnapshotStore({ projectRoot: root, storage, ...this.gitOptions }).write(id, stored)
          : writeStoredSnapshot({ root, jsonFile: this.snapshotLocation(id).replace(/\.gz$/, ""), document: stored });
        return hydrateSnapshotEntry({ root, storage, entry });
      });
    }
  };

export const HistoricalWorldModelStoreAdapter = historicalAdapter(LocalJsonWorldModelStoreAdapter);
export const HistoricalGraphProjectionAdapter = historicalAdapter(LocalJsonGraphProjectionAdapter);

// A World first built through a domain-bundles-v1 adapter also recorded its
// analysis input basis. Rewrites a fresh build into that historical World and
// makes it current; the graph is unchanged.
export async function recordV1AnalysisBasis({ built, world }) {
  const { worldModelId: replacedId, worldModelHash: _hash, ...payload } = built.snapshot;
  payload.codeAnalysisInputBasis = built.sourceDiagnostics.codeAnalysis.inputBasis;
  const worldModelHash = hash(canonicalJson(payload)),
    worldModelId = `world-model-${worldModelHash.slice(0, 24)}`;
  const written = await world.writeSnapshot(worldModelId, { ...payload, worldModelId, worldModelHash });
  const pointer = JSON.parse(JSON.stringify(world.readPointer().document).replaceAll(replacedId, worldModelId));
  world.writePointer({ ...pointer, worldModelHash });
  fs.unlinkSync(built.file);
  return { ...built, snapshot: written.document, file: written.location };
}
