import { verifyImportedDefaultRun } from "./session-imported-run-proof.mjs";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { resolveProjectStorage, formatForVerifiedOwner } from "../storage/project-storage-format.mjs";
import { resolveOperation } from "../core/lode-operation-contract.mjs";
import { canonicalOperationName, LEGACY_OPERATION_PREFIX } from "../../../compat/head/public-names.mjs";
import { AsyncLocalStorage } from "node:async_hooks";
import { withProjectMutation } from "../storage/project-mutation-lock.mjs";
import { atomicCreateArtifact } from "../core/fs-atomic.mjs";
import { noteProjectGraphChange } from "../world/discovery-index.mjs";
import { safeSessionPath, defaultSessionStatePath } from "./session-paths.mjs";
import { sha256Hex } from "../core/digest.mjs";
import { legacyReasonCodeFields } from "../core/errors.mjs";
import { NO_DEFAULT_SESSION, REFUSAL_TEXT, defaultSessionAbsentText, oneLine } from "../core/refusal-text.mjs";
export { safeSessionPath, defaultSessionStatePath } from "./session-paths.mjs";
import { readProjectDirectionView } from "./project-direction-view.mjs";
import { verifyImportedDefaultSession } from "./session-import-proof.mjs";
import { publicToolName } from "../lode-artifact-composition.mjs";
export { readProjectDirection, updateProjectDirection } from "./project-direction.mjs";

// Routing is request-local Host selection, never a persisted global selector.
const routes = new AsyncLocalStorage();
const callContexts = new WeakSet();
const fail = (message, code, recordPath = null) => {
  throw Object.assign(new Error(message), { code, ...(recordPath ? { headSessionRecordPath: recordPath } : {}) });
};
const canonicalRoot = (root) => fs.realpathSync(path.resolve(root || "."));
const validId = (id) => typeof id === "string" && /^session-[a-fA-F0-9-]{36}$/.test(id);

// Shared call boundary, not a permission or a read-only/effect classification.
// These CLI entries consume the same Project-only evidence as their MCP peers;
// unclassified CLI operations retain routing rather than guessing independence.
const independentCliInfo = new Set(["help", "--help", "-h", "help-all", "version", "--version"]);
const cliProjectCalls = new Map(
  Object.entries({
    "project-export": "lode_project_bundle_export",
    "project-bundle-inspect": "lode_project_bundle_read",
    "project-import": "lode_project_bundle_import",
    "graph-query": "lode_project_graph",
    "graph-index": "lode_project_graph_index",
    "graph-explorer": "lode_project_graph",
    "project-direction-read": "lode_project_direction_read",
    "project-direction-update": "lode_project_direction_update",
    "session-list": "lode_session_list",
    "memory-list": "lode_memory_list",
    "memory-add": "lode_memory_update",
    "memory-remove": "lode_memory_update",
    "decision-list": "lode_user_decision_list",
    "decision-raise": "lode_user_decision_update",
    "decision-presented": "lode_user_decision_update",
    "decision-answered": "lode_user_decision_update",
    "decision-coordinator-answered": "lode_user_decision_update",
    "decision-withdrawn": "lode_user_decision_update",
    "decision-waiting-work": "lode_user_decision_update",
    "session-create": "lode_session_create",
    "world-query": "lode_world_query",
    "world-history": "lode_git_history",
    "observation-sources": "lode_observation_sources",
    "observation-read": "lode_observation_read",
    "observation-query": "lode_observation_query",
    "source-context": "lode_source_context",
    "source-observation-read": "lode_source_observation_read",
    "context-read": "lode_context_capsule",
    "lineage-read": "lode_lineage_artifact",
    "metric-status": "lode_metric_status",
  }),
);
const selectedSessionCalls = new Set([
  "lode_project_bundle_export",
  "lode_project_initialize_or_resume",
  "lode_project_status",
  "lode_conversation_enter",
  "lode_session_restore",
  "lode_session_continue",
  "lode_pending_review",
  "lode_runtime_adapters",
  "lode_runtime_state",
  "lode_world_model",
  "lode_context_prepare",
  "lode_context_preview",
  "lode_compaction_lifecycle_step",
  "lode_continuity_snapshot",
  "lode_product_operating_status",
  "lode_session_work_record",
  "lode_session_work_read",
  "lode_memory_list",
  "lode_memory_update",
  "lode_user_decision_update",
  "lode_work_document_configure",
  "lode_work_document_prepare",
  "lode_work_document_publish",
  "lode_work_document_status",
  "lode_project_document_prepare",
  "lode_project_document_publish",
  "lode_project_document_status",
]);
// Without its arguments a call is judged by the operation alone. The Project
// layer of memory belongs to no Session, so with scope project it needs none.
export function sessionCallRequiresBinding(name, surface = "mcp", args = null) {
  if (surface === "cli") {
    if (independentCliInfo.has(name)) return false;
    const peer = cliProjectCalls.get(name);
    return peer ? sessionCallRequiresBinding(peer, "mcp", args) : true;
  }
  const operation = resolveOperation(name);
  // An unregistered name is judged by its spelling as before: only historical
  // head_* prefixes (read through the one-way alias) select a Session binding.
  const prefixed = operation
    ? operation.semanticName
    : typeof name === "string" && name.startsWith(LEGACY_OPERATION_PREFIX)
      ? canonicalOperationName(name)
      : "";
  name = operation?.semanticName ?? name;
  if (args?.scope === "project" && (name === "lode_memory_list" || name === "lode_memory_update")) return false;
  return (
    /^(lode_checkpoint_|lode_run_|lode_runtime_invocation_|lode_bounded_worker_|lode_worker_integration|lode_compact_)/u.test(prefixed) ||
    selectedSessionCalls.has(name)
  );
}

function readWithBytes(file) {
  try {
    const bytes = fs.readFileSync(file);
    return { document: JSON.parse(bytes.toString("utf8")), bytes };
  } catch (error) {
    fail(`Session record cannot be read: ${error.message}`, "INVALID_SESSION_CANON", file);
  }
}

const read = (file) => readWithBytes(file).document;

// Whether the Project has its default Session's record. A Project imported from a
// bundle of another Session has none; a damaged record counts as there.
export function hasDefaultSession(root, storage) {
  try {
    fs.lstatSync(defaultSessionStatePath(root, storage));
    return true;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

// The Sessions that --session would open here, for a refusal: at most 16, in the
// order of session-list, looking at no more than 64 records. `more` counts the
// rest without a judgement on them.
function openableSessions(base, storage) {
  const sessions = [];
  let looked = 0,
    ids = [];
  try {
    const directory = formatForVerifiedOwner(storage).directory,
      project = read(safeSessionPath(base, directory, "project.json"));
    ids = fs
      .readdirSync(safeSessionPath(base, directory, "sessions", "by-id"))
      .filter(validId)
      .sort();
    for (; looked < Math.min(ids.length, 64) && sessions.length < 16; looked += 1)
      try {
        const { stateFile } = resolveSessionRoute(base, ids[looked], { storage, project });
        sessions.push({ sessionId: ids[looked], purpose: oneLine(read(stateFile).purpose, 300) });
      } catch {
        // Not one to offer; session-list names it and says why.
      }
  } catch {
    // The refusal itself does not depend on this list.
  }
  return { sessions, more: sessions.length ? ids.length - looked : ids.length };
}

// Refuses when the default Session is needed and its record is not there. With
// `onlyDefault` the caller uses the default Session whatever the call names, so
// naming another one is no way on and none is offered.
export function requireDefaultSession(root, storage, { onlyDefault = false } = {}) {
  // Without a Project here, its reader says so.
  if (!storage || hasDefaultSession(root, storage)) return;
  const base = canonicalRoot(root),
    file = defaultSessionStatePath(base, storage);
  if (onlyDefault)
    fail(
      `${NO_DEFAULT_SESSION} This step works with the default Session only, so naming another Session does not help. Nothing was changed.`,
      "DEFAULT_SESSION_ABSENT",
      file,
    );
  const { message, ...answer } = defaultSessionAbsentText({ root: base, ...openableSessions(base, storage) });
  throw Object.assign(new Error(message), { code: "DEFAULT_SESSION_ABSENT", headSessionRecordPath: file, ...answer });
}

// The record of the Session this call routes to, for a caller that reads it.
export function requiredSessionStatePath(root, storage) {
  const file = sessionStatePath(root, storage);
  if (file === defaultSessionStatePath(root, storage)) requireDefaultSession(root, storage);
  return file;
}

export function assertRunSession(root, run, state) {
  // Historical Runs predate the explicit owner field; their original default
  // Session can still read/finish them, but a new Session cannot adopt them.
  let owner = run.sessionId;
  if (!owner) {
    const storage = resolveProjectStorage(root);
    const runFile = safeSessionPath(root, storage.directory, "sessions", "runs", run.runId, "run.json");
    const runBytes = fs.readFileSync(runFile);
    const imported = verifyImportedDefaultRun({
      root: storage.projectRoot,
      directory: storage.directory,
      project: { projectId: storage.projectId },
      sessionId: state.sessionId,
      runFile,
      runBytes,
      run,
    });
    owner = imported ? state.sessionId : read(defaultSessionStatePath(root, storage)).sessionId;
  }
  if (owner !== state.sessionId) fail("Run belongs to another logical Lode Session.", "RUN_SESSION_MISMATCH");
}

function selectedRoute(root) {
  return routes.getStore()?.get(canonicalRoot(root)) || null;
}
function selectedId(root) {
  return selectedRoute(root)?.sessionId || null;
}

// The logical Session the current call routes to for this Project: the selected
// route, else the Project default. Read-only; used only to key in-memory Host
// values per Session (4-D), never to select or write a Session.
export function routedSessionId(root) {
  refuseWithoutSession(root);
  const selected = selectedId(root);
  if (selected) return selected;
  const base = canonicalRoot(root);
  return read(defaultSessionStatePath(base, resolveProjectStorage(base)))?.sessionId ?? null;
}

// How the current call came to its Session: "explicit" (a named Session),
// "verified-host-selection" (the retained selection of a caller the Host
// verified) or "project-default" (nobody selected one). An observation about the
// route for records that keep it, never a proof of who called.
export function routedSessionSelection(root) {
  return selectedRoute(root)?.selectedBy ?? "project-default";
}

// True when the Project's default Session is its only Session: the default
// state record exists and `sessions/by-id` is absent or empty. The check is
// bounded (one directory entry at most is read), never enumerates Sessions and
// never selects or writes one. Any doubt answers false.
export function projectHasSingleSession(root) {
  try {
    const base = canonicalRoot(root);
    const storage = resolveProjectStorage(base);
    if (!storage) return false;
    fs.lstatSync(defaultSessionStatePath(base, storage));
    let directory;
    try {
      directory = fs.opendirSync(safeSessionPath(base, formatForVerifiedOwner(storage).directory, "sessions", "by-id"));
    } catch (error) {
      return error.code === "ENOENT";
    }
    try {
      return directory.readSync() === null;
    } finally {
      directory.closeSync();
    }
  } catch {
    return false;
  }
}

// A trusted embedding Host owns one context per caller, not per Project or
// shared MCP process. No provider identity or selector is written into Canon.
export function createSessionCallContext() {
  const bindings = new Map();
  const context = Object.freeze({
    read(root) {
      return bindings.get(canonicalRoot(root)) || Object.freeze({ status: "unselected", revision: 0 });
    },
    select(root, sessionId, expectedRevision = null) {
      const base = canonicalRoot(root),
        before = this.read(base);
      if (expectedRevision != null && before.revision !== expectedRevision) fail("Host Session binding changed.", "SESSION_BINDING_CONFLICT");
      let selected = sessionId;
      if (sessionId == null || sessionId === "") {
        const storage = resolveProjectStorage(base),
          file = defaultSessionStatePath(base, storage);
        requireDefaultSession(base, storage);
        const state = read(file);
        if (!state || !validId(state.sessionId)) fail("Default Session has an invalid canonical identity.", "INVALID_SESSION_CANON", file);
        selected = state.sessionId;
      }
      const resolved = resolveSessionRoute(base, selected);
      const value = Object.freeze({
        status: resolved.stateFile === defaultSessionStatePath(base, resolved.storage) ? "default" : "bound",
        sessionId: selected,
        revision: before.revision + 1,
      });
      bindings.set(base, value);
      return value;
    },
    lose(root) {
      const base = canonicalRoot(root),
        before = this.read(base);
      bindings.set(base, Object.freeze({ status: "lost", revision: before.revision + 1 }));
    },
  });
  callContexts.add(context);
  return context;
}

export function withSessionCallContext({ root, sessionId, context = null }, operation) {
  if (!context) return withSessionRoute(root, sessionId, operation);
  if (!callContexts.has(context)) fail("Expected a trusted caller-scoped Host context.", "INVALID_SESSION_CALL_CONTEXT");
  const binding = sessionId !== undefined ? context.select(root, sessionId) : context.read(root);
  if (binding.status === "lost") fail("Selected logical Session was lost; do not silently substitute default.", "SESSION_SELECTION_LOST");
  const selectedBy = sessionId === undefined ? "verified-host-selection" : sessionId === null || sessionId === "" ? "project-default" : "explicit";
  return withSessionRoute(root, binding.sessionId, operation, selectedBy);
}

export function sessionSelectionUnresolved(root, { includeProjectFacts = false, reasonCode = "SESSION_SELECTION_LOST", singleSessionEntry = false } = {}) {
  // Do not inspect a default Session and redact it. These are the only original
  // records needed for the unavailable-selection response, including mixed reads.
  const storage = resolveProjectStorage(root);
  const projectFile = safeSessionPath(root, formatForVerifiedOwner(storage).directory, "project.json");
  if (!fs.existsSync(projectFile)) fail("Lode Agent Core is not initialized.", "NOT_INITIALIZED");
  const project = read(projectFile);
  if (project.schemaVersion !== 1 || project.projectRoot !== canonicalRoot(root) || typeof project.projectId !== "string" || !project.projectId)
    fail("Project identity differs.", "PROJECT_IDENTITY_MISMATCH");
  const directionView = readProjectDirectionView({ root });
  const { currentProjectDirection } = directionView;
  if (currentProjectDirection && currentProjectDirection.projectId !== project.projectId)
    fail("Project identity changed while reading its common direction.", "PROJECT_IDENTITY_MISMATCH");
  const unresolved = {
    status: "session_selection_unresolved",
    reasonCode,
    ...legacyReasonCodeFields(reasonCode),
    projectId: project.projectId,
    sessionId: null,
    sessionSelection: { status: "lost" },
    ordinaryWorkBlocked: false,
    recoveryDependentWorkBlocked: true,
    headActionRequired: true,
    userDecisionRequired: false,
    headActionScope: "selected-session-dependent-work-only",
    affectedOperations: ["selected-session-read", "selected-session-mutation"],
    nextHeadAction:
      "Continue independent Project/source work. For missing dependent context, reuse verified same-Project candidates already supplied or use sessionDiscovery.call when needed; discovery never selects a Session. Ask only if a material selection remains ambiguous.",
    // A new Claude Code conversation in a Project with one Session: entry
    // answers with that Session for the request (no binding is written), so
    // the next call is entry itself, not a Session list.
    sessionDiscovery: {
      status: "not_queried",
      call: singleSessionEntry
        ? { name: publicToolName("lode_conversation_enter"), arguments: { project_root: project.projectRoot } }
        : { name: publicToolName("lode_session_list"), arguments: { project_root: project.projectRoot } },
      automatic: false,
      selectsSession: false,
    },
    ...directionView,
    executionReplayAllowed: false,
    persisted: false,
    recoveryAuthority: false,
  };
  if (!includeProjectFacts) return unresolved;
  return {
    ...unresolved,
    project: { projectId: project.projectId, projectRoot: project.projectRoot },
    availability: {
      project: "identity_verified",
      currentProjectDirection: directionView.currentProjectDirectionAvailability?.status || (currentProjectDirection ? "available" : "not_recorded"),
      session: "unavailable",
      run: "unavailable",
      recovery: "unavailable",
      managedProjectionDrift: "not_assessed",
      runtime: "not_assessed",
      product: "not_assessed",
    },
    nextAction: { id: "continue_independent_work", summary: unresolved.nextHeadAction },
    presentation: {
      mode: "exception",
      summary:
        "Independent work can continue. Selected Session, Run and recovery facts are unavailable; this is not a checkpoint failure or a recovery success.",
      headActionScope: unresolved.headActionScope,
      userActionRequired: false,
    },
  };
}

export function sessionStatePath(root, storage) {
  refuseWithoutSession(root);
  const route = selectedRoute(root);
  storage ??= route?.storage;
  const defaultFile = defaultSessionStatePath(root, storage);
  if (!route) return defaultFile;
  const file = safeSessionPath(root, path.relative(canonicalRoot(root), route.stateFile));
  const { document: state, bytes } = readWithBytes(file);
  const project = read(safeSessionPath(root, formatForVerifiedOwner(storage).directory, "project.json"));
  if (
    route.importedDefault &&
    state.projectId == null &&
    !verifyImportedDefaultSession({
      root: canonicalRoot(root),
      directory: formatForVerifiedOwner(storage).directory,
      project,
      sessionId: route.sessionId,
      stateFile: file,
      stateBytes: bytes,
    })
  )
    fail("Imported Session original changed.", "SESSION_IDENTITY_MISMATCH", file);
  if (state.sessionId !== route.sessionId || project.projectId !== route.projectId || (state.projectId && state.projectId !== route.projectId))
    fail("Selected logical Session identity changed during the request.", "SESSION_IDENTITY_MISMATCH");
  return file;
}

// Immutable, content-addressed checkpoints/runs remain shared and identity-bound.
// Mutable epoch pointers and operational progress belong to the selected Session.
export function sessionDataPath(root, ...parts) {
  const route = selectedRoute(root);
  const storage = route?.storage;
  const state = sessionStatePath(root, storage);
  return state === defaultSessionStatePath(root, storage)
    ? safeSessionPath(root, formatForVerifiedOwner(storage).directory, "sessions", ...parts)
    : safeSessionPath(root, formatForVerifiedOwner(storage).directory, "sessions", "by-id", selectedId(root), ...parts);
}

function resolveSessionRoute(base, sessionId, preflightOwner = null) {
  const storage = preflightOwner?.storage ?? resolveProjectStorage(base);
  const directory = formatForVerifiedOwner(storage).directory;
  if (!validId(sessionId)) fail("Expected a logical Lode Session id.", "INVALID_SESSION_ID");
  const project = read(safeSessionPath(base, directory, "project.json"));
  if (
    project.schemaVersion !== 1 ||
    !project.projectId ||
    (preflightOwner ? JSON.stringify(project) !== JSON.stringify(preflightOwner.project) : project.projectRoot !== base)
  )
    fail("Project identity differs.", "PROJECT_IDENTITY_MISMATCH");
  const defaultFile = defaultSessionStatePath(base, storage);
  const namedFile = safeSessionPath(base, directory, "sessions", "by-id", sessionId, "current.json");
  const named = fs.existsSync(namedFile);
  let defaultState = null;
  if (named) {
    // A healthy default can establish an actual collision, but its unrelated
    // absence or malformed bytes cannot invalidate this exact named original.
    try {
      if (fs.existsSync(defaultFile)) defaultState = read(defaultFile);
    } catch (error) {
      if (error.code !== "INVALID_SESSION_CANON") throw error;
    }
    if (defaultState?.sessionId === sessionId) fail("Default and named Session identities collide.", "SESSION_IDENTITY_MISMATCH", defaultFile);
  } else if (hasDefaultSession(base, storage)) defaultState = read(defaultFile);
  const file = named ? namedFile : defaultState?.sessionId === sessionId ? defaultFile : namedFile;
  const pendingImport = safeSessionPath(base, path.relative(base, path.join(path.dirname(file), "import-pending.json")));
  if (fs.existsSync(pendingImport))
    fail("The selected Session import is incomplete; retry its exact bundle. Other Sessions remain available.", "SESSION_IMPORT_PENDING", file);
  if (!fs.existsSync(file)) fail("Logical Lode Session does not exist.", "SESSION_NOT_FOUND");
  const { document: state, bytes } = readWithBytes(file);
  let importedDefault = false;
  if (named && state?.projectId == null && state?.sessionId === sessionId)
    importedDefault = verifyImportedDefaultSession({ root: base, directory, project, sessionId, stateFile: file, stateBytes: bytes });
  if (
    !state ||
    state.sessionId !== sessionId ||
    (named ? state.projectId !== project.projectId && !importedDefault : state.projectId && state.projectId !== project.projectId)
  )
    fail("Session identity does not match this Project.", "SESSION_IDENTITY_MISMATCH", file);
  return { sessionId, stateFile: file, projectId: project.projectId, storage, importedDefault };
}

// Read-only input preflight for the explicit resume transaction. This does not
// establish a route, mutate a Host binding or make a copied Project current.
export function validateRelocationSessionSelection({ root, storage, project }, { sessionId, context = null } = {}) {
  if (context && !callContexts.has(context)) fail("Expected a trusted caller-scoped Host context.", "INVALID_SESSION_CALL_CONTEXT");
  const binding = context?.read(root);
  if (sessionId === undefined && binding?.status === "lost") fail("Selected logical Session was lost.", "SESSION_SELECTION_LOST");
  const selected = sessionId === undefined ? (binding?.sessionId ?? selectedId(root)) : sessionId;
  if (selected == null || selected === "") {
    const file = defaultSessionStatePath(root, storage);
    requireDefaultSession(root, storage);
    const state = read(file);
    if (state?.schemaVersion !== 1 || !validId(state.sessionId) || (state.projectId && state.projectId !== project.projectId))
      fail("Default Session identity differs.", "INVALID_SESSION_CANON", file);
    return { sessionId: state.sessionId, stateFile: file };
  } else return resolveSessionRoute(canonicalRoot(root), selected, { storage, project });
}

// `selectedBy` says how the call came to this Session (routedSessionSelection). An
// inner route to the Session the call already has keeps what the call itself did.
export function withSessionRoute(root, sessionId, operation, selectedBy = null) {
  const base = canonicalRoot(root);
  if (sessionId == null || sessionId === "") return operation();
  const route = resolveSessionRoute(base, sessionId);
  const active = new Map(routes.getStore() || []),
    outer = active.get(base);
  active.set(base, { ...route, selectedBy: selectedBy ?? (outer?.sessionId === route.sessionId ? outer.selectedBy : "explicit") });
  return routes.run(active, operation);
}

// Runs an operation that reads the Project and no Session: inspectProject answers
// with state null, and whatever asks for "the" Session of the call is refused. A
// route to a named Session opened inside works as always. It holds for everything
// called inside, so only the storage cleanup opens it, for reading alone; a
// command without a Session says so instead (requireDefaultSession).
export function withProjectAlone(root, operation) {
  const active = new Map(routes.getStore() || []);
  active.set(canonicalRoot(root), { projectAlone: true });
  return routes.run(active, operation);
}
export const routesProjectAlone = (root) => selectedRoute(root)?.projectAlone === true;
function refuseWithoutSession(root) {
  if (routesProjectAlone(root)) fail("No Session is selected here: this reads the Project alone.", "SESSION_NOT_SELECTED");
}

export function createLodeSession({ root = ".", sessionId = `session-${crypto.randomUUID()}`, purpose = "" } = {}) {
  if (!validId(sessionId))
    fail(
      "Invalid logical Session input: the new Session id must match session-<36 hex digits and hyphens>, for example session-12345678-1234-1234-1234-123456789abc.",
      "INVALID_SESSION_INPUT",
    );
  if (typeof purpose !== "string") fail("Invalid logical Session input: purpose must be a string.", "INVALID_SESSION_INPUT");
  const base = canonicalRoot(root);
  const storage = resolveProjectStorage(base);
  const directory = formatForVerifiedOwner(storage).directory;
  return withProjectMutation({ root: base, scope: "head-session-create" }, () => {
    const project = read(safeSessionPath(base, directory, "project.json"));
    if (project.projectRoot !== base) fail("Project root identity differs.", "PROJECT_IDENTITY_MISMATCH");
    // A Project can be without a default Session; this makes none.
    const defaultState = hasDefaultSession(base, storage) ? read(defaultSessionStatePath(base, storage)) : null;
    const withoutDefault = defaultState ? {} : { defaultSession: { status: "absent" } };
    const file =
      defaultState?.sessionId === sessionId
        ? defaultSessionStatePath(base, storage)
        : safeSessionPath(base, directory, "sessions", "by-id", sessionId, "current.json");
    if (fs.existsSync(file)) {
      const state = read(file);
      if (state.sessionId !== sessionId || (state.projectId && state.projectId !== project.projectId) || (purpose && state.purpose !== purpose))
        fail("Session create retry differs from its existing identity or purpose.", "SESSION_CREATE_CONFLICT");
      return { status: "existing", projectId: project.projectId, sessionId, state, ...withoutDefault };
    }
    const state = {
      schemaVersion: 1,
      projectId: project.projectId,
      sessionId,
      purpose,
      mode: "session",
      currentWholePlanId: null,
      activeRunId: null,
      activeExecutionContractId: null,
      lastResultPacketId: null,
      pendingReview: null,
      lastReviewDecisionId: null,
      requiredPlanAction: null,
      latestCheckpoint: null,
      updatedAt: new Date().toISOString(),
    };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    safeSessionPath(base, path.relative(base, file));
    atomicCreateArtifact(file, `${JSON.stringify(state, null, 2)}\n`);
    noteProjectGraphChange(base);
    return { status: "created", projectId: project.projectId, sessionId, state, ...withoutDefault };
  });
}

export function listLodeSessions({ root = ".", maxSessions = 16, afterSessionId = null } = {}) {
  if (
    !Number.isInteger(maxSessions) ||
    maxSessions < 1 ||
    maxSessions > 64 ||
    (afterSessionId !== null && (typeof afterSessionId !== "string" || afterSessionId.length > 512))
  ) {
    fail("Invalid bounded Session page.", "INVALID_SESSION_INPUT");
  }
  const base = canonicalRoot(root);
  const storage = resolveProjectStorage(base);
  const managementDirectory = formatForVerifiedOwner(storage).directory;
  const projectFile = safeSessionPath(base, managementDirectory, "project.json");
  const projectBytes = fs.readFileSync(projectFile),
    project = read(projectFile);
  if (project.schemaVersion !== 1 || typeof project.projectId !== "string" || !project.projectId || project.projectRoot !== base)
    fail("Project identity differs.", "PROJECT_IDENTITY_MISMATCH");
  const unavailable = [],
    sessions = [];
  const diagnostic = (key, error) => ({
    entry: key,
    sessionId: validId(key) ? key : null,
    status: "unavailable",
    reasonCode: error.code || "SESSION_READ_UNAVAILABLE",
  });
  const inspect = (key) => {
    if (key !== "default" && !validId(key)) fail("Unexpected entry in logical Sessions.", "INVALID_SESSION_ID");
    const file =
      key === "default" ? defaultSessionStatePath(base, storage) : safeSessionPath(base, managementDirectory, "sessions", "by-id", key, "current.json");
    if (key === "default" && !hasDefaultSession(base, storage)) fail(REFUSAL_TEXT.DEFAULT_SESSION_ABSENT, "DEFAULT_SESSION_ABSENT");
    const fd = fs.openSync(file, "r");
    let bytes;
    try {
      if (!fs.fstatSync(fd).isFile()) fail("Session state is not a file.", "INVALID_SESSION_CANON");
      const buffer = Buffer.alloc(65537),
        count = fs.readSync(fd, buffer, 0, buffer.length, 0);
      if (count > 65536) fail("Session state exceeds bounded discovery; inspect the exact Session separately.", "SESSION_LIST_ITEM_TOO_LARGE");
      bytes = buffer.subarray(0, count);
    } finally {
      fs.closeSync(fd);
    }
    let state;
    try {
      state = JSON.parse(bytes);
    } catch {
      fail("Session state is malformed.", "INVALID_SESSION_CANON");
    }
    if (
      state?.schemaVersion !== 1 ||
      !validId(state.sessionId) ||
      (key !== "default" && state.sessionId !== key) ||
      (key === "default"
        ? state.projectId && state.projectId !== project.projectId
        : state.projectId !== project.projectId &&
          !(
            state.projectId == null &&
            verifyImportedDefaultSession({
              root: base,
              directory: managementDirectory,
              project,
              sessionId: state.sessionId,
              stateFile: file,
              stateBytes: bytes,
            })
          ))
    ) {
      fail("Session identity differs.", "SESSION_IDENTITY_MISMATCH");
    }
    safeSessionPath(base, path.relative(base, file));
    return {
      sessionId: state.sessionId,
      purpose: state.purpose || "",
      default: key === "default",
      state,
      source: { path: path.relative(base, file).replaceAll("\\", "/"), bytes: bytes.length, sha256: sha256Hex(bytes) },
    };
  };
  let defaultRow = null,
    defaultError = null;
  try {
    defaultRow = inspect("default");
  } catch (error) {
    defaultError = diagnostic("default", error);
  }
  let entries = [{ key: "default", id: null }],
    directoryError = null,
    directoryStatus = "enumerated";
  try {
    const directory = safeSessionPath(base, managementDirectory, "sessions", "by-id");
    entries.push(
      ...fs
        .readdirSync(directory)
        .sort()
        .map((id) => ({ key: validId(id) ? id : `entry:${id}`, id })),
    );
  } catch (error) {
    if (error.code === "ENOENT") directoryStatus = "not-present-at-check";
    else directoryError = { status: "unavailable", reasonCode: error.code || "SESSION_DIRECTORY_UNAVAILABLE" };
  }
  // Exact routing cannot use a default identity also occupied by a named
  // current.json. Do not advertise either identity as healthy in discovery.
  const defaultIdentity = defaultRow?.sessionId;
  if (defaultIdentity) {
    try {
      const duplicate = safeSessionPath(base, managementDirectory, "sessions", "by-id", defaultIdentity, "current.json");
      if (fs.existsSync(duplicate)) fail("Default and named Session identities collide.", "SESSION_IDENTITY_MISMATCH");
    } catch (error) {
      defaultRow = null;
      defaultError = diagnostic("default", error);
    }
  }
  const cursor = afterSessionId === null ? -1 : entries.findIndex((entry) => entry.key === afterSessionId);
  if (afterSessionId !== null && cursor < 0) fail("Session page cursor is no longer present; read the first page again.", "SESSION_LIST_CURSOR_CHANGED");
  let inspected = 0,
    returned = 0,
    characters = 0,
    last = null;
  for (const { key, id } of entries.slice(cursor + 1, cursor + 1 + maxSessions)) {
    inspected += 1;
    let row, error;
    try {
      if (id === null) {
        row = defaultRow;
        error = defaultError;
      } else {
        if (!validId(id)) fail("Unexpected entry in logical Sessions.", "INVALID_SESSION_ID");
        row = inspect(id);
        if (row.sessionId === defaultIdentity) fail("Default and named Session identities collide.", "SESSION_IDENTITY_MISMATCH");
      }
    } catch (caught) {
      row = null;
      error = diagnostic(id ?? "default", caught);
    }
    // Bound full metadata, not just row count. Oversized states remain available
    // to an exact reader; no condition is silently cut from a displayed state.
    if (row && JSON.stringify(row).length > 30000) {
      row = null;
      error = diagnostic(id ?? "default", { code: "SESSION_LIST_ITEM_TOO_LARGE" });
    }
    if (error) error = { ...error, traversalKey: key };
    const cost = JSON.stringify(row || error).length;
    if (returned && characters + cost > 32768) break;
    if (row) sessions.push(row);
    else unavailable.push(error);
    characters += cost;
    returned += 1;
    last = key;
  }
  safeSessionPath(base, managementDirectory, "project.json");
  if (!fs.readFileSync(projectFile).equals(projectBytes)) fail("Project identity changed during discovery.", "PROJECT_IDENTITY_MISMATCH");
  const remaining = Math.max(0, entries.length - (cursor + 1 + returned));
  return {
    projectId: project.projectId,
    defaultSessionId: defaultRow?.sessionId || null,
    sessions,
    projectSource: { path: path.relative(base, projectFile).replaceAll("\\", "/"), sha256: sha256Hex(projectBytes) },
    status: directoryError || defaultError || unavailable.length || remaining ? "partial" : "inspected-page",
    unavailable,
    ...(defaultError ? { defaultAvailability: defaultError } : {}),
    coverage: {
      discoveredEntries: entries.length,
      inspectedEntries: inspected,
      returnedEntries: returned,
      readButNotReturnedEntries: inspected - returned,
      remainingEntries: remaining,
      directory: directoryError || { status: directoryStatus },
      contents: "stored-session-state-only-not-live-work-or-completion",
      maxSessions,
      maxCharacters: 32768,
      defaultIdentityInspected: true,
      inspectionScope: "requested-page-slots; default-identity-also-checked-separately",
      snapshot: false,
    },
    nextAfterSessionId: remaining ? last : null,
    persisted: false,
    recoveryAuthority: false,
    instructionAuthority: false,
    ordinaryWorkBlocked: false,
  };
}

// Exact historical exports only; execution has one implementation.
export { createLodeSession as createHeadSession, listLodeSessions as listHeadSessions };

// A legitimate next P2 mutation can record its already-verified current owner.
// Import itself keeps the original bytes; no modified unowned file can reuse
// the old receipt, and the new P2 content is written only by its normal writer.
export function sessionStateForWrite(root, state, storage) {
  const route = selectedRoute(root);
  if (!route || !route.importedDefault || state.projectId != null) return state;
  if (state.sessionId !== route.sessionId) fail("Session write identity changed.", "SESSION_IDENTITY_MISMATCH");
  sessionStatePath(root, storage);
  return { ...state, projectId: route.projectId };
}
