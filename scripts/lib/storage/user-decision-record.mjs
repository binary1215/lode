import fs from "node:fs";
import path from "node:path";
import { artifactAuthorityBoundary, verifyArtifactAuthorityBoundary } from "../core/authority-plane-contract.mjs";
import { canonicalJson } from "../core/canonical-json.mjs";
import { sha256Hex } from "../core/digest.mjs";
import { fail } from "../core/errors.mjs";
import { copiedProjectFile } from "./project-copy-evidence.mjs";

// A question that waits for the user, kept as files that are written once:
//
//   .lode/user-decisions/<request id>/request.json
//   .lode/user-decisions/<request id>/revision-0001.json, revision-0002.json, ...
//
// Each revision names the record before it, and its place is its file name, so
// two writers cannot both take one place: a request has one linear chain. The
// state is computed from the chain and stored nowhere. Everything here is P3
// evidence. It grants nothing and decides nothing.
//
// This module holds the shapes, the rules and the plain file reader. Writing and
// the look-up of waiting to-dos are in session/user-decision-requests.mjs.
export const USER_DECISION_FOLDER = "user-decisions";
export const USER_DECISION_CLASSES = Object.freeze(["ordinary", "protected"]);
export const USER_DECISION_KINDS = Object.freeze(["presented", "answered", "coordinator-answered", "withdrawn", "waiting-work"]);
// How the recording call came to its Session. Kept in every record, because it
// cannot be added later.
export const USER_DECISION_ROUTES = Object.freeze(["verified-host-selection", "explicit", "project-default"]);
// The one place that says which routes may record the user's answer to a protected
// request. To accept only a selection the Host verified, leave only that entry.
const PROTECTED_ANSWER_ROUTES = USER_DECISION_ROUTES;
export const USER_DECISION_STATES = Object.freeze(["open", "presented", "answered", "coordinator-answered", "withdrawn"]);
// Characters are UTF-16 units.
export const USER_DECISION_LIMITS = Object.freeze({
  question: 2000,
  whyNow: 2000,
  options: 8,
  optionName: 120,
  optionDescription: 1000,
  recommendation: 1000,
  canContinue: 8,
  canContinueItem: 500,
  waitingWork: 16,
  together: 32,
  userWords: 16000,
  answer: 2000,
  reason: 2000,
  recorderNote: 2000,
  recordBytes: 64 * 1024,
  revisions: 9999,
});
// What a reader says beside these parts, so that nobody takes one for the user's decision.
export const USER_DECISION_LABELS = Object.freeze({
  recommendation: "advisory, not a decision",
  userWords: "the user's words, as the recording conversation conveyed them",
  recorderNote: "note of the recording conversation, not the user's words",
  "coordinator-answered": "decided by the coordinating conversation, not the user",
  explicit: "recorded through an explicit Session route",
  "project-default": "recorded through the default Session",
});

const REQUEST_ID = /^user-decision-[a-f0-9]{24}$/;
const REVISION_ID = /^user-decision-revision-[a-f0-9]{24}$/;
const SESSION_ID = /^session-[a-fA-F0-9-]{36}$/;
const TODO_ID = /^todo-[a-z0-9][a-z0-9-]{0,79}$/;
const DIGEST = /^[a-f0-9]{64}$/;
const REVISION_FILE = /^revision-(\d{4})\.json$/;
const REQUEST_FILE = "request.json";
const REQUEST_SOURCE = "question-recorded-by-conversation";
const REVISION_SOURCES = Object.freeze({
  presented: "recorded-by-conversation",
  answered: "user-words-conveyed-by-recording-conversation",
  "coordinator-answered": "decided-by-coordinating-conversation-not-the-user",
  withdrawn: "recorded-by-conversation",
  "waiting-work": "recorded-by-conversation",
});

export const isUserDecisionRequestId = (value) => typeof value === "string" && REQUEST_ID.test(value);
export const userDecisionFolder = (directory, requestId) => `${directory}/${USER_DECISION_FOLDER}/${requestId}`;
export const userDecisionFile = (directory, requestId, place) =>
  `${userDecisionFolder(directory, requestId)}/${place ? `revision-${String(place).padStart(4, "0")}.json` : REQUEST_FILE}`;
// The request and the place (0 = the request itself) a relative path names, or null.
export function userDecisionPath(relative) {
  const [directory, folder, requestId, name, ...rest] = String(relative).split("/");
  const place = name === REQUEST_FILE ? 0 : Number(REVISION_FILE.exec(name ?? "")?.[1] ?? NaN);
  return [".lode", ".head"].includes(directory) &&
    folder === USER_DECISION_FOLDER &&
    REQUEST_ID.test(requestId ?? "") &&
    !rest.length &&
    Number.isInteger(place) &&
    (place > 0 || name === REQUEST_FILE)
    ? { directory, requestId, place }
    : null;
}

const invalid = (message) => fail(message, "USER_DECISION_INPUT_INVALID");
function closed(value, allowed, label) {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid(`${label} must be a JSON object with keys from ${allowed.join(", ")}.`);
  const unknown = Object.keys(value).filter((key) => !allowed.includes(key));
  if (unknown.length)
    invalid(`${label} does not accept ${unknown.map((key) => JSON.stringify(key.slice(0, 64))).join(", ")}; allowed keys are ${allowed.join(", ")}.`);
}
function bounded(value, label, limit) {
  if (typeof value !== "string" || !value.trim()) invalid(`${label} must be text that is not blank.`);
  if (!value.isWellFormed()) invalid(`${label} holds half of a character pair, which is not valid text. Nothing was recorded.`);
  if (value.length > limit) invalid(`${label} has ${value.length} characters; the limit is ${limit}. Nothing was shortened or recorded.`);
  return value;
}
const text = (value, label, limit) => bounded(typeof value === "string" ? value.trim() : value, label, limit);
function list(value, label, limit) {
  if (!Array.isArray(value) || !value.length) invalid(`${label} must be a list with at least one entry; leave it out when there is none.`);
  if (value.length > limit) invalid(`${label} has ${value.length} entries; the limit is ${limit}.`);
  return value;
}
function matching(value, pattern, label, example) {
  if (typeof value !== "string" || !pattern.test(value)) invalid(`${label} must be ${example}; got ${JSON.stringify(value ?? null)?.slice(0, 120)}.`);
  return value;
}
const optional = (target, input, key, read) => {
  if (input[key] !== undefined) target[key] = read(input[key]);
};

function waitingWork(value, raisedBy, allowEmpty) {
  if (allowEmpty && Array.isArray(value) && !value.length) return [];
  const seen = new Set();
  return list(value, "waitingWork", USER_DECISION_LIMITS.waitingWork).map((item) => {
    closed(item, ["todoId", "sessionId"], "A waitingWork entry");
    const entry = {
      todoId: matching(item.todoId, TODO_ID, "todoId", 'a stable to-do ID such as "todo-login-test"'),
      sessionId: matching(item.sessionId ?? raisedBy, SESSION_ID, "waitingWork sessionId", "a Session ID"),
    };
    const key = `${entry.sessionId}/${entry.todoId}`;
    if (seen.has(key)) invalid(`waitingWork names ${entry.todoId} twice.`);
    seen.add(key);
    return entry;
  });
}

// The authored part of a request in its stored form. Text is trimmed; nothing is cut.
export function normalizeUserDecisionRequest(input, raisedBy) {
  const allowed = ["question", "whyNow", "options", "recommendation", "canContinue", "waitingWork", "decisionClass", "to", "supersedes"];
  closed(input, allowed, "A decision request");
  const limit = USER_DECISION_LIMITS,
    content = { question: text(input.question, "question", limit.question) };
  optional(content, input, "whyNow", (value) => text(value, "whyNow", limit.whyNow));
  optional(content, input, "options", (value) =>
    list(value, "options", limit.options).map((item) => {
      closed(item, ["name", "description"], "An option");
      const option = { name: text(item.name, "An option name", limit.optionName) };
      optional(option, item, "description", (given) => text(given, "An option description", limit.optionDescription));
      return option;
    }),
  );
  optional(content, input, "recommendation", (value) => text(value, "recommendation", limit.recommendation));
  optional(content, input, "canContinue", (value) =>
    list(value, "canContinue", limit.canContinue).map((item) => text(item, "A canContinue entry", limit.canContinueItem)),
  );
  optional(content, input, "waitingWork", (value) => waitingWork(value, raisedBy, false));
  content.decisionClass = input.decisionClass ?? "ordinary";
  if (!USER_DECISION_CLASSES.includes(content.decisionClass)) invalid(`decisionClass must be ${USER_DECISION_CLASSES.join(" or ")}.`);
  optional(content, input, "to", (value) => matching(value, SESSION_ID, "to", "the coordinating Session's ID"));
  if (content.to === raisedBy) invalid("to names the raising Session itself. Leave it out to keep the question for the user in this conversation.");
  optional(content, input, "supersedes", (value) => matching(value, REQUEST_ID, "supersedes", "the ID of an earlier decision request"));
  return content;
}

// The authored part of a revision. userWords stay exactly as given.
export function normalizeUserDecisionRevision(kind, input, { raisedBy, requestId }) {
  const limit = USER_DECISION_LIMITS,
    content = { kind };
  if (kind === "presented") {
    closed(input, ["together"], "presented");
    optional(content, input, "together", (value) => {
      const ids = list(value, "together", limit.together).map((id) => matching(id, REQUEST_ID, "together", "IDs of the other decision requests"));
      if (new Set(ids).size !== ids.length || ids.includes(requestId)) invalid("together names other decision requests, each once.");
      return ids;
    });
  } else if (kind === "answered") {
    closed(input, ["userWords", "recorderNote"], "answered");
    content.userWords = bounded(input.userWords, "userWords", limit.userWords);
    optional(content, input, "recorderNote", (value) => text(value, "recorderNote", limit.recorderNote));
  } else if (kind === "coordinator-answered") {
    closed(input, ["answer", "reason"], "coordinator-answered");
    content.answer = text(input.answer, "answer", limit.answer);
    content.reason = text(input.reason, "reason", limit.reason);
  } else if (kind === "withdrawn") {
    closed(input, ["reason"], "withdrawn");
    content.reason = text(input.reason, "reason", limit.reason);
  } else if (kind === "waiting-work") {
    closed(input, ["waitingWork"], "waiting-work");
    content.waitingWork = waitingWork(input.waitingWork, raisedBy, true);
  } else invalid(`The kind of a revision must be one of ${USER_DECISION_KINDS.join(", ")}.`);
  return content;
}

// Pure: the state from the revisions in chain order. waiting-work changes no state.
export function userDecisionState(revisions) {
  const last = revisions.findLast((revision) => revision.content.kind !== "waiting-work");
  const state = last?.content.kind ?? "open";
  return { state, closed: !["open", "presented"].includes(state), stateSince: last?.recordedAt ?? null };
}

// Who may add which revision. This keeps records consistent with the Session a
// call selected; an explicit route can name any Session, so it proves no identity.
export function assertUserDecisionRevisionAllowed({ request, revisions, kind, sessionId, sessionRoute }) {
  const raisedBy = request.sessionId,
    { to, decisionClass } = request.content;
  if (userDecisionState(revisions).closed)
    fail("This decision request is closed and takes no further record. Raise a new request that supersedes it.", "USER_DECISION_CLOSED");
  if (decisionClass === "protected" && kind === "coordinator-answered")
    fail("A protected decision needs the user's own answer; a coordinating conversation cannot decide it.", "USER_DECISION_PROTECTED");
  if (decisionClass === "protected" && kind === "answered" && (sessionId !== raisedBy || !PROTECTED_ANSWER_ROUTES.includes(sessionRoute)))
    fail("The user answers a protected question in the conversation that raised it. A relayed answer is not recorded.", "USER_DECISION_PROTECTED");
  if (kind === "coordinator-answered" && !to)
    fail("This request names no coordinating Session, so only the user can answer it.", "USER_DECISION_RECORDER_REFUSED");
  const allowed = (kind === "coordinator-answered" ? [to] : [raisedBy, to]).filter(Boolean);
  if (!allowed.includes(sessionId))
    fail(`Only ${allowed.join(" or ")} may record "${kind}" for this request, not ${sessionId}.`, "USER_DECISION_RECORDER_REFUSED");
}

function sealed(payload, idField, digestField) {
  const digest = sha256Hex(canonicalJson(payload)),
    record = { ...payload, [digestField]: digest };
  const bytes = Buffer.from(`${JSON.stringify(record, null, 2)}\n`);
  if (bytes.length > USER_DECISION_LIMITS.recordBytes)
    fail(`The record would take ${bytes.length} bytes; the limit is ${USER_DECISION_LIMITS.recordBytes}. Nothing was recorded.`, "USER_DECISION_TOO_LARGE");
  return { id: record[idField], record, bytes };
}
const common = ({ subtype, projectId, sessionId, sessionRoute, conversation, recordedAt, source }) => ({
  schemaVersion: 1,
  kind: "Evidence",
  subtype,
  projectId,
  sessionId,
  sessionRoute,
  ...(conversation ? { conversation } : {}),
  recordedAt,
  source,
  grantsExecutionAuthorization: false,
  authorityBoundary: artifactAuthorityBoundary("Evidence"),
});
// Identities leave the time, the route and the conversation out, so a repeated call finds its record.
const requestIdentity = (projectId, sessionId, content) => `user-decision-${sha256Hex(canonicalJson({ projectId, sessionId, content })).slice(0, 24)}`;
const revisionIdentity = (requestId, sessionId, follows, content) =>
  `user-decision-revision-${sha256Hex(canonicalJson({ requestId, sessionId, follows, content })).slice(0, 24)}`;

export function createUserDecisionRequest({ projectId, sessionId, sessionRoute, conversation = null, content, recordedAt }) {
  const requestId = requestIdentity(projectId, sessionId, content);
  return sealed(
    { ...common({ subtype: "UserDecisionRequest", projectId, sessionId, sessionRoute, conversation, recordedAt, source: REQUEST_SOURCE }), content, requestId },
    "requestId",
    "requestDigest",
  );
}
export function createUserDecisionRevision({ request, follows, sessionId, sessionRoute, conversation = null, content, recordedAt }) {
  const { requestId, projectId } = request;
  return sealed(
    {
      ...common({
        subtype: "UserDecisionRequestRevision",
        projectId,
        sessionId,
        sessionRoute,
        conversation,
        recordedAt,
        source: REVISION_SOURCES[content.kind],
      }),
      requestId,
      follows,
      content,
      revisionId: revisionIdentity(requestId, sessionId, follows, content),
    },
    "revisionId",
    "revisionDigest",
  );
}
// How a revision names the record before it.
export const userDecisionLink = (record) =>
  record.subtype === "UserDecisionRequest" ? { id: record.requestId, digest: record.requestDigest } : { id: record.revisionId, digest: record.revisionDigest };

const damaged = (message) => fail(message, "USER_DECISION_RECORD_INVALID");
function verifyCommon(record, subtype, projectId, source, fields) {
  const keys = [...Object.keys(common({})), "content", ...fields],
    stored = record && typeof record === "object" && !Array.isArray(record) ? Object.keys(record) : [];
  if (stored.some((key) => key !== "conversation" && !keys.includes(key)) || keys.some((key) => !Object.hasOwn(record ?? {}, key)))
    damaged("A decision record has other fields than this version of Lode knows.");
  const { [fields.at(-1)]: digest, ...payload } = record;
  if (
    record.schemaVersion !== 1 ||
    record.kind !== "Evidence" ||
    record.subtype !== subtype ||
    record.projectId !== projectId ||
    !SESSION_ID.test(record.sessionId) ||
    !USER_DECISION_ROUTES.includes(record.sessionRoute) ||
    (Object.hasOwn(record, "conversation") && (typeof record.conversation !== "string" || !record.conversation || record.conversation.length > 512)) ||
    typeof record.recordedAt !== "string" ||
    !Number.isFinite(Date.parse(record.recordedAt)) ||
    record.source !== source ||
    record.grantsExecutionAuthorization !== false ||
    digest !== sha256Hex(canonicalJson(payload))
  )
    damaged("A decision record was changed after it was written, or belongs to another Project.");
  verifyArtifactAuthorityBoundary("Evidence", record.authorityBoundary);
}
function verifyRequest(record, projectId, requestId) {
  verifyCommon(record, "UserDecisionRequest", projectId, REQUEST_SOURCE, ["requestId", "requestDigest"]);
  if (
    canonicalJson(normalizeUserDecisionRequest(record.content, record.sessionId)) !== canonicalJson(record.content) ||
    record.requestId !== requestIdentity(projectId, record.sessionId, record.content) ||
    record.requestId !== requestId
  )
    damaged("A decision request does not match its own identity.");
}
function verifyRevision(record, request, previous, revisions) {
  const kind = record?.content?.kind;
  if (!USER_DECISION_KINDS.includes(kind)) damaged("A decision record has a kind this version of Lode does not know.");
  verifyCommon(record, "UserDecisionRequestRevision", request.projectId, REVISION_SOURCES[kind], ["requestId", "follows", "revisionId", "revisionDigest"]);
  const { kind: _, ...input } = record.content;
  if (
    canonicalJson(normalizeUserDecisionRevision(kind, input, { raisedBy: request.sessionId, requestId: request.requestId })) !==
      canonicalJson(record.content) ||
    record.requestId !== request.requestId ||
    record.revisionId !== revisionIdentity(request.requestId, record.sessionId, record.follows, record.content)
  )
    damaged("A decision revision does not match its own identity.");
  if (canonicalJson(record.follows) !== canonicalJson(userDecisionLink(previous)))
    fail("A decision revision does not follow the record before it.", "USER_DECISION_CHAIN_BROKEN");
  try {
    assertUserDecisionRevisionAllowed({ request, revisions, kind, sessionId: record.sessionId, sessionRoute: record.sessionRoute });
  } catch (error) {
    fail(`A decision revision breaks a rule of these records: ${error.message}`, "USER_DECISION_RULE_BROKEN");
  }
}

// Verifies the parsed records of one request in chain order and gives the chain with its computed state.
export function verifyUserDecisionChain(records, { projectId, requestId }) {
  const [request, ...rest] = records;
  verifyRequest(request, projectId, requestId);
  const revisions = [];
  for (const record of rest) {
    verifyRevision(record, request, revisions.at(-1) ?? request, revisions);
    revisions.push(record);
  }
  const end = revisions.at(-1) ?? request,
    state = userDecisionState(revisions);
  return { requestId, request, revisions, ...state, stateSince: state.stateSince ?? request.recordedAt, chainEnd: userDecisionLink(end).id };
}

export function parseUserDecisionRecord(bytes) {
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return damaged("A decision record is not JSON text.");
  }
}

function readRecordFile(file) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.size > USER_DECISION_LIMITS.recordBytes) damaged("A decision record is not a regular file of at most 64 KiB.");
  return fs.readFileSync(file);
}

// The stored chain of one request: "readable", "absent", or "unreadable" with the
// reason. Names that begin with a dot are staging or system files and are passed over.
// `checkedFolder` is the store's folder when the caller has just checked its path.
export function readUserDecisionChain({ root, directory, projectId, requestId, checkedFolder = null }) {
  const folder = userDecisionFolder(directory, requestId),
    unreadable = (reasonCode, reason) => ({ status: "unreadable", requestId, path: folder, reasonCode, reason });
  try {
    const location = checkedFolder ? path.join(checkedFolder, requestId) : copiedProjectFile(root, folder),
      stat = fs.lstatSync(location, { throwIfNoEntry: false });
    if (!stat) return { status: "absent", requestId };
    if (!stat.isDirectory()) return unreadable("USER_DECISION_FOREIGN_FILE", "There is a link or a file where the request's folder belongs.");
    const names = fs
      .readdirSync(location)
      .filter((name) => !name.startsWith("."))
      .sort();
    if (!names.length) return { status: "absent", requestId };
    const foreign = names.find((name) => name !== REQUEST_FILE && !REVISION_FILE.test(name));
    if (foreign) return unreadable("USER_DECISION_FOREIGN_FILE", `The folder holds ${JSON.stringify(foreign)}, which Lode did not write.`);
    // "request.json" sorts before "revision-0001.json".
    if (names.some((name, place) => `${folder}/${name}` !== userDecisionFile(directory, requestId, place)))
      return unreadable("USER_DECISION_CHAIN_BROKEN", "A record of this request is missing.");
    const files = [],
      records = [];
    for (const name of names) {
      const relative = `${folder}/${name}`,
        bytes = readRecordFile(path.join(location, name));
      records.push(parseUserDecisionRecord(bytes));
      files.push({ path: relative, bytes: bytes.length, sha256: sha256Hex(bytes) });
    }
    return { status: "readable", ...verifyUserDecisionChain(records, { projectId, requestId }), files };
  } catch (error) {
    return unreadable(error.code ?? "USER_DECISION_RECORD_INVALID", error.message);
  }
}

// Every request folder of a Project, sorted, and what lies between them that is none.
export function listUserDecisionFolders({ root, directory }) {
  const folder = `${directory}/${USER_DECISION_FOLDER}`,
    foreign = (name, reason) => ({ status: "unreadable", requestId: null, path: name, reasonCode: "USER_DECISION_FOREIGN_FILE", reason });
  let names, checkedFolder;
  try {
    checkedFolder = copiedProjectFile(root, folder);
    names = fs.readdirSync(checkedFolder).sort();
  } catch (error) {
    if (error.code === "ENOENT") return { requestIds: [], unreadable: [] };
    return {
      requestIds: [],
      unreadable: [{ ...foreign(folder, `The folder could not be read (${error.code}).`), reasonCode: error.code ?? "USER_DECISION_FOREIGN_FILE" }],
    };
  }
  const requestIds = names.filter((name) => REQUEST_ID.test(name));
  return {
    checkedFolder,
    requestIds,
    unreadable: names
      .filter((name) => !REQUEST_ID.test(name) && !name.startsWith("."))
      .map((name) => foreign(path.posix.join(folder, name), "This is not a decision request.")),
  };
}
