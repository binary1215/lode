import fs from "node:fs";
import path from "node:path";
import { readContextCapsule } from "../session/context-compiler.mjs";
import { inspectProject, SCHEMA_VERSION } from "../head-core.mjs";
import { executeIncrementalRepositoryScan, managedRootFilesForProject, sourceTreeMatchesPublishedFiles } from "./repository-scan.mjs";
import { readRefreshInputGeneration, refreshInputStamp, snapshotStoreStamp, writeRefreshInputGeneration } from "./refresh-input-generation.mjs";
import { readRepositorySourceScope } from "./repository-source-scope.mjs";
import {
  buildWorldModel,
  deriveIncrementalRevisionParents,
  gitHeadState,
  inspectWorldModel,
  readWorldModel,
  readWorldModelSnapshot,
  refreshReaderIdentity,
} from "./world-model.mjs";
import {
  completePostRefreshProjection,
  inspectPostRefreshProjection as inspectPostRefreshProjectionArtifact,
  preparePostRefreshProjection,
  readPostRefreshProjectionReceipt as readPostRefreshProjectionReceiptArtifact,
} from "./post-refresh-projection.mjs";
import { withRefreshWriterLease } from "./refresh-writer-lease.mjs";
import { formatForVerifiedOwner, familyFormatForOriginal } from "../storage/project-storage-format.mjs";
import { sha256Hex as digest } from "../core/digest.mjs";
import { canonicalJson, canonicalValue as canonical } from "../core/canonical-json.mjs";
import { failWith } from "../core/errors.mjs";
import { atomicWriteText as atomicWrite } from "../core/fs-atomic.mjs";
import { readProductModelCanon } from "./product-model.mjs";
import { openVerifiedWorlds } from "./verified-worlds.mjs";
import { createWorldModelStoreAdapter } from "./world-model-store.mjs";

export const INCREMENTAL_REFRESH_VERSION = "0.2.0";
const LEGACY_INCREMENTAL_REFRESH_VERSION = "0.1.0";
const REQUEST_PATTERN = /^incremental-refresh-request-[a-f0-9]{24}$/;
const RECEIPT_PATTERN = /^incremental-refresh-receipt-[a-f0-9]{24}$/;
const SOURCE_SNAPSHOT_PATTERN = /^source-snapshot-[a-f0-9]{24}$/;
const TRIGGER_KINDS = new Set(["manual", "filesystem", "ci", "change-set", "runtime-observation"]);

const fail = failWith("INCREMENTAL_REFRESH_ERROR");

const json = (value) => `${JSON.stringify(value, null, 2)}\n`;

function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function sourceFilesMatch(storedFiles, scannedFiles) {
  if (!Array.isArray(storedFiles) || !Array.isArray(scannedFiles) || storedFiles.length !== scannedFiles.length) return false;
  const digests = new Map(scannedFiles.map((file) => [file.path, file.digest]));
  return storedFiles.every((file) => digests.get(file.path) === file.digest);
}

function recordedInputsMatch(snapshot, scannedFiles, projectRoot, storage) {
  if (!sourceFilesMatch(snapshot.files, scannedFiles)) return false;
  const git = gitHeadState(projectRoot);
  const storedGit = snapshot.git || {};
  if ((git.status || "") !== (storedGit.status || "") || (git.commit || "") !== (storedGit.commit || "") || (git.ref || "") !== (storedGit.ref || ""))
    return false;
  const canon = readProductModelCanon({ projectRoot, storage });
  return canon.model.productModelHash === snapshot.productModel?.productModelHash;
}

function assertFields(record, allowed, label) {
  if (!record || typeof record !== "object" || Array.isArray(record)) fail(`${label} must be an object.`, "INVALID_REFRESH_SCHEMA");
  const unexpected = Object.keys(record).filter((key) => !allowed.includes(key));
  if (unexpected.length) fail(`${label} contains unsupported fields: ${unexpected.sort().join(", ")}`, "INVALID_REFRESH_SCHEMA");
}

function readyProject(root) {
  const inspected = inspectProject(root);
  if (inspected.status !== "ready") fail(`Project must be ready for observed-state refresh; current status: ${inspected.status}.`, "PROJECT_NOT_READY");
  return inspected;
}

function readJson(file, label) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    fail(`${label} is invalid JSON: ${error.message}`, "INVALID_REFRESH_DOCUMENT");
  }
}

function normalizedUnique(values, label, validator) {
  if (!Array.isArray(values)) fail(`${label} must be an array.`, "INVALID_REFRESH_SCHEMA");
  const normalized = values.map((value, index) => validator(value, `${label}[${index}]`)).sort(compareText);
  if (new Set(normalized).size !== normalized.length) fail(`${label} contains duplicates.`, "INVALID_REFRESH_SCHEMA");
  return normalized;
}

function normalizedPath(value, label) {
  if (typeof value !== "string" || !value || value.includes("\0") || value.includes("\\") || value.startsWith("/") || /^[A-Za-z]:/.test(value)) {
    fail(`${label} is not a normalized relative path.`, "INVALID_REFRESH_PATH");
  }
  const normalized = path.posix.normalize(value);
  if (normalized !== value || normalized === "." || normalized === ".." || normalized.startsWith("../"))
    fail(`${label} escapes the project root.`, "INVALID_REFRESH_PATH");
  return value;
}

function normalizedEvidenceId(value, label) {
  if (typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{2,255}$/.test(value)) fail(`${label} is invalid.`, "INVALID_REFRESH_EVIDENCE_ID");
  return value;
}

function normalizedSourceSnapshotId(value, label) {
  if (typeof value !== "string" || !SOURCE_SNAPSHOT_PATTERN.test(value)) fail(`${label} is invalid.`, "INVALID_REFRESH_PARENT");
  return value;
}

function identity(kind, payload) {
  const hash = digest(canonicalJson(payload));
  return { id: `${kind}-${hash.slice(0, 24)}`, hash };
}

function buildIncrementalRefreshRequestVersion(
  {
    projectId,
    baseWorldModelId,
    baseSourceSnapshotId,
    triggerKind = "manual",
    triggerEvidenceIds = [],
    expectedChangedPaths = null,
    additionalParentSourceSnapshotIds = [],
  } = {},
  protocolVersion = INCREMENTAL_REFRESH_VERSION,
  storage = null,
  originalFormat = null,
) {
  const format = originalFormat || formatForVerifiedOwner(storage);
  if (typeof projectId !== "string" || !new RegExp(`^${format.projectPrefix}[a-f0-9]{20}$`).test(projectId))
    fail("Refresh projectId is invalid.", "INVALID_REFRESH_SCHEMA");
  if (typeof baseWorldModelId !== "string" || !/^world-model-[a-f0-9]{24}$/.test(baseWorldModelId))
    fail("Refresh base World Model id is invalid.", "INVALID_REFRESH_SCHEMA");
  normalizedSourceSnapshotId(baseSourceSnapshotId, "baseSourceSnapshotId");
  if (!TRIGGER_KINDS.has(triggerKind)) fail("Refresh trigger kind is unsupported.", "INVALID_REFRESH_TRIGGER");
  const evidenceIds = normalizedUnique(triggerEvidenceIds, "triggerEvidenceIds", normalizedEvidenceId);
  const expectation =
    expectedChangedPaths == null
      ? { mode: "discover", paths: [] }
      : { mode: "exact", paths: normalizedUnique(expectedChangedPaths, "expectedChangedPaths", normalizedPath) };
  const parents = normalizedUnique(additionalParentSourceSnapshotIds, "additionalParentSourceSnapshotIds", normalizedSourceSnapshotId).filter(
    (item) => item !== baseSourceSnapshotId,
  );
  const payload = {
    schemaVersion: SCHEMA_VERSION,
    kind: "IncrementalRefreshRequest",
    protocol: { name: format.protocol("lode-agent-core-incremental-refresh"), version: protocolVersion },
    projectId,
    baseWorldModelId,
    baseSourceSnapshotId,
    trigger: { kind: triggerKind, evidenceIds },
    expectation,
    additionalParentSourceSnapshotIds: parents,
    authority: "bounded-observed-state-refresh-request",
    instructionAuthority: false,
    promotionAuthority: false,
    canonMutationAuthority: false,
  };
  const requestIdentity = identity("incremental-refresh-request", payload);
  return { ...payload, refreshRequestId: requestIdentity.id, refreshRequestHash: requestIdentity.hash };
}

export function buildIncrementalRefreshRequest(options = {}, storage = null) {
  return buildIncrementalRefreshRequestVersion(options, INCREMENTAL_REFRESH_VERSION, storage);
}

export function verifyIncrementalRefreshRequest(request, expectedOwner = null) {
  if (!request || typeof request !== "object" || Array.isArray(request)) fail("Incremental refresh request is invalid.", "INVALID_REFRESH_SCHEMA");
  const format = familyFormatForOriginal("lode-agent-core-incremental-refresh", request, expectedOwner);
  const protocolVersion = request.protocol?.version;
  if (![LEGACY_INCREMENTAL_REFRESH_VERSION, INCREMENTAL_REFRESH_VERSION].includes(protocolVersion) || !format)
    fail("Incremental refresh request protocol is unsupported.", "INVALID_REFRESH_SCHEMA");
  const rebuilt = buildIncrementalRefreshRequestVersion(
    {
      projectId: request.projectId,
      baseWorldModelId: request.baseWorldModelId,
      baseSourceSnapshotId: request.baseSourceSnapshotId,
      triggerKind: request.trigger?.kind,
      triggerEvidenceIds: request.trigger?.evidenceIds,
      expectedChangedPaths: request.expectation?.mode === "exact" ? request.expectation.paths : null,
      additionalParentSourceSnapshotIds: request.additionalParentSourceSnapshotIds,
    },
    protocolVersion,
    expectedOwner,
    format,
  );
  if (!REQUEST_PATTERN.test(request.refreshRequestId || "") || canonicalJson(rebuilt) !== canonicalJson(request))
    fail("Incremental refresh request identity verification failed.", "REFRESH_REQUEST_DIGEST_MISMATCH");
  return request;
}

function combinedPaths(changes) {
  return [...changes.added, ...changes.changed, ...changes.removed].sort(compareText);
}

function changeSummary(previous, next) {
  const before = new Map(previous.files.map((file) => [file.path, file.digest]));
  const after = new Map(next.files.map((file) => [file.path, file.digest]));
  return {
    added: [...after.keys()].filter((file) => !before.has(file)).sort(compareText),
    changed: [...after.keys()].filter((file) => before.has(file) && before.get(file) !== after.get(file)).sort(compareText),
    removed: [...before.keys()].filter((file) => !after.has(file)).sort(compareText),
  };
}

function runBinding(inspected, nextSourceSnapshotId) {
  const state = inspected.state;
  if (state.activeRunId) {
    if (!/^run-[A-Za-z0-9-]+$/.test(state.activeRunId)) fail("Active Run id is invalid.", "REFRESH_RUN_STATE_INVALID");
    const runFile = path.join(
      inspected.project.projectRoot,
      formatForVerifiedOwner(inspected.storage).directory,
      "sessions",
      "runs",
      state.activeRunId,
      "run.json",
    );
    const run = readJson(runFile, "Active Run canon");
    if (run.status !== "active" || run.executionContractId !== state.activeExecutionContractId || !run.capsuleId)
      fail("Active Run canon does not match Session state.", "REFRESH_RUN_STATE_INVALID");
    const capsule = readContextCapsule({ root: inspected.project.projectRoot, capsuleId: run.capsuleId }).capsule;
    const pinnedSourceSnapshotId = capsule.repositoryTemporalGraph?.sourceSnapshotId || null;
    return {
      status: "active-run-pinned-inputs",
      activeRunId: run.runId,
      wholePlanId: run.wholePlanId,
      executionContractId: run.executionContractId,
      capsuleId: run.capsuleId,
      pinnedWorldModelId: capsule.repositoryContext?.[0]?.worldModelId || capsule.productContext?.[0]?.worldModelId || null,
      pinnedSourceSnapshotId,
      refreshedSourceSnapshotId: nextSourceSnapshotId,
      driftDetected: pinnedSourceSnapshotId !== nextSourceSnapshotId,
      requiredHeadAction: "continue-recompile-revise-or-cancel",
    };
  }
  if (state.pendingReview)
    return {
      status: "pending-review-result-frozen",
      activeRunId: null,
      wholePlanId: state.pendingReview.wholePlanId,
      executionContractId: null,
      capsuleId: null,
      pinnedWorldModelId: null,
      pinnedSourceSnapshotId: null,
      refreshedSourceSnapshotId: nextSourceSnapshotId,
      driftDetected: true,
      requiredHeadAction: "review-result-against-recorded-contract-and-current-drift",
    };
  return {
    status: "no-active-execution",
    activeRunId: null,
    wholePlanId: state.currentWholePlanId || null,
    executionContractId: null,
    capsuleId: null,
    pinnedWorldModelId: null,
    pinnedSourceSnapshotId: null,
    refreshedSourceSnapshotId: nextSourceSnapshotId,
    driftDetected: false,
    requiredHeadAction: "none",
  };
}

function revisionTransition(previousGraph, nextGraph) {
  const kinds = new Set([
    "FileRevision",
    "SymbolRevision",
    "TestRevision",
    "FeatureGroupRevision",
    "CapabilityRevision",
    "FeatureRevision",
    "RequirementRevision",
    "ConstraintRevision",
    "DecisionRevision",
    "PolicyRevision",
  ]);
  const previousIds = new Set(previousGraph.nodes.filter((node) => kinds.has(node.kind)).map((node) => node.nodeId));
  const revisions = nextGraph.nodes.filter((node) => kinds.has(node.kind));
  return {
    reusedRevisionCount: revisions.filter((node) => previousIds.has(node.nodeId)).length,
    createdRevisionCount: revisions.filter((node) => !previousIds.has(node.nodeId)).length,
    parentedRevisionCount: revisions.filter((node) => node.parentRevisionIds.length > 0).length,
  };
}

function buildReceipt({ request, previousSnapshot, nextSnapshot, status, inspected, revisionTransition: suppliedTransition = null }) {
  const observedChanges = changeSummary(previousSnapshot, nextSnapshot);
  const payload = {
    schemaVersion: SCHEMA_VERSION,
    kind: "IncrementalRefreshReceipt",
    protocol: request.protocol,
    projectId: request.projectId,
    refreshRequestId: request.refreshRequestId,
    refreshRequestHash: request.refreshRequestHash,
    status,
    base: {
      worldModelId: previousSnapshot.worldModelId,
      sourceSnapshotId: previousSnapshot.temporalProvenanceGraph.sourceSnapshotId,
      graphSnapshotId: previousSnapshot.temporalProvenanceGraph.graphSnapshotId,
    },
    next: {
      worldModelId: nextSnapshot.worldModelId,
      sourceSnapshotId: nextSnapshot.temporalProvenanceGraph.sourceSnapshotId,
      graphSnapshotId: nextSnapshot.temporalProvenanceGraph.graphSnapshotId,
      // A copy: the caller gets the receipt, and a verified World is frozen.
      parentSourceSnapshotIds: [...nextSnapshot.temporalProvenanceGraph.parentSourceSnapshotIds],
    },
    observedChanges,
    revisionTransition: suppliedTransition || revisionTransition(previousSnapshot.temporalProvenanceGraph, nextSnapshot.temporalProvenanceGraph),
    executionDrift: runBinding(inspected, nextSnapshot.temporalProvenanceGraph.sourceSnapshotId),
    projectionDisposition: {
      graph: "verified-before-world-pointer-advance",
      documents: "not-regenerated-by-refresh-core-post-policy-evaluated-separately",
    },
    authority: "verified-observed-state-refresh-evidence",
    instructionAuthority: false,
    promotionAuthority: false,
    canonMutation: "none",
  };
  const receiptIdentity = identity("incremental-refresh-receipt", payload);
  return { ...payload, refreshReceiptId: receiptIdentity.id, refreshReceiptHash: receiptIdentity.hash };
}

export function verifyIncrementalRefreshReceipt(receipt, expectedOwner = null) {
  if (!receipt || typeof receipt !== "object" || Array.isArray(receipt)) fail("Incremental refresh receipt is invalid.", "INVALID_REFRESH_SCHEMA");
  assertFields(
    receipt,
    [
      "schemaVersion",
      "kind",
      "protocol",
      "projectId",
      "refreshRequestId",
      "refreshRequestHash",
      "status",
      "base",
      "next",
      "observedChanges",
      "revisionTransition",
      "executionDrift",
      "projectionDisposition",
      "authority",
      "instructionAuthority",
      "promotionAuthority",
      "canonMutation",
      "refreshReceiptId",
      "refreshReceiptHash",
    ],
    "Incremental refresh receipt",
  );
  assertFields(receipt.base, ["worldModelId", "sourceSnapshotId", "graphSnapshotId"], "Incremental refresh receipt base");
  assertFields(receipt.next, ["worldModelId", "sourceSnapshotId", "graphSnapshotId", "parentSourceSnapshotIds"], "Incremental refresh receipt next");
  assertFields(receipt.observedChanges, ["added", "changed", "removed"], "Incremental refresh receipt changes");
  assertFields(
    receipt.revisionTransition,
    ["reusedRevisionCount", "createdRevisionCount", "parentedRevisionCount"],
    "Incremental refresh receipt revision transition",
  );
  assertFields(
    receipt.executionDrift,
    [
      "status",
      "activeRunId",
      "wholePlanId",
      "executionContractId",
      "capsuleId",
      "pinnedWorldModelId",
      "pinnedSourceSnapshotId",
      "refreshedSourceSnapshotId",
      "driftDetected",
      "requiredHeadAction",
    ],
    "Incremental refresh receipt execution drift",
  );
  assertFields(receipt.projectionDisposition, ["graph", "documents"], "Incremental refresh receipt projection disposition");
  const format = familyFormatForOriginal("lode-agent-core-incremental-refresh", receipt, expectedOwner);
  const protocolVersion = receipt.protocol?.version;
  if (
    !RECEIPT_PATTERN.test(receipt.refreshReceiptId || "") ||
    !REQUEST_PATTERN.test(receipt.refreshRequestId || "") ||
    !["unchanged", "refreshed"].includes(receipt.status) ||
    receipt.schemaVersion !== SCHEMA_VERSION ||
    !format ||
    ![LEGACY_INCREMENTAL_REFRESH_VERSION, INCREMENTAL_REFRESH_VERSION].includes(protocolVersion) ||
    receipt.authority !== "verified-observed-state-refresh-evidence" ||
    receipt.instructionAuthority !== false ||
    receipt.promotionAuthority !== false ||
    receipt.canonMutation !== "none"
  ) {
    fail("Incremental refresh receipt contract is invalid.", "INVALID_REFRESH_RECEIPT");
  }
  for (const side of [receipt.base, receipt.next]) {
    if (
      !/^world-model-[a-f0-9]{24}$/.test(side.worldModelId || "") ||
      !SOURCE_SNAPSHOT_PATTERN.test(side.sourceSnapshotId || "") ||
      !/^graph-snapshot-[a-f0-9]{24}$/.test(side.graphSnapshotId || "")
    ) {
      fail("Incremental refresh receipt snapshot identity is invalid.", "INVALID_REFRESH_RECEIPT");
    }
  }
  const normalizedParents = normalizedUnique(receipt.next.parentSourceSnapshotIds, "next.parentSourceSnapshotIds", normalizedSourceSnapshotId);
  if (canonicalJson(normalizedParents) !== canonicalJson(receipt.next.parentSourceSnapshotIds))
    fail("Incremental refresh SourceSnapshot parents are not canonical.", "INVALID_REFRESH_RECEIPT");
  if (
    ![receipt.revisionTransition.reusedRevisionCount, receipt.revisionTransition.createdRevisionCount, receipt.revisionTransition.parentedRevisionCount].every(
      (value) => Number.isInteger(value) && value >= 0,
    )
  )
    fail("Incremental refresh revision counts are invalid.", "INVALID_REFRESH_RECEIPT");
  const driftActions = {
    "active-run-pinned-inputs": "continue-recompile-revise-or-cancel",
    "pending-review-result-frozen": "review-result-against-recorded-contract-and-current-drift",
    "no-active-execution": "none",
  };
  const expectedDocumentDisposition =
    protocolVersion === LEGACY_INCREMENTAL_REFRESH_VERSION
      ? "not-regenerated-explicit-follow-up-only"
      : "not-regenerated-by-refresh-core-post-policy-evaluated-separately";
  if (
    !(receipt.executionDrift.status in driftActions) ||
    receipt.executionDrift.requiredHeadAction !== driftActions[receipt.executionDrift.status] ||
    typeof receipt.executionDrift.driftDetected !== "boolean" ||
    receipt.executionDrift.refreshedSourceSnapshotId !== receipt.next.sourceSnapshotId ||
    receipt.projectionDisposition.graph !== "verified-before-world-pointer-advance" ||
    receipt.projectionDisposition.documents !== expectedDocumentDisposition
  ) {
    fail("Incremental refresh execution or projection disposition is invalid.", "INVALID_REFRESH_RECEIPT");
  }
  const payload = { ...receipt };
  delete payload.refreshReceiptId;
  delete payload.refreshReceiptHash;
  const receiptHash = digest(canonicalJson(payload));
  if (receipt.refreshReceiptHash !== receiptHash || receipt.refreshReceiptId !== `incremental-refresh-receipt-${receiptHash.slice(0, 24)}`) {
    fail("Incremental refresh receipt identity verification failed.", "REFRESH_RECEIPT_DIGEST_MISMATCH");
  }
  const changeGroups = [receipt.observedChanges.added, receipt.observedChanges.changed, receipt.observedChanges.removed].map((group) =>
    normalizedUnique(group, "observedChanges", normalizedPath),
  );
  if (canonicalJson(changeGroups) !== canonicalJson([receipt.observedChanges.added, receipt.observedChanges.changed, receipt.observedChanges.removed])) {
    fail("Incremental refresh changes are not canonically ordered.", "INVALID_REFRESH_RECEIPT");
  }
  if (new Set(changeGroups.flat()).size !== changeGroups.flat().length) fail("Incremental refresh change groups overlap.", "INVALID_REFRESH_RECEIPT");
  if (receipt.status === "unchanged") {
    if (
      receipt.base.worldModelId !== receipt.next.worldModelId ||
      receipt.base.sourceSnapshotId !== receipt.next.sourceSnapshotId ||
      receipt.base.graphSnapshotId !== receipt.next.graphSnapshotId ||
      changeGroups.flat().length !== 0
    ) {
      fail("An unchanged refresh receipt cannot claim new snapshot identities or file changes.", "INVALID_REFRESH_RECEIPT");
    }
  } else if (
    receipt.base.worldModelId === receipt.next.worldModelId ||
    receipt.base.sourceSnapshotId === receipt.next.sourceSnapshotId ||
    !receipt.next.parentSourceSnapshotIds.includes(receipt.base.sourceSnapshotId)
  ) {
    fail("A refreshed receipt must create a child of the verified base SourceSnapshot.", "INVALID_REFRESH_RECEIPT");
  }
  return receipt;
}

function requestFile(projectRoot, requestId, storage = null) {
  if (!REQUEST_PATTERN.test(requestId || "")) fail("Incremental refresh request id is invalid.", "INVALID_REFRESH_REQUEST_ID");
  return path.join(projectRoot, formatForVerifiedOwner(storage).directory, "refresh", "requests", `${requestId}.json`);
}

function receiptFile(projectRoot, receiptId, storage = null) {
  if (!RECEIPT_PATTERN.test(receiptId || "")) fail("Incremental refresh receipt id is invalid.", "INVALID_REFRESH_RECEIPT_ID");
  return path.join(projectRoot, formatForVerifiedOwner(storage).directory, "refresh", "receipts", `${receiptId}.json`);
}

function currentFile(projectRoot, storage = null) {
  return path.join(projectRoot, formatForVerifiedOwner(storage).directory, "refresh", "current.json");
}

function persistImmutable(file, document, verifier, label) {
  if (fs.existsSync(file)) {
    const stored = verifier(readJson(file, label));
    if (canonicalJson(stored) !== canonicalJson(document)) fail(`${label} conflicts with an existing immutable artifact.`, "REFRESH_ARTIFACT_CONFLICT");
    return { file, created: false };
  }
  atomicWrite(file, json(document));
  const stored = verifier(readJson(file, label));
  if (canonicalJson(stored) !== canonicalJson(document)) fail(`${label} changed during persistence.`, "REFRESH_ARTIFACT_WRITE_MISMATCH");
  return { file, created: true };
}

function buildPointer(receipt) {
  const payload = {
    schemaVersion: SCHEMA_VERSION,
    kind: "IncrementalRefreshPointer",
    projectId: receipt.projectId,
    refreshRequestId: receipt.refreshRequestId,
    refreshReceiptId: receipt.refreshReceiptId,
    worldModelId: receipt.next.worldModelId,
    sourceSnapshotId: receipt.next.sourceSnapshotId,
  };
  const pointerIdentity = identity("incremental-refresh-pointer", payload);
  return { ...payload, refreshPointerId: pointerIdentity.id, refreshPointerHash: pointerIdentity.hash };
}

export function verifyIncrementalRefreshPointer(pointer, storage = null) {
  const format = formatForVerifiedOwner(storage);
  assertFields(
    pointer,
    [
      "schemaVersion",
      "kind",
      "projectId",
      "refreshRequestId",
      "refreshReceiptId",
      "worldModelId",
      "sourceSnapshotId",
      "refreshPointerId",
      "refreshPointerHash",
    ],
    "Incremental refresh pointer",
  );
  if (
    !pointer ||
    pointer.schemaVersion !== SCHEMA_VERSION ||
    pointer.kind !== "IncrementalRefreshPointer" ||
    !new RegExp(`^${format.projectPrefix}[a-f0-9]{20}$`).test(pointer.projectId || "") ||
    !RECEIPT_PATTERN.test(pointer.refreshReceiptId || "") ||
    !REQUEST_PATTERN.test(pointer.refreshRequestId || "") ||
    !/^world-model-[a-f0-9]{24}$/.test(pointer.worldModelId || "") ||
    !SOURCE_SNAPSHOT_PATTERN.test(pointer.sourceSnapshotId || "")
  ) {
    fail("Incremental refresh pointer is invalid.", "INVALID_REFRESH_POINTER");
  }
  const payload = { ...pointer };
  delete payload.refreshPointerId;
  delete payload.refreshPointerHash;
  const pointerHash = digest(canonicalJson(payload));
  if (pointer.refreshPointerHash !== pointerHash || pointer.refreshPointerId !== `incremental-refresh-pointer-${pointerHash.slice(0, 24)}`) {
    fail("Incremental refresh pointer identity verification failed.", "REFRESH_POINTER_DIGEST_MISMATCH");
  }
  return pointer;
}

export function readIncrementalRefreshRequest({ root = ".", refreshRequestId } = {}) {
  const inspected = readyProject(root);
  const file = requestFile(inspected.project.projectRoot, refreshRequestId, inspected.storage);
  if (!fs.existsSync(file)) fail(`Incremental refresh request is missing: ${refreshRequestId}`, "REFRESH_REQUEST_NOT_FOUND");
  const request = verifyIncrementalRefreshRequest(readJson(file, "Incremental refresh request"), inspected.storage);
  if (request.projectId !== inspected.project.projectId) fail("Incremental refresh request belongs to another project.", "REFRESH_PROJECT_MISMATCH");
  return { status: "verified", file, request };
}

// allowReleased: answer status "released-by-retention" (receipt and request
// verified by digest, no snapshot comparison) when retention released the World
// the receipt names. Only the reader of one receipt asks for this; every other
// caller gets WORLD_MODEL_SNAPSHOT_RELEASED, so none treats a released World as
// present or verified.
export async function readIncrementalRefreshReceipt({ root = ".", refreshReceiptId, storeAdapter = null, allowReleased = false, verifiedWorlds = null } = {}) {
  const inspected = readyProject(root);
  const file = receiptFile(inspected.project.projectRoot, refreshReceiptId, inspected.storage);
  if (!fs.existsSync(file)) fail(`Incremental refresh receipt is missing: ${refreshReceiptId}`, "REFRESH_RECEIPT_NOT_FOUND");
  const receipt = verifyIncrementalRefreshReceipt(readJson(file, "Incremental refresh receipt"), inspected.storage);
  if (receipt.projectId !== inspected.project.projectId) fail("Incremental refresh receipt belongs to another project.", "REFRESH_PROJECT_MISMATCH");
  const requestEntry = readIncrementalRefreshRequest({ root: inspected.project.projectRoot, refreshRequestId: receipt.refreshRequestId });
  if (
    requestEntry.request.refreshRequestHash !== receipt.refreshRequestHash ||
    requestEntry.request.baseWorldModelId !== receipt.base.worldModelId ||
    requestEntry.request.baseSourceSnapshotId !== receipt.base.sourceSnapshotId
  ) {
    fail("Incremental refresh request and receipt disagree.", "REFRESH_REQUEST_RECEIPT_MISMATCH");
  }
  const released = [];
  const snapshotOf = async (worldModelId) => {
    try {
      return (await readWorldModelSnapshot({ root: inspected.project.projectRoot, worldModelId, storeAdapter, verifiedWorlds })).snapshot;
    } catch (error) {
      if (error.code !== "WORLD_MODEL_SNAPSHOT_RELEASED") throw error;
      released.push({ worldModelId, releasedAt: error.releasedAt, releaseId: error.releaseId, message: error.message });
      return null;
    }
  };
  const baseSnapshot = await snapshotOf(receipt.base.worldModelId);
  const nextSnapshot = receipt.next.worldModelId === receipt.base.worldModelId ? baseSnapshot : await snapshotOf(receipt.next.worldModelId);
  if (released.length && !allowReleased)
    throw Object.assign(new Error(released.map((item) => item.message).join(" ")), {
      code: "WORLD_MODEL_SNAPSHOT_RELEASED",
      released,
    });
  if (released.length)
    return {
      status: "released-by-retention",
      file,
      receipt,
      requestFile: requestEntry.file,
      request: requestEntry.request,
      released,
      snapshotVerification: "not-made: the World this receipt names was released by retention; the receipt and its request verify by digest",
      message: released.map((item) => item.message).join(" "),
    };
  if (
    baseSnapshot.temporalProvenanceGraph.sourceSnapshotId !== receipt.base.sourceSnapshotId ||
    baseSnapshot.temporalProvenanceGraph.graphSnapshotId !== receipt.base.graphSnapshotId ||
    nextSnapshot.temporalProvenanceGraph.sourceSnapshotId !== receipt.next.sourceSnapshotId ||
    nextSnapshot.temporalProvenanceGraph.graphSnapshotId !== receipt.next.graphSnapshotId ||
    canonicalJson(nextSnapshot.temporalProvenanceGraph.parentSourceSnapshotIds) !== canonicalJson(receipt.next.parentSourceSnapshotIds) ||
    canonicalJson(changeSummary(baseSnapshot, nextSnapshot)) !== canonicalJson(receipt.observedChanges) ||
    canonicalJson(revisionTransition(baseSnapshot.temporalProvenanceGraph, nextSnapshot.temporalProvenanceGraph)) !== canonicalJson(receipt.revisionTransition)
  ) {
    fail("Incremental refresh receipt does not match its verified World Model snapshots.", "REFRESH_RECEIPT_SNAPSHOT_MISMATCH");
  }
  return { status: "verified", file, receipt, requestFile: requestEntry.file, request: requestEntry.request };
}

export async function inspectIncrementalRefresh({ root = ".", storeAdapter = null } = {}) {
  const verifiedWorlds = openVerifiedWorlds();
  try {
    return await inspectIncrementalRefreshWith({ root, storeAdapter, verifiedWorlds });
  } finally {
    verifiedWorlds.close();
  }
}

async function inspectIncrementalRefreshWith({ root, storeAdapter, verifiedWorlds }) {
  const inspected = readyProject(root);
  const file = currentFile(inspected.project.projectRoot, inspected.storage);
  const world = await readWorldModel({ root: inspected.project.projectRoot, storeAdapter, verifiedWorlds });
  if (!fs.existsSync(file))
    return {
      status: "not-refreshed",
      currentWorldModelId: world.snapshot.worldModelId,
      currentSourceSnapshotId: world.snapshot.temporalProvenanceGraph.sourceSnapshotId,
    };
  const pointer = verifyIncrementalRefreshPointer(readJson(file, "Incremental refresh pointer"), inspected.storage);
  if (pointer.projectId !== inspected.project.projectId) fail("Incremental refresh pointer belongs to another project.", "REFRESH_PROJECT_MISMATCH");
  const receipt = (
    await readIncrementalRefreshReceipt({
      root: inspected.project.projectRoot,
      refreshReceiptId: pointer.refreshReceiptId,
      storeAdapter,
      verifiedWorlds,
    })
  ).receipt;
  if (
    receipt.refreshRequestId !== pointer.refreshRequestId ||
    receipt.next.worldModelId !== pointer.worldModelId ||
    receipt.next.sourceSnapshotId !== pointer.sourceSnapshotId
  ) {
    fail("Incremental refresh pointer and receipt disagree.", "REFRESH_POINTER_MISMATCH");
  }
  const freshness = await inspectWorldModel({ root: inspected.project.projectRoot, storeAdapter, verifiedWorlds });
  return {
    status: world.snapshot.worldModelId === receipt.next.worldModelId && freshness.status === "current" ? "current" : "stale",
    pointerFile: file,
    pointer,
    receipt,
    currentWorldModelId: world.snapshot.worldModelId,
    currentSourceSnapshotId: world.snapshot.temporalProvenanceGraph.sourceSnapshotId,
    worldModelFreshness: freshness.status,
  };
}

export async function readPostRefreshProjectionReceipt({
  root = ".",
  postRefreshProjectionReceiptId,
  storeAdapter = null,
  documentProjectionAdapter = null,
} = {}) {
  const post = readPostRefreshProjectionReceiptArtifact({ root, postRefreshProjectionReceiptId, documentProjectionAdapter });
  const refresh = await readIncrementalRefreshReceipt({ root, refreshReceiptId: post.receipt.refresh.refreshReceiptId, storeAdapter });
  if (
    post.receipt.refresh.refreshRequestId !== refresh.request.refreshRequestId ||
    post.receipt.refresh.refreshRequestHash !== refresh.request.refreshRequestHash ||
    post.receipt.refresh.refreshReceiptHash !== refresh.receipt.refreshReceiptHash ||
    post.receipt.refresh.status !== refresh.receipt.status ||
    canonicalJson({
      worldModelId: post.receipt.base.worldModelId,
      sourceSnapshotId: post.receipt.base.sourceSnapshotId,
      graphSnapshotId: post.receipt.base.graphSnapshotId,
    }) !== canonicalJson(refresh.receipt.base) ||
    post.receipt.target.worldModelId !== refresh.receipt.next.worldModelId ||
    post.receipt.target.sourceSnapshotId !== refresh.receipt.next.sourceSnapshotId ||
    post.receipt.target.graphSnapshotId !== refresh.receipt.next.graphSnapshotId
  ) {
    fail("Post-refresh projection receipt does not match its incremental refresh lineage.", "POST_REFRESH_PROJECTION_REFRESH_MISMATCH");
  }
  return { ...post, refresh };
}

export async function inspectPostRefreshProjectionStatus({ root = ".", storeAdapter = null, documentProjectionAdapter = null } = {}) {
  const status = inspectPostRefreshProjectionArtifact({ root, documentProjectionAdapter });
  if (!status.receipt) return status;
  const verified = await readPostRefreshProjectionReceipt({
    root,
    postRefreshProjectionReceiptId: status.receipt.postRefreshProjectionReceiptId,
    storeAdapter,
    documentProjectionAdapter,
  });
  return { ...status, receipt: verified.receipt, refresh: verified.refresh };
}

async function refreshWorldModelLocked({
  root = ".",
  triggerKind = "manual",
  triggerEvidenceIds = [],
  expectedChangedPaths = null,
  additionalParentSourceSnapshotIds = [],
  storeAdapter = null,
  graphProjectionAdapter = null,
  gitHistoryAdapter = null,
  runtimeStateAdapter = null,
  writerLease = null,
  verifiedWorlds = null,
} = {}) {
  const inspected = readyProject(root);
  const projectRoot = inspected.project.projectRoot;
  const { inspectStorageReaderCompatibility, upgradeLegacyReaderPointers } = await import("./snapshot-storage-compatibility.mjs");
  const { verifyWorldModelPointerOriginal } = await import("./world-model.mjs");
  const { verifyGraphProjectionPointer } = await import("./graph-projection-adapter.mjs");
  const compatibility = inspectStorageReaderCompatibility({
    root: projectRoot,
    storage: inspected.storage,
    verifyWorldPointer: (pointer) => verifyWorldModelPointerOriginal(pointer, inspected.project.projectId),
    verifyGraphPointer: (pointer) => verifyGraphProjectionPointer(pointer, null, inspected.storage),
  });
  const mismatch = compatibility.layers.find((layer) => ["STORAGE_VERSION_MISMATCH", "INVALID_READER_REQUIREMENTS"].includes(layer.reasonCode));
  if (mismatch) throw Object.assign(new Error(mismatch.message || mismatch.reasonCode), { code: mismatch.reasonCode });
  const wasLegacy = compatibility.layers.some((layer) => layer.legacyDeclaration);
  // Upgrades a legacy pointer and repairs a World→Graph pointer link that names
  // an older Graph pointer id; writes nothing when neither is needed.
  await upgradeLegacyReaderPointers({ root: projectRoot, storage: inspected.storage });
  // Before the scan and the builds read anything (see buildWorldModel).
  let stampBeforeRead = false;
  try {
    stampBeforeRead = refreshInputStamp(projectRoot, inspected.storage);
  } catch {
    stampBeforeRead = false;
  }
  const stored = await readWorldModel({ root: projectRoot, storeAdapter, verifiedWorlds });
  const previousSnapshot = stored.snapshot;
  const request = buildIncrementalRefreshRequest(
    {
      projectId: inspected.project.projectId,
      baseWorldModelId: previousSnapshot.worldModelId,
      baseSourceSnapshotId: previousSnapshot.temporalProvenanceGraph.sourceSnapshotId,
      triggerKind,
      triggerEvidenceIds,
      expectedChangedPaths,
      additionalParentSourceSnapshotIds,
    },
    inspected.storage,
  );
  const repositoryScanExecution = await executeIncrementalRepositoryScan({
    projectRoot,
    managedRootFiles: managedRootFilesForProject(inspected.project, inspected.storage),
    sourceScope: readRepositorySourceScope({ projectRoot, storage: inspected.storage }).sourceScope,
    previousSnapshot,
    storage: inspected.storage,
  });
  const observedPaths = combinedPaths(repositoryScanExecution.diagnostics.changes);
  if (request.expectation.mode === "exact" && canonicalJson(observedPaths) !== canonicalJson(request.expectation.paths)) {
    fail("Observed changed paths do not match the exact refresh expectation.", "REFRESH_CHANGE_EXPECTATION_MISMATCH");
  }
  // A legacy store is upgraded on its pointer only while the recorded source,
  // git head and product canon are still the bytes this snapshot names. Rebuilding
  // would publish a new id just because this reader describes those bytes differently.
  const keepLegacySnapshot =
    wasLegacy &&
    !request.additionalParentSourceSnapshotIds.length &&
    !(Array.isArray(request.expectation?.paths) && request.expectation.paths.length) &&
    recordedInputsMatch(previousSnapshot, repositoryScanExecution.result.files, projectRoot, inspected.storage);

  const common = {
    root: projectRoot,
    persist: false,
    storeAdapter,
    gitHistoryAdapter,
    runtimeStateAdapter,
    repositoryScanExecution,
    verifiedWorlds,
  };
  const sameLineagePreview = keepLegacySnapshot
    ? null
    : await buildWorldModel({
        ...common,
        parentSourceSnapshotIds: previousSnapshot.temporalProvenanceGraph.parentSourceSnapshotIds,
        revisionParentIds: previousSnapshot.temporalProvenanceGraph.revisionParentIds,
        filterRevisionParentsToCurrentEntities: true,
      });
  const additionalParentsRequested = request.additionalParentSourceSnapshotIds.some(
    (parentId) => !previousSnapshot.temporalProvenanceGraph.parentSourceSnapshotIds.includes(parentId),
  );
  const requiresRefresh = !keepLegacySnapshot && (sameLineagePreview.snapshot.worldModelId !== previousSnapshot.worldModelId || additionalParentsRequested);
  let nextPreview = sameLineagePreview;
  let revisionParentIds = previousSnapshot.temporalProvenanceGraph.revisionParentIds;
  let parentSourceSnapshotIds = previousSnapshot.temporalProvenanceGraph.parentSourceSnapshotIds;
  if (requiresRefresh) {
    revisionParentIds = deriveIncrementalRevisionParents({
      previousGraph: previousSnapshot.temporalProvenanceGraph,
      candidateGraph: sameLineagePreview.snapshot.temporalProvenanceGraph,
    });
    parentSourceSnapshotIds = [...new Set([previousSnapshot.temporalProvenanceGraph.sourceSnapshotId, ...request.additionalParentSourceSnapshotIds])].sort(
      compareText,
    );
    nextPreview = await buildWorldModel({ ...common, parentSourceSnapshotIds, revisionParentIds });
  }

  const receipt = buildReceipt({
    request,
    previousSnapshot,
    nextSnapshot: requiresRefresh ? nextPreview.snapshot : previousSnapshot,
    status: requiresRefresh ? "refreshed" : "unchanged",
    inspected,
  });
  const requestEntry = persistImmutable(
    requestFile(projectRoot, request.refreshRequestId, inspected.storage),
    request,
    (record) => verifyIncrementalRefreshRequest(record, inspected.storage),
    "Incremental refresh request",
  );

  let world = stored;
  if (requiresRefresh) {
    // The persisting build refuses before it advances any pointer when it does
    // not produce the previewed world (REFRESH_PREVIEW_DRIFT). Nothing is rolled
    // back afterwards: a rollback of two local files would leave an external
    // projection and the other derived outputs on the refused world.
    world = await buildWorldModel({
      root: projectRoot,
      persist: true,
      storeAdapter,
      graphProjectionAdapter,
      gitHistoryAdapter,
      runtimeStateAdapter,
      repositoryScanExecution,
      parentSourceSnapshotIds,
      revisionParentIds,
      expectedWorldModelId: nextPreview.snapshot.worldModelId,
      expectedCurrentWorldModelId: previousSnapshot.worldModelId,
      requirePreviousWorld: true,
      writerLease,
      refreshInputStampBeforeRead: stampBeforeRead,
      verifiedWorlds,
    });
    if (
      world.snapshot.worldModelId !== receipt.next.worldModelId ||
      world.snapshot.temporalProvenanceGraph.sourceSnapshotId !== receipt.next.sourceSnapshotId
    ) {
      fail("Persisted World Model does not match the verified refresh receipt.", "REFRESH_PERSISTENCE_MISMATCH");
    }
  }
  // With changes, the build above compares the pointer before it moves it.
  if (!requiresRefresh) {
    const { document } = createWorldModelStoreAdapter({ storage: inspected.storage, projectRoot, adapter: storeAdapter }).readPointer() ?? {};
    if (canonicalJson(document ?? null) !== canonicalJson(stored.pointer))
      fail("World Model current pointer changed during refresh; no receipt was recorded.", "REFRESH_POINTER_CONFLICT");
  }
  const receiptEntry = persistImmutable(
    receiptFile(projectRoot, receipt.refreshReceiptId, inspected.storage),
    receipt,
    (record) => verifyIncrementalRefreshReceipt(record, inspected.storage),
    "Incremental refresh receipt",
  );
  const pointer = buildPointer(receipt);
  atomicWrite(currentFile(projectRoot, inspected.storage), json(pointer));
  const storedPointer = verifyIncrementalRefreshPointer(
    readJson(currentFile(projectRoot, inspected.storage), "Incremental refresh pointer"),
    inspected.storage,
  );
  if (canonicalJson(storedPointer) !== canonicalJson(pointer))
    fail("Incremental refresh pointer changed during persistence.", "REFRESH_POINTER_WRITE_MISMATCH");

  // A full unchanged refresh has rebuilt the preview from every input and found
  // the published World again, so it may renew what the fast path reads. Not
  // for a legacy store kept on the shorter comparison, and not for a caller
  // with its own sources.
  if (
    !requiresRefresh &&
    !keepLegacySnapshot &&
    typeof stampBeforeRead === "string" &&
    !storeAdapter &&
    !graphProjectionAdapter &&
    !gitHistoryAdapter &&
    !runtimeStateAdapter
  ) {
    try {
      writeRefreshInputGeneration({
        root: projectRoot,
        storage: inspected.storage,
        snapshot: previousSnapshot,
        verifiedFiles: repositoryScanExecution.verifiedFiles ?? null,
        stamp: stampBeforeRead,
        reader: refreshReaderIdentity(),
      });
    } catch {
      /* The generation is a cache. The refresh itself is complete. */
    }
  }

  return {
    status: receipt.status,
    requestFile: requestEntry.file,
    receiptFile: receiptEntry.file,
    pointerFile: currentFile(projectRoot, inspected.storage),
    request,
    receipt,
    pointer,
    worldModel: {
      worldModelId: world.snapshot.worldModelId,
      sourceSnapshotId: world.snapshot.temporalProvenanceGraph.sourceSnapshotId,
      graphSnapshotId: world.snapshot.temporalProvenanceGraph.graphSnapshotId,
    },
    diagnostics: {
      repositoryScan: repositoryScanExecution.diagnostics,
      ...(nextPreview?.sourceDiagnostics.changeSetRecords ? { changeSetRecords: nextPreview.sourceDiagnostics.changeSetRecords } : {}),
      semanticConformance: "validated-by-repository-scan-contract; full-reference equivalence is covered by conformance tests",
    },
  };
}

// Whether the source files are the ones the current World was read from, by name, size and
// times and in the scan's own scope; no file is read. The number of files, or 0 when anything
// differs or that cannot be told.
export function sourceTreeIsAsPublished({ projectRoot, managedRootFiles, storage }, generation = readRefreshInputGeneration(projectRoot, storage)) {
  if (!generation) return 0;
  return sourceTreeMatchesPublishedFiles({
    projectRoot,
    managedRootFiles,
    storage,
    sourceScope: readRepositorySourceScope({ projectRoot, storage }).sourceScope,
    files: generation.files,
    skipped: generation.skipped,
  });
}

async function fastUnchangedRefresh(options, inspected) {
  // The stamp covers the project store and the local git state only. A caller
  // that supplies its own source of world, graph, history, runtime state or
  // scan results brings inputs the stamp cannot see, so it takes the full path.
  if (
    options.additionalParentSourceSnapshotIds?.length ||
    options.expectedChangedPaths?.length ||
    options.storeAdapter ||
    options.graphProjectionAdapter ||
    options.gitHistoryAdapter ||
    options.runtimeStateAdapter ||
    options.repositoryScanExecution
  )
    return null;
  const projectRoot = inspected.project.projectRoot;
  const storage = inspected.storage;
  const generation = readRefreshInputGeneration(projectRoot, storage);
  if (!generation || typeof generation.reader !== "string" || generation.reader !== refreshReaderIdentity()) return null;
  // The selected Session is a World input: answer only for the Session the
  // generation was written under (G7).
  if (!Object.hasOwn(generation, "sessionId") || (inspected.state?.sessionId ?? null) !== generation.sessionId) return null;
  let stampNow;
  try {
    stampNow = refreshInputStamp(projectRoot, storage);
  } catch {
    return null;
  }
  if (stampNow !== generation.stamp) return null;
  // The snapshot files are as they were when the current snapshots were last
  // written or verified; otherwise the full path reads them (F1).
  if (typeof generation.snapshotStore !== "string") return null;
  try {
    if (snapshotStoreStamp(projectRoot, storage) !== generation.snapshotStore) return null;
  } catch {
    return null;
  }
  const worldFile = path.join(projectRoot, storage.directory, "world-model/current.json");
  const graphFile = path.join(projectRoot, storage.directory, "graph-projection/current.json");
  if (!fs.existsSync(worldFile) || !fs.existsSync(graphFile)) return null;
  const worldPointer = JSON.parse(fs.readFileSync(worldFile, "utf8"));
  const graphPointer = JSON.parse(fs.readFileSync(graphFile, "utf8"));
  const { verifyWorldModelPointerOriginal } = await import("./world-model.mjs");
  const { verifyGraphProjectionPointer } = await import("./graph-projection-adapter.mjs");
  const { inspectStorageReaderCompatibility } = await import("./snapshot-storage-compatibility.mjs");
  verifyWorldModelPointerOriginal(worldPointer, inspected.project.projectId);
  verifyGraphProjectionPointer(graphPointer, null, storage);
  const compatibility = inspectStorageReaderCompatibility({
    root: projectRoot,
    storage,
    verifyWorldPointer: (pointer) => verifyWorldModelPointerOriginal(pointer, inspected.project.projectId),
    verifyGraphPointer: (pointer) => verifyGraphProjectionPointer(pointer, null, storage),
  });
  if (compatibility.layers.some((layer) => ["STORAGE_VERSION_MISMATCH", "INVALID_READER_REQUIREMENTS"].includes(layer.reasonCode) || layer.legacyDeclaration))
    return null;
  if (
    worldPointer.worldModelId !== generation.worldModelId ||
    worldPointer.worldModelHash !== generation.worldModelHash ||
    graphPointer.graphSnapshotId !== generation.graphSnapshotId ||
    graphPointer.sourceSnapshotId !== generation.sourceSnapshotId
  )
    return null;
  // A World pointer whose Graph link names another pointer id is repaired by
  // the full path (G6).
  const linkedGraphPointer = worldPointer.sourceAdapters?.graphProjection?.pointerId;
  if (linkedGraphPointer && linkedGraphPointer !== graphPointer.pointerId) return null;
  const covered = sourceTreeIsAsPublished({ projectRoot, managedRootFiles: managedRootFilesForProject(inspected.project, storage), storage }, generation);
  if (!covered) return null;
  // Changed or removed while the tree was compared: the full path begins with what is there now.
  try {
    if (canonicalJson(readJson(worldFile, "World Model pointer")) !== canonicalJson(worldPointer)) return null;
  } catch {
    return null;
  }
  const light = {
    worldModelId: generation.worldModelId,
    files: [],
    temporalProvenanceGraph: {
      sourceSnapshotId: generation.sourceSnapshotId,
      graphSnapshotId: generation.graphSnapshotId,
      parentSourceSnapshotIds: generation.parentSourceSnapshotIds,
      nodes: [],
    },
  };
  const request = buildIncrementalRefreshRequest(
    {
      projectId: inspected.project.projectId,
      baseWorldModelId: generation.worldModelId,
      baseSourceSnapshotId: generation.sourceSnapshotId,
      triggerKind: options.triggerKind || "manual",
      triggerEvidenceIds: options.triggerEvidenceIds || [],
      expectedChangedPaths: options.expectedChangedPaths ?? null,
      additionalParentSourceSnapshotIds: [],
    },
    storage,
  );
  const receipt = buildReceipt({
    request,
    previousSnapshot: light,
    nextSnapshot: light,
    status: "unchanged",
    inspected,
    revisionTransition: {
      reusedRevisionCount: generation.revisionNodeCount,
      createdRevisionCount: 0,
      parentedRevisionCount: generation.parentedRevisionCount,
    },
  });
  verifyIncrementalRefreshReceipt(receipt, storage);
  const requestEntry = persistImmutable(
    requestFile(projectRoot, request.refreshRequestId, storage),
    request,
    (record) => verifyIncrementalRefreshRequest(record, storage),
    "Incremental refresh request",
  );
  const receiptEntry = persistImmutable(
    receiptFile(projectRoot, receipt.refreshReceiptId, storage),
    receipt,
    (record) => verifyIncrementalRefreshReceipt(record, storage),
    "Incremental refresh receipt",
  );
  const pointer = buildPointer(receipt);
  atomicWrite(currentFile(projectRoot, storage), json(pointer));
  const storedPointer = verifyIncrementalRefreshPointer(readJson(currentFile(projectRoot, storage), "Incremental refresh pointer"), storage);
  if (canonicalJson(storedPointer) !== canonicalJson(pointer))
    fail("Incremental refresh pointer changed during persistence.", "REFRESH_POINTER_WRITE_MISMATCH");
  return {
    light,
    request,
    receipt,
    refreshed: {
      status: "unchanged",
      requestFile: requestEntry.file,
      receiptFile: receiptEntry.file,
      pointerFile: currentFile(projectRoot, storage),
      request,
      receipt,
      pointer,
      worldModel: {
        worldModelId: generation.worldModelId,
        sourceSnapshotId: generation.sourceSnapshotId,
        graphSnapshotId: generation.graphSnapshotId,
      },
      diagnostics: {
        repositoryScan: {
          backend: "javascript-reference",
          adapterName: "repository-scan-incremental-reference",
          executionMode: "stat-cache-unchanged",
          fallbackUsed: false,
          reusedFileCount: covered,
          analyzedFileCount: 0,
          removedFileCount: 0,
          reusedPaths: [],
          analyzedPaths: [],
          removedPaths: [],
          changes: { added: [], changed: [], removed: [] },
        },
        semanticConformance: "unchanged-input-generation; full-reference equivalence is covered by conformance tests",
      },
    },
  };
}

export async function refreshWorldModel(options = {}) {
  const root = options.root ?? ".";
  const inspected = readyProject(root);
  return await withRefreshWriterLease(
    {
      projectRoot: inspected.project.projectRoot,
      projectId: inspected.project.projectId,
      lease: options.writerLease || null,
      storage: inspected.storage,
    },
    async (writerLease) => {
      const verifiedWorlds = openVerifiedWorlds({ writerLease });
      try {
        return await refreshWorldModelUnderLease({ options, inspected, writerLease, verifiedWorlds });
      } finally {
        verifiedWorlds.close();
      }
    },
  );
}

async function refreshWorldModelUnderLease({ options, inspected, writerLease, verifiedWorlds }) {
  const manualPreflight = preparePostRefreshProjection({
    projectRoot: inspected.project.projectRoot,
    projectId: inspected.project.projectId,
    storage: inspected.storage,
    graph: { nodes: [], edges: [] },
    documentProjectionAdapter: options.documentProjectionAdapter || null,
  });
  if (manualPreflight.disposition === "manual-deferred") {
    const fast = await fastUnchangedRefresh(options, inspected);
    if (fast) {
      const postRefreshProjection = completePostRefreshProjection({
        projectRoot: inspected.project.projectRoot,
        projectId: inspected.project.projectId,
        storage: inspected.storage,
        beforeSnapshot: fast.light,
        afterSnapshot: fast.light,
        refreshRequest: fast.request,
        refreshReceipt: fast.receipt,
        preflight: manualPreflight,
        documentProjectionAdapter: options.documentProjectionAdapter || null,
      });
      return { ...fast.refreshed, postRefreshProjection };
    }
  }
  const beforeSnapshot = (await readWorldModel({ root: inspected.project.projectRoot, storeAdapter: options.storeAdapter || null, verifiedWorlds })).snapshot;
  const preflight = preparePostRefreshProjection({
    projectRoot: inspected.project.projectRoot,
    projectId: inspected.project.projectId,
    storage: inspected.storage,
    graph: beforeSnapshot.temporalProvenanceGraph,
    documentProjectionAdapter: options.documentProjectionAdapter || null,
  });
  const refreshed = await refreshWorldModelLocked({ ...options, writerLease, verifiedWorlds });
  // No step has read a new World yet: this reads back and verifies what was written.
  const afterSnapshot = (await readWorldModel({ root: inspected.project.projectRoot, storeAdapter: options.storeAdapter || null, verifiedWorlds })).snapshot;
  const postRefreshProjection = completePostRefreshProjection({
    projectRoot: inspected.project.projectRoot,
    projectId: inspected.project.projectId,
    storage: inspected.storage,
    beforeSnapshot,
    afterSnapshot,
    refreshRequest: refreshed.request,
    refreshReceipt: refreshed.receipt,
    preflight,
    documentProjectionAdapter: options.documentProjectionAdapter || null,
  });
  return { ...refreshed, postRefreshProjection };
}
