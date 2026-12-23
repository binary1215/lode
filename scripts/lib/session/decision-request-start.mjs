import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { USER_DECISION_FOLDER } from "../storage/user-decision-record.mjs";

const require = createRequire(import.meta.url);
const MAX_IDS = 3;
// Without a covering record index, a to-do's state costs reading every work record
// of its Session: about 0.3 seconds for this many, and OpenCode starts on every request.
export const START_TODO_RECORD_LIMIT = 200;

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
    // To-dos are looked up only for this Session's closed requests.
    const closedHere = (request) => request.closed && request.raisedBy === sessionId;
    const { requests, counts, folderProblem } = readUserDecisionRequests({
      root,
      includeClosed: Boolean(sessionId),
      limit: null,
      readTodos: closedHere,
      todoRecordLimit: START_TODO_RECORD_LIMIT,
    });
    const waiting = requests.filter((request) => !request.closed && (!sessionId || (request.to ?? request.raisedBy) === sessionId));
    // A to-do with two current versions still counts as open; one that is missing
    // or cannot be read keeps no closed request here.
    const closed = requests.filter((request) => closedHere(request) && request.waitingWork.some((todo) => todo.open || todo.status === "conflict"));
    // Not known to be open work, so it is said apart.
    const notRead = requests.filter(
      (request) => closedHere(request) && !closed.includes(request) && request.waitingWork.some((todo) => todo.status === "not-read"),
    );
    if (!waiting.length && !closed.length && !notRead.length && !counts.unreadable && !folderProblem) return null;
    const ids = (list) => (sessionId ? { ids: list.slice(0, MAX_IDS).map((request) => request.requestId) } : {});
    return {
      of: sessionId ? "session" : "project",
      ...(waiting.length ? { waiting: { count: waiting.length, oldest: waiting[0].recordedAt, ...ids(waiting) } } : {}),
      ...(closed.length ? { closedWithOpenTodo: { count: closed.length, ...ids(closed) } } : {}),
      ...(notRead.length ? { closedTodoStateNotRead: { count: notRead.length, ...ids(notRead) } } : {}),
      ...(counts.unreadable ? { unreadable: counts.unreadable } : {}),
      ...(folderProblem ? { folderUnreadable: true } : {}),
    };
  } catch {
    return null;
  }
}
