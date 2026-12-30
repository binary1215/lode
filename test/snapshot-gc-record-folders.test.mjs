// Storage GC over every folder a Lode command writes. Each case writes its
// records through the command that writes them, moves the World on until only
// that record names the older one, and reads the result from disk after a real
// apply. The last tests tie the folder table to the folders the code writes.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import zlib from "node:zlib";
import { initializeProject, inspectProject } from "../scripts/lib/session/lode-core.mjs";
import { readOnboardingCandidateSet, reviewOnboarding, startOnboarding } from "../scripts/lib/session/onboarding.mjs";
import { initializeOrResumeProject } from "../scripts/lib/session/project-bootstrap.mjs";
import { updateProjectDirection } from "../scripts/lib/session/project-direction.mjs";
import { createHeadSession, withSessionRoute } from "../scripts/lib/session/session-routing.mjs";
import { recordSessionWorkEvidence } from "../scripts/lib/session/session-work-context.mjs";
import { raiseUserDecisionRequest } from "../scripts/lib/session/user-decision-requests.mjs";
import { addMemory } from "../scripts/lib/session/bounded-memory.mjs";
import { prepareCompaction } from "../scripts/lib/session/compaction-recovery.mjs";
import { formatCliResult } from "../scripts/lib/session/cli-presentation.mjs";
import { runCommand } from "../scripts/lode.mjs";
import { observeReleaseState } from "../scripts/lib/distribution/release-observation.mjs";
import {
  inspectConformanceQueue,
  prepareConformanceAssessment,
  proposeConformanceFindings,
  proposeConformanceResolution,
  readConformanceFinding,
  recordConformanceDisposition,
} from "../scripts/lib/runtime/conformance-reconciliation.mjs";
import {
  buildWorldModel,
  captureWorldMarkdownChanges,
  inspectWorldMarkdownProjection,
  inspectWorldModel,
  materializeWorldMarkdownProjection,
  readWorldModelSnapshot,
} from "../scripts/lib/world/world-model.mjs";
import { refreshWorldModel } from "../scripts/lib/world/incremental-refresh.mjs";
import { processRefreshTriggerBatch, readRefreshTriggerDelivery } from "../scripts/lib/world/refresh-trigger.mjs";
import {
  inspectDocumentChangeReviewStatus,
  readDocumentChangeApplicationReceipt,
  readDocumentChangeReviewDecision,
  reviewDocumentChanges,
} from "../scripts/lib/world/document-change-review.mjs";
import { inspectFeatureMapping, readFeatureMappingCandidateSet, reviewFeatureMapping, startFeatureMapping } from "../scripts/lib/world/feature-mapping.mjs";
import { proposeProductPolicy, reviewProductPolicy } from "../scripts/lib/world/product-policy.mjs";
import { initializeArcadeDbDatabase } from "../scripts/lib/world/arcadedb-database-lifecycle.mjs";
import { configureWorkDocuments, prepareWorkDocuments, publishWorkDocuments } from "../scripts/lib/world/work-document-publication.mjs";
import { prepareProjectDocuments, publishProjectDocuments } from "../scripts/lib/world/project-document-publication.mjs";
import {
  applyHistoricalArtifactBoundary,
  captureHistoricalBoundaryApplicationBasis,
  createVerifiedHistoricalInventoryCapability,
} from "../scripts/lib/world/historical-artifact-boundary.mjs";
import { readHistoricalBoundaryApplication } from "../scripts/lib/world/historical-artifact-boundary-store.mjs";
import { recordProductSignal } from "../scripts/lib/world/product-operating-loop.mjs";
import { exportProjectBundle, importProjectBundle } from "../scripts/lib/storage/project-portability.mjs";
import { activateArcadeDbGraphProjection, inspectArcadeDbGraphProjectionStatus } from "../scripts/lib/world/graphdb-projection-activation.mjs";
import { applySnapshotGarbageCollection, inspectSnapshotGarbageCollection } from "../scripts/lib/world/snapshot-gc.mjs";
import {
  BY_CODE,
  ROLE_NAME,
  SNAPSHOT_STORE_FOLDERS,
  SNAPSHOT_STORE_ROOT_FILES,
  snapshotStoreFolderUse,
  snapshotStoreIssueNextStep,
} from "../scripts/lib/world/snapshot-store-folders.mjs";
import { buildSnapshotDeletionClosure, classifyGcStorePath, observeSnapshotRetentionClosure } from "../scripts/lib/world/snapshot-deletion-closure.mjs";
import { MockArcadeDbTransport } from "./helpers/mock-arcadedb-transport.mjs";

const pluginRoot = path.resolve(import.meta.dirname, "..");
const WINDOW = Object.freeze({ keepCount: 1, keepDays: 0 });
const sha = (value) => crypto.createHash("sha256").update(value).digest("hex");

function project(t) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "lode-gc-folders-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  initializeProject({ root, pluginRoot, runtimes: ["codex"] });
  return worldsIn(root);
}
function worldsIn(root) {
  const storage = inspectProject(root).storage;
  let generation = 0;
  // Publishes `count` new Worlds, one source change each.
  const advance = async (count) => {
    for (let i = 0; i < count; i += 1) {
      generation += 1;
      fs.writeFileSync(f.source, `def add(a, b):\n    return a + b + ${generation}\n`);
      if (generation === 1) await buildWorldModel({ root });
      else await refreshWorldModel({ root });
    }
  };
  const f = { root, storage, source: path.join(root, "example.py"), store: path.join(root, storage.directory), advance };
  return f;
}

const snapshotIds = (f, folder) => new Set(fs.readdirSync(path.join(f.store, folder, "snapshots")).map((name) => name.replace(/\.json(?:\.gz)?$/, "")));
const stored = (f) => ({ worlds: snapshotIds(f, "world-model"), graphs: snapshotIds(f, "graph-projection") });
const filesUnder = (directory) =>
  fs.existsSync(directory)
    ? fs
        .readdirSync(directory, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => path.join(entry.parentPath, entry.name))
        .sort()
    : [];
const bytesUnder = (f, folders) =>
  Object.fromEntries(folders.flatMap((folder) => filesUnder(path.join(f.store, folder))).map((file) => [file, fs.readFileSync(file, "utf8")]));
// The stored Worlds with the Graph and the source each one carries.
async function worldRows(f) {
  const rows = [];
  for (const world of stored(f).worlds) {
    const graph = (await readWorldModelSnapshot({ root: f.root, worldModelId: world })).snapshot.temporalProvenanceGraph;
    rows.push({ world, graph: graph.graphSnapshotId, source: graph.sourceSnapshotId });
  }
  return rows;
}
// The files outside the snapshots and the refresh history that name one of them.
const mentions = (f, row) =>
  filesUnder(f.store)
    .map((file) => [path.relative(f.store, file).replaceAll("\\", "/"), fs.readFileSync(file, "latin1")])
    .filter(([name, text]) => !/snapshot-bundles|\/snapshots\/|^refresh\/|post-refresh/.test(name) && Object.values(row).some((id) => text.includes(id)))
    .map(([name]) => name)
    .join(", ");
const issuesOf = (result) =>
  (result.coverage?.issues || [])
    .filter((issue) => issue.reasonCode !== "TYPED_BACKEND_OBSERVATION_REQUIRED")
    .map(({ path: file, reasonCode }) => ({ path: file, reasonCode }));

// The preview and the apply of one state: the preview's answer is the apply's.
async function collect(f, retention = WINDOW) {
  const rootFiles = fs.readdirSync(f.store, { withFileTypes: true }).filter((entry) => entry.isFile());
  const dry = inspectSnapshotGarbageCollection({ root: f.root, retention });
  if (dry.applyStatus === "gc_applied") for (const { name } of rootFiles) assert.ok(Object.hasOwn(SNAPSHOT_STORE_ROOT_FILES, name), name);
  const applied = await applySnapshotGarbageCollection({ root: f.root, retention });
  assert.equal(dry.applyStatus, applied.status, JSON.stringify({ dry: issuesOf(dry), applied: issuesOf(applied), code: applied.code }));
  assert.equal(dry.status, "gc_dry_run");
  assert.equal(dry.code, applied.code);
  assert.deepEqual(issuesOf(dry), issuesOf(applied));
  // Whatever was read or refused, the preview counts the files that are there.
  const onDisk = ["world-model", "graph-projection"].flatMap((folder) => filesUnder(path.join(f.store, folder, "snapshots")));
  if (!applied.deletedCount) {
    assert.equal(dry.snapshotCount, onDisk.length);
    assert.equal(
      dry.storedBytes,
      onDisk.reduce((sum, file) => sum + fs.statSync(file).size, 0),
    );
  } else assert.ok(dry.snapshotCount > onDisk.length);
  const whole = (rows) =>
    rows
      .map((row) => row.id)
      .filter(Boolean)
      .sort();
  assert.deepEqual(whole(dry.snapshots.filter((row) => row.disposition === "reclaim")), whole(applied.deleted));
  return { dry, applied };
}

// A folder whose records name a snapshot. `also` are the places that name the
// same one; they leave first, so that what stays is held by `folder` alone.
// `carried`: each new World repeats the records of the folder, so the snapshot
// goes once the Worlds built without the folder are the ones that stay.
// `write` returns a call of the command that reads the record: its answer after
// the apply is the one from before.
async function keptBy(t, { folder, also = [], carried = false, write }) {
  const f = project(t);
  await f.advance(3);
  const read = await write(f);
  const before = bytesUnder(f, [folder]);
  assert.ok(Object.keys(before).length, `${folder} has records`);
  const text = Object.values(before).join("\n");
  const rows = await worldRows(f);
  const named = rows.filter((row) => [row.world, row.graph, row.source].some((id) => text.includes(id)));
  assert.ok(named.length, `a record in ${folder} names a stored snapshot`);
  await f.advance(3);
  for (const other of also) fs.rmSync(path.join(f.store, other), { recursive: true, force: true });

  const answer = await read();
  const { applied } = await collect(f);
  assert.equal(applied.status, "gc_applied", JSON.stringify(issuesOf(applied)));
  assert.ok(applied.deletedCount > 0, "what nothing names is deleted");
  const kept = stored(f);
  for (const row of named) {
    assert.ok(kept.worlds.has(row.world), `${row.world}, named in ${folder}, is still on disk`);
    assert.ok(kept.graphs.has(row.graph), `${row.graph}, named in ${folder}, is still on disk`);
    await readWorldModelSnapshot({ root: f.root, worldModelId: row.world });
  }
  assert.deepEqual(bytesUnder(f, [folder]), before, "no record is changed or deleted");
  assert.deepEqual(await read(), answer, "the command that reads the record answers as before");

  // Without the folder the same snapshots go, so nothing else kept them.
  fs.rmSync(path.join(f.store, folder), { recursive: true });
  if (carried) await f.advance(3);
  const second = await collect(f);
  assert.equal(second.applied.status, "gc_applied", JSON.stringify(issuesOf(second.applied)));
  const left = stored(f);
  for (const row of named) assert.equal(left.worlds.has(row.world), false, `only ${folder} kept ${row.world}; it also stands in ${mentions(f, row)}`);
}

const brief = {
  schemaVersion: 1,
  name: "Message service",
  summary: "Deliver one message.",
  capabilities: [{ key: "delivery", name: "Delivery", description: "Deliver a message." }],
  features: [{ key: "sending", name: "Sending", capabilityKeys: ["delivery"], governedBy: [] }],
};
const productModel = (extra = {}) => ({
  schemaVersion: 1,
  featureGroups: [],
  capabilities: [{ key: "delivery", name: "Delivery", description: "Deliver a message." }],
  features: [],
  requirements: [],
  constraints: [],
  decisions: [],
  ...extra,
});
const writeCanon = (f, model) => fs.writeFileSync(path.join(f.store, "context/product-model.json"), JSON.stringify(model, null, 2) + "\n");

test("onboarding/candidate-sets keeps the snapshot its candidates were read from", (t) =>
  keptBy(t, {
    folder: "onboarding/candidate-sets",
    also: ["onboarding/current.json"],
    write: async (f) => {
      const { candidateSet } = await startOnboarding({ root: f.root, mode: "new", brief });
      return () => readOnboardingCandidateSet({ root: f.root, candidateSetId: candidateSet.candidateSetId });
    },
  }));

test("graph-projection/arcadedb keeps the graphs its activation and its synchronization name", (t) =>
  keptBy(t, {
    folder: "graph-projection/arcadedb",
    also: ["onboarding/candidate-sets", "document-projection/markdown", "generated/knowledge"],
    write: async (f) => {
      await startOnboarding({
        root: f.root,
        mode: "existing",
        storage: {
          mode: "graphdb",
          endpoint: "http://127.0.0.1:1",
          database: "lode",
          secretReferenceNames: { username: "GRAPHDB_USERNAME", password: "GRAPHDB_PASSWORD" },
        },
      });
      await f.advance(1);
      const transport = new MockArcadeDbTransport({ storage: f.storage });
      initializeArcadeDbDatabase({ root: f.root, transport, storage: f.storage });
      const activated = await activateArcadeDbGraphProjection({ root: f.root, transport });
      assert.equal(activated.status, "verified-active");
      for (const part of ["activations", "conformance", "sync/receipts", "topology/activations", "database-lifecycle/audits", "database-lifecycle/receipts"])
        assert.ok(filesUnder(path.join(f.store, "graph-projection/arcadedb", part)).length, part);
      return async () => {
        const status = await inspectArcadeDbGraphProjectionStatus({ root: f.root, transport });
        assert.ok(status.status);
        return status;
      };
    },
  }));

test("document-changes keeps the snapshots a capture, its review and its application name", (t) =>
  keptBy(t, {
    folder: "document-changes",
    carried: true,
    also: ["document-projection/markdown", "generated/knowledge"],
    write: async (f) => {
      await materializeWorldMarkdownProjection({ root: f.root });
      fs.appendFileSync(path.join(f.store, "generated/knowledge/index.md"), "\nReviewed proposal: message delivery.\n");
      const captured = await captureWorldMarkdownChanges({ root: f.root, persist: true });
      const reviewed = await reviewDocumentChanges({
        root: f.root,
        candidateSetId: captured.candidateSet.candidateSetId,
        disposition: "accept-all",
        rationale: "Adopt the reviewed delivery capability.",
        resultingProductModel: productModel(),
      });
      assert.equal(reviewed.status, "applied");
      for (const part of ["candidate-sets", "review-decisions", "application-bases", "applications", "product-model-revisions"])
        assert.ok(filesUnder(path.join(f.store, "document-changes", part)).length, part);
      const [application] = filesUnder(path.join(f.store, "document-changes/applications"));
      return async () => [
        await inspectDocumentChangeReviewStatus({ root: f.root, candidateSetId: captured.candidateSet.candidateSetId }),
        readDocumentChangeReviewDecision({ root: f.root, reviewDecisionId: reviewed.reviewDecision.reviewDecisionId }),
        readDocumentChangeApplicationReceipt({ root: f.root, applicationReceiptId: path.basename(application, ".json") }),
      ];
    },
  }));

test("document-projection/markdown keeps the graph its pages were written from", (t) =>
  keptBy(t, {
    folder: "document-projection/markdown",
    also: ["generated/knowledge"],
    write: async (f) => {
      await materializeWorldMarkdownProjection({ root: f.root });
      return () => inspectWorldMarkdownProjection({ root: f.root });
    },
  }));

test("feature-mappings keeps the World its candidates and its review name", (t) =>
  keptBy(t, {
    folder: "feature-mappings",
    carried: true,
    write: async (f) => {
      writeCanon(
        f,
        productModel({
          features: [{ key: "adding", name: "Adding", description: "Add two numbers", featureGroupKeys: [], capabilityKeys: ["delivery"], governedBy: [] }],
        }),
      );
      await f.advance(1);
      await startFeatureMapping({ root: f.root });
      const world = (await inspectWorldModel({ root: f.root })).snapshot;
      const graph = world.temporalProvenanceGraph;
      const started = await startFeatureMapping({
        root: f.root,
        semanticProposal: {
          schemaVersion: 1,
          sourceSnapshotId: graph.sourceSnapshotId,
          productModelId: world.productModel.productModelId,
          candidates: [
            {
              relationshipType: "IMPLEMENTS",
              sourceNodeId: graph.nodes.find((node) => node.kind === "File" && node.path === "example.py").nodeId,
              productNodeId: graph.nodes.find((node) => node.kind === "Feature" && node.key === "adding").nodeId,
              explanation: "The file adds two numbers.",
              confidence: 0.9,
            },
          ],
        },
      });
      await reviewFeatureMapping({
        root: f.root,
        candidateSetId: started.candidateSet.candidateSetId,
        disposition: "accept-all",
        rationale: "The file is the implementation.",
      });
      for (const part of ["candidate-sets", "review-decisions", "current.json"]) assert.ok(fs.existsSync(path.join(f.store, "feature-mappings", part)), part);
      return async () => [
        await inspectFeatureMapping({ root: f.root }),
        readFeatureMappingCandidateSet({ root: f.root, candidateSetId: started.candidateSet.candidateSetId }),
      ];
    },
  }));

test("conformance keeps the World its findings were made against", (t) =>
  keptBy(t, {
    folder: "conformance",
    write: async (f) => {
      writeCanon(f, productModel({ constraints: [{ key: "sum", statement: "Adds two numbers.", description: "" }] }));
      await f.advance(1);
      const bytes = fs.readFileSync(f.source);
      const anchor = {
        kind: "source",
        path: "example.py",
        fileDigest: sha(bytes),
        startLine: 1,
        endLine: 1,
        excerptDigest: sha(bytes.toString("utf8").split("\n")[0]),
        revisionId: null,
        symbolId: null,
      };
      const prepared = await prepareConformanceAssessment({ root: f.root });
      assert.ok(prepared.baseline.worldModelId, "the assessment has a current World");
      const proposed = await proposeConformanceFindings({
        root: f.root,
        baseline: prepared.baseline,
        findings: [
          {
            canonAnchor: { entityKind: "Constraint", entityKey: "sum" },
            evidenceAnchors: [anchor],
            claim: { kind: "potential-conflict", summary: "Adds a third number.", rationale: "Read in the cited line.", riskHint: "medium" },
          },
        ],
      });
      const { findingId } = proposed.findings[0];
      await proposeConformanceResolution({
        root: f.root,
        findingId,
        baseline: prepared.baseline,
        evidenceAnchors: [anchor],
        assessment: "appears-resolved",
        rationale: "The cited line adds the number on purpose.",
      });
      await recordConformanceDisposition({
        root: f.root,
        findingId,
        actor: "lode",
        disposition: "defer",
        rationale: "Not needed now.",
      });
      for (const part of ["findings", "resolutions", "dispositions"]) assert.ok(filesUnder(path.join(f.store, "conformance", part)).length, part);
      return async () => [readConformanceFinding({ root: f.root, findingId }), await inspectConformanceQueue({ root: f.root })];
    },
  }));

test("refresh/triggers keeps both Worlds of every delivery, and each delivery stays readable", (t) =>
  keptBy(t, {
    folder: "refresh/triggers",
    write: async (f) => {
      fs.appendFileSync(f.source, "\n# from the build server\n");
      const delivered = await processRefreshTriggerBatch({
        root: f.root,
        sourceKind: "ci",
        events: [{ kind: "project-signal", operation: "build", path: null, evidenceId: "ci-build-0001" }],
      });
      assert.equal(delivered.status, "refreshed");
      const [name] = fs.readdirSync(path.join(f.store, "refresh/triggers/deliveries"));
      return () => readRefreshTriggerDelivery({ root: f.root, triggerDeliveryId: name.replace(/\.json$/, "") });
    },
  }));

// Folders whose records have no field for a snapshot.
// Written once by the migration of an old Project. It lists the files it took
// over by path and bytes, and a World can be one of them.
test("onboarding/historical-boundaries keeps the World whose file it lists", (t) =>
  keptBy(t, {
    folder: "onboarding/historical-boundaries",
    carried: true,
    write: async (f) => {
      const started = await startOnboarding({ root: f.root, mode: "new", brief });
      await reviewOnboarding({ root: f.root, candidateSetId: started.candidateSet.candidateSetId, disposition: "accept-all", rationale: "Adopt." });
      const basis = captureHistoricalBoundaryApplicationBasis({ root: f.root });
      const { candidateSetId, latestReviewDecisionId, productModelId } = basis.onboardingState;
      const { worldModelId: current } = (await inspectWorldModel({ root: f.root })).snapshot;
      // One that the candidates were not read from: those keep their own.
      const read = Object.values(bytesUnder(f, ["onboarding/candidate-sets"])).join("\n");
      const row = (await worldRows(f)).find((item) => item.world !== current && !Object.values(item).some((id) => read.includes(id)));
      const world = path.posix.basename(snapshotFile(f, "world-model", row.world));
      const entries = [
        ["historical-candidate-set", `onboarding/candidate-sets/${candidateSetId}.json`, candidateSetId],
        ["historical-review", `onboarding/review-decisions/${latestReviewDecisionId}.json`, latestReviewDecisionId],
        ["historical-product-revision", `onboarding/product-model-revisions/${productModelId}.json`, productModelId],
        ["legacy-world-embedding-reference", `world-model/snapshots/${world}`, world.replace(/\.json(?:\.gz)?$/, "")],
      ].map(([role, file, artifactId]) => {
        const bytes = fs.readFileSync(path.join(f.store, file));
        const { protocol, kind, schemaVersion } = JSON.parse(file.endsWith(".gz") ? zlib.gunzipSync(bytes) : bytes);
        return {
          path: `${f.storage.directory}/${file}`,
          role,
          artifactId,
          protocolFamily: protocol?.name || kind,
          protocolVersion: protocol?.version || String(schemaVersion),
          byteLength: bytes.length,
          sha256: sha(bytes),
          interpretationMode: role === "historical-product-revision" ? "current-typed-with-historical-provenance" : "opaque-historical",
        };
      });
      const verifiedInventory = createVerifiedHistoricalInventoryCapability({
        root: f.root,
        projectId: basis.projectId,
        storage: f.storage,
        entries: entries.sort((a, b) => a.path.localeCompare(b.path, "en")),
        validation: {
          status: "complete-ready-verified",
          instructionAuthority: false,
          promotionAuthority: false,
          supportedCandidateVersions: ["0.3.0"],
          historicalReadyCandidateSetId: candidateSetId,
          historicalReadyReviewDecisionId: latestReviewDecisionId,
          historicalResultingProductModelId: productModelId,
        },
      });
      const applied = applyHistoricalArtifactBoundary({ root: f.root, verifiedInventory, hostMode: "explicit-one-shot" });
      assert.equal(applied.status, "applied");
      return () => readHistoricalBoundaryApplication({ root: f.root, projectId: basis.projectId, verifyBytes: true, storage: f.storage });
    },
  }));

const git = (root, ...args) => {
  const run = spawnSync("git", ["-C", root, "-c", "user.name=Lode Test", "-c", "user.email=lode@example.invalid", ...args], {
    encoding: "utf8",
    windowsHide: true,
  });
  assert.equal(run.status, 0, run.stderr);
  return run.stdout.trim();
};
// A Session with one piece of recorded work, and a vault its pages may go to.
function documentedWork(f, projectDocuments) {
  const vaultRoot = path.join(f.root, "vault");
  fs.mkdirSync(vaultRoot);
  const { sessionId } = createHeadSession({ root: f.root, purpose: "Synthetic local work" });
  const { evidence } = withSessionRoute(f.root, sessionId, () =>
    recordSessionWorkEvidence({
      root: f.root,
      input: { summary: "Clarified the wording.", todos: [{ todoId: "todo-one", task: "Clarify the wording", status: "completed", origin: "user-directed" }] },
    }),
  );
  const target = { id: "vault", kind: "obsidian", vaultRoot, todoIds: ["todo-one"], automatic: false, ...(projectDocuments ? { projectDocuments } : {}) };
  configureWorkDocuments({ root: f.root, sessionId, targets: [target] });
  return { sessionId, evidenceId: evidence.evidenceId };
}
const NAMES_NONE = {
  "project-direction": (f) => updateProjectDirection({ root: f.root, input: { goal: "Synthetic local work" } }),
  "user-decisions": (f) => raiseUserDecisionRequest({ root: f.root, input: { question: "Which file format?", options: [{ name: "JSON" }, { name: "Text" }] } }),
  "sessions/compaction": (f) =>
    prepareCompaction({
      root: f.root,
      runtime: "codex",
      userTurnIdAtPrepare: 7,
      purpose: "Keep the work readable.",
      approvedDecisions: [],
      currentPosition: "Between two steps.",
      nextExpectedResult: "The next step.",
      openReviewIds: [],
    }),
  "memory.md": (f) => addMemory({ root: f.root, scope: "project", text: "The tests use synthetic files.", basis: "the user said so" }),
  // Which folders of the repository Lode reads, chosen by the user.
  "context/repository-source-scope.json": async (f) => {
    fs.mkdirSync(path.join(f.root, "src"));
    fs.writeFileSync(path.join(f.root, "src/one.py"), "ONE = 1\n");
    await startOnboarding({ root: f.root, mode: "new", brief, sourceScope: { includeRoots: ["src"], excludeRoots: ["vault"] } });
    // The Worlds that follow are made from this file.
    f.source = path.join(f.root, "src/one.py");
  },
  // Work documents and the Project's own pages, up to pages that stand in a vault.
  "document-projection/work": async (f) => {
    const { sessionId, evidenceId } = documentedWork(f, false);
    const { projectionId } = await prepareWorkDocuments({ root: f.root, sessionId, todoId: "todo-one", evidenceIds: [evidenceId], title: "Wording" });
    const published = await publishWorkDocuments({ root: f.root, sessionId, projectionId, targetIds: ["vault"] });
    assert.equal(published.status, "published", JSON.stringify(published));
  },
  "document-projection/project": async (f) => {
    const { sessionId } = documentedWork(f, true);
    const { projectionId } = await prepareProjectDocuments({ root: f.root, sessionId, projectTitle: "Message service" });
    let published;
    for (let i = 0; i < 40 && published?.status !== "published"; i += 1)
      published = await publishProjectDocuments({ root: f.root, sessionId, projectionId, targetIds: ["vault"] });
    assert.equal(published.status, "published", JSON.stringify(published));
    assert.ok(filesUnder(path.join(f.store, "document-projection/project")).some((file) => /[\\/]bindings[\\/]/.test(file)));
  },
  "product-operations": (f) => recordProductSignal({ root: f.root, statement: "Messages arrive late.", source: "user" }),
  "product-policy": async (f) => {
    const started = await startOnboarding({ root: f.root, mode: "new", brief });
    await reviewOnboarding({ root: f.root, candidateSetId: started.candidateSet.candidateSetId, disposition: "accept-all", rationale: "Adopt." });
    const proposed = await proposeProductPolicy({
      root: f.root,
      operation: "create",
      key: "evidence",
      name: "Evidence",
      statement: "Use exact evidence.",
      appliesTo: [{ kind: "Feature", key: "sending" }],
      governedBy: [],
      evidenceAnchors: [],
      explanation: "Synthetic policy.",
    });
    await reviewProductPolicy({ root: f.root, candidateId: proposed.candidate.candidateId, disposition: "accept", rationale: "Adopt." });
  },
  "release-observations": async (f) => {
    git(f.root, "init");
    git(f.root, "add", "example.py");
    git(f.root, "commit", "-m", "first");
    const observed = await observeReleaseState({
      root: f.root,
      input: {
        environmentKey: "production",
        status: "succeeded",
        commit: git(f.root, "rev-parse", "HEAD"),
        observedAt: "2026-09-01T00:00:00.000Z",
        sourceEventKeyDigest: sha("event"),
        deploymentEvidenceDigest: sha("deployment"),
        approved: true,
        approvalEvidenceDigest: sha("approval"),
        changeSetId: null,
        vcsEvidenceId: null,
      },
    });
    assert.equal(observed.status, "release_observed");
  },
};
for (const [place, write] of Object.entries(NAMES_NONE))
  test(`${place} names no snapshot and does not stop the collection`, async (t) => {
    const f = project(t);
    await f.advance(2);
    await write(f);
    const target = path.join(f.store, place);
    const read = () => (fs.statSync(target).isFile() ? { [target]: fs.readFileSync(target, "utf8") } : bytesUnder(f, [place]));
    const before = read();
    assert.ok(Object.keys(before).length, `${place} was written`);
    await f.advance(3);
    const { applied } = await collect(f);
    assert.equal(applied.status, "gc_applied", JSON.stringify(issuesOf(applied)));
    assert.ok(applied.deletedCount > 0);
    assert.deepEqual(read(), before, "the record is untouched");
  });

// The folder a Project says it stands in, changed as a copy from another
// computer would have it: nothing here can prove where it comes from.
function fromElsewhere(f, root) {
  const store = path.join(root, f.storage.directory);
  const projectFile = path.join(store, "project.json");
  const manifestFile = path.join(store, "generated/manifest.json");
  fs.writeFileSync(
    projectFile,
    JSON.stringify({ ...JSON.parse(fs.readFileSync(projectFile, "utf8")), projectRoot: "C:/elsewhere/synthetic-project" }, null, 2) + "\n",
  );
  const manifest = JSON.parse(fs.readFileSync(manifestFile, "utf8"));
  manifest.managed.find((entry) => entry.path === `${f.storage.directory}/project.json`).sha256 = sha(fs.readFileSync(projectFile));
  fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 2) + "\n");
}

test("a moved Project and an adopted copy are cleaned up like any other, and the copy's record keeps the snapshots it lists", async (t) => {
  const f = project(t);
  await f.advance(4);
  for (const folder of ["project-direction", "user-decisions", "sessions/compaction", "memory.md"]) await NAMES_NONE[folder](f);
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "lode-gc-places-")));
  t.after(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const at = (root) => ({ ...f, root, store: path.join(root, f.storage.directory), source: path.join(root, "example.py") });
  const moved = at(path.join(base, "moved"));
  const copied = at(path.join(base, "copied"));
  fs.cpSync(f.root, copied.root, { recursive: true });
  fs.renameSync(f.root, moved.root);

  await initializeOrResumeProject({ root: moved.root, pluginRoot });
  const before = stored(moved);
  const first = (await collect(moved)).applied;
  assert.equal(first.status, "gc_applied", JSON.stringify(issuesOf(first)));
  assert.ok(first.deletedCount > 0 && stored(moved).worlds.size < before.worlds.size, "what nothing names is deleted in the moved Project");

  fromElsewhere(f, copied.root);
  await initializeOrResumeProject({ root: copied.root, pluginRoot, copiedProject: "verified-copy" });
  const inherited = stored(copied);
  for (const step of [5, 6, 7, 8]) {
    fs.writeFileSync(copied.source, `def add(a, b):\n    return a + b + ${step}\n`);
    await refreshWorldModel({ root: copied.root });
  }
  const second = (await collect(copied)).applied;
  assert.equal(second.status, "gc_applied", JSON.stringify(issuesOf(second)));
  assert.ok(second.deletedCount > 0, "what nothing names is deleted in the copy");
  const kept = stored(copied);
  for (const world of inherited.worlds) assert.ok(kept.worlds.has(world), `${world}, listed by the record of the copy, stays`);
  for (const worldModelId of kept.worlds) assert.equal((await readWorldModelSnapshot({ root: copied.root, worldModelId })).status, "verified");
  await initializeOrResumeProject({ root: copied.root, pluginRoot });
  assert.equal((await inspectWorldModel({ root: copied.root })).status, "current");
});

test("a Project imported from a bundle has no default Session: the cleanup deletes nothing there and says why", async (t) => {
  const f = project(t);
  const { sessionId } = createHeadSession({ root: f.root, purpose: "Synthetic local work" });
  const area = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "lode-gc-import-")));
  t.after(() => fs.rmSync(area, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const bundle = withSessionRoute(f.root, sessionId, () => {
    recordSessionWorkEvidence({ root: f.root, input: { summary: "Clarified the wording." } });
    return exportProjectBundle({ root: f.root, destination: path.join(area, "bundle") });
  });
  const root = path.join(area, "project");
  fs.mkdirSync(root);
  assert.equal(importProjectBundle({ bundleRoot: bundle.bundleRoot, expectedBundleId: bundle.bundleId, root, pluginRoot }).status, "imported");
  const imported = withSessionRoute(root, sessionId, () => worldsIn(root));
  await withSessionRoute(root, sessionId, () => imported.advance(3));
  const { dry, applied } = await collect(imported);
  assert.equal(applied.status, "gc_preserved");
  assert.equal(applied.code, "GC_DEFAULT_SESSION_MISSING");
  for (const { coverage } of [dry, applied]) assert.match(coverage.issues.find((issue) => issue.nextStep).nextStep, /After an import from a bundle that is so/);
  // The command answers with this one code, and does not call the store empty.
  const files = ["world-model", "graph-projection"].flatMap((folder) => filesUnder(path.join(imported.store, folder, "snapshots")));
  assert.equal(files.length, 6);
  const answer = await runCommand(["storage-gc", root]);
  assert.equal(answer.code, "GC_DEFAULT_SESSION_MISSING");
  assert.equal(answer.typedClosure.reasonCode, "GC_DEFAULT_SESSION_MISSING");
  assert.equal(answer.snapshotCount, 6);
  assert.equal(answer.retainedCount, 6);
  assert.equal(answer.omittedSnapshots, 6);
  const text = formatCliResult("storage-gc", answer);
  const bytes = files.reduce((sum, file) => sum + fs.statSync(file).size, 0);
  assert.ok(text.includes(`Snapshot storage: 6 snapshot files; ${bytes} stored bytes.`), text);
  assert.match(text, /Observed without a retained reference: not known/);
  assert.match(text, /no default Session \(sessions\/current\.json\)/);
  // What an import leaves is known all the same.
  const folders = new Set(filesUnder(imported.store).map((file) => path.relative(imported.store, path.dirname(file)).replaceAll("\\", "/")));
  assert.ok([...folders].some((item) => item.startsWith("project-location/portable")));
  for (const folder of folders) if (folder) assert.ok(snapshotStoreFolderUse(folder), folder);
});

test("a snapshot id someone wrote into a goal keeps that snapshot, and an id of a snapshot that is not stored is no issue", async (t) => {
  const f = project(t);
  await f.advance(2);
  const { worldModelId } = (await inspectWorldModel({ root: f.root })).snapshot;
  updateProjectDirection({ root: f.root, input: { goal: `Compare with ${worldModelId} and world-model-${"0".repeat(24)}` } });
  await f.advance(3);
  const { applied } = await collect(f);
  assert.equal(applied.status, "gc_applied", JSON.stringify(issuesOf(applied)));
  assert.ok(applied.deletedCount > 0);
  assert.ok(stored(f).worlds.has(worldModelId));
  fs.rmSync(path.join(f.store, "project-direction"), { recursive: true });
  await collect(f);
  assert.equal(stored(f).worlds.has(worldModelId), false, "only the goal kept it");
});

test("a role file of the Project's own does not stop the collection, and an id in it keeps its snapshot", async (t) => {
  const f = project(t);
  await f.advance(4);
  const { worldModelId: current } = (await inspectWorldModel({ root: f.root })).snapshot;
  const [named] = [...stored(f).worlds].filter((id) => id !== current);
  await f.advance(3);
  const role = path.join(f.store, "roles/tester.md");
  const text = `Check every change against ${named}, never against world-model-${"0".repeat(24)}.\n`;
  fs.writeFileSync(role, text);
  const { applied } = await collect(f);
  assert.equal(applied.status, "gc_applied", JSON.stringify(issuesOf(applied)));
  assert.ok(applied.deletedCount > 0);
  assert.ok(stored(f).worlds.has(named));
  assert.equal(fs.readFileSync(role, "utf8"), text);
  fs.writeFileSync(role, "Check every change.\n");
  assert.equal((await collect(f)).applied.status, "gc_applied");
  assert.equal(stored(f).worlds.has(named), false, "only the role file kept it");
  // The longest name, and the shortest.
  for (const name of ["a".repeat(64), "a"]) assert.equal(classifyGcStorePath(`roles/${name}.md`, { directory: false }), "loose-text");
  // Anything else there is unknown, as before.
  for (const [place, folder] of [
    ["roles/tester.txt"],
    ["roles/tester"],
    ["roles/Tester One.md"],
    ["roles/2nd.md"],
    [`roles/${"a".repeat(65)}.md`],
    ["roles/more", true],
  ]) {
    const file = path.join(f.store, place);
    if (folder) fs.mkdirSync(file);
    else fs.writeFileSync(file, "words\n");
    const { applied: refused } = await collect(f);
    assert.equal(refused.status, "gc_preserved", place);
    assert.equal(refused.deletedCount, 0);
    const issues = refused.coverage.issues.filter((issue) => issue.reasonCode !== "TYPED_BACKEND_OBSERVATION_REQUIRED");
    assert.deepEqual(
      issues.map((issue) => issue.path),
      [`${f.storage.directory}/${place}`],
    );
    assert.match(issues[0].nextStep, /named <name>\.md/);
    assert.doesNotMatch(issues[0].nextStep, /move it out/);
    fs.rmSync(file, { recursive: true });
  }
});

test("the name of a role file is the one the worker dispatch accepts", () => {
  // The dispatch stands in a higher layer, so the form cannot be taken from there.
  for (const [file, start] of [
    ["worker/bounded-worker-dispatch.mjs", "function workerRole("],
    ["runtime/runtime-invocation-lifecycle.mjs", '"Worker execution input"'],
  ]) {
    const code = fs.readFileSync(path.join(pluginRoot, "scripts/lib", file), "utf8");
    const at = code.indexOf(start);
    assert.ok(at > 0, file);
    assert.ok(code.slice(at, at + 600).includes(`${ROLE_NAME}.test(`), `${file} accepts another form than ROLE_NAME in snapshot-store-folders.mjs`);
  }
});

test("two Projects with the same work lose the same number of files, whether or not a goal was set", async (t) => {
  const results = [];
  for (const goal of [false, true]) {
    const f = project(t);
    await f.advance(4);
    if (goal) updateProjectDirection({ root: f.root, input: { goal: "Synthetic local work" } });
    const { applied } = await collect(f);
    assert.equal(applied.status, "gc_applied", JSON.stringify(issuesOf(applied)));
    // Ids differ between two Projects, so the files are compared by their place.
    results.push(applied.deleted.map((row) => path.posix.dirname(String(row.path).replaceAll("\\", "/"))).sort());
  }
  assert.equal(results[0].length, 12);
  assert.deepEqual(results[1], results[0]);
});

test("an id that stands in any file without a field for one keeps its snapshot", async (t) => {
  // Every folder of this kind is read in the same way ...
  for (const [folder, use] of SNAPSHOT_STORE_FOLDERS)
    if (use === "text" && !folder.includes("<"))
      for (const name of ["one.json", "one.md", "one"]) assert.equal(classifyGcStorePath(`${folder}/${name}`, { directory: false }), "loose-text", folder);
  // ... and ten of them on disk, each with the id of another World in it. What
  // else the files say does not matter: one is no JSON, one is not even text.
  const places = [
    "memory.md",
    "project-direction/revisions/one.json",
    "user-decisions/one.json",
    "product-policy/candidates/one.json",
    "release-observations/releases/one.json",
    "document-projection/work/one.json",
    "sessions/compaction/one.json",
    "sessions/integrations/requests/one.json",
    "project-location/copies/one.json",
    "runtime/worker-waves/one.bin",
  ];
  const f = project(t);
  await f.advance(places.length + 1);
  const { worldModelId: current } = (await inspectWorldModel({ root: f.root })).snapshot;
  const old = [...stored(f).worlds].filter((id) => id !== current);
  const forms = (await worldRows(f)).filter((row) => old.includes(row.world));
  await f.advance(3);
  places.forEach((place, index) => {
    const row = forms[index];
    // A World's id, its Graph's or its source's: each keeps the World.
    const id = [row.world, row.graph, row.source][index % 3];
    const file = path.join(f.store, place);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.concat([Buffer.from([0xff, 0x00, 0x7b]), Buffer.from(`cut "${id}" short`)]));
  });
  const { applied } = await collect(f);
  assert.equal(applied.status, "gc_applied", JSON.stringify(issuesOf(applied)));
  forms.forEach((row, index) => assert.ok(stored(f).worlds.has(row.world), places[index]));
  for (const place of places) fs.rmSync(path.join(f.store, place));
  assert.equal((await collect(f)).applied.status, "gc_applied");
  for (const row of forms) assert.equal(stored(f).worlds.has(row.world), false, "only the text kept it");
});

test("an id is found wherever it stands in a file larger than one read, and nowhere else", async (t) => {
  const f = project(t);
  await f.advance(4);
  const { worldModelId: current } = (await inspectWorldModel({ root: f.root })).snapshot;
  const [named, glued] = [...stored(f).worlds].filter((id) => id !== current);
  // The current World and the one before it stay in any case.
  await f.advance(2);
  const file = path.join(f.store, "release-observations/releases/one.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const part = 1024 * 1024;
  // Cut in two by the end of the first part, and by the end of the second one.
  for (const at of [part - 10, 2 * part - 30]) {
    const bytes = Buffer.alloc(3 * part, " ");
    bytes.write(named, at);
    fs.writeFileSync(file, bytes);
    const { applied } = await collect(f);
    assert.equal(applied.status, "gc_applied", JSON.stringify(issuesOf(applied)));
    assert.ok(stored(f).worlds.has(named));
  }
  // What stands beside an id decides whether it is one, also when the end of a
  // part falls between the two.
  const { roots } = await (async () => {
    const bytes = Buffer.alloc(3 * part, " ");
    bytes.write(glued + "a", part - glued.length);
    bytes.write("x" + glued, 2 * part - 65);
    bytes.write(named, 3 * part - named.length);
    fs.writeFileSync(file, bytes);
    return buildSnapshotDeletionClosure({ root: f.root });
  })();
  assert.deepEqual(roots.find((row) => row.relative === "release-observations/releases/one.json").references, [named]);
  fs.rmSync(file);
  await collect(f);
  assert.equal(stored(f).worlds.has(named), false);
});

test("only the files the cleanup checks count towards the bytes it may read", async (t) => {
  const f = project(t);
  await f.advance(3);
  const maxStoredBytes = 4 * 1024 * 1024;
  const answers = async () => [
    observeSnapshotRetentionClosure({ root: f.root, maxStoredBytes }),
    await buildSnapshotDeletionClosure({ root: f.root, maxStoredBytes }),
  ];
  const large = (place) => {
    const file = path.join(f.store, place);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.alloc(maxStoredBytes + 1, " "));
    return file;
  };
  const searched = large("runtime/worker-waves/one.log");
  for (const { issues } of await answers()) assert.deepEqual(issues, []);
  fs.rmSync(searched);
  large("change-sets/records/one.json");
  for (const { issues } of await answers()) assert.deepEqual(issues, [{ path: f.storage.directory, reasonCode: "GC_INVENTORY_INCOMPLETE" }]);
});

// The files of one stored snapshot, by the folder and the id.
const snapshotFile = (f, folder, id) => {
  const name = fs.readdirSync(path.join(f.store, folder, "snapshots")).find((item) => item.startsWith(id));
  return `${folder}/snapshots/${name}`;
};
test("a damaged snapshot is named by its own path, and no snapshot that is there is called missing", async (t) => {
  const f = project(t);
  await f.advance(4);
  const { worldModelId: current } = (await inspectWorldModel({ root: f.root })).snapshot;
  const row = (await worldRows(f)).find(({ world }) => world !== current);
  for (const file of [snapshotFile(f, "world-model", row.world), snapshotFile(f, "graph-projection", row.graph)]) {
    const target = path.join(f.store, file);
    const bytes = fs.readFileSync(target);
    fs.writeFileSync(target, bytes.subarray(0, 200));
    for (const retention of [WINDOW, null]) {
      const { dry, applied } = await collect(f, retention);
      assert.equal(applied.status, "gc_preserved");
      assert.equal(applied.deletedCount, 0);
      for (const { coverage } of [dry, applied]) {
        const [issue, ...others] = coverage.issues.filter((item) => item.reasonCode !== "TYPED_BACKEND_OBSERVATION_REQUIRED");
        assert.deepEqual(others, [], "nothing else is wrong");
        assert.equal(issue.path, `${f.storage.directory}/${file}`);
        assert.equal(issue.reasonCode, "INVALID_SNAPSHOT_ENCODING");
        assert.equal(issue.missing, undefined);
        assert.match(issue.nextStep, /restore this one file from a backup/);
      }
    }
    fs.writeFileSync(target, bytes);
  }
  // A World that is really gone is called so, by the records that name it, also
  // while another file is damaged.
  const damaged = path.join(f.store, snapshotFile(f, "world-model", row.world));
  const lost = path.join(f.store, snapshotFile(f, "world-model", current));
  const [damagedBytes, lostBytes] = [damaged, lost].map((file) => fs.readFileSync(file));
  fs.writeFileSync(damaged, damagedBytes.subarray(0, 200));
  fs.rmSync(lost);
  const { applied } = await collect(f);
  const missing = new Set(applied.coverage.issues.map((issue) => issue.missing).filter(Boolean));
  assert.deepEqual([...missing], [current]);
  fs.writeFileSync(damaged, damagedBytes);
  fs.writeFileSync(lost, lostBytes);
  assert.equal((await collect(f)).applied.status, "gc_applied");
});

test("a graph that is gone is called so while another file is damaged, unless it may stand in that one", async (t) => {
  // By refreshes, whose receipts say which graph is whose, and by builds alone,
  // where only the current pointers do.
  for (const publish of [refreshWorldModel, buildWorldModel]) {
    const f = project(t);
    for (let i = 1; i <= 4; i += 1) {
      fs.writeFileSync(f.source, `def add(a, b):\n    return a + b + ${i}\n`);
      await (i === 1 ? buildWorldModel : publish)({ root: f.root });
    }
    const { worldModelId: current } = (await inspectWorldModel({ root: f.root })).snapshot;
    const rows = await worldRows(f);
    const now = rows.find(({ world }) => world === current);
    const fileOf = (id) => path.join(f.store, snapshotFile(f, id.startsWith("world") ? "world-model" : "graph-projection", id));
    const missing = async (retention) => {
      const { dry, applied } = await collect(f, retention);
      assert.equal(applied.status, "gc_preserved");
      assert.equal(applied.deletedCount, 0);
      return [dry, applied].map(({ coverage }) => new Set(coverage.issues.map((issue) => issue.missing).filter(Boolean)));
    };
    const [lostWorld, lostGraph] = [fileOf(now.world), fileOf(now.graph)];
    const [worldBytes, graphBytes] = [lostWorld, lostGraph].map((file) => fs.readFileSync(file));
    // Whichever other World is damaged, both that are gone are named.
    for (const { world } of rows.filter((row) => row !== now)) {
      const damaged = fileOf(world);
      const bytes = fs.readFileSync(damaged);
      fs.writeFileSync(damaged, bytes.subarray(0, 200));
      fs.rmSync(lostWorld);
      fs.rmSync(lostGraph);
      for (const retention of [WINDOW, null])
        for (const named of await missing(retention)) assert.ok(named.has(now.world) && named.has(now.graph), `${publish.name}: ${[...named].join(" ")}`);
      fs.writeFileSync(damaged, bytes);
      fs.writeFileSync(lostWorld, worldBytes);
      fs.writeFileSync(lostGraph, graphBytes);
    }
    // The damaged World holds this graph too: nobody can say that it is gone.
    fs.writeFileSync(lostWorld, worldBytes.subarray(0, 200));
    fs.rmSync(lostGraph);
    for (const retention of [WINDOW, null]) for (const named of await missing(retention)) assert.deepEqual([...named], [], publish.name);
    fs.writeFileSync(lostWorld, worldBytes);
    fs.writeFileSync(lostGraph, graphBytes);
    assert.equal((await collect(f)).applied.status, "gc_applied");
  }
});

test("a damaged or missing part of a stored snapshot is named, and so is the snapshot made of it", async (t) => {
  const f = project(t);
  await f.advance(3);
  const [part] = filesUnder(path.join(f.store, "snapshot-bundles"));
  const place = `${f.storage.directory}/snapshot-bundles/${path.basename(part)}`;
  const bytes = fs.readFileSync(part);
  for (const damage of [() => fs.writeFileSync(part, bytes.subarray(0, 40)), () => fs.rmSync(part)]) {
    damage();
    const there = fs.existsSync(part);
    const dry = inspectSnapshotGarbageCollection({ root: f.root, retention: WINDOW });
    const applied = await applySnapshotGarbageCollection({ root: f.root, retention: WINDOW });
    assert.equal(dry.applyStatus, "gc_preserved");
    assert.equal(applied.status, "gc_preserved");
    assert.equal(applied.deletedCount, 0);
    for (const answer of [dry, applied]) {
      const issues = answer.coverage.issues.filter((item) => item.reasonCode !== "TYPED_BACKEND_OBSERVATION_REQUIRED" && item.path !== place);
      assert.ok(issues.length);
      for (const issue of issues) {
        // The snapshots made of it and, in the apply, the part that names this one.
        assert.match(issue.path, /\/(?:snapshots\/(?:world-model|graph-snapshot)-[a-f0-9]{24}|snapshot-bundles\/[a-f0-9]{64})\.json/);
        assert.match(issue.nextStep, /^A part of this stored snapshot is missing or damaged/);
        if (!there) assert.equal(issue.missing, place);
      }
    }
    // The preview does not open the store of the parts; the apply names the part too.
    assert.equal(
      applied.coverage.issues.some((issue) => issue.path === place),
      there,
      JSON.stringify(issuesOf(applied)),
    );
    fs.writeFileSync(part, bytes);
  }
  assert.equal((await collect(f)).applied.status, "gc_applied");
});

test("what a person reads about a stop says no more than the code tells", () => {
  const step = (file, reasonCode, missing) => snapshotStoreIssueNextStep({ path: ".lode" + (file && "/" + file), reasonCode, missing });
  // Nothing here is damaged, so nobody is told to restore anything.
  for (const code of [
    "SNAPSHOT_COLLECTION_INVALIDATED",
    "SNAPSHOT_GIT_TIMEOUT",
    "GC_FILESYSTEM_IDENTITY_UNAVAILABLE",
    "GC_PROJECT_UNAVAILABLE",
    "UNSUPPORTED_GC_PACKED_REFS",
    "SOMETHING_NEW",
  ])
    for (const file of ["", "snapshot-objects.git"]) assert.doesNotMatch(step(file, code), /backup|damaged|cut short|not what Lode wrote/, code);
  assert.match(step("", "SOMETHING_NEW"), /could not check this \(SOMETHING_NEW\)/);
  // Each limit has its own number.
  assert.match(step("", "GC_INVENTORY_INCOMPLETE"), /50,000/);
  for (const code of ["OBSERVATION_STORE_LIMIT", "SNAPSHOT_STORAGE_LIMIT", "GC_REFERENCE_SUMMARY_LIMIT"])
    assert.doesNotMatch(step("a/one.json", code), /50,000|1 GiB/);
  // An unfinished import is one of three files; another pending.json is not.
  assert.match(step("project-location/pending.json", "UNSUPPORTED_GC_REFERENCE_ROOT"), /has not finished/);
  assert.match(step("sessions/import-pending.json", "UNSUPPORTED_GC_REFERENCE_ROOT"), /into this Session has not finished/);
  assert.match(step("onboarding/pending.json", "UNSUPPORTED_GC_REFERENCE_ROOT"), /does not know it/);
  // A size says nothing about which limit was meant, and a name nothing about what it is.
  assert.doesNotMatch(step("snapshot-objects.git", "SNAPSHOT_STORAGE_LIMIT"), /MiB|This file/);
  assert.match(step("document-projection/work/.x.lock-owner.json.staging", "UNSUPPORTED_GC_STORAGE_DIRECTORY"), /left this here/);
  assert.match(step("", "SNAPSHOT_COLLECTION_INVALIDATED"), /was stopped, or it gave way/);
  for (const code of ["GC_PROJECT_ROOT_DRIFT", "GC_SESSION_POINTER_DRIFT"]) assert.match(step("project.json", code), /If the answer stays the same/);
  // A source snapshot is no file a person could look for.
  assert.match(step("graph-projection/current.json", "RETAINED_SNAPSHOT_REFERENCE_UNAVAILABLE", "source-snapshot-" + "0".repeat(24)), /no file of its own/);
  // The bytes a record keeps the hash of can be gone or changed.
  assert.match(step("onboarding/one.json", "HISTORICAL_BYTE_REFERENCE_UNAVAILABLE"), /gone or has changed/);
});

// A text is true only for the places that raise its code. A new place changes
// these numbers: read the text again with that place in mind, then count anew.
test("each text was written for the places that raise its code", () => {
  const world = path.join(pluginRoot, "scripts/lib/world");
  const files = fs.readdirSync(world).filter((name) => /^(?:git-)?snapshot-.*\.mjs$/.test(name) && name !== "snapshot-store-folders.mjs");
  const code = new Map(files.map((name) => [name.replace(/\.mjs$/, ""), fs.readFileSync(path.join(world, name), "utf8")]));
  const raised = Object.keys(BY_CODE).map((name) => {
    const places = [...code].map(([file, text]) => [file, text.split(`"${name}"`).length - 1]).filter(([, count]) => count);
    return `${name}: ${places.map(([file, count]) => `${file} ${count}`).join(", ")}`;
  });
  assert.deepEqual(raised, [
    "SNAPSHOT_COLLECTION_INVALIDATED: snapshot-backend-reclamation 1, snapshot-deletion-closure 1, snapshot-gc 2, snapshot-reference-lifetime 1",
    "SNAPSHOT_GC_CANCELLED: snapshot-backend-reclamation 1, snapshot-gc 4",
    "SNAPSHOT_GIT_CANCELLED: git-snapshot-store 3",
    "SNAPSHOT_GIT_TIMEOUT: git-snapshot-store 4, snapshot-backend-reclamation 1, snapshot-deletion-closure 1",
    "GC_FILESYSTEM_IDENTITY_UNAVAILABLE: snapshot-deletion-closure 2",
    "GC_DEFAULT_SESSION_MISSING: snapshot-deletion-closure 1",
    "STORAGE_VERSION_MISMATCH: snapshot-deletion-closure 2, snapshot-domain-bundles 1, snapshot-gc 3, snapshot-storage-compatibility 1",
    "UNSAFE_GC_STORAGE_ENTRY: snapshot-backend-reclamation 2, snapshot-deletion-closure 2",
    "GC_INVENTORY_INCOMPLETE: snapshot-backend-reclamation 1, snapshot-deletion-closure 3",
    "GC_REFERENCE_SUMMARY_LIMIT: snapshot-deletion-closure 3",
    "OBSERVATION_STORE_LIMIT: snapshot-deletion-closure 1",
    "UNKNOWN_OBSERVATION_DESCRIPTOR: snapshot-deletion-closure 4",
    "SNAPSHOT_STORAGE_LIMIT: git-snapshot-batch 1, snapshot-backend-reclamation 5, snapshot-deletion-closure 1, snapshot-domain-bundles 4, snapshot-storage-codec 7",
    "GC_PROJECT_ROOT_DRIFT: snapshot-deletion-closure 1",
    "GC_SESSION_POINTER_DRIFT: snapshot-deletion-closure 1",
    "HISTORICAL_BYTE_REFERENCE_UNAVAILABLE: snapshot-deletion-closure 1",
    "GC_INVENTORY_UNREADABLE: snapshot-deletion-closure 4, snapshot-gc 1",
  ]);
});

const linked = (f, file) => {
  const other = path.join(f.root, "elsewhere.json");
  fs.writeFileSync(other, "{}\n");
  fs.linkSync(other, file);
};
// Each thing that stops a collection: where it stands, what makes it, and what
// a person reads about it.
const session = "sessions/by-id/session-00000000-0000-0000-0000-000000000000";
const STOPS = [
  ["future.json", "a file nobody decided about", /does not know it/],
  ["notes.txt", "a file nobody decided about", /does not know it/],
  ["onboarding/other.json", "a record of no known form", /does not know it/],
  [`${session}/import-pending.json`, "an unfinished import into a Session", /Run the same project-import again/],
  [`${session}/imports/project-bundle-${"0".repeat(24)}/pending.json`, "an unfinished import into a Session", /Run the same project-import again/],
  ["change-sets/.current.json.00000000-0000-0000-0000-000000000000.tmp", "what an interrupted write left", /interrupted write left this here/],
  ["sessions/records/.one-00000000-0000-0000-0000-000000000000.part", "what an interrupted copy left", /interrupted write left this here/],
  [`document-projection/work/${session.split("/").at(-1)}/.configuration.lock-owner.json.staging`, "what an interrupted lock left", /left this here/, "folder"],
  [".operations/project-import.lock", "the lock of a writer", /A Lode program is writing/, "folder"],
  ["refresh/writer.lock", "the lock of a refresh", /run world-refresh/, "folder"],
  [`runtime/execution-leases/execution-authorization-${"0".repeat(24)}/owner.lock`, "a lock of an older version", /older Lode version/, "folder"],
  ["user-decisions/linked.json", "a file with a second name elsewhere", /It is a link/, "link"],
  ["runtime/worker-integrations/one.json.pending", "the second name an interrupted publication left", /interrupted write left this here/, "link"],
];
test("whatever stops the collection is named by its place, with what a person can do, and nothing is deleted", async (t) => {
  const f = project(t);
  await f.advance(4);
  const before = stored(f);
  for (const [place, what, nextStep, kind = "file"] of STOPS) {
    const file = path.join(f.store, place);
    const made = fs.mkdirSync(path.dirname(file), { recursive: true });
    if (kind === "folder") {
      fs.mkdirSync(file);
      fs.writeFileSync(path.join(file, "one.json"), "{}\n");
    } else if (kind === "link") linked(f, file);
    else fs.writeFileSync(file, "{}\n");
    const { dry, applied } = await collect(f);
    assert.equal(applied.status, "gc_preserved", what);
    assert.equal(applied.code, "SNAPSHOT_GC_REFERENCE_COVERAGE_INCOMPLETE", what);
    assert.equal(applied.deletedCount, 0);
    for (const answer of [dry, applied]) {
      const named = answer.coverage.issues.filter((issue) => issue.path === `${f.storage.directory}/${place}`);
      assert.equal(named.length, 1, `${what}: ${JSON.stringify(issuesOf(answer))}`);
      assert.match(named[0].nextStep, nextStep, what);
      const text = formatCliResult("storage-gc", answer);
      assert.ok(text.includes(place) && text.includes(named[0].nextStep), text);
    }
    fs.rmSync(made ?? file, { recursive: true, force: true });
    fs.rmSync(file, { recursive: true, force: true });
  }
  assert.deepEqual(stored(f), before);
  // No reader accepts these; each is named by its own path.
  const scope = path.join(f.store, "context/repository-source-scope.json");
  for (const text of ["{}", '{"schemaVersion":1', "[]"]) {
    fs.writeFileSync(scope, text);
    const { applied } = await collect(f);
    assert.equal(applied.deletedCount, 0);
    assert.deepEqual(
      applied.coverage.issues.map((issue) => issue.path),
      [`${f.storage.directory}/context/repository-source-scope.json`],
    );
    assert.match(applied.coverage.issues[0].nextStep, /does not accept its content/);
  }
  fs.rmSync(scope);
  // These two stop nothing: an empty lock is a released one, and a publication needs no snapshot.
  fs.mkdirSync(path.join(f.store, "refresh/writer.lock"));
  const publication = path.join(f.store, "document-projection/work", session.split("/").at(-1), "configuration.lock");
  fs.mkdirSync(publication, { recursive: true });
  fs.writeFileSync(path.join(publication, "owner-one.json"), "{}\n");
  assert.equal((await collect(f)).applied.status, "gc_applied", "with all of it gone the collection runs");
});

test("a folder nobody decided about stops the collection, in the preview and in the apply, with one code", async (t) => {
  const f = project(t);
  await f.advance(4);
  const before = stored(f);
  fs.mkdirSync(path.join(f.store, "future-records"));
  fs.writeFileSync(path.join(f.store, "future-records/one.json"), "{}\n");
  for (const retention of [WINDOW, null]) {
    const { dry, applied } = await collect(f, retention);
    assert.equal(applied.status, "gc_preserved");
    assert.equal(dry.applyStatus, "gc_preserved");
    assert.equal(applied.code, "SNAPSHOT_GC_REFERENCE_COVERAGE_INCOMPLETE");
    assert.equal(applied.deletedCount, 0);
    assert.deepEqual(issuesOf(applied), [{ path: `${f.storage.directory}/future-records`, reasonCode: "UNSUPPORTED_GC_STORAGE_DIRECTORY" }]);
    assert.match(formatCliResult("storage-gc", dry), /future-records/);
  }
  assert.deepEqual(stored(f), before);
});

test("a damaged record in a folder that names snapshots stops the collection; a damaged one in a folder that names none does not", async (t) => {
  const f = project(t);
  await f.advance(2);
  await startOnboarding({ root: f.root, mode: "new", brief });
  updateProjectDirection({ root: f.root, input: { goal: "Synthetic local work" } });
  await f.advance(3);
  const [goal] = filesUnder(path.join(f.store, "project-direction/revisions"));
  fs.writeFileSync(goal, "{ cut");
  const [candidates] = filesUnder(path.join(f.store, "onboarding/candidate-sets"));
  const bytes = fs.readFileSync(candidates);
  const text = bytes.toString("utf8");
  // Cut short, and whole but with another snapshot named in it.
  for (const damaged of [text.slice(0, 40), text.replaceAll(/source-snapshot-[a-f0-9]{24}/g, "source-snapshot-" + "0".repeat(24))]) {
    assert.notEqual(damaged, text);
    fs.writeFileSync(candidates, damaged);
    const { applied } = await collect(f);
    assert.equal(applied.status, "gc_preserved");
    assert.equal(applied.deletedCount, 0);
    assert.deepEqual(
      issuesOf(applied).map((issue) => path.basename(issue.path)),
      [path.basename(candidates)],
      "the damaged record is named, and nothing else",
    );
  }
  fs.writeFileSync(candidates, bytes);
  assert.equal((await collect(f)).applied.status, "gc_applied");
});

test("an apply whose deletion fails part way, and the apply after it, keep what a record names", async (t) => {
  const f = project(t);
  await f.advance(3);
  await startOnboarding({ root: f.root, mode: "new", brief });
  const [file] = filesUnder(path.join(f.store, "onboarding/candidate-sets"));
  const text = fs.readFileSync(file, "utf8");
  const named = (await worldRows(f)).filter((row) => text.includes(row.source));
  assert.ok(named.length);
  await f.advance(3);
  const unlink = fs.unlinkSync;
  let count = 0;
  let partial;
  fs.unlinkSync = function (target, ...rest) {
    if (/[\\/](?:world-model|graph-projection)[\\/]snapshots[\\/]/.test(String(target)) && ++count === 2)
      throw Object.assign(new Error("the disk went away"), { code: "EIO" });
    return unlink.call(fs, target, ...rest);
  };
  try {
    partial = await applySnapshotGarbageCollection({ root: f.root, retention: WINDOW });
  } finally {
    fs.unlinkSync = unlink;
  }
  assert.notEqual(partial.status, "gc_applied");
  for (const row of named) await readWorldModelSnapshot({ root: f.root, worldModelId: row.world });
  const { applied } = await collect(f);
  assert.equal(applied.status, "gc_applied", JSON.stringify(issuesOf(applied)));
  for (const row of named) await readWorldModelSnapshot({ root: f.root, worldModelId: row.world });
  assert.equal((await collect(f)).applied.deletedCount, 0, "a third run finds nothing left");
  assert.equal((await inspectWorldModel({ root: f.root })).status, "current");
});

// The table and the code that writes.
const known = new Set(
  SNAPSHOT_STORE_FOLDERS.flatMap(([folder]) =>
    folder
      .split("/")
      .map((_, index, parts) => parts.slice(0, index + 1).join("/"))
      .filter(Boolean),
  ),
);
// Texts with a slash that are no folder of the store: names of other programs'
// protocols, addresses, and paths of Git, the system, the plugin and the user.
const OTHER_PATHS =
  /^(?:(?:account|config|item|model|skills|thread|tools|turn)\/[a-z/]+|(?:refs|objects|lfs|git|releases)\/[a-z/-]+|codex\/turn-diffs|api\/v1(?:\/[a-z]+)?|openai\/[a-z0-9.-]+|hooks\/claude\.json|fs\/promises|dev\/null|sbin\/mount|proc\/self\/ns\/pid|\.local\/state|lode\.metric-difference\/[0-9.]+|(?:application|text|image)\/[a-z.+-]+|scripts\/.*|\.\.?\/.*|.*\.mjs|\.(?:claude-plugin|codex-plugin|agents|github)\/.*)$/;
// Names joined to a folder other than the store itself: outside of it, or below
// a folder the table lists with them (sessions/compaction/epochs).
const OTHER_NAMES = new Set(
  (
    "cancel config graph-snapshot key objects operational-state packed-refs participants payload refs registry snapshots staging supervisor- user-kept utf8 " +
    "audits batches consumptions deliveries epochs policies receipts requests imports/owners imports/run-owners refresh/.watch-arm- sessions/by-id/session-"
  ).split(" "),
);

// The folder names in the text of the code, as far as a search in the text goes.
// It does NOT see a name put together from variables or taken from a map, a list
// of path parts that runs over several lines (unless each part also stands in a
// "a/b" elsewhere), names a helper builds outside the work and project document
// modules, or the names of locks, staging and temporary files. So a pass is no
// proof that every folder is in the table. A folder that escapes stops the
// collection, as any unknown folder does: nothing is lost, but nothing is cleaned.
function storagePathsInCode() {
  const lib = path.join(pluginRoot, "scripts/lib");
  const found = new Map();
  const add = (value, file) => {
    const name = value.replace(/^\.(?:head|lode)\//, "").replace(/\/$/, "");
    if (/^[a-z0-9._<>-]+(?:\/[a-z0-9._<>-]+)*$/.test(name)) found.set(name, [...(found.get(name) || []), file]);
  };
  for (const file of fs.readdirSync(lib, { recursive: true }).filter((item) => item.endsWith(".mjs"))) {
    const code = fs.readFileSync(path.join(lib, file), "utf8");
    // `${storage.directory}/a/b`
    for (const match of code.matchAll(/\$\{[^{}]*(?:directory|management)[^{}]*\}\/([a-z0-9._/-]+)/gi)) add(match[1], file);
    // path.join(root, storage.directory, "a", "b"), relativeProjectArtifact(storage, "a", "b")
    for (const match of code.matchAll(/(?:directory|store|storage|storageRoot|management)\)?, *((?:"[^"\n]+"(?:, *)?)+)/gi))
      add([...match[1].matchAll(/"([^"]+)"/g)].map((part) => part[1]).join("/"), file);
    // operationalStore(owner, ["a", id]) below document-projection, and what is written there
    for (const match of code.matchAll(/operationalStore\([^[\]]*\["([a-z-]+)"/g)) add("document-projection/" + match[1], file);
    // also where the name is put together elsewhere: ["name", id + ".json"]
    if (/(?:^|[\\/])(?:work|project)-document-[a-z-]+\.mjs$/.test(file))
      for (const match of code.matchAll(/\[\s*"([a-z-]+)",[^\n]*?\.json["`]\s*\]/g)) add("document-projection/work/<session>/" + match[1], file);
    // "a/b" anywhere else
    for (const match of code.matchAll(/["'`]\/?([a-z.][a-z0-9.-]*(?:\/[a-z0-9.-]+)+)\/?(?=["'`$])/g)) add(match[1], file);
  }
  return found;
}
const undecided = (paths, folders = known) =>
  [...paths].filter(([value]) => {
    const folder = value.replace(/\/[^/]+\.[a-z0-9]+$/, "");
    const file = !value.includes("/") && /\.[a-z0-9]+$/i.test(value);
    const publication = value.replace("<session>", "session-" + "0".repeat(8) + "-0000-0000-0000-" + "0".repeat(12));
    if (publication !== value) return snapshotStoreFolderUse(publication) === null;
    return !file && !folders.has(value) && !folders.has(folder) && !OTHER_PATHS.test(value) && !OTHER_NAMES.has(value);
  });

test("every storage folder the code names is in the folder table, so a new one is a decision", () => {
  const paths = storagePathsInCode();
  assert.deepEqual(
    undecided(paths).map(([value, files]) => `${value} (${[...new Set(files)].join(", ")})`),
    [],
    "A module names a folder storage GC does not know. Decide in snapshot-store-folders.mjs whether its records name a snapshot.",
  );
  assert.ok(paths.has("document-projection/work/<session>/bindings"), "a name a helper puts together is seen");
  // The scan sees each of these folders: without its row the check above fails.
  for (const folder of [
    "change-sets",
    "conformance",
    "document-changes",
    "document-projection/project",
    "document-projection/work",
    "feature-mappings",
    "graph-projection/arcadedb",
    "onboarding",
    "product-operations",
    "product-policy",
    "project-direction",
    "project-location",
    "refresh/triggers",
    "release-observations",
    "runtime",
    "user-decisions",
  ]) {
    const without = new Set([...known].filter((name) => name !== folder && !name.startsWith(folder + "/")));
    assert.ok(undecided(paths, without).length, folder);
  }
});

test("every file the code names in a folder of records has a reader", async (t) => {
  const f = project(t);
  await f.advance(1);
  const files = [...storagePathsInCode().keys()].filter(
    (name) => /\/[^/]+\.[a-z0-9]+$/.test(name) && !snapshotStoreFolderUse(name) && snapshotStoreFolderUse(path.posix.dirname(name)) === "records",
  );
  for (const name of ["context/repository-source-scope.json", "onboarding/current.json", "refresh/current.json"]) assert.ok(files.includes(name), name);
  // With a content no reader accepts: a file without a reader is told apart.
  const put = files.filter((name) => !fs.existsSync(path.join(f.store, name)));
  for (const name of put) {
    fs.mkdirSync(path.dirname(path.join(f.store, name)), { recursive: true });
    fs.writeFileSync(path.join(f.store, name), "{}\n");
  }
  const { issues } = inspectSnapshotGarbageCollection({ root: f.root }).coverage;
  assert.deepEqual(
    issues.filter((issue) => /^UNSUPPORTED_/.test(issue.reasonCode)).map((issue) => `${issue.path} ${issue.reasonCode}`),
    [],
    "A module names a record storage GC has no reader for. Add its reader to snapshot-record-roots.mjs.",
  );
});

test("every file the code names directly in the storage folder is in the list of root files", () => {
  const lib = path.join(pluginRoot, "scripts/lib");
  const found = new Map();
  for (const file of fs.readdirSync(lib, { recursive: true }).filter((item) => item.endsWith(".mjs"))) {
    const code = fs.readFileSync(path.join(lib, file), "utf8");
    const add = (match) => found.set(match[1], [...(found.get(match[1]) || []), file]);
    // `${storage.directory}/a.json`, storage.directory + "/a.json", path.join(root, storage.directory, "a.json"), ".lode/a.json"
    for (const match of code.matchAll(/\$\{[^{}]*(?:storage|format|owner)[^{}]*directory\}\/([a-z0-9._-]*\.[a-z0-9]+)(?=["'`])/gi)) add(match);
    for (const match of code.matchAll(/(?:storage|format|owner)(?:\.storage|\([^()]*\))?\.directory(?: *\+ *"\/|, *")([a-z0-9._-]*\.[a-z0-9]+)"/gi)) add(match);
    for (const match of code.matchAll(/["'`]\.(?:lode|head)\/([a-z0-9._-]*\.[a-z0-9]+)["'`]/gi)) add(match);
  }
  for (const name of ["project.json", ".gitignore"]) assert.ok(found.has(name), `the scan sees ${name}`);
  // The Git store is a folder with a dot in its name.
  const unknown = [...found].filter(([name]) => name !== "snapshot-objects.git" && !Object.hasOwn(SNAPSHOT_STORE_ROOT_FILES, name));
  assert.deepEqual(unknown, [], "A module names a file in the storage folder that storage GC does not know.");
});

test("the folder table has one use for each folder and none for a folder it does not list", () => {
  const names = SNAPSHOT_STORE_FOLDERS.map(([folder]) => folder);
  assert.equal(new Set(names).size, names.length);
  for (const [folder, use] of SNAPSHOT_STORE_FOLDERS) assert.ok(["records", "text", "lock", "backend", "skip"].includes(use), folder);
  assert.equal(snapshotStoreFolderUse("onboarding/candidate-sets"), "records");
  assert.equal(snapshotStoreFolderUse("project-direction\\revisions"), "text");
  for (const other of ["future-records", "onboarding/other", "sessions/by-id/other", "project-direction/revisions/deeper"])
    assert.equal(snapshotStoreFolderUse(other), null, other);
});
