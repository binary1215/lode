import fs from "node:fs";
import path from "node:path";
import { fail } from "../core/errors.mjs";
import { resolveProjectStorage } from "../storage/project-storage-format.mjs";
import { formatEarlierDecision } from "./cli-presentation.mjs";
import { identityFromCaller } from "./conversation-messaging.mjs";
import { readSessionWorkEvidenceOwner } from "./session-work-context.mjs";
import { raiseUserDecisionRequest, readUserDecisionRequests, reviseUserDecisionRequest } from "./user-decision-requests.mjs";

// What lode_user_decision_list / lode_user_decision_update and the CLI decision
// commands share: argument names, the answer's shape and the exact reading of
// the user's words. The record and its rules are in user-decision-requests.mjs.
const RAISE = Object.freeze({
  required: ["question"],
  optional: ["why_now", "options", "recommendation", "can_continue", "waiting_work", "decision_class", "to", "supersedes"],
});
const revise = (required, optional = []) => Object.freeze({ required: ["request_id", "follows", ...required], optional });
const ACTIONS = Object.freeze({
  raise: RAISE,
  presented: revise([], ["together"]),
  answered: revise(["user_words"], ["recorder_note"]),
  coordinator_answered: revise(["answer", "reason"]),
  withdrawn: revise(["reason"]),
  waiting_work: revise(["waiting_work"]),
});
const CLI_NAMES = Object.freeze({
  request_id: "--request",
  follows: "--follows",
  question: "--question (or --input)",
  together: "--together",
  user_words: "--user-words-file",
  recorder_note: "--note",
  answer: "--answer",
  reason: "--reason",
  waiting_work: "--input",
});

function checkArguments(action, given, names = {}) {
  if (!Object.hasOwn(ACTIONS, action))
    fail(`The action must be one of ${Object.keys(ACTIONS).join(", ")}. Nothing was recorded.`, "USER_DECISION_ACTION_INVALID");
  const { required, optional } = ACTIONS[action];
  const named = (list) => list.map((key) => names[key] ?? key).join(", ");
  const missing = required.filter((key) => !given.includes(key));
  const unexpected = given.filter((key) => !required.includes(key) && !optional.includes(key));
  if (missing.length || unexpected.length)
    fail(
      `${action} needs ${named(required)}${optional.length ? ` and may take ${named(optional)}` : ""}.${missing.length ? ` Missing: ${named(missing)}.` : ""}${unexpected.length ? ` Not accepted: ${named(unexpected)}.` : ""} Nothing was recorded.`,
      "USER_DECISION_ACTION_INVALID",
    );
}

const STORED_NAMES = Object.freeze({
  why_now: "whyNow",
  can_continue: "canContinue",
  waiting_work: "waitingWork",
  decision_class: "decisionClass",
  user_words: "userWords",
  recorder_note: "recorderNote",
  todo_id: "todoId",
  session_id: "sessionId",
});
const plainObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
// An unknown key keeps its name, so the record's own check refuses it by that name.
const stored = (input) => Object.fromEntries(Object.entries(input).map(([key, value]) => [STORED_NAMES[key] ?? key, value]));
function recordInput(fields) {
  const input = stored(fields);
  if (Array.isArray(input.waitingWork)) input.waitingWork = input.waitingWork.map((item) => (plainObject(item) ? stored(item) : item));
  return input;
}

function sessionNames(root) {
  const storage = resolveProjectStorage(root);
  const known = new Map();
  return (sessionId) => {
    if (!sessionId) return null;
    if (!known.has(sessionId)) {
      let purpose = null;
      try {
        purpose = readSessionWorkEvidenceOwner({ root, sessionId, storage }).state.purpose || null;
      } catch {
        // An imported request can name a Session this folder does not have.
      }
      known.set(sessionId, { sessionId, purpose });
    }
    return known.get(sessionId);
  };
}

const recorder = (record, session) => ({
  ...session(record.sessionId),
  sessionRoute: record.sessionRoute,
  ...(record.conversation ? { conversation: record.conversation } : {}),
});
const withoutRoute = ({ recordedThrough: _inRecordedBy, ...answer }) => answer;
// One request without its record envelopes; `history` only when one is asked for.
function view(item, session, { history = false } = {}) {
  const { request, revisions, answer, ends, replacedBy } = item;
  const { to, waitingWork: _raisedWith, ...content } = request.content;
  const last = (kind) => revisions.findLast((revision) => revision.content.kind === kind);
  const withdrawn = item.recordedState === "withdrawn" ? last("withdrawn") : null;
  return {
    requestId: item.requestId,
    state: item.state,
    closed: item.closed,
    chainEnd: item.chainEnd,
    ...content,
    recordedAt: item.recordedAt,
    stateSince: item.stateSince,
    raisedBy: recorder(request, session),
    to: session(to),
    waitingWork: item.waitingWork,
    answer: answer ? { ...withoutRoute(answer), recordedBy: recorder(last(item.recordedState), session) } : null,
    ...(replacedBy.length ? { replacedBy, recordedState: item.recordedState } : {}),
    ...(ends
      ? {
          ends: ends.map(({ recordedThrough: _route, ...end }) => ({
            ...end,
            recordedBy: recorder(
              revisions.find((revision) => revision.revisionId === end.recordId),
              session,
            ),
          })),
        }
      : {}),
    ...(withdrawn ? { withdrawn: { reason: withdrawn.content.reason, recordedAt: withdrawn.recordedAt, recordedBy: recorder(withdrawn, session) } } : {}),
    ...(history
      ? {
          history: revisions.map((revision) => ({
            recordId: revision.revisionId,
            ...revision.content,
            recordedAt: revision.recordedAt,
            recordedBy: recorder(revision, session),
          })),
          files: item.files,
        }
      : {}),
  };
}

// How much of the requests one list carries, in characters of their JSON. The first
// is always whole; each further one is whole, or named and left out. The text form
// repeats the same requests, so the whole answer is about twice this.
export const USER_DECISION_LIST_CHARACTERS = 64 * 1024;
function boundedList(requests) {
  const shown = [],
    leftOut = [];
  let used = 0;
  for (const request of requests) {
    const size = JSON.stringify(request).length;
    if (shown.length && used + size > USER_DECISION_LIST_CHARACTERS) leftOut.push({ requestId: request.requestId, state: request.state });
    else {
      shown.push(request);
      used += size;
    }
  }
  return {
    requests: shown,
    leftOut: leftOut.length
      ? { limitCharacters: USER_DECISION_LIST_CHARACTERS, readAloneWith: { name: "lode_user_decision_list", argument: "request_id" }, requests: leftOut }
      : null,
  };
}

export function listUserDecisions({ root, request_id = null, closed = false, to = null, raised_by = null, limit = 20, after = null }) {
  const { requests, unreadable, ...rest } = readUserDecisionRequests({
    root,
    requestId: request_id,
    includeClosed: closed,
    addressedTo: to,
    raisedBy: raised_by,
    limit,
    after,
  });
  if (request_id && !requests.length && !unreadable.length)
    fail(`The decision request ${request_id} does not exist in this Project.`, "USER_DECISION_NOT_FOUND");
  const session = sessionNames(root);
  return {
    ...rest,
    readAt: new Date().toISOString(),
    ...boundedList(requests.map((item) => view(item, session, { history: Boolean(request_id) }))),
    // One that a later request replaced is closed, like a readable one.
    unreadable: unreadable.filter((item) => closed || request_id || item.state !== "replaced"),
  };
}

// The record names its stored fields; the caller gave them under other names.
function named(names, record) {
  try {
    return record();
  } catch (error) {
    if (["USER_DECISION_INPUT_INVALID", "USER_DECISION_TOO_LARGE"].includes(error.code)) {
      for (const [name, field] of Object.entries(STORED_NAMES)) error.message = error.message.replace(new RegExp(`\\b${field}\\b`, "g"), names[name] ?? name);
      if (!/recorded\.$/.test(error.message)) error.message += " Nothing was recorded.";
    }
    throw error;
  }
}

// A question asked before is refused with the earlier request; a refusal carries
// text only, so what was recorded then is added to it.
function raise(call) {
  try {
    return raiseUserDecisionRequest(call);
  } catch (error) {
    const [earlier] = error.requestId ? readUserDecisionRequests({ root: call.root, requestId: error.requestId }).requests : [];
    if (earlier) error.message += `\n${formatEarlierDecision(view(earlier, sessionNames(call.root)), new Date().toISOString()).trimEnd()}`;
    throw error;
  }
}

export function updateUserDecision({ root, action, ...given }, { caller = null, names = {} } = {}) {
  const fields = Object.fromEntries(Object.entries(given).filter(([, value]) => value !== undefined));
  checkArguments(action, Object.keys(fields));
  const { request_id: requestId, follows, ...authored } = fields;
  // Said without the value: a later refusal would repeat it, however long it is.
  if (action !== "raise" && !/^user-decision-(revision-)?[a-f0-9]{24}$/.test(follows))
    fail(`${names.follows ?? "follows"} must be the chainEnd of the request as you read it. Nothing was recorded.`, "USER_DECISION_INPUT_INVALID");
  const from = { root, conversation: identityFromCaller(caller)?.address ?? null };
  const input = recordInput(authored);
  const result = named(names, () =>
    action === "raise" ? raise({ ...from, input }) : reviseUserDecisionRequest({ ...from, requestId, follows, kind: action.replaceAll("_", "-"), input }),
  );
  return { ...result, action, readAt: new Date().toISOString(), request: view(result.request, sessionNames(root)) };
}

// The bytes of a file or of standard input ("-") as text, unchanged: no newline
// or byte-order-mark handling. Bytes that are not UTF-8 are refused, because
// decoding them would replace characters.
async function exactText(source) {
  let bytes;
  if (source === "-") {
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    bytes = Buffer.concat(chunks);
  } else bytes = fs.readFileSync(path.resolve(source));
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    fail(
      `--user-words-file: ${source === "-" ? "standard input" : source} is not UTF-8 text, so the user's words cannot be kept unchanged. Save it as UTF-8. Nothing was recorded.`,
      "USER_DECISION_WORDS_NOT_UTF8",
    );
  }
}
function inputFile(source) {
  try {
    return JSON.parse(fs.readFileSync(path.resolve(source), "utf8"));
  } catch (error) {
    fail(`--input ${source} cannot be read as JSON: ${error.message} Nothing was recorded.`, "USER_DECISION_INPUT_INVALID");
  }
}

export async function updateUserDecisionFromCli({ root, action, options }) {
  const { input: inputOption, "user-words-file": wordsFile, ...flags } = options;
  const fields = {
    request_id: flags.request,
    follows: flags.follows,
    question: flags.question,
    together: flags.together?.split(",").map((id) => id.trim()),
    recorder_note: flags.note,
    answer: flags.answer,
    reason: flags.reason,
  };
  for (const key of Object.keys(fields)) if (fields[key] === undefined) delete fields[key];
  if (inputOption !== undefined) {
    const input = inputFile(inputOption);
    if (action === "raise" && plainObject(input)) {
      if (fields.question !== undefined)
        fail("Give the question with --question or in the --input file, not both. Nothing was recorded.", "USER_DECISION_ACTION_INVALID");
      Object.assign(fields, input);
    } else if (action === "waiting_work" && Array.isArray(input)) fields.waiting_work = input;
    else
      fail(
        "--input is a JSON object for decision raise and a JSON list of to-dos for decision waiting-work; no other decision command takes it. Nothing was recorded.",
        "USER_DECISION_ACTION_INVALID",
      );
  }
  checkArguments(action, [...Object.keys(fields), ...(wordsFile === undefined ? [] : ["user_words"])], CLI_NAMES);
  if (wordsFile !== undefined) fields.user_words = await exactText(wordsFile);
  // Fields of an --input file keep their own names.
  return updateUserDecision(
    { ...fields, root, action },
    { names: { follows: CLI_NAMES.follows, user_words: CLI_NAMES.user_words, recorder_note: CLI_NAMES.recorder_note } },
  );
}
