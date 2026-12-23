// The state of a request for the user's decision is computed twice: by the
// record reader, and by the Graph Explorer page from the nodes of its copy. One
// set of cases, each written into one Project, is read by both.
import assert from "node:assert/strict";
import test from "node:test";
import { explorerStatus } from "../scripts/graph-explorer/status-model.js";
import { readUserDecisionRequests } from "../scripts/lib/session/user-decision-requests.mjs";
import { buildGraphExplorerSnapshot } from "../scripts/lib/world/graph-explorer.mjs";
import { CHAINS, chainProject } from "./helpers/user-decision-chains.mjs";

// Both readers reduced to one form: request -> state, closed, to-dos, ends.
const byReader = (root) => {
  const { requests, unreadable } = readUserDecisionRequests({ root, includeClosed: true, limit: 200 });
  return new Map([
    ...unreadable.map((item) => [item.requestId, { state: "unreadable" }]),
    ...requests.map((item) => [
      item.requestId,
      {
        state: item.state,
        closed: item.closed,
        waitingWork: Object.fromEntries(item.waitingWork.map((todo) => [todo.todoId, todo.status === "found" ? todo.todoStatus : todo.status])),
        tasks: item.waitingWork.map((todo) => todo.task),
        ends: item.ends?.map((end) => end.kind) ?? null,
        words: item.answer?.userWords ?? null,
      },
    ]),
  ]);
};
const byPage = async (root) => {
  const { decisions } = explorerStatus.model(await buildGraphExplorerSnapshot({ root }));
  return new Map([
    ...decisions.unreadable.map((item) => [item.id, { state: "unreadable" }]),
    ...[...decisions.open, ...decisions.closed].map((item) => [
      item.id,
      {
        state: item.state,
        closed: item.closed,
        waitingWork: Object.fromEntries((item.waitingWork || []).map((todo) => [todo.todoId, todo.status])),
        tasks: (item.waitingWork || []).map((todo) => (todo.status === "conflict" ? null : todo.task)),
        ends: item.ends?.map((end) => end.kind) ?? null,
        words: item.closing?.userWords ?? null,
      },
    ]),
  ]);
};

for (const item of CHAINS)
  test(`the record reader and the page agree: ${item.name}`, async (t) => {
    const p = chainProject(t, item);
    const reader = byReader(p.root),
      page = await byPage(p.root);
    assert.deepEqual([...page].sort(), [...reader].sort());
    for (const [name, { waitingWork, ends, ...expected }] of Object.entries(item.expected)) {
      const seen = page.get(p.ids.get(name));
      for (const [key, value] of Object.entries(expected)) assert.equal(seen[key], value, `${name} ${key}`);
      if (waitingWork) assert.deepEqual(seen.waitingWork, Object.fromEntries(Object.entries(waitingWork).map(([todo, status]) => [p.todoId(todo), status])));
      if (ends) assert.deepEqual([...seen.ends].sort(), ends);
    }
    assert.equal(page.size, Object.keys(item.expected).length);
  });
