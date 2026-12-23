import fs from "node:fs";
import path from "node:path";
import { atomicCreateArtifact } from "../core/fs-atomic.mjs";
import { canonicalJson } from "../core/canonical-json.mjs";
import { fail } from "../core/errors.mjs";
import { copiedProjectFile } from "../storage/project-copy-evidence.mjs";
import { withProjectMutation } from "../storage/project-mutation-lock.mjs";
import { resolveProjectStorage } from "../storage/project-storage-format.mjs";
import {
  assertUserDecisionRevisionAllowed,
  createUserDecisionRequest,
  createUserDecisionRevision,
  isUserDecisionRequestId,
  listUserDecisionFolders,
  normalizeUserDecisionRequest,
  normalizeUserDecisionRevision,
  readUserDecisionChain,
  USER_DECISION_LABELS,
  USER_DECISION_LIMITS,
  userDecisionFile,
  userDecisionLink,
} from "../storage/user-decision-record.mjs";
import { noteProjectGraphChange, readSessionWorkNavigationHints } from "../world/discovery-index.mjs";
import { safeSessionPath } from "./session-paths.mjs";
import { routedSessionSelection, sessionStatePath, withSessionRoute } from "./session-routing.mjs";
import { readSessionWorkEvidenceOwner } from "./session-work-context.mjs";
import {
  DEFAULT_SCAN,
  readSessionWorkEvidenceOriginalFile,
  SESSION_WORK_MAX_CHARACTERS,
  sessionTodoDeclarations,
  sha,
  verifySessionWorkEvidenceOwner,
} from "./session-work-evidence-original.mjs";
import { readSessionWorkTodos } from "./session-work-todo.mjs";

// User decision requests: recording a question that waits for the user, what
// happened to it, and reading all of them back. The record format and its rules
// are in storage/user-decision-record.mjs. Recording a question asks nobody; the
// user sees it when a conversation presents it or when they open a view.
const LOCK = "user-decision";

function projectOf(root) {
  const storage = resolveProjectStorage(root);
  if (!storage) fail("Lode Agent Core is not initialized.", "NOT_INITIALIZED");
  return { storage, root: storage.projectRoot, directory: storage.directory, projectId: storage.projectId };
}
// The Session of this call and how the call came to it.
function selectedSession({ storage, root }) {
  const { sessionId } = verifySessionWorkEvidenceOwner({
    root,
    storage,
    projectBytes: fs.readFileSync(storage.projectFile),
    stateBytes: fs.readFileSync(sessionStatePath(root, storage)),
  });
  return { sessionId, sessionRoute: routedSessionSelection(root) };
}
const chainOf = (project, requestId, checkedFolder) => readUserDecisionChain({ ...project, requestId, checkedFolder });
function readableChain(project, requestId, label = "The decision request") {
  if (!isUserDecisionRequestId(requestId)) fail(`${label} is not named by a decision request ID.`, "USER_DECISION_INPUT_INVALID");
  const chain = chainOf(project, requestId);
  if (chain.status === "absent") fail(`${label} ${requestId} does not exist in this Project.`, "USER_DECISION_NOT_FOUND");
  if (chain.status === "unreadable") fail(`${label} ${requestId} cannot be read: ${chain.reason} Nothing was recorded.`, "USER_DECISION_UNREADABLE");
  return chain;
}

// The current to-dos of the Sessions a request names. One reading looks at each
// Session and each to-do once.
function todoLookup(project) {
  const sessions = new Map(),
    seen = new Map();
  const open = (sessionId) => {
    const owner = readSessionWorkEvidenceOwner({ root: project.root, sessionId, storage: project.storage });
    const folder = safeSessionPath(project.root, owner.workDirectory);
    const inventory = (fs.existsSync(folder) ? fs.readdirSync(folder) : [])
      .filter((name) => /^work-evidence-[a-f0-9]{24}\.json$/.test(name))
      .map((name) => name.slice(0, -5))
      .sort();
    const observed = {},
      indexed = readSessionWorkNavigationHints(owner, new Set(inventory), observed),
      hints = new Map(observed.todoHints ?? []);
    // The index is only a hint. Records it does not know are read here, so that a
    // stale or missing index changes the cost and not the answer.
    const unindexed = inventory.filter((id) => !indexed.has(id));
    if (unindexed.length > DEFAULT_SCAN)
      return { problem: { status: "unreadable", reasonCode: "USER_DECISION_TODO_INDEX_MISSING", reason: `${unindexed.length} work records are not indexed.` } };
    for (const evidenceId of unindexed) {
      const { record, bytes } = readSessionWorkEvidenceOriginalFile(owner, evidenceId);
      if (record.content.todos?.length)
        hints.set(evidenceId, { rawDigest: sha(bytes), evidenceDigest: record.evidenceDigest, todoRevisions: sessionTodoDeclarations(record.content) });
    }
    return { owner, inventory, hints };
  };
  const look = ({ todoId, sessionId }) => {
    const answer = (status, more = {}) => ({ todoId, sessionId, status, task: null, todoStatus: null, open: null, ...more });
    try {
      if (!sessions.has(sessionId)) {
        try {
          sessions.set(sessionId, open(sessionId));
        } catch (error) {
          const status = error.code === "SESSION_NOT_FOUND" ? "not-found" : "unreadable";
          sessions.set(sessionId, { problem: { status, reasonCode: error.code ?? "USER_DECISION_TODO_UNREADABLE", reason: error.message } });
        }
      }
      const { problem, owner, inventory, hints } = sessions.get(sessionId);
      if (problem) return answer(problem.status, problem);
      const { items, coverage } = readSessionWorkTodos(owner, { todoId, inventory, hints, maxRecords: 1, maxCharacters: SESSION_WORK_MAX_CHARACTERS });
      const [todo] = items;
      const broken = coverage.unavailable?.[0]?.reasonCode ?? coverage.reasonCode;
      if (broken) return answer("unreadable", { reasonCode: broken, reason: "A work record that names this to-do cannot be read." });
      if (!todo) return answer("not-found");
      if (todo.status === "conflict") return answer("conflict", { reason: "This to-do has two current versions." });
      return answer("found", { task: todo.task, todoStatus: todo.status, open: !["completed", "cancelled"].includes(todo.status) });
    } catch (error) {
      return answer("unreadable", { reasonCode: error.code ?? "USER_DECISION_TODO_UNREADABLE", reason: error.message });
    }
  };
  return (item) => {
    const key = `${item.sessionId}/${item.todoId}`;
    if (!seen.has(key)) seen.set(key, look(item));
    return { ...seen.get(key) };
  };
}

function answerOf({ state, revisions }) {
  const record = revisions.findLast((revision) => revision.content.kind === state);
  if (!["answered", "coordinator-answered"].includes(state)) return null;
  const { kind, ...content } = record.content;
  return {
    by: state === "answered" ? "user" : "coordinating-conversation",
    label: USER_DECISION_LABELS[state === "answered" ? "userWords" : state],
    ...content,
    recordedBy: record.sessionId,
    recordedThrough: record.sessionRoute,
    recordedAt: record.recordedAt,
  };
}
// One readable request as every reader gets it: the stored records, and what is computed from them.
function present(chain, lookup) {
  const { requestId, request, revisions, files, state, closed, stateSince, chainEnd } = chain;
  const waiting = revisions.findLast((revision) => revision.content.kind === "waiting-work")?.content.waitingWork ?? request.content.waitingWork ?? [];
  return {
    requestId,
    raisedBy: request.sessionId,
    raisedThrough: request.sessionRoute,
    to: request.content.to ?? null,
    recordedAt: request.recordedAt,
    state,
    closed,
    stateSince,
    chainEnd,
    answer: answerOf(chain),
    waitingWork: lookup ? waiting.map(lookup) : waiting,
    request,
    revisions,
    files,
  };
}

const orderKey = (chain) => `${new Date(chain.request.recordedAt).toISOString()}/${chain.requestId}`;
// Requests of the whole Project, oldest first. Takes no lock and writes nothing,
// and needs no Session. A request that cannot be read is named in `unreadable`;
// it never stops the others. Without `requestId` closed requests are left out
// unless `includeClosed` is set.
export function readUserDecisionRequests({
  root = ".",
  requestId = null,
  includeClosed = false,
  addressedTo = null,
  raisedBy = null,
  limit = 20,
  after = null,
  readTodos = true,
} = {}) {
  if (limit !== null && (!Number.isInteger(limit) || limit < 1 || limit > 200)) fail("limit must be between 1 and 200.", "USER_DECISION_INPUT_INVALID");
  if (requestId !== null && !isUserDecisionRequestId(requestId)) fail("requestId must be a decision request ID.", "USER_DECISION_INPUT_INVALID");
  if (after !== null && (typeof after !== "string" || !isUserDecisionRequestId(after.split("/")[1])))
    fail("after must be the `next` value of an earlier page.", "USER_DECISION_INPUT_INVALID");
  const project = projectOf(root),
    folders = requestId ? { requestIds: [requestId], unreadable: [] } : listUserDecisionFolders(project),
    chains = folders.requestIds.map((id) => chainOf(project, id, folders.checkedFolder)),
    unreadable = [...folders.unreadable, ...chains.filter((chain) => chain.status === "unreadable")],
    readable = chains.filter((chain) => chain.status === "readable");
  const matching = readable
    .filter(
      (chain) =>
        (requestId || includeClosed || !chain.closed) &&
        (!addressedTo || chain.request.content.to === addressedTo) &&
        (!raisedBy || chain.request.sessionId === raisedBy),
    )
    .map((chain) => ({ chain, key: orderKey(chain) }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const rest = matching.filter(({ key }) => !after || key > after),
    page = limit === null ? rest : rest.slice(0, limit),
    lookup = readTodos ? todoLookup(project) : null;
  return {
    kind: "UserDecisionRequestProjection",
    authorityPlane: "P4",
    projectId: project.projectId,
    persisted: false,
    instructionAuthority: false,
    counts: {
      stored: chains.filter((chain) => chain.status !== "absent").length,
      open: readable.filter((chain) => !chain.closed).length,
      matching: matching.length,
    },
    requests: page.map(({ chain }) => present(chain, lookup)),
    unreadable: unreadable.map(({ requestId: id, path: where, reasonCode, reason }) => ({ requestId: id, path: where, reasonCode, reason })),
    next: rest.length > page.length ? page.at(-1).key : null,
  };
}

function publish(project, relative, bytes) {
  const file = copiedProjectFile(project.root, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  atomicCreateArtifact(copiedProjectFile(project.root, relative), bytes);
}
function result(project, requestId, { record, persisted }) {
  // A failed index refresh loses an optimization, never the record.
  const graphIndex = persisted ? noteProjectGraphChange(project.root) : null;
  return {
    status: persisted ? "user_decision_recorded" : "user_decision_reused",
    persisted,
    recordId: userDecisionLink(record).id,
    request: present(readableChain(project, requestId), todoLookup(project)),
    authorityChanged: false,
    grantsExecutionAuthorization: false,
    ...(graphIndex ? { graphIndex } : {}),
  };
}
const requireConversation = (value) => {
  if (value !== null && (typeof value !== "string" || !value || value.length > 512))
    fail("conversation must be the verified caller's address, or be left out.", "USER_DECISION_INPUT_INVALID");
};

// Records a question of the selected Session. The same question with the same
// content is recorded once; a repeat gives the stored request, whatever its state.
export function raiseUserDecisionRequest({ root = ".", input, conversation = null } = {}) {
  requireConversation(conversation);
  const project = projectOf(root);
  return withProjectMutation({ root: project.root, storage: project.storage, scope: LOCK }, () => {
    const { sessionId, sessionRoute } = selectedSession(project),
      content = normalizeUserDecisionRequest(input, sessionId),
      created = createUserDecisionRequest({
        projectId: project.projectId,
        sessionId,
        sessionRoute,
        conversation,
        content,
        recordedAt: new Date().toISOString(),
      });
    if (chainOf(project, created.id).status !== "absent") {
      const { request } = readableChain(project, created.id);
      return result(project, created.id, { record: request, persisted: false });
    }
    if (content.to) {
      try {
        withSessionRoute(project.root, content.to, () => {});
      } catch (error) {
        if (error.code !== "SESSION_NOT_FOUND") throw error;
        fail(`There is no Session ${content.to} in this Project to raise the question to.`, "USER_DECISION_ADDRESSEE_UNKNOWN");
      }
    }
    if (content.supersedes && !readableChain(project, content.supersedes, "The superseded request").closed)
      fail("Only a closed request can be superseded. Answer or withdraw the earlier one first.", "USER_DECISION_SUPERSEDES_OPEN");
    publish(project, userDecisionFile(project.directory, created.id, 0), created.bytes);
    return result(project, created.id, { record: created.record, persisted: true });
  });
}

// Adds one revision. `follows` is the chain end the caller read (`chainEnd`).
export function reviseUserDecisionRequest({ root = ".", requestId, follows, kind, input = {}, conversation = null } = {}) {
  requireConversation(conversation);
  const project = projectOf(root);
  return withProjectMutation({ root: project.root, storage: project.storage, scope: LOCK }, () => {
    const { sessionId, sessionRoute } = selectedSession(project),
      { request, revisions, chainEnd } = readableChain(project, requestId),
      content = normalizeUserDecisionRevision(kind, input, { raisedBy: request.sessionId, requestId });
    if (typeof follows !== "string" || !follows)
      fail(`follows must name the last record you read of this request; it is ${chainEnd} now.`, "USER_DECISION_INPUT_INVALID");
    const repeated = revisions.find(
      (revision) => revision.follows.id === follows && revision.sessionId === sessionId && canonicalJson(revision.content) === canonicalJson(content),
    );
    if (repeated) return result(project, requestId, { record: repeated, persisted: false });
    if (follows !== chainEnd)
      fail(
        `This request changed since you read it: its last record is ${chainEnd}, not ${follows}. Read it again before you add to it.`,
        "USER_DECISION_CHAIN_MOVED",
      );
    assertUserDecisionRevisionAllowed({ request, revisions, kind, sessionId, sessionRoute });
    for (const other of content.together ?? []) readableChain(project, other, "The request presented together");
    if (revisions.length >= USER_DECISION_LIMITS.revisions) fail("This request has too many revisions; raise a new one.", "USER_DECISION_TOO_LARGE");
    const created = createUserDecisionRevision({
      request,
      follows: userDecisionLink(revisions.at(-1) ?? request),
      sessionId,
      sessionRoute,
      conversation,
      content,
      recordedAt: new Date().toISOString(),
    });
    publish(project, userDecisionFile(project.directory, requestId, revisions.length + 1), created.bytes);
    return result(project, requestId, { record: created.record, persisted: true });
  });
}
