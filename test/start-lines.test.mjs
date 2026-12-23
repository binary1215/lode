import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import plugin from "../scripts/opencode-plugin.mjs";
import { initializeProject } from "../scripts/lib/head-core.mjs";
import { addMemory } from "../scripts/lib/session/bounded-memory.mjs";
import { inspectProject } from "../scripts/lib/session/lode-core.mjs";
import { updateProjectDirection } from "../scripts/lib/session/project-direction.mjs";
import { createSessionHostAdapter } from "../scripts/lib/session/session-host-adapter.mjs";
import { startDecisionRequests } from "../scripts/lib/session/decision-request-start.mjs";
import { MAX_CONTEXT_CHARACTERS, startSessionId, startupProjection } from "../scripts/lib/session/session-host-context-projection.mjs";
import { createLodeSession, withSessionRoute } from "../scripts/lib/session/session-routing.mjs";
import { recordSessionWorkEvidence } from "../scripts/lib/session/session-work-context.mjs";
import { raiseUserDecisionRequest } from "../scripts/lib/session/user-decision-requests.mjs";
import { nothingSavedLine } from "../scripts/lib/session/start-lines.mjs";
import { sessionStartContext, startMemoryOutput } from "../scripts/session-host-hook.mjs";

// Synthetic Host events and a synthetic OpenCode client; no real Host starts here.
const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HOSTS = ["claude", "codex", "opencode"];

function project(t) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "lode-start-lines-")));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const root = path.join(base, "project"),
    state = path.join(base, "state");
  fs.mkdirSync(root);
  initializeProject({ root, pluginRoot, runtimes: HOSTS });
  const environment = { LODE_AGENT_OPERATIONAL_STATE_ROOT: state, HEAD_AGENT_OPERATIONAL_STATE_ROOT: state };
  const { sessionId } = inspectProject(root).state;
  const adapter = (runtime, id, env = environment) => createSessionHostAdapter({ runtime, nativeSessionId: id, environment: env });
  for (const runtime of HOSTS) adapter(runtime, "bound").select({ root, sessionId, expectedRevision: 0 });
  // The start as the Host gets it, and the context it had before these sentences.
  const start = async (runtime, id, env = environment) => {
    if (runtime !== "opencode")
      return (await sessionStartContext({ runtime, event: { hook_event_name: "SessionStart", source: "resume", cwd: root, session_id: id }, environment: env }))
        .hookSpecificOutput.additionalContext;
    const client = { session: { get: async () => ({ data: { id, projectID: "p", directory: root } }) } };
    const hooks = await plugin.server({ client, project: { id: "p" }, directory: root }, { environment: env });
    try {
      const output = { system: [] };
      await hooks["experimental.chat.system.transform"]({ sessionID: id, model: {} }, output);
      return output.system.join("\n");
    } finally {
      await hooks.dispose();
    }
  };
  const context = async (runtime, id, env = environment) => {
    const entry = await adapter(runtime, id, env).enter({ root });
    return startupProjection(entry, root, runtime, undefined, { decisionRequests: startDecisionRequests({ root, sessionId: startSessionId(entry) }) });
  };
  return { base, root, sessionId, environment, adapter, start, context, route: (run) => withSessionRoute(root, sessionId, run) };
}
async function eachStart(p, check) {
  for (const runtime of HOSTS) for (const id of ["new", "bound"]) await check(runtime, id, `${runtime}, ${id} conversation`);
}

test("a start with nothing saved is one plain sentence on every Host, and selects nothing", async (t) => {
  const p = project(t);
  assert(nothingSavedLine().length <= 300 && !/[{}\n]/.test(nothingSavedLine()));
  await eachStart(p, async (runtime, id, label) => assert.equal(await p.start(runtime, id), nothingSavedLine(), label));
  for (const runtime of HOSTS) assert.equal(p.adapter(runtime, "new").read({ root: p.root }).status, "absent", runtime);
});

const state = (p, fields) => {
  const file = path.join(p.root, ".lode", "sessions", "current.json");
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), ...fields }));
};
const saved = {
  "an open question for the user": (p) => p.route(() => raiseUserDecisionRequest({ root: p.root, input: { question: "Which one?" } })),
  "a question folder that cannot be read": (p) => fs.writeFileSync(path.join(p.root, ".lode", "user-decisions"), "x"),
  "a Project memory item": (p) => addMemory({ root: p.root, scope: "project", text: "Use tabs", basis: "the user", environment: {} }),
  "a Session memory item": (p) => p.route(() => addMemory({ root: p.root, scope: "session", text: "Use tabs", basis: "the user", environment: {} })),
  "a work record": (p) => p.route(() => recordSessionWorkEvidence({ root: p.root, input: { summary: "Looked at the parser" } })),
  "an open to-do": (p) =>
    p.route(() =>
      recordSessionWorkEvidence({
        root: p.root,
        input: { summary: "Plan", todos: [{ todoId: "todo-a", task: "A", status: "pending", nextAction: "Start", origin: "lode-proposed" }] },
      }),
    ),
  "a direction": (p) => updateProjectDirection({ root: p.root, input: { goal: "Ship it" } }),
  "a Run without a checkpoint": (p) => state(p, { activeRunId: "run-a" }),
};
for (const [what, save] of Object.entries(saved))
  test(`${what} keeps the start context it had`, async (t) => {
    const p = project(t);
    save(p);
    await eachStart(p, async (runtime, id, label) => {
      const text = await p.start(runtime, id),
        context = await p.context(runtime, id);
      // OpenCode has its memory in the same text, after the context.
      assert(runtime === "opencode" ? text.startsWith(context) : text === context, label);
    });
  });

test("a lost binding and a choice among several Sessions keep the start context they had", async (t) => {
  const p = project(t);
  for (const runtime of HOSTS) {
    const adapter = p.adapter(runtime, "bound");
    adapter.lose({ root: p.root, expectedRevision: adapter.read({ root: p.root }).revision });
    assert.equal(await p.start(runtime, "bound"), await p.context(runtime, "bound"), `${runtime}, lost`);
  }
  createLodeSession({ root: p.root, purpose: "Another task" });
  for (const runtime of HOSTS) assert.equal(await p.start(runtime, "new"), await p.context(runtime, "new"), `${runtime}, several Sessions`);
});

test("two state-root names for different folders are said in one sentence before the context, without a value", async (t) => {
  const p = project(t),
    differ = { ...p.environment, HEAD_AGENT_OPERATIONAL_STATE_ROOT: path.join(p.base, "another-state") };
  await eachStart(p, async (runtime, id, label) => {
    const [line, ...rest] = (await p.start(runtime, id, differ)).split("\n");
    assert.match(line, /LODE_AGENT_OPERATIONAL_STATE_ROOT and HEAD_AGENT_OPERATIONAL_STATE_ROOT name different folders/, label);
    assert.match(line, /not being read; remove HEAD_AGENT_OPERATIONAL_STATE_ROOT/, label);
    assert(!line.includes(p.base) && !line.includes("another-state"), label);
    assert.equal(rest.join("\n"), await p.context(runtime, id, differ), label);
    assert(!(await p.start(runtime, id)).includes("OPERATIONAL_STATE_ROOT"), label);
  });
  const event = { hook_event_name: "SessionStart", source: "startup", cwd: p.root, session_id: "bound" };
  assert.equal(await startMemoryOutput({ event, environment: differ }), null, "the memory command stays silent");
});

test("one empty Session with an open question gets the question on every Host, never the plain sentence", async (t) => {
  const p = project(t),
    differ = { ...p.environment, HEAD_AGENT_OPERATIONAL_STATE_ROOT: path.join(p.base, "another-state") };
  await eachStart(p, async (runtime, id, label) => assert.equal(await p.start(runtime, id), nothingSavedLine(), label));
  const { request } = p.route(() => raiseUserDecisionRequest({ root: p.root, input: { question: "Keep the old format?" } }));
  await eachStart(p, async (runtime, id, label) => {
    const { decisionRequests } = JSON.parse(await p.start(runtime, id));
    assert.equal(decisionRequests.waiting.count, 1, label);
    assert.deepEqual(decisionRequests.waiting.ids, id === "bound" ? [request.requestId] : undefined, label);
    // Together with the state-root sentence, inside the Host's one limit.
    const text = await p.start(runtime, id, differ),
      end = text.indexOf("\n");
    assert.match(text.slice(0, end), /name different folders/, label);
    assert.equal(JSON.parse(text.slice(end + 1)).decisionRequests.waiting.count, 1, label);
    assert(text.length <= MAX_CONTEXT_CHARACTERS[runtime], label);
  });
});
