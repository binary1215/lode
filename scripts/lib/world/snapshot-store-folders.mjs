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
  // its own locks: what a publication writes needs no snapshot, so it may go on meanwhile.
  "<publication records>":
    "(?:attempts|bindings|current|outcomes|paged-search|poll|prepared|progress|receipts|recovered|search|selections|terminal|tree|value-chunks|values|(?:configuration|selection)\\.lock|(?:selection-)?locks(?:/[^/]+\\.lock)?)",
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

// A role file of the Project's own: roles/<name>.md, with a name the worker
// dispatch accepts (worker/bounded-worker-dispatch.mjs, a higher layer; a test
// ties the two forms together).
export const ROLE_NAME = /^[a-z][a-z0-9-]{0,63}$/;
export const isRoleFile = (relative) => {
  const name = /^roles\/([^/]+)\.md$/.exec(relative)?.[1];
  return name !== undefined && ROLE_NAME.test(name);
};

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
  String(missing).startsWith("source-snapshot-")
    ? `It names ${missing}. That one has no file of its own: it stands in the World and the graph snapshot made from it, and neither is there. Restore one of them from a backup, or keep everything as it is.`
    : `It names ${missing || "a snapshot or a record"}, which is not there. Restore the missing file from a backup, or keep everything as it is.`;

// What a code says by itself, wherever it stands.
const UNREADABLE = "It could not be read. Close the programs that may hold it, check who may read it, and run the cleanup again.";
const DIFFERS =
  "It is not what Lode reads for this Project or Session, or it changed meanwhile. Run the cleanup again. If the answer stays the same, this version cannot clean the Project.";
export const BY_CODE = {
  SNAPSHOT_COLLECTION_INVALIDATED: "The cleanup was stopped, or it gave way to other Lode work, before it had read everything. Run it again.",
  SNAPSHOT_GC_CANCELLED: "The cleanup was stopped before it had read everything. Run it again.",
  SNAPSHOT_GIT_CANCELLED: "The cleanup was stopped before it had read everything. Run it again.",
  SNAPSHOT_GIT_TIMEOUT: "Git did not answer in time. Run the cleanup again when the computer has less to do.",
  GC_FILESYSTEM_IDENTITY_UNAVAILABLE:
    "This drive gives its files no lasting identity, so the cleanup cannot tell a file from its replacement. It does not run here.",
  GC_DEFAULT_SESSION_MISSING:
    "This Project has no default Session (sessions/current.json). After an import from a bundle that is so, and this version cannot clean the Project. Otherwise the file was lost: restore it from a backup.",
  STORAGE_VERSION_MISMATCH: "A newer Lode version wrote this Project. Run the cleanup with that version.",
  UNSAFE_GC_STORAGE_ENTRY:
    "It is a link, or a file that also has a second name. If a file named like it with .pending at the end is listed too, delete only that one when no Lode program works in this Project. Otherwise replace this one with a plain file or folder.",
  GC_INVENTORY_INCOMPLETE:
    "The store holds more than one cleanup reads: 50,000 files and folders, or 1 GiB in the files it checks. This version cannot clean it.",
  GC_REFERENCE_SUMMARY_LIMIT: "The files of the store name more snapshots and hashes than one cleanup can hold (64 MiB). This version cannot clean it.",
  OBSERVATION_STORE_LIMIT: "This file is larger than Lode reads for an observation (1 MiB, or 16 MiB for a source bundle).",
  UNKNOWN_OBSERVATION_DESCRIPTOR:
    "It names a descriptor in observations/descriptors that is missing or that Lode cannot use. Restore that descriptor from a backup, or keep everything as it is.",
  SNAPSHOT_STORAGE_LIMIT: "This, or something in it, is larger than Lode reads. This version cannot clean the Project.",
  GC_PROJECT_ROOT_DRIFT: DIFFERS,
  GC_SESSION_POINTER_DRIFT: DIFFERS,
  HISTORICAL_BYTE_REFERENCE_UNAVAILABLE:
    "It records the exact bytes of a stored file, and that file is gone or has changed since. Restore that file from a backup, or keep everything as it is.",
  GC_INVENTORY_UNREADABLE: UNREADABLE,
};

// What a person can do about one thing that stopped the collection. `path`
// starts with the storage folder.
export function snapshotStoreIssueNextStep({ path: file, reasonCode, missing }) {
  const name = String(file || "").replaceAll("\\", "/");
  const code = String(reasonCode || "");
  const inside = name.includes("/") ? name.slice(name.indexOf("/") + 1) : "";
  if (code === "TYPED_BACKEND_OBSERVATION_REQUIRED") return null;
  if (inside === "project-location/pending.json")
    return "A move, a copy or an import of this Project has not finished. Run that command again (resume or project-import), then the cleanup.";
  if (/^sessions\/(?:by-id\/[^/]+\/)?(?:import-pending|imports\/[^/]+\/pending)\.json$/.test(inside))
    return "An import into this Session has not finished. Run the same project-import again, then the cleanup.";
  if (/^runtime\/execution-leases\/[^/]+\/owner\.lock$/.test(inside))
    return "A run of an older Lode version left this lock. The owner.json in it names the process (pid) and when it started. If that process no longer runs on the computer it was started on, delete this folder.";
  if (code === "ACTIVE_OR_UNKNOWN_WRITER")
    return inside.startsWith("refresh/")
      ? "A refresh is running, or one ended without finishing. Wait for it. If none is running, run world-refresh: it clears what a refresh on this computer left. If that answers REFRESH_WRITER_BUSY, world-refresh-status says whether the lock is from another computer; delete the folder only when no computer refreshes this Project."
      : "A Lode program is writing, or one ended without finishing. Wait for it. If none is running, run the interrupted command again: it clears its own lock.";
  if (/(?:^|\/)\.[^/]+\.(?:tmp|part|staging)$/.test(inside) || (code === "UNSAFE_GC_STORAGE_ENTRY" && /\.json\.pending(?:--[a-f0-9-]{36})?$/.test(inside)))
    return "An interrupted write left this here. When no Lode program works in this Project, delete it.";
  if (inside.startsWith("roles/") && code.startsWith("UNSUPPORTED_GC_"))
    return "It stands with the role files, but it is none that Lode knows. A role file stands directly in roles and is named <name>.md: small letters, digits and hyphens, a letter first, 64 characters at most. If your workers use it, give it such a name.";
  if (Object.hasOwn(BY_CODE, code)) return BY_CODE[code];
  if (["UNSUPPORTED_GC_STORAGE_DIRECTORY", "UNSUPPORTED_GC_REFERENCE_ROOT", "UNSUPPORTED_GC_ROOT_SCHEMA", "UNSUPPORTED_GC_SOURCE_SCHEMA"].includes(code))
    return "This Lode version does not know it. If a program or a person put it there, move it out of this folder. If Lode wrote it, leave it: a newer version may know it, and removing it could lose work.";
  if (/^E[A-Z]+$/.test(code)) return UNREADABLE;
  if (/_DRIFT$/.test(code)) return "It changed while it was read. Run the cleanup again.";
  // A stored snapshot is one file and the parts it shares with others.
  if (/BUNDLE|COMPOSITION|CODE_CHUNKS/.test(code) && !/_LIMIT$|CODEC_UNAVAILABLE$/.test(code))
    return !missing && inside.startsWith("snapshot-bundles/")
      ? "Lode does not accept this part of a stored snapshot. Restore this one file from a backup, or keep everything as it is."
      : `A part of this stored snapshot is missing or damaged${missing ? ": " + missing : ", in snapshot-bundles"}. Restore that part from a backup, or keep everything as it is.`;
  if (/(?:REFERENCE_UNAVAILABLE|HASH_UNAVAILABLE)$/.test(code) || (missing && /_MISSING$/.test(code))) return lost(missing);
  // Only for a file: a code about the whole store says nothing about one file's content.
  if (
    /\.[a-z0-9]+$/i.test(inside) &&
    !inside.startsWith("snapshot-objects.git") &&
    /^(?:INVALID_|GC_ORIGINAL_VERIFICATION_FAILED$)|_(?:MISMATCH|TAMPER|INTEGRITY|INVALID)$/.test(code)
  )
    return "Lode does not accept its content, so what it names cannot be trusted. If this file was cut short or edited, restore this one file from a backup.";
  // Nothing more is known here than the code.
  return `The cleanup could not check this (${code}), so it deleted nothing.`;
}
