// Every folder Lode writes under a Project's storage folder, and what storage
// GC does with the files in it. One table, so that a new folder is a decision
// someone makes here and not a surprise for a Project that already has one: a
// folder this table does not list stops the whole collection.
//
//   "records"  Lode's own records. Each file is checked by the reader of its
//              family and every snapshot it names is kept. A file that reader
//              does not accept stops the collection.
//   "text"     Files with no field for a snapshot. They are not checked, and
//              they never stop the collection. A snapshot id that stands in one
//              all the same (in a rationale, in a copied record) is kept.
//   "lock"     A writer's lock. Its owner may be at work, so a lock that is not
//              empty stops the collection.
//   "backend"  The git snapshot store and the bundle store, which have their
//              own readers.
//   "skip"     Never opened: coordination of GC itself, and the mailbox.
//
// <name> stands for a folder name of that form.
const FORMS = Object.freeze({
  "<session>": "session-[a-f0-9-]{36}",
  "<run>": "run-[0-9]+-[a-f0-9]{6}",
  "<boundary>": "historical-boundary-[a-f0-9]{24}",
  "<request>": "user-decision-[a-f0-9]{24}",
  "<authorization>": "execution-authorization-[a-f0-9]{24}",
  // A record folder an interrupted write left behind under its staging name.
  "<unfinished>": "\\.execution-authorization-[a-f0-9]{24}\\.[a-f0-9-]{36}\\.tmp",
  "<import>": "project-bundle-[a-f0-9]{24}",
  "<imported request>": "user-decision-[a-f0-9]{24}(?:-[0-9]+)?",
  "<project>": "(?:lode|head)-[a-f0-9]{20}",
  // What the document publication keeps for a Session or for the Project, and
  // its own locks: a publication reads no snapshot, so it may go on meanwhile.
  "<publication records>":
    "(?:attempts|current|outcomes|paged-search|poll|prepared|progress|receipts|recovered|search|selections|terminal|tree|value-chunks|values|(?:configuration|selection)\\.lock|(?:selection-)?locks(?:/[^/]+\\.lock)?)",
  "<staging>": "writer\\.lock\\.[^/]+\\.staging",
  // Pages people read and may sort into folders of their own.
  "<page folders>": "[^/]+(?:/[^/]+)*",
});

export const SNAPSHOT_STORE_FOLDERS = Object.freeze([
  ["", "records"],
  [".operations", "lock"],
  [".snapshot-gc", "skip"],
  ["change-sets", "records"],
  ["change-sets/impact-candidate-sets", "records"],
  ["change-sets/impact-review-decisions", "records"],
  ["change-sets/records", "records"],
  ["change-sets/vcs-evidence", "records"],
  ["conformance", "records"],
  ["conformance/dispositions", "records"],
  ["conformance/findings", "records"],
  ["conformance/resolutions", "records"],
  ["context", "records"],
  ["context/capsules", "records"],
  ["context/product-graph", "records"],
  ["context/product-graph/build", "records"],
  ["context/product-graph/승인", "records"],
  ["context/product-graph/확인", "records"],
  ["context/product-graph/실행 기록", "records"],
  ["context/product-graph/유저플로우 기획서", "records"],
  ["context/product-graph/화면설계서", "records"],
  ["document-changes", "records"],
  ["document-changes/application-bases", "records"],
  ["document-changes/applications", "records"],
  ["document-changes/candidate-sets", "records"],
  ["document-changes/product-model-revisions", "text"],
  ["document-changes/review-decisions", "records"],
  ["document-projection", "records"],
  ["document-projection/markdown", "records"],
  ["document-projection/markdown/snapshots", "records"],
  ["document-projection/post-refresh", "records"],
  ["document-projection/post-refresh/policies", "records"],
  ["document-projection/post-refresh/receipts", "records"],
  ["document-projection/project", "text"],
  ["document-projection/project/<project>", "text"],
  ["document-projection/project/<project>/<publication records>", "text"],
  ["document-projection/work", "text"],
  ["document-projection/work/<session>", "text"],
  ["document-projection/work/<session>/<publication records>", "text"],
  ["feature-mappings", "records"],
  ["feature-mappings/candidate-sets", "records"],
  ["feature-mappings/review-decisions", "records"],
  ["generated", "records"],
  ["generated/knowledge", "text"],
  ["generated/knowledge/<page folders>", "text"],
  ["graph-discovery", "records"],
  ["graph-projection", "records"],
  ["graph-projection/arcadedb", "records"],
  ["graph-projection/arcadedb/activations", "records"],
  ["graph-projection/arcadedb/conformance", "records"],
  ["graph-projection/arcadedb/database-lifecycle", "text"],
  ["graph-projection/arcadedb/database-lifecycle/audits", "text"],
  ["graph-projection/arcadedb/database-lifecycle/receipts", "text"],
  ["graph-projection/arcadedb/sync", "records"],
  ["graph-projection/arcadedb/sync/receipts", "records"],
  ["graph-projection/arcadedb/topology", "records"],
  ["graph-projection/arcadedb/topology/activations", "records"],
  ["graph-projection/snapshots", "records"],
  ["instructions", "records"],
  ["lineage", "records"],
  ["lineage/execution-contracts", "records"],
  ["lineage/result-packets", "records"],
  ["lineage/review-decisions", "records"],
  ["lineage/whole-plans", "records"],
  ["messaging", "skip"],
  ["observations", "records"],
  ["observations/derived", "records"],
  ["observations/descriptors", "records"],
  ["observations/receipts", "records"],
  ["observations/records", "records"],
  ["observations/records/by-source-key", "records"],
  ["observations/source-bundles", "records"],
  ["onboarding", "records"],
  ["onboarding/candidate-sets", "records"],
  ["onboarding/historical-boundaries", "records"],
  ["onboarding/historical-boundaries/<boundary>", "records"],
  ["onboarding/historical-continuity", "text"],
  ["onboarding/product-model-revisions", "text"],
  ["onboarding/recovery-custody", "text"],
  ["onboarding/review-decisions", "text"],
  ["onboarding/storage-selections", "records"],
  ["product-operations", "text"],
  ["product-operations/feature-candidates", "text"],
  ["product-operations/hypotheses", "text"],
  ["product-operations/initiative-candidates", "text"],
  ["product-operations/initiative-reviews", "text"],
  ["product-operations/outcome-observations", "text"],
  ["product-operations/reviewed-initiatives", "text"],
  ["product-operations/signals", "text"],
  ["product-policy", "text"],
  ["product-policy/candidates", "text"],
  ["product-policy/review-decisions", "text"],
  ["project-direction", "text"],
  ["project-direction/revisions", "text"],
  ["project-location", "text"],
  ["project-location/byte-repairs", "text"],
  ["project-location/byte-repairs/intents", "text"],
  ["project-location/copies", "text"],
  ["project-location/copy-originals", "text"],
  ["project-location/history", "text"],
  ["project-location/portable", "text"],
  ["project-location/portable-bundles", "text"],
  ["refresh", "records"],
  ["refresh/receipts", "records"],
  ["refresh/requests", "records"],
  ["refresh/retention-releases", "records"],
  ["refresh/triggers", "records"],
  ["refresh/triggers/batches", "records"],
  ["refresh/triggers/deliveries", "records"],
  ["refresh/writer.lock", "lock"],
  ["refresh/<staging>", "lock"],
  ["release-observations", "text"],
  ["release-observations/branch-states", "text"],
  ["release-observations/deployment-results", "text"],
  ["release-observations/releases", "text"],
  ["roles", "records"],
  ["runtime", "text"],
  ["runtime/execution-authorizations", "text"],
  ["runtime/execution-leases", "text"],
  ["runtime/execution-leases/<authorization>", "text"],
  ["runtime/execution-leases/<authorization>/owner.lock", "lock"],
  ["runtime/invocations", "text"],
  ["runtime/invocations/<authorization>", "text"],
  ["runtime/invocations/<unfinished>", "text"],
  ["runtime/worker-dispatches", "text"],
  ["runtime/worker-integrations", "text"],
  ["runtime/worker-members", "text"],
  ["runtime/worker-waves", "text"],
  ["sessions", "records"],
  ["sessions/by-id", "records"],
  ["sessions/by-id/<session>", "records"],
  ["sessions/by-id/<session>/compaction", "text"],
  ["sessions/by-id/<session>/compaction/consumptions", "text"],
  ["sessions/by-id/<session>/compaction/epochs", "text"],
  ["sessions/by-id/<session>/imports", "text"],
  ["sessions/by-id/<session>/imports/<import>", "text"],
  ["sessions/by-id/<session>/imports/<import>/memory", "text"],
  ["sessions/by-id/<session>/imports/<import>/originals", "text"],
  ["sessions/by-id/<session>/imports/<import>/user-decisions", "text"],
  ["sessions/by-id/<session>/imports/<import>/user-decisions/<imported request>", "text"],
  ["sessions/by-id/<session>/imports/owners", "text"],
  ["sessions/by-id/<session>/imports/run-owners", "text"],
  ["sessions/by-id/<session>/ledger", "records"],
  ["sessions/by-id/<session>/work-evidence", "records"],
  ["sessions/compaction", "text"],
  ["sessions/compaction/consumptions", "text"],
  ["sessions/compaction/epochs", "text"],
  ["sessions/imports", "text"],
  ["sessions/imports/<import>", "text"],
  ["sessions/imports/<import>/memory", "text"],
  ["sessions/imports/<import>/originals", "text"],
  ["sessions/imports/<import>/user-decisions", "text"],
  ["sessions/imports/<import>/user-decisions/<imported request>", "text"],
  ["sessions/imports/owners", "text"],
  ["sessions/imports/run-owners", "text"],
  ["sessions/integrations", "text"],
  ["sessions/integrations/requests", "text"],
  ["sessions/ledger", "records"],
  ["sessions/records", "records"],
  ["sessions/runs", "records"],
  ["sessions/runs/<run>", "records"],
  ["sessions/work-evidence", "records"],
  ["snapshot-bundles", "backend"],
  ["snapshot-objects.git", "backend"],
  ["user-decisions", "text"],
  ["user-decisions/<request>", "text"],
  ["world-model", "records"],
  ["world-model/snapshots", "records"],
]);

// The files that stand directly in the storage folder, by the same words. Any
// other file there stops the collection.
export const SNAPSHOT_STORE_ROOT_FILES = Object.freeze({
  ".gitignore": "text",
  "memory.md": "text",
  "project.json": "records",
});

const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const COMPILED = SNAPSHOT_STORE_FOLDERS.map(([folder, use]) => [
  new RegExp(
    "^" +
      folder
        .split("/")
        .map((part) => FORMS[part] || escaped(part))
        .join("/") +
      "$",
  ),
  use,
]);

// What storage GC does with this folder (relative to the storage folder), or
// null for a folder nobody has decided about.
export function snapshotStoreFolderUse(relative) {
  const name = String(relative || "")
    .replaceAll("\\", "/")
    .normalize("NFC");
  return COMPILED.find(([pattern]) => pattern.test(name))?.[1] || null;
}

const lost = (missing) =>
  `It names ${missing || "a snapshot or a record"}, which is not there. Restore the missing file from a backup, or keep everything as it is.`;
const CHANGED = "Its content is not what Lode wrote, so what it names cannot be trusted. Restore it from a backup.";

// What a person can do about one thing that stopped the collection.
export function snapshotStoreIssueNextStep({ path: file, reasonCode, missing }) {
  const name = String(file || "").replaceAll("\\", "/");
  if (reasonCode === "TYPED_BACKEND_OBSERVATION_REQUIRED") return null;
  if (/\/project-location\/pending\.json$/.test(name))
    return "A move, a copy or an import of this Project has not finished. Run that command again (resume or project-import), then the cleanup.";
  if (/\/(?:import-)?pending\.json$/.test(name)) return "An import into this Session has not finished. Run the same project-import again, then the cleanup.";
  if (/\/execution-leases\/[^/]+\/owner\.lock$/.test(name))
    return "A run of an older Lode version left this lock. When that run has ended, delete this folder.";
  if (reasonCode === "ACTIVE_OR_UNKNOWN_WRITER")
    return /\/refresh\//.test(name)
      ? "A refresh is running, or one ended without finishing. Wait for it. If none is running, run world-refresh: it clears what was left."
      : "A Lode program is writing, or one ended without finishing. Wait for it. If none is running, run the interrupted command again: it clears its own lock.";
  if (/\/\.[^/]+\.(?:tmp|part|staging)$/.test(name)) return "An interrupted write left this file. When no Lode program works in this Project, delete it.";
  if (["UNSUPPORTED_GC_STORAGE_DIRECTORY", "UNSUPPORTED_GC_REFERENCE_ROOT", "UNSUPPORTED_GC_ROOT_SCHEMA", "UNSUPPORTED_GC_SOURCE_SCHEMA"].includes(reasonCode))
    return "This Lode version does not know it. If a newer version wrote it, run the cleanup with that version. If you put it there, move it out of this folder.";
  if (reasonCode === "STORAGE_VERSION_MISMATCH") return "A newer Lode version wrote this Project. Run the cleanup with that version.";
  if (reasonCode === "UNSAFE_GC_STORAGE_ENTRY") return "It is a link, or a file with a second name elsewhere. Replace it with a plain file or folder.";
  if (/(?:_LIMIT|INVENTORY_INCOMPLETE|ENTRY_TOO_LARGE)$/.test(reasonCode))
    return "The storage folder is larger than the cleanup can read (50,000 files, 1 GiB in all). This version cannot clean it.";
  if (reasonCode === "GC_INVENTORY_DRIFT") return "It changed while it was read. Run the cleanup again.";
  if (/^E[A-Z]+$/.test(reasonCode) || reasonCode === "GC_INVENTORY_UNREADABLE")
    return "It could not be read. Close the programs that may hold it, check who may read it, and run the cleanup again.";
  if (/(?:REFERENCE_UNAVAILABLE|HASH_UNAVAILABLE|_MISSING)$/.test(reasonCode)) return lost(missing);
  return CHANGED;
}
