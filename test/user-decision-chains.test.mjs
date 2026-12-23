// The state of a request for the user's decision is computed twice: by the
// record reader, and by the Graph Explorer page from the nodes of its copy. One
// set of cases, each written into one Project, is read by both.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { explorerStatus } from "../scripts/graph-explorer/status-model.js";
import { readUserDecisionRequests } from "../scripts/lib/session/user-decision-requests.mjs";
import { buildGraphExplorerSnapshot } from "../scripts/lib/world/graph-explorer.mjs";
import { CHAINS, chainProject } from "./helpers/user-decision-chains.mjs";

// Both readers reduced to one form, in one order.
const form = ({ id, state, closed = false, waitingWork = [], ends = null, replacedBy = null, answer = null }) => ({
  id,
  state,
  closed,
  waitingWork: waitingWork.map(({ todoId, sessionId, status, task, mayBeOlder }) => ({ todoId, sessionId, status, task, mayBeOlder })),
  ends: ends?.map(({ id: end, kind }) => ({ id: end, kind })).sort((a, b) => (a.id < b.id ? -1 : 1)) ?? null,
  replacedBy: replacedBy?.map(({ id: by, question }) => ({ id: by, question })) ?? [],
  answer,
});
const inOrder = (items) => items.map(form).sort((a, b) => (a.id < b.id ? -1 : 1));
const byReader = (root) => {
  const { requests, unreadable } = readUserDecisionRequests({ root, includeClosed: true, limit: null });
  const replacing = (item) => item.replacedBy.map((by) => ({ id: by.requestId, question: by.question }));
  return inOrder([
    ...unreadable.map((item) => ({ id: item.requestId, state: item.state, closed: item.state === "replaced", replacedBy: replacing(item) })),
    ...requests.map((item) => ({
      id: item.requestId,
      state: item.state,
      closed: item.closed,
      waitingWork: item.waitingWork.map((todo) => ({ ...todo, status: todo.status === "found" ? todo.todoStatus : todo.status })),
      ends: item.ends?.map((end) => ({ id: end.recordId, kind: end.kind })),
      replacedBy: replacing(item),
      answer: item.answer && (item.answer.userWords ?? item.answer.answer),
    })),
  ]);
};
const byPage = async (root) => {
  const { open, closed, unreadable } = explorerStatus.model(await buildGraphExplorerSnapshot({ root })).decisions;
  return inOrder([
    ...unreadable.map((item) => ({ id: item.id, state: "unreadable" })),
    ...[...open, ...closed].map((item) => ({
      ...item,
      // The page has the task of one of the versions at hand; the reader names none.
      waitingWork: item.waitingWork?.map((todo) => (todo.status === "conflict" ? { ...todo, task: null } : todo)),
      answer: item.closing && (item.closing.userWords ?? item.closing.answer),
    })),
  ]);
};

for (const item of CHAINS)
  test(`the record reader and the page agree: ${item.name}`, async (t) => {
    const p = chainProject(t, item);
    const reader = byReader(p.root),
      page = await byPage(p.root);
    assert.deepEqual(page, reader);
    const names = new Map([...p.ids].map(([name, id]) => [id, name]));
    assert.deepEqual(
      Object.fromEntries(
        page.map((seen) => {
          const expected = item.expected[names.get(seen.id)],
            todos = Object.fromEntries(seen.waitingWork.map((todo) => [todo.todoId.replace("todo-", ""), todo.status])),
            facts = {
              state: seen.state,
              closed: seen.closed,
              waitingWork: Array.isArray(expected.waitingWork) ? Object.keys(todos) : todos,
              mayBeOlder: seen.waitingWork
                .filter((todo) => todo.mayBeOlder)
                .map((todo) => todo.todoId.replace("todo-", ""))
                .sort(),
              ends: seen.ends?.map((end) => end.kind).sort(),
              replacedBy: seen.replacedBy.map((by) => names.get(by.id)),
            };
          return [names.get(seen.id), Object.fromEntries(Object.keys(expected).map((key) => [key, facts[key]]))];
        }),
      ),
      item.expected,
    );
    // The record index only makes reading faster: without it both say the same.
    fs.rmSync(path.join(p.root, ".lode/graph-discovery"), { recursive: true, force: true });
    assert.deepEqual(byReader(p.root), reader, "the reader without the index");
    assert.deepEqual(await byPage(p.root), page, "the page without the index");
  });
