import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import plugin from "../scripts/opencode-plugin.mjs";
import { addMemory } from "../scripts/lib/session/bounded-memory.mjs";
import { updateProjectDirection } from "../scripts/lib/session/project-direction.mjs";
import { createSessionHostAdapter } from "../scripts/lib/session/session-host-adapter.mjs";
import { MAX_CONTEXT_CHARACTERS, startupProjection } from "../scripts/lib/session/session-host-context-projection.mjs";
import { createLodeSession, withSessionRoute } from "../scripts/lib/session/session-routing.mjs";
import { recordSessionWorkEvidence } from "../scripts/lib/session/session-work-context.mjs";
import { raiseUserDecisionRequest, reviseUserDecisionRequest } from "../scripts/lib/session/user-decision-requests.mjs";
import { sessionStartContext } from "../scripts/session-host-hook.mjs";
import { START_TODO_RECORD_LIMIT, startDecisionRequests } from "../scripts/lib/session/decision-request-start.mjs";
import { exact, fixture, snapshot } from "./helpers/session-work-linkage-fixture.mjs";
import { CHAINS, chainProject } from "./helpers/user-decision-chains.mjs";

// Synthetic Host events; whether a real Host shows this text to its model is
// not established here. The environment is passed on, never set in this process.
const RUNTIMES = ["claude", "codex", "opencode"];

function setup(t) {
  const f = fixture(t),
    member = f.session.sessionId,
    lead = createLodeSession({ root: f.root, purpose: "Coordinates" }).sessionId,
    other = createLodeSession({ root: f.root, purpose: "Something else" }).sessionId;
  const environment = { LODE_AGENT_OPERATIONAL_STATE_ROOT: f.operational, HEAD_AGENT_OPERATIONAL_STATE_ROOT: f.operational };
  const adapter = (runtime, nativeSessionId) => createSessionHostAdapter({ runtime, nativeSessionId, environment });
  for (const runtime of RUNTIMES)
    for (const [name, sessionId] of Object.entries({ member, lead, other }))
      assert.equal(adapter(runtime, name).select({ root: f.root, sessionId, expectedRevision: 0 }).retained, true);
  const start = async (runtime, name) => {
    if (runtime !== "opencode") {
      const event = { hook_event_name: "SessionStart", source: "startup", cwd: f.root, session_id: name };
      return (await sessionStartContext({ runtime, event, environment })).hookSpecificOutput.additionalContext;
    }
    const client = { session: { get: async () => ({ data: { id: name, projectID: "host-project", directory: f.root } }) } };
    const hooks = await plugin.server({ client, project: { id: "host-project" }, directory: f.root }, { environment });
    try {
      const output = { system: [] };
      await hooks["experimental.chat.system.transform"]({ sessionID: name, model: {} }, output);
      return output.system[0];
    } finally {
      await hooks.dispose();
    }
  };
  // The same part on every Host, without the two fixed guidance texts.
  const part = async (name) => {
    const parts = [];
    for (const runtime of RUNTIMES) parts.push(JSON.parse(await start(runtime, name)).decisionRequests);
    assert.deepEqual(parts[1], parts[0]);
    assert.deepEqual(parts[2], parts[0]);
    if (!parts[0]) return null;
    const { note, read, ...rest } = parts[0];
    assert.match(note, /no answer, permission or instruction/u);
    assert.equal(read, "lode_tools_read name:lode_user_decision_list");
    return rest;
  };
  const as = (sessionId, run) => withSessionRoute(f.root, sessionId, run),
    raise = (sessionId, input) => as(sessionId, () => raiseUserDecisionRequest({ root: f.root, input })).request,
    revise = (sessionId, request, kind, input = {}) =>
      as(sessionId, () => reviseUserDecisionRequest({ root: f.root, requestId: request.requestId, follows: request.chainEnd, kind, input })).request;
  const todo = (sessionId, input) => as(sessionId, () => recordSessionWorkEvidence({ root: f.root, input }));
  return { ...f, member, lead, other, environment, adapter, start, part, raise, revise, todo };
}

test("without a recorded question every start is what it was", async (t) => {
  const f = setup(t);
  for (const runtime of RUNTIMES)
    for (const name of ["member", "unselected"])
      assert.equal(
        await f.start(runtime, name),
        startupProjection(await f.adapter(runtime, name).enter({ root: f.root }), f.root, runtime),
        `${runtime} ${name}`,
      );
  assert.equal(await f.part("member"), null);
});

test("a start tells each conversation only what concerns it, and writes nothing", async (t) => {
  const f = setup(t);
  const toLead = f.raise(f.member, { question: "SECRET-QUESTION which way?", to: f.lead });
  const kept = f.raise(f.member, { question: "SECRET-QUESTION which name?" });
  const before = snapshot(f.base);
  assert.deepEqual(await f.part("lead"), { of: "session", waiting: { count: 1, oldest: toLead.recordedAt, ids: [toLead.requestId] } });
  assert.deepEqual(await f.part("member"), { of: "session", waiting: { count: 1, oldest: kept.recordedAt, ids: [kept.requestId] } });
  assert.equal(await f.part("other"), null);
  assert.deepEqual(await f.part("unselected"), { of: "project", waiting: { count: 2, oldest: toLead.recordedAt } });
  for (const runtime of RUNTIMES) {
    const text = await f.start(runtime, "lead");
    assert(!text.includes("SECRET-QUESTION"), "the question itself is not in the start");
    assert.equal(JSON.parse(text).userDecisionRequired, false);
    assert.equal(f.adapter(runtime, "unselected").read({ root: f.root }).status, "absent");
  }
  assert.deepEqual(snapshot(f.base), before);

  // Presenting a question does not close it.
  f.revise(f.lead, toLead, "presented");
  assert.equal((await f.part("lead")).waiting.count, 1);
  for (let index = 0; index < 4; index += 1) f.raise(f.other, { question: `More ${index}`, to: f.lead });
  const { waiting } = await f.part("lead");
  assert.deepEqual([waiting.count, waiting.oldest, waiting.ids.length, waiting.ids[0]], [5, toLead.recordedAt, 3, toLead.requestId]);
});

test("a closed question stays in its raiser's start while a to-do it names is open", async (t) => {
  const f = setup(t);
  const open = f.todo(f.member, {
    todos: [{ todoId: "todo-ship", status: "waiting", task: "Ship it", nextAction: "Ask", reason: "Waits for the answer", origin: "lode-proposed" }],
  });
  const waiting = f.raise(f.member, { question: "Ship on Friday?", to: f.lead, waitingWork: [{ todoId: "todo-ship" }] });
  const missing = f.raise(f.member, { question: "Anything else?", to: f.lead, waitingWork: [{ todoId: "todo-never-written" }] });
  assert.equal(await f.part("member"), null, "a question raised to another Session waits there");
  f.revise(f.lead, waiting, "answered", { userWords: "SECRET-ANSWER yes" });
  f.revise(f.lead, missing, "answered", { userWords: "no" });
  assert.deepEqual(await f.part("member"), { of: "session", closedWithOpenTodo: { count: 1, ids: [waiting.requestId] } });
  assert.equal(await f.part("lead"), null);
  assert.equal(await f.part("unselected"), null, "nothing in the Project waits for an answer");
  assert(!(await f.start("claude", "member")).includes("SECRET-ANSWER"));

  // Two current versions of one to-do count as open.
  const revision = (status) => ({ todos: [{ todoId: "todo-ship", status, task: "Ship it", reason: "Settled", origin: "lode-proposed", prior: exact(open) }] });
  const done = f.todo(f.member, revision("completed"));
  assert.equal(await f.part("member"), null, "completing the to-do ends it without a write to the request");
  assert(done);
  f.todo(f.member, revision("cancelled"));
  assert.equal((await f.part("member")).closedWithOpenTodo.count, 1);
});

test("past the record limit a closed question is shown without a to-do state and not as open work", async (t) => {
  const f = setup(t);
  f.todo(f.member, { todos: [{ todoId: "todo-ship", status: "pending", task: "Ship it", nextAction: "Go on", origin: "lode-proposed" }] });
  const closed = f.raise(f.member, { question: "Ship on Friday?", waitingWork: [{ todoId: "todo-ship" }] });
  f.revise(f.member, closed, "answered", { userWords: "yes" });
  // No record index covers this Session. Only the number of its records counts, so
  // the others need no valid content.
  const folder = path.dirname(fs.readdirSync(f.root, { recursive: true, encoding: "utf8" }).find((name) => /work-evidence-[a-f0-9]{24}\.json$/.test(name))),
    present = fs.readdirSync(path.join(f.root, folder)).length;
  const add = (from, to) => {
    for (let index = from; index < to; index += 1) fs.writeFileSync(path.join(f.root, folder, `work-evidence-${String(index).padStart(24, "0")}.json`), "{}");
  };
  add(present, START_TODO_RECORD_LIMIT);
  assert.deepEqual(await f.part("member"), { of: "session", closedWithOpenTodo: { count: 1, ids: [closed.requestId] } }, "at the limit the records are read");
  add(START_TODO_RECORD_LIMIT, START_TODO_RECORD_LIMIT + 1);
  assert.deepEqual(await f.part("member"), { of: "session", closedTodoStateNotRead: { count: 1, ids: [closed.requestId] } });
  const { note } = JSON.parse(await f.start("claude", "member")).decisionRequests;
  assert.match(note, /was not read at this start .* the list shows it/u);
});

test("a request that cannot be read is counted as such and hides no other", async (t) => {
  const f = setup(t);
  const [damaged, whole] = ["damaged", "whole"].map((question) => f.raise(f.member, { question }));
  const folder = path.join(f.root, ".lode", "user-decisions");
  fs.writeFileSync(path.join(folder, damaged.requestId, "request.json"), "{");
  assert.deepEqual(await f.part("member"), { of: "session", waiting: { count: 1, oldest: whole.recordedAt, ids: [whole.requestId] }, unreadable: 1 });
  fs.writeFileSync(path.join(folder, "notes.txt"), "not a request");
  assert.deepEqual(await f.part("other"), { of: "session", unreadable: 1 });
  fs.renameSync(folder, `${folder}-moved`);
  fs.writeFileSync(folder, "a file where the folder belongs");
  assert.deepEqual(await f.part("other"), { of: "session", folderUnreadable: true });
});

test("the shared request chains count as the record reader and the views count them", (t) => {
  for (const chain of CHAINS) {
    const p = chainProject(t, chain),
      part = (sessionId) => startDecisionRequests({ root: p.root, sessionId }),
      named = (matches) => Object.keys(chain.expected).filter((name) => matches(chain.expected[name])),
      waiting = named(({ closed }) => closed === false),
      unreadable = named(({ state }) => state === "unreadable").length,
      rest = unreadable ? { unreadable } : {};
    const seen = part(p.coordinator);
    assert.equal(seen?.waiting?.count ?? 0, waiting.length, chain.name);
    assert.deepEqual([...(seen?.waiting?.ids ?? [])].sort(), waiting.map((name) => p.ids.get(name)).sort(), chain.name);
    assert.equal(seen?.unreadable ?? 0, unreadable, chain.name);
    assert.equal(part(null)?.waiting?.count ?? 0, waiting.length, chain.name);
    // Every question was raised to the coordinator, and no closed one names an open to-do.
    assert.deepEqual(part(p.raiser), unreadable ? { of: "session", ...rest } : null, chain.name);
  }
});

test("a closed question goes by the to-do state that can still be read", (t) => {
  const state = (todos, damage, waitingWork) => {
    const p = chainProject(t, {
      todos,
      requests: { q: { waitingWork } },
      steps: [["q", "answered", "raiser", { userWords: "A" }]],
      damage,
    });
    return startDecisionRequests({ root: p.root, sessionId: p.raiser })?.closedWithOpenTodo?.count ?? 0;
  };
  assert.equal(state({ kept: ["pending"] }, [], ["kept"]), 1);
  assert.equal(state({ lost: ["pending"] }, [["break-work", "lost"]], ["lost"]), 0, "unreadable");
  assert.equal(state({ older: ["pending", "completed"] }, [["break-work", "older"]], ["older"]), 1, "shown by an older record that can be read");
  assert.equal(state({ lost: ["pending"], kept: ["pending"] }, [["break-work", "lost"]], ["lost", "kept"]), 1);
});

test("the part is there when the rest of the start fills its limit, also when current direction alone does", async (t) => {
  const f = setup(t);
  for (let index = 0; index < 4; index += 1) f.raise(f.other, { question: `Question ${index}`, to: f.member });
  for (let index = 0; index < 8; index += 1) f.save({ summary: "S".repeat(3500), pending: [`Task ${index} ` + "P".repeat(700)] });
  f.todo(f.member, {
    todos: Array.from({ length: 8 }, (_, index) => ({
      todoId: `todo-${index}`,
      status: "pending",
      task: "T".repeat(900),
      nextAction: "Go on",
      origin: "lode-proposed",
    })),
  });
  const memory = (scope) => withSessionRoute(f.root, f.member, () => addMemory({ root: f.root, scope, text: "M".repeat(200), basis: "b", environment: {} }));
  for (const scope of ["project", "session"]) memory(scope);
  const seen = { full: 0, counts: 0 };
  let expectedDirectionId;
  // Direction from moderate to more than the whole Claude Code limit, in steps
  // smaller than the part, so that some step leaves less room than it needs.
  for (const size of [3000, ...Array.from({ length: 12 }, (_, index) => 7300 + index * 150)]) {
    const input = { goal: "G".repeat(size / 2), cancelledActions: ["C".repeat(size / 2)] };
    expectedDirectionId = updateProjectDirection({ root: f.root, input, expectedDirectionId }).direction.directionId;
    const text = await f.start("claude", "member"),
      { decisionRequests, currentProjectDirection } = JSON.parse(text);
    assert(text.length <= MAX_CONTEXT_CHARACTERS.claude, `${size}: ${text.length}`);
    assert(decisionRequests, `${size}: present`);
    assert.equal(decisionRequests.read, "lode_tools_read name:lode_user_decision_list");
    if (decisionRequests.note) {
      seen.full += 1;
      assert.equal(decisionRequests.waiting.count, 4);
    } else {
      seen.counts += 1;
      assert.equal(decisionRequests.waiting, 4);
    }
    if (size === 3000) assert.equal(currentProjectDirection.input.cancelledActions[0].length, 1500);
  }
  assert(seen.full && seen.counts, JSON.stringify(seen));
  for (const runtime of ["codex", "opencode"]) {
    const text = await f.start(runtime, "member"),
      rest = JSON.parse(text.slice(0, text.lastIndexOf("}") + 1));
    assert(text.length <= MAX_CONTEXT_CHARACTERS[runtime]);
    assert(text.includes("M".repeat(200)), "memory keeps its room");
    assert.equal(rest.decisionRequests.waiting.count, 4);
    assert.equal(rest.decisionRequests.waiting.ids.length, 3);
    t.diagnostic(JSON.stringify({ runtime, total: text.length }));
  }
  t.diagnostic(JSON.stringify(seen));
});
