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
  assertUserDecisionRouteAllowed,
  createUserDecisionRequest,
  createUserDecisionRevision,
  isUserDecisionRequestId,
  normalizeUserDecisionRequest,
  normalizeUserDecisionRevision,
  readUserDecisionChain,
  readUserDecisionStore,
  USER_DECISION_LABELS,
  userDecisionFile,
  userDecisionLink,
} from "../storage/user-decision-record.mjs";
import { noteProjectGraphChange } from "../world/discovery-index.mjs";
import { safeSessionPath } from "./session-paths.mjs";
import { routedSessionSelection, sessionStatePath, withSessionRoute } from "./session-routing.mjs";
import { readSessionWorkEvidenceOwner } from "./session-work-context.mjs";
import { readSessionWorkEvidenceOriginalFile, sessionTodoDeclarations, sha, verifySessionWorkEvidenceOwner } from "./session-work-evidence-original.mjs";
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
const find = (store, requestId) => [...store.requests, ...store.unreadable].find((item) => item.requestId === requestId);
// The request a call names, as the whole store shows it.
function storedRequest(store, requestId, label = "The decision request") {
  if (!isUserDecisionRequestId(requestId)) fail(`${label} is not named by a decision request ID.`, "USER_DECISION_INPUT_INVALID");
  return find(store, requestId) ?? fail(`${label} ${requestId} does not exist in this Project.`, "USER_DECISION_NOT_FOUND");
}
function readableRequest(store, requestId, label = "The decision request") {
  const item = storedRequest(store, requestId, label);
  if (item.status === "unreadable") fail(`${label} ${requestId} cannot be read: ${item.reason} Nothing was recorded.`, "USER_DECISION_UNREADABLE");
  return item;
}

// The current to-dos of the Sessions a request names, by the rule of
// readSessionWorkTodos. One reading looks at each Session and each to-do once.
// Every work record of such a Session is read: only that shows whether one of them
// is damaged, and so the answer does not depend on the record index.
export function waitingTodoReader(project) {
  const sessions = new Map(),
    seen = new Map();
  const open = (sessionId) => {
    const owner = readSessionWorkEvidenceOwner({ root: project.root, sessionId, storage: project.storage }),
      folder = safeSessionPath(project.root, owner.workDirectory),
      inventory = [],
      hints = new Map();
    let damaged = null;
    for (const name of fs.existsSync(folder) ? fs.readdirSync(folder).sort() : []) {
      if (!/^work-evidence-[a-f0-9]{24}\.json$/.test(name)) continue;
      const evidenceId = name.slice(0, -5);
      try {
        const { record, bytes } = readSessionWorkEvidenceOriginalFile(owner, evidenceId);
        inventory.push(evidenceId);
        if (record.content.todos?.length)
          hints.set(evidenceId, { rawDigest: sha(bytes), evidenceDigest: record.evidenceDigest, todoRevisions: sessionTodoDeclarations(record.content) });
      } catch (error) {
        damaged ??= error.code ?? "SESSION_TODO_UNAVAILABLE";
      }
    }
    return { owner, inventory, hints, damaged };
  };
  const look = ({ todoId, sessionId }) => {
    const answer = (status, more = {}) => ({ todoId, sessionId, status, task: null, todoStatus: null, open: null, mayBeOlder: false, ...more });
    const unreadable = (reasonCode, reason) => answer("unreadable", { reasonCode, reason });
    try {
      if (!sessions.has(sessionId)) sessions.set(sessionId, open(sessionId));
      const { owner, inventory, hints, damaged } = sessions.get(sessionId),
        { items, coverage } = readSessionWorkTodos(owner, { todoId, inventory, hints, maxRecords: 1, maxCharacters: Number.MAX_SAFE_INTEGER }),
        failure = coverage.unavailable?.[0]?.reasonCode ?? coverage.reasonCode,
        [todo] = items;
      if (failure) return unreadable(failure, "A work record that names this to-do cannot be read.");
      if (!todo) return damaged ? unreadable(damaged, "A work record of this Session cannot be read, and no other names this to-do.") : answer("not-found");
      const mayBeOlder = Boolean(damaged);
      if (todo.status === "conflict") return answer("conflict", { mayBeOlder, reason: "This to-do has two current versions." });
      return answer("found", { task: todo.task, todoStatus: todo.status, open: !["completed", "cancelled"].includes(todo.status), mayBeOlder });
    } catch (error) {
      if (error.code === "SESSION_NOT_FOUND") return answer("not-found");
      return unreadable(error.code ?? "SESSION_TODO_UNAVAILABLE", error.message);
    }
  };
  return (item) => {
    const key = `${item.sessionId}/${item.todoId}`;
    if (!seen.has(key)) seen.set(key, look(item));
    return { ...seen.get(key) };
  };
}

// What closed a request, or one end of a conflict, with the label it is shown under.
function recorded(record) {
  const { kind, ...content } = record.content;
  return {
    ...content,
    ...(kind === "answered" || kind === "coordinator-answered" ? { label: USER_DECISION_LABELS[kind === "answered" ? "userWords" : kind] } : {}),
    recordedBy: record.sessionId,
    recordedThrough: record.sessionRoute,
    recordedAt: record.recordedAt,
  };
}
function answerOf({ recordedState, revisions }) {
  if (!["answered", "coordinator-answered"].includes(recordedState)) return null;
  const record = revisions.findLast((revision) => revision.content.kind === recordedState);
  return { by: recordedState === "answered" ? "user" : "coordinating-conversation", ...recorded(record) };
}
// One readable request as every reader gets it: the stored records, and what is
// computed from them. `readTodos` may be a condition on the request without to-dos.
function present(item, lookup, readTodos = true) {
  const { requestId, request, revisions, files, state, recordedState, closed, stateSince, chainEnd, ends, replacedBy, waitingWork } = item;
  const shown = {
    requestId,
    raisedBy: request.sessionId,
    raisedThrough: request.sessionRoute,
    to: request.content.to ?? null,
    recordedAt: request.recordedAt,
    state,
    recordedState,
    closed,
    stateSince,
    chainEnd,
    answer: answerOf(item),
    ends: ends && ends.map((record) => ({ recordId: record.revisionId, kind: record.content.kind, ...recorded(record) })),
    replacedBy,
    waitingWork,
    request,
    revisions,
    files,
  };
  const wanted = typeof readTodos === "function" ? readTodos(shown) : readTodos;
  return wanted ? { ...shown, waitingWork: waitingWork.map(lookup) } : shown;
}

const orderKey = (chain) => `${new Date(chain.request.recordedAt).toISOString()}/${chain.requestId}`;
// Requests of the whole Project, oldest first. Takes no lock and writes nothing,
// and needs no Session. A request that cannot be read is named in `unreadable`;
// it never stops the others. Without `requestId` closed requests are left out
// unless `includeClosed` is set. `readTodos` is true, false, or a function that
// says for which requests the to-dos are read.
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
    { requests, unreadable, strayFiles, folderProblem } = readUserDecisionStore(project),
    named = (item) => !requestId || item.requestId === requestId;
  const matching = requests
    .filter(
      (item) =>
        named(item) &&
        (requestId || includeClosed || !item.closed) &&
        (!addressedTo || item.request.content.to === addressedTo) &&
        (!raisedBy || item.request.sessionId === raisedBy),
    )
    .map((item) => ({ item, key: orderKey(item) }));
  const rest = matching.filter(({ key }) => !after || key > after),
    page = limit === null ? rest : rest.slice(0, limit),
    lookup = waitingTodoReader(project);
  return {
    kind: "UserDecisionRequestProjection",
    authorityPlane: "P4",
    projectId: project.projectId,
    persisted: false,
    instructionAuthority: false,
    // Over the whole Project, whatever was asked for, except `matching`. A replaced
    // request counts as closed, also when it cannot be read.
    counts: {
      stored: requests.length + unreadable.length,
      open: requests.filter((item) => !item.closed).length,
      unreadable: unreadable.filter((item) => !item.closed).length,
      matching: matching.length,
    },
    requests: page.map(({ item }) => present(item, lookup, readTodos)),
    unreadable: unreadable.filter(named).map(({ requestId: id, path: where, file, reasonCode, reason, state, replacedBy }) => ({
      requestId: id,
      path: where,
      file,
      reasonCode,
      reason,
      state,
      replacedBy,
    })),
    strayFiles,
    folderProblem,
    next: rest.length > page.length ? page.at(-1).key : null,
  };
}

function publish(project, relative, bytes) {
  const file = copiedProjectFile(project.root, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  atomicCreateArtifact(copiedProjectFile(project.root, relative), bytes);
  return relative;
}
// `added` is the path of the file this call wrote; without it the record was there before.
function result(project, item, { record, added = null }) {
  const persisted = added !== null;
  // A failed index refresh loses an optimization, never the record.
  const graphIndex = persisted ? noteProjectGraphChange(project.root, [added]) : null;
  return {
    status: persisted ? "user_decision_recorded" : "user_decision_reused",
    persisted,
    recordId: userDecisionLink(record).id,
    request: present(item, waitingTodoReader(project)),
    authorityChanged: false,
    grantsExecutionAuthorization: false,
    ...(graphIndex ? { graphIndex } : {}),
  };
}
// The request just written to. Under the lock no other request can have replaced it.
function written(project, requestId) {
  const chain = readUserDecisionChain({ ...project, requestId });
  if (chain.status !== "readable") fail(`The record was written, but the request cannot be read back: ${chain.reason}`, "USER_DECISION_UNREADABLE");
  return { ...chain, recordedState: chain.state, replacedBy: [] };
}
const replacement = ({ replacedBy }) => replacedBy.map((later) => later.requestId).join(", ");
// The same question was asked before and is settled or unusable now. Its old answer
// must not pass for an answer to the new occasion.
function refuseAskedBefore(item) {
  const id = item.requestId,
    earlier = item.status === "unreadable" ? "cannot be read" : `has the state "${item.recordedState}" since ${item.stateSince}`;
  fail(
    `This question was asked before and is no longer open. The earlier occasion, ${id}, ${earlier}${
      item.replacedBy.length
        ? `, and was replaced by ${replacement(item)}. Read that one; if it is closed too, raise the question with \`supersedes\` naming it.`
        : `. That is no answer to this occasion: raise the question with \`supersedes\` naming ${id}.`
    } Nothing was recorded.`,
    "USER_DECISION_ASKED_BEFORE",
  );
}
const requireConversation = (value) => {
  if (value !== null && (typeof value !== "string" || !value || value.length > 512))
    fail("conversation must be the verified caller's address, or be left out.", "USER_DECISION_INPUT_INVALID");
};

// Records a question of the selected Session. A repeat with the same content gives
// the stored request while that is open or presented, and is refused afterwards.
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
    const store = readUserDecisionStore(project),
      earlier = find(store, created.id);
    if (earlier) {
      if (!["open", "presented"].includes(earlier.state)) refuseAskedBefore(earlier);
      return result(project, earlier, { record: earlier.request });
    }
    if (content.to) {
      try {
        withSessionRoute(project.root, content.to, () => {});
      } catch (error) {
        if (error.code !== "SESSION_NOT_FOUND") throw error;
        fail(`There is no Session ${content.to} in this Project to raise the question to.`, "USER_DECISION_ADDRESSEE_UNKNOWN");
      }
    }
    if (content.supersedes) {
      const old = storedRequest(store, content.supersedes, "The superseded request");
      if (old.replacedBy.length)
        fail(`The request ${old.requestId} was already replaced by ${replacement(old)}. Supersede that one instead.`, "USER_DECISION_ALREADY_REPLACED");
      if (["open", "presented"].includes(old.state))
        fail("An open request cannot be superseded. Answer or withdraw the earlier one first.", "USER_DECISION_SUPERSEDES_OPEN");
    }
    const added = publish(project, userDecisionFile(project.directory, created.id), created.bytes);
    return result(project, written(project, created.id), { record: created.record, added });
  });
}

// Adds one revision. `follows` is the chain end the caller read (`chainEnd`).
export function reviseUserDecisionRequest({ root = ".", requestId, follows, kind, input = {}, conversation = null } = {}) {
  requireConversation(conversation);
  const project = projectOf(root);
  return withProjectMutation({ root: project.root, storage: project.storage, scope: LOCK }, () => {
    const { sessionId, sessionRoute } = selectedSession(project),
      store = readUserDecisionStore(project),
      item = readableRequest(store, requestId),
      { request, revisions, chainEnd } = item,
      content = normalizeUserDecisionRevision(kind, input, { raisedBy: request.sessionId, requestId });
    if (typeof follows !== "string" || !follows)
      fail(`follows must name the last record you read of this request${chainEnd ? `; it is ${chainEnd} now` : ""}.`, "USER_DECISION_INPUT_INVALID");
    const repeated = revisions.find(
      (revision) => revision.follows.id === follows && revision.sessionId === sessionId && canonicalJson(revision.content) === canonicalJson(content),
    );
    if (repeated) return result(project, item, { record: repeated });
    if (item.replacedBy.length) fail(`This request was replaced by ${replacement(item)} and takes no further record. Record it there.`, "USER_DECISION_CLOSED");
    if (item.state === "conflict")
      fail(
        "Two copies of this Project recorded different things for this request, and neither is picked. Raise a new request that supersedes it.",
        "USER_DECISION_CONFLICT",
      );
    if (follows !== chainEnd)
      fail(
        `This request changed since you read it: its last record is ${chainEnd}, not ${follows}. Read it again before you add to it.`,
        "USER_DECISION_CHAIN_MOVED",
      );
    assertUserDecisionRevisionAllowed({ request, revisions, kind, sessionId });
    assertUserDecisionRouteAllowed({ request, kind, sessionRoute });
    for (const other of content.together ?? []) readableRequest(store, other, "The request presented together");
    const created = createUserDecisionRevision({
      request,
      follows: userDecisionLink(revisions.at(-1) ?? request),
      sessionId,
      sessionRoute,
      conversation,
      content,
      recordedAt: new Date().toISOString(),
    });
    const added = publish(project, userDecisionFile(project.directory, requestId, created.id), created.bytes);
    return result(project, written(project, requestId), { record: created.record, added });
  });
}
