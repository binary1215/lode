import { inspectPhysicalStorage, summarizeObservedStorageFiles, mergePhysicalStorageObservations } from "./snapshot-storage-accounting.mjs";
import fs from "node:fs";
import path from "node:path";
import { readGraphProject, safeGraphFile } from "./discovery-index.mjs";
import {
  beginSnapshotCollection,
  withSnapshotCollectionUnlink,
  finishSnapshotCollection,
  snapshotCollectionCancelled,
} from "./snapshot-reference-lifetime.mjs";
import {
  buildSnapshotDeletionClosure,
  countSnapshotFiles,
  classifyGcStorePath,
  observeSnapshotRetentionClosure,
  snapshotFileIdentity,
  sameSnapshotFileIdentity,
} from "./snapshot-deletion-closure.mjs";
import { snapshotStoreIssueNextStep } from "./snapshot-store-folders.mjs";
import { qualifySnapshotFileSystem } from "./snapshot-filesystem.mjs";
import { sha256Hex as sha } from "../core/digest.mjs";
import { describeSnapshotRetention, resolveSnapshotRetentionPolicy } from "./snapshot-retention-policy.mjs";
import { planRetentionReleases, readRetentionReleases, writeRetentionRelease } from "./snapshot-retention-releases.mjs";

// References from history to snapshots an earlier windowed apply released: a
// count, the dates, and the first few, so a reader sees "released by retention
// on <date>" instead of a missing snapshot.
// Two headings: history that names a released snapshot, and other records
// (a Capsule, a checkpoint, Session work, a decision) that name one. Both are
// reported on every run and neither blocks GC.
function releasedReferenceSummary(references) {
  const heading = (items, meaning) => {
    if (!items.length) return null;
    return {
      count: items.length,
      snapshots: new Set(items.map((item) => item.id)).size,
      releasedOn: [...new Set(items.map((item) => item.releasedAt))].sort(),
      meaning,
      entries: items.slice(0, 50).map(({ kind, ...item }) => item),
    };
  };
  const history = heading(
    references.filter((item) => item.kind !== "released-in-record"),
    "history names these snapshots; retention released them on the dates given; they are not missing",
  );
  const records = heading(
    references.filter((item) => item.kind === "released-in-record"),
    "records that name a snapshot retention released: the snapshot is gone and a pin cannot bring it back; reported, not blocking",
  );
  return { ...(history ? { releasedReferences: history } : {}), ...(records ? { recordsNamingReleased: records } : {}) };
}

// Dry-run remains zero-write and observational. Explicit apply separately
// verifies the supported typed closure under cooperative publisher lifetimes.
export const SNAPSHOT_GC_UNCOVERED_WRITERS = Object.freeze([]);
const MAX_FILES = 50_000;
// Each thing that stops a collection, with what a person can do about it.
const withNextStep = (item) => {
  const nextStep = snapshotStoreIssueNextStep(item);
  return nextStep ? { ...item, nextStep } : item;
};

export function inspectSnapshotGarbageCollection({ root = ".", apply = false, retention = null } = {}) {
  if (typeof apply !== "boolean") throw new Error("apply must be a boolean.");
  const owner = readGraphProject(root),
    projectRoot = owner.projectRoot,
    storage = owner.storage;
  if (!owner.project) throw Object.assign(new Error("Project is not initialized."), { code: "NOT_INITIALIZED" });
  const prefix = storage.directory,
    issues = [];
  const physicalRows = [],
    physicalParts = [],
    physicalIssues = [];
  let count = 0,
    stopped = false;
  const deferredBackends = [];
  const issue = (relative, reasonCode) => issues.push({ path: relative, reasonCode });
  // Whether the git snapshot store has a ref for this id, read from its ref
  // files without running git (a loose ref or a packed-refs line). Unreadable
  // ref files count as "may hold it": the apply opens the store and decides.
  let packedSnapshotRefs = null;
  const gitStoreNamesSnapshot = (id) => {
    if (!deferredBackends.includes(prefix + "/snapshot-objects.git") || !/^[a-z][a-z0-9-]{0,127}$/.test(id)) return false;
    const gitDirectory = path.join(projectRoot, prefix, "snapshot-objects.git");
    try {
      if (fs.lstatSync(path.join(gitDirectory, "refs", "lode-snapshots", id), { throwIfNoEntry: false })?.isFile()) return true;
      if (packedSnapshotRefs === null) {
        const packed = path.join(gitDirectory, "packed-refs");
        const stat = fs.lstatSync(packed, { throwIfNoEntry: false });
        packedSnapshotRefs = new Set();
        if (stat?.isFile())
          for (const line of fs.readFileSync(packed, "utf8").split("\n")) {
            const match = / refs\/lode-snapshots\/(\S+)$/.exec(line.trim());
            if (match) packedSnapshotRefs.add(match[1]);
          }
      }
      return packedSnapshotRefs.has(id);
    } catch {
      return true;
    }
  };
  // What retention released earlier, from the verified release records. A
  // record that cannot be used is an issue and excuses nothing. Without records
  // the walk keeps nothing extra.
  const releases = readRetentionReleases({ root: projectRoot, storage, projectId: owner.project.projectId });
  // How many bytes stand where, by name and size only. What the files say is
  // read once, by the apply's own readers below.
  function walk(relative) {
    let file, stat;
    try {
      file = safeGraphFile(projectRoot, relative);
      stat = fs.lstatSync(file);
    } catch (error) {
      physicalIssues.push({ path: relative, reasonCode: error.code || "PHYSICAL_ENTRY_UNAVAILABLE" });
      return;
    }
    // Release records have their own reader, which knows the hard-link pair an
    // interrupted create can leave; they are never roots here.
    if (!stat.isDirectory() && !stat.isSymbolicLink() && relative.startsWith(prefix + "/refresh/retention-releases/")) {
      physicalRows.push({ relative: relative.slice(prefix.length + 1), bytes: stat.size });
      return;
    }
    if (stat.isSymbolicLink() || (!stat.isDirectory() && (!stat.isFile() || stat.nlink !== 1))) {
      physicalIssues.push({ path: relative, reasonCode: "UNSAFE_PHYSICAL_ENTRY_EXCLUDED" });
      return;
    }
    if (stat.isDirectory()) {
      if (relative === prefix + "/.snapshot-gc") {
        physicalIssues.push({ path: relative, reasonCode: "TRANSIENT_COORDINATION_EXCLUDED" });
        return;
      }
      if (relative === prefix + "/snapshot-objects.git" || relative === prefix + "/snapshot-bundles") {
        deferredBackends.push(relative);
        physicalParts.push(inspectPhysicalStorage({ root: projectRoot, storage, relativePaths: [relative.slice(prefix.length + 1)] }));
        issue(relative, "TYPED_BACKEND_OBSERVATION_REQUIRED");
        return;
      }
      // The apply's inventory rules: a folder the apply does not enter (a lock,
      // a mailbox, a folder of the user's own, an unsupported folder) is not
      // entered here either. Its bytes are outside this count, and said so.
      const kind = classifyGcStorePath(relative.slice(prefix.length + 1), { directory: true });
      if (kind === "lock") {
        if (fs.readdirSync(file).length) physicalIssues.push({ path: relative, reasonCode: "TRANSIENT_COORDINATION_EXCLUDED" });
        return;
      }
      if (kind !== "walk") {
        physicalIssues.push({ path: relative, reasonCode: "NOT_INVENTORIED_BY_STORAGE_GC" });
        return;
      }
      for (const name of fs.readdirSync(file).sort()) {
        if (stopped) break;
        walk(relative + "/" + name);
      }
      return;
    }
    if (++count > MAX_FILES) {
      stopped = true;
      physicalIssues.push({ path: relative, reasonCode: "PHYSICAL_OBSERVATION_LIMIT" });
      return;
    }
    physicalRows.push({ relative: relative.slice(prefix.length + 1), bytes: stat.size });
  }
  walk(prefix);
  const retentionPolicy = resolveSnapshotRetentionPolicy({ root: owner.projectRoot, storage: owner.storage, override: retention });
  // With a window or without one, the preview runs the apply's own walk, root
  // readers and selection (minus the git snapshot store and the bundle store,
  // which it does not open). So it names the files the apply would delete from
  // what it can see, and it stops at what the apply would stop at, with the
  // same path and code.
  let observed,
    unopened = null;
  try {
    observed = observeSnapshotRetentionClosure({ root: projectRoot, retention, gitStoreNamesSnapshot, deferredBackends });
  } catch (error) {
    observed = {
      snapshots: [],
      retained: new Set(),
      observedReasons: new Map(),
      issues: [{ path: prefix, reasonCode: error.code || "GC_INVENTORY_UNREADABLE" }],
      omittedIssues: 0,
      releaseRules: new Map(),
      releasedReferences: [],
      entries: [],
      decodedBytes: 0,
    };
    unopened = observed.issues[0].reasonCode;
  }
  const { snapshots, observedReasons: reasons, releasedReferences } = observed;
  issues.push(...observed.issues);
  const observedUnreferenced = snapshots.filter((item) => !reasons.has(item.path));
  const typedBackendDeferred = deferredBackends.length > 0 && issues.every((item) => item.reasonCode === "TYPED_BACKEND_OBSERVATION_REQUIRED");
  const nextAction = typedBackendDeferred
    ? "Dry-run did not open snapshot-objects.git or snapshot-bundles, so it cannot certify deletions from those backends. Run storage-gc --apply. That reads them. gc_applied with applyPerformed false means the typed closure kept every referenced snapshot."
    : null;
  // D5: when the dry run already knows apply would refuse, it names nothing as
  // reclaimable, and gives the status (applyStatus) and the code of the apply.
  const applyWouldRefuse = observed.issues.length > 0;
  const refusalCode = applyWouldRefuse
    ? unopened ||
      observed.issues.find((item) => ["STORAGE_VERSION_MISMATCH", "INVALID_READER_REQUIREMENTS"].includes(item.reasonCode))?.reasonCode ||
      "SNAPSHOT_GC_REFERENCE_COVERAGE_INCOMPLETE"
    : null;
  const candidatePaths = new Set(applyWouldRefuse ? [] : snapshots.filter((row) => !observed.retained.has(row.path)).map((row) => row.path));
  const rows = snapshots.map((item) => {
    const reclaim = candidatePaths.has(item.path);
    return {
      id: item.id,
      path: item.path,
      bytes: item.bytes,
      sha256: item.sha256,
      observedReference: reasons.get(item.path) || null,
      disposition: reclaim ? "reclaim" : "retain",
      reasonCode: reclaim
        ? observed.releaseRules.get(item.path) === "outside-retention-window"
          ? "RETENTION_WINDOW_RELEASED"
          : "NOT_REFERENCED"
        : applyWouldRefuse
          ? "INCOMPLETE_REFERENCE_COVERAGE"
          : "RETAINED_REFERENCE_CLOSURE",
    };
  });
  const reclaimable = rows.filter((item) => item.disposition === "reclaim");
  // Every snapshot file on disk, also one that was not read or not accepted.
  const stored = countSnapshotFiles({ root: projectRoot, storage });
  return {
    kind: "SnapshotStorageInspection",
    authorityPlane: "P4",
    persisted: false,
    projectId: owner.project.projectId,
    // A preview is a dry run whatever it finds. applyStatus, code and the
    // issues are the answer the apply would give.
    status: apply ? "gc_apply_unavailable_preserved" : "gc_dry_run",
    requestedApply: apply,
    ...(apply ? (typedBackendDeferred ? {} : { code: "SNAPSHOT_GC_APPLY_UNAVAILABLE" }) : refusalCode ? { code: refusalCode } : {}),
    applyStatus: applyWouldRefuse ? "gc_preserved" : "gc_applied",
    applyAvailable: !applyWouldRefuse,
    ...(nextAction ? { nextAction } : {}),
    applyPerformed: false,
    deletedCount: 0,
    reclaimedBytes: 0,
    reclaimableBytes: reclaimable.reduce((n, item) => n + item.bytes, 0),
    retention: {
      ...describeSnapshotRetention(retentionPolicy),
      reclaimableSnapshots: reclaimable.length,
      released: reclaimable.map((item) => ({ id: item.id, path: item.path, bytes: item.bytes, rule: observed.releaseRules.get(item.path) || "unreferenced" })),
      releaseRecords: releases.records.length,
      ...(releases.staging.length ? { releaseStaging: releases.staging } : {}),
      ...releasedReferenceSummary(releasedReferences),
      // What only the apply checks; the preview says so instead of implying it.
      checksNotMade: ["filesystem qualification", "an active storage GC elsewhere"],
      ...(deferredBackends.length
        ? { unseenBackends: deferredBackends, note: "snapshots stored in these backends were not read; the apply reads them and may keep more" }
        : {}),
    },
    physicalStorage: mergePhysicalStorageObservations([
      summarizeObservedStorageFiles(physicalRows, { complete: !stopped && !physicalIssues.length, issues: physicalIssues }),
      ...physicalParts,
    ]),
    storedBytesScope: "whole-or-composition-snapshot-files-only",
    snapshotCount: stored.count,
    storedBytes: stored.bytes,
    retainedCount: stored.count === null ? null : stored.count - reclaimable.length,
    // null: nothing was read, so nobody knows what is referenced.
    observedUnreferencedCount: unopened ? null : observedUnreferenced.length,
    observedUnreferencedBytes: unopened ? null : observedUnreferenced.reduce((n, item) => n + item.bytes, 0),
    interpretation: retentionPolicy.preserveAllHistory
      ? "Retention is off: rows marked reclaim are the snapshot files no record and no kept snapshot names, which --apply would delete. Every retained reference and its ancestry is preserved. No age or last-N deletion. This inspection does not delete."
      : "A retention window is in force: rows marked reclaim are the snapshot files --apply with the same window would delete. Current pointers and what they name, decision and record pins, snapshots named by hash, snapshots without a trustworthy time and the window stay. Source texts, Canon and Session records are not snapshot files and are not deleted. This inspection does not delete.",
    basis: {
      digest: sha(JSON.stringify(observed.entries.map(({ path: file, bytes, sha256 }) => ({ path: file, bytes, sha256 })))),
      readConsistency: "observed-sequence-not-atomic-filesystem-snapshot",
      scannedFiles: count,
      bytesRead: observed.decodedBytes,
    },
    backendInspection: { mode: "synchronous-file-observation", deferredBackends, authority: "no-deletion-certificate" },
    coverage: {
      scanComplete: !stopped && issues.length === 0,
      referenceValidity: applyWouldRefuse ? "incomplete-preserved" : "typed-supported-root-closure-without-unopened-backends",
      writerCoverage: "not-certified-by-zero-write-inspection",
      issues: issues.slice(0, 200).map(withNextStep),
      omittedIssues: Math.max(0, issues.length - 200) + (observed.omittedIssues || 0),
    },
    snapshots: rows.slice(0, 200),
    omittedSnapshots: stored.count === null ? null : Math.max(0, stored.count - Math.min(200, rows.length)),
    uncoveredWriters: SNAPSHOT_GC_UNCOVERED_WRITERS,
    ordinaryWorkBlocked: false,
    instructionAuthority: false,
    recoveryAuthority: false,
    executionAuthority: false,
  };
}

// Explicit asynchronous effect, separate from the unchanged zero-write
// inspection. A diagnostic string scan is never its deletion certificate.
// maxReleaseEntries: entries per release record (tests use a small value to see
// an apply write several records). driveAnswerWaitMs: how long Windows may take to name
// the kind of drive (a test uses a short one).
export async function applySnapshotGarbageCollection({
  root = ".",
  signal,
  onProcess,
  retention = null,
  maxReleaseEntries = undefined,
  driveAnswerWaitMs = undefined,
} = {}) {
  // Inventory and reclaim are not one deadline. A single clock made a large
  // store abort before any unreachable byte was deleted. Each plain Git
  // command keeps its own bound; the supervised pack step has no clock of its
  // own and stops on cancellation. Admission covers one unlink, not the walk.
  const owner = readGraphProject(root);
  const result = {
    kind: "SnapshotStorageInspection",
    authorityPlane: "P4",
    persisted: false,
    projectId: owner.project?.projectId,
    requestedApply: true,
    status: "gc_preserved",
    applyAvailable: false,
    applyPerformed: false,
    deletedCount: 0,
    reclaimedBytes: 0,
    deleted: [],
    failed: [],
    preserved: [],
    deferred: [],
    retiredRefs: [],
    retiredRefCount: 0,
    deletedDomainBundles: 0,
    deletedObjectFiles: 0,
    deletedSourceBundles: 0,
    writtenPackBytes: 0,
    publishedPackBytes: 0,
    ordinaryWorkBlocked: false,
    instructionAuthority: false,
    recoveryAuthority: false,
    executionAuthority: false,
    support: "cooperating-current-local-entrypoints; not universal old/raw/shared-host exclusion",
    physicalScope: "verified orphan whole World/Graph files, private loose Git refs/objects and domain fragments; source/canonical originals retained",
  };
  // Which retention is in force, known before anything else, so a refused or
  // cancelled apply still says whether it was off or a window.
  try {
    if (owner.project)
      result.retention = describeSnapshotRetention(resolveSnapshotRetentionPolicy({ root: owner.projectRoot, storage: owner.storage, override: retention }));
  } catch {
    // The policy reader never throws for a bad file; an unreadable store is reported below.
  }
  if (signal?.aborted) return { ...result, code: "SNAPSHOT_GC_CANCELLED" };
  try {
    const { inspectStorageReaderCompatibility } = await import("./snapshot-storage-compatibility.mjs");
    const { verifyWorldModelPointerOriginal } = await import("./world-model.mjs");
    const { verifyGraphProjectionPointer } = await import("./graph-projection-adapter.mjs");
    const compatibility = inspectStorageReaderCompatibility({
      root: owner.projectRoot,
      storage: owner.storage,
      verifyWorldPointer: (pointer) => verifyWorldModelPointerOriginal(pointer, owner.project.projectId),
      verifyGraphPointer: (pointer) => verifyGraphProjectionPointer(pointer, null, owner.storage),
    });
    const mismatch = compatibility.layers.find((layer) => ["STORAGE_VERSION_MISMATCH", "INVALID_READER_REQUIREMENTS"].includes(layer.reasonCode));
    if (mismatch)
      return {
        ...result,
        code: mismatch.reasonCode,
        message: mismatch.message || mismatch.reasonCode,
        requiredVersion: mismatch.requiredVersion || null,
        installedVersion: mismatch.installedVersion || null,
      };
    // A pointer written before minimumReader existed is read as it is. GC does
    // not rewrite it: that write belongs under the writer lease, which the next
    // refresh holds when it records the missing fields.
  } catch (error) {
    if (error.code === "STORAGE_VERSION_MISMATCH") return { ...result, code: error.code, message: error.message };
  }
  const attempt = beginSnapshotCollection({ root, storage: owner.storage });
  if (attempt.status !== "active") return { ...result, status: attempt.status === "yielded" ? "gc_yielded" : "gc_preserved", code: attempt.reasonCode };
  let closure;
  try {
    result.filesystem = await qualifySnapshotFileSystem({ root: owner.projectRoot, signal, onProcess, waitMs: driveAnswerWaitMs });
    if (result.filesystem.status !== "qualified-local") {
      result.code = signal?.aborted ? "SNAPSHOT_GC_CANCELLED" : result.filesystem.reasonCode;
      if (!signal?.aborted && result.filesystem.message) result.message = result.filesystem.message;
      return result;
    }
    closure = await buildSnapshotDeletionClosure({
      root,
      signal,
      onProcess,
      deadline: null,
      collectionAttempt: attempt,
      shouldContinue: () => !signal?.aborted && !snapshotCollectionCancelled(attempt),
      retention,
    });
    result.coverage = {
      referenceValidity: closure.certified ? "typed-supported-root-closure" : "incomplete-preserved",
      backend: closure.backend,
      decodedInputBytes: closure.decodedBytes,
      retainedSummaryBytes: closure.summaryBytes,
      maxSummaryBytes: closure.maxSummaryBytes,
      issues: closure.issues.slice(0, 200).map(withNextStep),
      omittedIssues: closure.omittedIssues || 0,
    };
    if (closure.productGraphKept?.length) result.productGraphKept = closure.productGraphKept;
    result.basis = { digest: closure.basisDigest, readConsistency: "cooperative-lifetime-and-exact-file-identity" };
    result.snapshotCount = closure.snapshots.length;
    result.physicalStorage = summarizeObservedStorageFiles(
      [...closure.entries, ...closure.mixed.files.values()].map((row) => ({ relative: row.path.slice(owner.storage.directory.length + 1), bytes: row.bytes })),
      { complete: false, scope: "typed-closure-inventoried-files-before-cleanup", issues: [{ reasonCode: "COORDINATION_AND_NONINVENTORIED_FILES_EXCLUDED" }] },
    );
    result.storedBytesScope = "snapshot-files-plus-typed-backend-inventory-before-cleanup";
    result.storedBytes = closure.snapshots.reduce((sum, item) => sum + item.bytes, 0) + closure.mixed.storedBytes;
    if (!closure.certified) {
      result.code = signal?.aborted
        ? "SNAPSHOT_GC_CANCELLED"
        : closure.interrupted || snapshotCollectionCancelled(attempt)
          ? "SNAPSHOT_COLLECTION_INVALIDATED"
          : "SNAPSHOT_GC_REFERENCE_COVERAGE_INCOMPLETE";
      if (result.code === "SNAPSHOT_COLLECTION_INVALIDATED") result.status = "gc_yielded";
      return result;
    }
    withSnapshotCollectionUnlink(attempt, () => {});
    result.applyAvailable = true;
    // Under a window, record what this apply releases before anything is
    // unlinked. If the record cannot be written, nothing is deleted. A default
    // apply (no window) writes none.
    // Only what this apply will try to unlink: a git-stored snapshot whose refs
    // are packed is deferred, never listed.
    const toRelease = closure.candidates.filter((row) => row.backend !== "git" || closure.mixed.physicalEligible);
    if (closure.retentionPolicy && !closure.retentionPolicy.preserveAllHistory && toRelease.length) {
      try {
        const documents = planRetentionReleases({
          projectId: closure.owner.projectId,
          policy: closure.retentionPolicy,
          collectionAttemptId: "snapshot-collection-" + attempt.nonce,
          releasedAt: new Date().toISOString(),
          ...(maxReleaseEntries === undefined ? {} : { maxEntries: maxReleaseEntries }),
          released: toRelease.map((row) => ({
            id: row.id,
            hash: row.worldModelHash || row.graphSnapshotHash || null,
            identityIds: [row.id, ...(row.identityIds || [])],
            rule: closure.releaseRules?.get(row.path) || "unreferenced",
          })),
        });
        // One at a time, so a failure part way can name the records already on
        // disk. Those list snapshots that are still stored (nothing is unlinked
        // yet); a stored snapshot is always read as present.
        const written = [];
        try {
          for (const document of documents)
            written.push({
              path: writeRetentionRelease({ root: closure.owner.root, storage: closure.owner.storage, document }),
              releaseId: document.releaseId,
              releasedAt: document.releasedAt,
              count: document.released.length,
            });
        } catch (error) {
          if (written.length)
            result.retentionRelease = {
              records: written,
              writtenBeforeFailure: true,
              note: "these records were written before a later one failed; nothing was unlinked, so every snapshot they list is still stored and read as present",
            };
          throw error;
        }
        result.retentionRelease = {
          path: written[0].path,
          releaseId: written[0].releaseId,
          releasedAt: written[0].releasedAt,
          count: written.reduce((sum, item) => sum + item.count, 0),
          records: written,
        };
      } catch (error) {
        result.code = error.code || "RETENTION_RELEASE_WRITE_FAILED";
        result.status = "gc_preserved";
        result.applyAvailable = false;
        return result;
      }
    }
    // Under a window, Worlds before Graphs: history names both, and a World
    // names its Graph, so if an unlink fails or is cancelled part way what
    // remains is a Graph nothing current names, never a stored World whose Graph
    // is gone. Without a window the candidates are orphans nothing names, and
    // the order stays as it was.
    const windowedApply = closure.retentionPolicy && !closure.retentionPolicy.preserveAllHistory;
    const unlinkOrder = windowedApply
      ? [...closure.candidates].sort((left, right) => Number(right.id.startsWith("world-model-")) - Number(left.id.startsWith("world-model-")))
      : closure.candidates;
    for (const candidate of unlinkOrder) {
      if (signal?.aborted) {
        result.code = "SNAPSHOT_GC_CANCELLED";
        break;
      }
      try {
        if (candidate.backend === "git") {
          if (!closure.mixed.physicalEligible) {
            result.deferred.push({ path: candidate.path, code: "UNSUPPORTED_GC_PACKED_REFS" });
            continue;
          }
          const refFile = closure.mixed.retireRef(candidate, attempt);
          result.retiredRefs.push({ id: candidate.id, path: candidate.path, ref: candidate.ref, oid: candidate.oid });
          result.retiredRefCount++;
          closure.mixed.recordDelete(result, refFile, "git-ref");
          await new Promise((resolve) => setImmediate(resolve));
          continue;
        }
        // Expensive inventory/typed/hash work has completed outside admission.
        // Under cooperation a new publication permanently invalidates this
        // attempt, even if that operation has already finished (ABA).
        withSnapshotCollectionUnlink(attempt, () => {
          const safe = safeGraphFile(owner.projectRoot, candidate.path);
          const stat = fs.lstatSync(safe, { bigint: true });
          if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1n || !sameSnapshotFileIdentity(candidate.identity, snapshotFileIdentity(stat))) {
            throw Object.assign(new Error("Snapshot file identity changed."), { code: "SNAPSHOT_GC_CANDIDATE_DRIFT" });
          }
          fs.unlinkSync(safe);
        });
        result.deleted.push({ id: candidate.id, path: candidate.path, bytes: candidate.bytes, sha256: candidate.sha256 });
        result.deletedCount += 1;
        result.reclaimedBytes += candidate.bytes;
        result.applyPerformed = true;
        await new Promise((resolve) => setImmediate(resolve));
      } catch (error) {
        result.code = error.code || "SNAPSHOT_GC_DELETE_FAILED";
        result.failed.push({ path: candidate.path, code: result.code });
        break;
      }
    }
    if (!result.code) {
      const removed = new Set([...result.deleted.map((item) => item.path), ...result.retiredRefs.map((item) => item.path)]);
      await closure.mixed.reclaim({
        attempt,
        result,
        remainingSnapshots: closure.snapshots.filter((row) => !removed.has(row.path)),
        pinnedOids: closure.pinnedOids,
        pinnedPaths: closure.pinnedPaths,
      });
    }
    const retentionPolicy = closure.retentionPolicy || { keepCount: null, keepDays: null, source: "unresolved", preserveAllHistory: true };
    const deletedPaths = new Set([...result.deleted.map((item) => item.path), ...result.retiredRefs.map((item) => item.path)]);
    result.retention = {
      ...describeSnapshotRetention(retentionPolicy),
      referencedSnapshots: closure.retained.size,
      eligibleOrphanSnapshots: closure.candidates.length,
      releaseRecords: (closure.releaseRecords || []).length + (result.retentionRelease?.records.length || 0),
      ...(closure.releaseStaging?.length ? { releaseStaging: closure.releaseStaging } : {}),
      ...releasedReferenceSummary(closure.releasedReferences || []),
      // Each deleted snapshot and the rule it went under: no retained root
      // names it, or it is outside the window.
      released: closure.candidates
        .filter((row) => deletedPaths.has(row.path))
        .map((row) => ({
          id: row.id,
          path: row.path,
          bytes: row.bytes,
          rule: closure.releaseRules?.get(row.path) || "unreferenced",
        })),
    };
    result.status = result.code
      ? result.applyPerformed
        ? "gc_partial"
        : "gc_preserved"
      : result.deferred.length
        ? result.applyPerformed
          ? "gc_partial"
          : "gc_preserved"
        : "gc_applied";
    if (result.status === "gc_applied" && !result.applyPerformed)
      result.nextAction =
        "Typed closure certified the retained snapshots. Nothing unreachable was deleted. A dry run that names TYPED_BACKEND_OBSERVATION_REQUIRED has not opened snapshot-objects.git or snapshot-bundles; this apply did.";
    return result;
  } catch (error) {
    result.code = error.code || "SNAPSHOT_GC_FAILED";
    // Nothing was read, so the answer names the whole store, as the preview does.
    if (!closure)
      result.coverage = { referenceValidity: "incomplete-preserved", issues: [{ path: owner.storage.directory, reasonCode: result.code }].map(withNextStep) };
    if (error.nativeProcessCleanup) result.nativeProcessCleanup = error.nativeProcessCleanup;
    if (error.snapshotStagingCleanup) result.cleanup = { status: "owner-preserved", ...error.snapshotStagingCleanup };
    result.status = result.applyPerformed ? "gc_partial" : "gc_preserved";
    return result;
  } finally {
    if (closure) {
      const deleted = new Set([...result.deleted.map((item) => item.path), ...result.retiredRefs.map((item) => item.path)]);
      result.preserved = closure.snapshots
        .filter((item) => !deleted.has(item.path))
        .map((item) => ({
          id: item.id,
          path: item.path,
          reasonCode: closure.retained.has(item.path) ? "RETAINED_REFERENCE_CLOSURE" : result.code || "PRESERVED",
        }));
      result.retainedCount = result.preserved.length;
    }
    result.actualUnlinkedBytes = result.reclaimedBytes;
    result.netStorageBytes = result.reclaimedBytes - result.publishedPackBytes;
    try {
      finishSnapshotCollection(attempt);
    } catch (error) {
      result.cleanup = { status: "owner-preserved", code: error.code || "SNAPSHOT_GC_CLEANUP_FAILED" };
      result.code ??= result.cleanup.code;
      result.status = result.deletedCount ? "gc_partial" : "gc_preserved";
    }
  }
}
