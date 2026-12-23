import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { USER_DECISION_FOLDER } from "../storage/user-decision-record.mjs";

const require = createRequire(import.meta.url);
const MAX_IDS = 3;

// What a conversation's start says about recorded questions for the user
// (user-decision-requests.mjs), or null when there is nothing to say. Counts,
// one time and a few ids, never the question or an answer. It reads only: no
// lock, no write, no selection. Every failure means nothing is said.
//
// With a selected Session: what waits on it, and its own closed requests whose
// named to-do is still open. Without one: the Project's count alone.
export function startDecisionRequests({ root, sessionId = null } = {}) {
  try {
    // Most Projects have no such folder, and then no reader is loaded.
    if (![".lode", ".head"].some((directory) => fs.existsSync(path.join(root, directory, USER_DECISION_FOLDER)))) return null;
    const { readUserDecisionRequests } = require("./user-decision-requests.mjs");
    const { requests, unreadable: notRead } = readUserDecisionRequests({ root, includeClosed: Boolean(sessionId), limit: null, readTodos: false });
    // A stray file in the folder is not a request.
    const unreadable = notRead.filter((item) => item.requestId);
    const waiting = requests.filter((request) => !request.closed && (!sessionId || (request.to ?? request.raisedBy) === sessionId));
    const mayBeUsed = requests.some((request) => request.closed && request.raisedBy === sessionId && request.waitingWork.length);
    const closed = mayBeUsed ? closedWithOpenTodo(readUserDecisionRequests, { root, sessionId }) : [];
    if (!waiting.length && !closed.length && !unreadable.length) return null;
    const ids = (list) => (sessionId ? { ids: list.slice(0, MAX_IDS).map((request) => request.requestId) } : {});
    return {
      of: sessionId ? "session" : "project",
      ...(waiting.length ? { waiting: { count: waiting.length, oldest: waiting[0].recordedAt, ...ids(waiting) } } : {}),
      ...(closed.length ? { closedWithOpenTodo: { count: closed.length, ...ids(closed) } } : {}),
      ...(unreadable.length ? { unreadable: unreadable.length } : {}),
    };
  } catch {
    return null;
  }
}

// A to-do with two current versions still counts as open; one that is missing
// or cannot be read keeps no closed request here.
function closedWithOpenTodo(readUserDecisionRequests, { root, sessionId }) {
  return readUserDecisionRequests({ root, raisedBy: sessionId, includeClosed: true, limit: null }).requests.filter(
    (request) => request.closed && request.waitingWork.some((todo) => todo.open || todo.status === "conflict"),
  );
}
