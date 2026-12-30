import fs from "node:fs";
import path from "node:path";
import { canonicalJson } from "../core/canonical-json.mjs";
import { sha256Hex } from "../core/digest.mjs";
import { failCode as failure } from "../core/errors.mjs";
import { relativeProjectArtifact } from "../storage/project-storage-format.mjs";
import { verifyArcadeDbIncrementalSyncReceipt } from "./arcadedb-incremental-sync.mjs";
import { verifyDocumentChangeApplicationReceipt, verifyDocumentChangeReviewDecision } from "./document-change-review.mjs";
import { verifyDocumentChangeCandidateSet, verifyDocumentProjection, verifyDocumentProjectionPointer } from "./document-projection-adapter.mjs";
import { verifyFeatureMappingCandidateSet, verifyFeatureMappingReviewDecision } from "./feature-mapping-projection.mjs";
import {
  verifyArcadeDbGraphProjectionActivation,
  verifyArcadeDbGraphTopologyActivation,
  verifyGraphProjectionConformanceReport,
} from "./graph-projection-adapter.mjs";
import { historicalEntryForPath, readHistoricalBoundaryApplication } from "./historical-artifact-boundary-store.mjs";
import { verifyRefreshTriggerBatch, verifyRefreshTriggerDelivery } from "./refresh-trigger.mjs";
import { verifyRepositorySourceScope } from "./repository-source-scope.mjs";
import { safeSnapshotPath } from "./snapshot-storage-codec.mjs";

const RECORD_ID = "[a-z][a-z-]*-[a-f0-9]{24}";
const record = (folder) => new RegExp(`^${folder}/${RECORD_ID}\\.json$`);

// The record another record is checked against.
function sibling(owner, folder, id) {
  if (!new RegExp(`^${RECORD_ID}$`).test(id || "")) failure("INVALID_GC_RECORD_ROOT");
  return JSON.parse(fs.readFileSync(safeSnapshotPath(owner.root, path.join(owner.root, owner.storage.directory, folder, id + ".json")), "utf8"));
}

// A pointer or a note whose family exports no reader: its kind and the field
// that names what it points at. The record it points at is checked in full.
function plain(document, kind, fields) {
  if (document?.schemaVersion !== 1 || document.kind !== kind) failure("INVALID_GC_RECORD_ROOT");
  for (const [field, pattern] of Object.entries(fields))
    if (document[field] !== null && !pattern.test(document[field] || "")) failure("INVALID_GC_RECORD_ROOT");
}

// A record whose reader belongs to a layer above this one. Its id and its hash
// are computed from everything else in it, so a record that matches both is the
// one that was written, with every id it was written with. What its fields mean
// is left to its own reader.
function intact(document, kind, field) {
  const { [field + "Id"]: id, [field + "Hash"]: digest, ...content } = document || {};
  const computed = sha256Hex(canonicalJson(content));
  if (content.kind !== kind || digest !== computed || !new RegExp(`^[a-z-]+-${computed.slice(0, 24)}$`).test(id || "")) failure("INVALID_GC_RECORD_ROOT");
}

function historicalApplication(owner) {
  if (owner.historicalApplication === undefined)
    owner.historicalApplication = readHistoricalBoundaryApplication({ root: owner.root, projectId: owner.projectId, storage: owner.storage });
  return owner.historicalApplication;
}

const WORLD = /^world-model-[a-f0-9]{24}$/;
const DIGEST = /^[a-f0-9]{64}$/;

// [file, check(document, owner)]. The records of the folders storage GC did not
// read before.
const FAMILIES = [
  // Which folders of the repository Lode reads. It names no snapshot.
  [/^context\/repository-source-scope\.json$/, (document, { storage }) => verifyRepositorySourceScope(document, { storage })],
  [record("document-changes/candidate-sets"), (document, { storage }) => verifyDocumentChangeCandidateSet(document, storage)],
  [record("document-changes/review-decisions"), (document, { projectId, storage }) => verifyDocumentChangeReviewDecision(document, null, projectId, storage)],
  [
    record("document-changes/applications"),
    (document, { projectId, storage }) => verifyDocumentChangeApplicationReceipt(document, null, null, projectId, storage),
  ],
  [
    record("document-changes/application-bases"),
    (document) => {
      plain(document, "Evidence", { beforeWorldModelId: WORLD, reviewDecisionHash: DIGEST, basisHash: DIGEST });
      if (document.purpose !== "document-application-basis") failure("INVALID_GC_RECORD_ROOT");
    },
  ],
  [/^document-projection\/markdown\/current\.json$/, (document, { storage }) => verifyDocumentProjectionPointer(document, null, storage)],
  [record("document-projection/markdown/snapshots"), (document, { storage }) => verifyDocumentProjection(document, null, storage)],
  [/^feature-mappings\/current\.json$/, (document) => plain(document, "FeatureMappingStatePointer", { worldModelId: WORLD, pointerHash: DIGEST })],
  [record("feature-mappings/candidate-sets"), (document, { projectId, storage }) => verifyFeatureMappingCandidateSet(document, projectId, storage)],
  [
    record("feature-mappings/review-decisions"),
    (document, owner) =>
      verifyFeatureMappingReviewDecision(document, sibling(owner, "feature-mappings/candidate-sets", document.candidateSetId), owner.projectId, owner.storage),
  ],
  [record("conformance/findings"), (document) => intact(document, "ConformanceFindingCandidate", "finding")],
  [record("conformance/dispositions"), (document) => intact(document, "ConformanceDispositionReceipt", "disposition")],
  [record("conformance/resolutions"), (document) => intact(document, "ConformanceResolutionCandidate", "resolution")],
  [/^graph-projection\/arcadedb\/current\.json$/, (document) => plain(document, "ArcadeDbGraphProjectionActivationPointer", { pointerHash: DIGEST })],
  [record("graph-projection/arcadedb/activations"), (document, { storage }) => verifyArcadeDbGraphProjectionActivation(document, storage)],
  [record("graph-projection/arcadedb/conformance"), (document, { storage }) => verifyGraphProjectionConformanceReport(document, storage)],
  [/^graph-projection\/arcadedb\/topology\/current\.json$/, (document) => plain(document, "ArcadeDbGraphTopologyActivationPointer", { pointerHash: DIGEST })],
  [record("graph-projection/arcadedb/topology/activations"), (document, { storage }) => verifyArcadeDbGraphTopologyActivation(document, storage)],
  [
    /^graph-projection\/arcadedb\/sync\/current\.json$/,
    (document) => plain(document, "ArcadeDbIncrementalSyncReceiptPointer", { targetGraphSnapshotId: /^graph-snapshot-[a-f0-9]{24}$/, pointerHash: DIGEST }),
  ],
  [record("graph-projection/arcadedb/sync/receipts"), (document) => verifyArcadeDbIncrementalSyncReceipt(document)],
  [/^refresh\/triggers\/current\.json$/, (document) => plain(document, "RefreshTriggerPointer", { worldModelId: WORLD, triggerPointerHash: DIGEST })],
  [record("refresh/triggers/batches"), (document, { storage }) => verifyRefreshTriggerBatch(document, storage)],
  [record("refresh/triggers/deliveries"), (document, { storage }) => verifyRefreshTriggerDelivery(document, storage)],
  // The boundary, its receipt and its commit are one record in three files.
  [
    /^onboarding\/historical-boundaries\/historical-boundary-[a-f0-9]{24}\/(?:boundary|receipt|commit)\.json$/,
    (document, owner) => historicalApplication(owner),
  ],
];

// True when the file is a record of one of these families and its reader
// accepts it; false when it is none of them. A record its reader does not
// accept throws, which stops the collection.
export function verifySnapshotRecordRoot(relative, document, owner) {
  const name = path.posix.basename(relative, ".json");
  if (record("onboarding/candidate-sets").test(relative)) {
    // A candidate set from before the current format is kept as bytes behind a
    // historical boundary: only the boundary's own digest is checked.
    if (historicalEntryForPath(historicalApplication(owner), relativeProjectArtifact(owner.storage, relative), "historical-candidate-set")) return true;
    intact(document, "OnboardingCandidateSet", "candidateSet");
    if (document.candidateSetId !== name) failure("INVALID_GC_RECORD_ROOT");
    return true;
  }
  const family = FAMILIES.find(([pattern]) => pattern.test(relative));
  if (!family) return false;
  family[1](document, owner);
  // A record under another record's name would be read as that other record. An
  // application basis carries the name of the review it belongs to.
  if (/-[a-f0-9]{24}$/.test(name) && !relative.startsWith("document-changes/application-bases/") && !Object.values(document).includes(name))
    failure("INVALID_GC_RECORD_ROOT");
  return true;
}
