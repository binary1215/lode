import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import plugin from "../scripts/opencode-plugin.mjs";
import { MEMORY_LIMITS, addMemory as writeMemory } from "../scripts/lib/session/bounded-memory.mjs";
import { createLodeSession } from "../scripts/lib/session/session-routing.mjs";
import { createSessionHostAdapter } from "../scripts/lib/session/session-host-adapter.mjs";
import { MAX_CONTEXT_CHARACTERS, startupProjection } from "../scripts/lib/session/session-host-context-projection.mjs";
import { nativeClearHandoffPending } from "../scripts/lib/session/session-clear-handoff.mjs";
import { appendUserPromptReference } from "../scripts/lib/session/user-prompt-reference.mjs";
import { updateProjectDirection } from "../scripts/lib/session/project-direction.mjs";
import { withProjectMutation } from "../scripts/lib/storage/project-mutation-lock.mjs";
import { observeNativeHook } from "../scripts/lib/session/native-session-observations.mjs";
import { runSessionHostHook, sessionStartContext, startMemoryOutput } from "../scripts/session-host-hook.mjs";
import { fixture, pluginRoot, snapshot } from "./helpers/session-work-linkage-fixture.mjs";

// Synthetic Host events and a synthetic OpenCode client. Whether a real Host
// shows this text to its model is not established here.
const HOOK = path.join(pluginRoot, "scripts/session-host-hook.mjs");
const PROJECT = { scope: "project", text: "Answer in Korean", basis: "the user, first conversation" };
const SESSION = { scope: "session", text: "Do not retry the flaky upload", basis: "the user's correction" };

// The memory switch as a user who never set it has it, whatever this process has.
const addMemory = (item) => writeMemory({ environment: {}, ...item });

function setup(t, { select = true } = {}) {
  const f = fixture(t),
    // Both names of one folder: child processes inherit what earlier test files
    // of the same run left in process.env, and two different folders are refused.
    environment = { LODE_AGENT_OPERATIONAL_STATE_ROOT: f.operational, HEAD_AGENT_OPERATIONAL_STATE_ROOT: f.operational };
  const host = (runtime, native = "memory-native") => createSessionHostAdapter({ runtime, nativeSessionId: native, environment });
  if (select)
    for (const runtime of ["claude", "codex", "opencode"])
      assert.equal(host(runtime).select({ root: f.root, sessionId: f.session.sessionId, expectedRevision: 0 }).retained, true);
  const event = (fields = {}) => ({ hook_event_name: "SessionStart", source: "startup", cwd: f.root, session_id: "memory-native", ...fields });
  const remember = (item) => f.route(() => addMemory({ root: f.root, ...item }));
  const claude = async (fields, extra = {}) =>
    (await startMemoryOutput({ event: event(fields), environment: { ...environment, ...extra } }))?.hookSpecificOutput.additionalContext ?? null;
  const codex = async (fields, extra = {}) =>
    (await sessionStartContext({ runtime: "codex", event: event(fields), environment: { ...environment, ...extra } })).hookSpecificOutput.additionalContext;
  const opencode = async (fields = {}, extra = {}) => {
    const session = { id: "memory-native", projectID: "host-project", directory: f.root, ...fields };
    const client = { session: { get: async () => ({ data: session }) } };
    const hooks = await plugin.server({ client, project: { id: "host-project" }, directory: f.root }, { environment: { ...environment, ...extra } });
    try {
      const output = { system: ["Original system"] };
      await hooks["experimental.chat.system.transform"]({ sessionID: session.id, model: {} }, output);
      assert.equal(output.system.length, 2);
      return output.system[1];
    } finally {
      await hooks.dispose();
    }
  };
  return { ...f, environment, host, event, remember, claude, codex, opencode };
}
const run = (f, input, args = ["--runtime", "claude", "--memory"], extra = {}) =>
  spawnSync(process.execPath, [HOOK, ...args], {
    input: typeof input === "string" ? input : JSON.stringify(input),
    encoding: "utf8",
    windowsHide: true,
    env: { ...process.env, LODE_AGENT_MEMORY: "", ...f.environment, ...extra },
  });
const bothLayers = (text) => {
  assert.match(text, /current request, constraints and cancellations come first/);
  assert(text.indexOf(PROJECT.text) > 0 && text.indexOf(PROJECT.text) < text.indexOf(SESSION.text), "the Project layer comes first");
};

test("without memory files every Host start is what it was, and the Claude memory command prints nothing", async (t) => {
  const f = setup(t);
  f.save({ summary: "Ordinary recorded work" });
  for (const [runtime, text] of [
    ["codex", await f.codex()],
    ["opencode", await f.opencode()],
  ])
    assert.equal(text, startupProjection(await f.host(runtime).enter({ root: f.root }), f.root, runtime), runtime);
  assert.equal(await f.claude(), null);
  const child = run(f, f.event());
  assert.deepEqual([child.status, child.stdout, child.stderr], [0, "", ""]);
});

test("each Host start delivers the Project layer, then the selected Session's, and writes nothing", async (t) => {
  const f = setup(t);
  f.remember(PROJECT);
  f.remember(SESSION);
  const before = snapshot(f.base);
  for (const source of ["startup", "clear", "compact"]) {
    bothLayers(await f.claude({ source }));
    bothLayers(await f.codex({ source }));
  }
  bothLayers(await f.opencode());
  assert.deepEqual(snapshot(f.base), before);
  const ordinary = (await sessionStartContext({ runtime: "claude", event: f.event(), environment: f.environment })).hookSpecificOutput.additionalContext;
  assert(!ordinary.includes(PROJECT.text), "Claude Code gets memory from its own command only");
  for (const source of ["resume", "fork"]) {
    assert.equal(await f.claude({ source }), null, source);
    assert(!(await f.codex({ source })).includes(PROJECT.text), source);
  }
});

test("without a selected Session, the Project's only Session gives its layer by name and nothing is selected by it", async (t) => {
  const f = setup(t, { select: false });
  // The shared fixture has a second Session; this Project keeps only its default one.
  fs.rmSync(path.join(f.root, ".lode", "sessions", "by-id"), { recursive: true });
  const only = JSON.parse(fs.readFileSync(path.join(f.root, ".lode", "sessions", "current.json"), "utf8")).sessionId;
  // The start context without memory; before anything is saved the start itself is one plain sentence.
  const context = async (runtime) => startupProjection(await f.host(runtime).enter({ root: f.root }), f.root, runtime);
  const bare = { claude: await context("claude"), codex: await context("codex"), opencode: await context("opencode") };
  addMemory({ root: f.root, ...PROJECT });
  addMemory({ root: f.root, ...SESSION });
  const before = snapshot(f.base);
  const memory = await f.claude();
  bothLayers(memory);
  assert(memory.includes(`\nSession memory of ${only}, the Project's only Session (none is selected):\n- [m1]`), memory);
  assert.equal(await f.codex(), bare.codex + "\n\n" + memory);
  assert.equal(await f.opencode(), bare.opencode + "\n\n" + memory);
  const ordinary = await sessionStartContext({ runtime: "claude", event: f.event(), environment: f.environment });
  assert.equal(ordinary.hookSpecificOutput.additionalContext, bare.claude);
  assert.equal(await f.claude({}, { LODE_AGENT_MEMORY: "none" }), null);
  assert(!(await f.claude({}, { LODE_AGENT_MEMORY: "session" })).includes(PROJECT.text));
  for (const runtime of ["claude", "codex", "opencode"]) assert.equal(f.host(runtime).read({ root: f.root }).status, "absent", runtime);
  assert.deepEqual(snapshot(f.base), before);

  // A selection that was lost is not replaced by a guess.
  assert.equal(f.host("claude", "lost-native").lose({ root: f.root, expectedRevision: 0 }).binding.status, "lost");
  const lost = await f.claude({ session_id: "lost-native" });
  assert(lost.includes(PROJECT.text) && !lost.includes(SESSION.text));

  // A selected Session is delivered as before; a second Session ends the only-Session case.
  f.host("claude", "bound-native").select({ root: f.root, sessionId: only, expectedRevision: 0 });
  createLodeSession({ root: f.root });
  const bound = await f.claude({ session_id: "bound-native" });
  bothLayers(bound);
  assert(bound.includes("\nSession memory:\n"));
  const unbound = await f.claude();
  assert(unbound.includes(PROJECT.text) && !unbound.includes(SESSION.text));
});

test("a sub-agent, an unselected Session, a moved Project and no Project get what they should", async (t) => {
  const f = setup(t, { select: false });
  f.remember(PROJECT);
  f.remember(SESSION);
  addMemory({ root: f.root, scope: "session", text: SESSION.text, basis: "the other Session" });
  for (const text of [await f.claude(), await f.codex(), await f.opencode()]) {
    assert(text.includes(PROJECT.text));
    assert(!text.includes(SESSION.text), "no Session is chosen for the caller");
  }
  assert.equal(await f.claude({ agent_id: "agent-1" }), null);
  assert.deepEqual(await sessionStartContext({ runtime: "codex", event: f.event({ agent_id: "agent-1" }), environment: f.environment }), {});
  assert(!(await f.opencode({ parentID: "parent-native" })).includes(PROJECT.text));

  const moved = path.join(f.base, "moved");
  fs.cpSync(f.root, moved, { recursive: true });
  assert.equal(await f.claude({ cwd: moved }), null);
  assert(!(await f.codex({ cwd: moved })).includes(PROJECT.text));
  assert.equal(await f.claude({ cwd: f.base }), null);
});

test("memory arrives whole when the rest of the start context fills its limit", async (t) => {
  const f = setup(t);
  // The largest layers the limits allow, in characters that take two UTF-16
  // units each, old enough to carry their age.
  const now = new Date("2025-01-01T00:00:00Z");
  for (const [scope, limits] of Object.entries(MEMORY_LIMITS)) {
    let left = limits.characters;
    for (let index = 0; index < limits.items; index += 1) {
      const size = Math.min(limits.itemCharacters, Math.floor(left / (limits.items - index))),
        frame = [...`- [m${index + 1}] 2025-01-01 ·  · basis: b`].length;
      f.route(() => addMemory({ root: f.root, scope, text: "𝒳".repeat(size - frame), basis: "b", now }));
      left -= size;
    }
    assert(left < limits.items, scope);
  }
  updateProjectDirection({ root: f.root, input: { goal: "G".repeat(3000), cancelledActions: ["C".repeat(3000)] } });
  for (let index = 0; index < 8; index += 1) f.save({ summary: "S".repeat(3500), pending: [`Task ${index} ` + "P".repeat(700)] });

  const memory = await f.claude();
  assert.equal(memory.split("\n").filter((line) => line.startsWith("- [m")).length, MEMORY_LIMITS.project.items + MEMORY_LIMITS.session.items);
  assert.match(memory, /days old\)$/);
  assert(memory.length <= MAX_CONTEXT_CHARACTERS.claude, `the Claude memory output is ${memory.length} characters`);

  for (const [runtime, text] of [
    ["codex", await f.codex()],
    ["opencode", await f.opencode()],
  ]) {
    const limit = MAX_CONTEXT_CHARACTERS[runtime];
    const alone = startupProjection(await f.host(runtime).enter({ root: f.root }), f.root, runtime);
    assert(alone.length > limit - memory.length, `${runtime}: the rest alone (${alone.length}) leaves no room for memory`);
    assert(text.endsWith("\n\n" + memory), `${runtime}: memory is whole and last`);
    assert(text.length <= limit, `${runtime}: ${text.length} of ${limit}`);
    assert.equal(appendUserPromptReference(text, "r".repeat(limit - text.length), limit), text, "a prompt reference without room is left out, not memory");
    const rest = JSON.parse(text.slice(0, -(memory.length + 2)));
    assert.equal(rest.logicalSessionId, f.session.sessionId);
    assert.equal(rest.currentProjectDirection.input.cancelledActions[0].length, 3000, "current direction still fits");
    t.diagnostic(JSON.stringify({ runtime, limit, total: text.length, memory: memory.length, restAlone: alone.length }));
  }
});

test("LODE_AGENT_MEMORY decides which layers a start delivers", async (t) => {
  const f = setup(t);
  f.remember(PROJECT);
  f.remember(SESSION);
  for (const [value, project, session] of [
    ["all", true, true],
    ["session", false, true],
    ["none", false, false],
    ["ALL", false, true],
  ])
    for (const [host, text] of Object.entries({
      claude: (await f.claude({}, { LODE_AGENT_MEMORY: value })) ?? "",
      codex: await f.codex({}, { LODE_AGENT_MEMORY: value }),
      opencode: await f.opencode({}, { LODE_AGENT_MEMORY: value }),
    }))
      assert.deepEqual([text.includes(PROJECT.text), text.includes(SESSION.text)], [project, session], `${host} ${value}`);
});

test("the Claude memory command takes no Project lock and fails silently", (t) => {
  const f = setup(t);
  f.remember(PROJECT);
  f.remember(SESSION);
  const locked = withProjectMutation({ root: f.root, storage: f.storage, scope: "memory" }, () => run(f, f.event()));
  assert.equal(locked.status, 0);
  bothLayers(JSON.parse(locked.stdout).hookSpecificOutput.additionalContext);
  for (const [input, args] of [
    ["not JSON"],
    ["x".repeat(70 * 1024)],
    [f.event({ hook_event_name: "Stop" })],
    [f.event(), ["--runtime", "codex", "--memory"]],
  ]) {
    const child = run(f, input, args);
    assert.deepEqual([child.status, child.stdout, child.stderr], [0, "", ""]);
  }
  const binding = fs.readdirSync(f.operational, { recursive: true }).filter((name) => name.endsWith("binding.json"));
  for (const name of binding) fs.writeFileSync(path.join(f.operational, name), "{");
  const damaged = run(f, f.event());
  assert.deepEqual([damaged.status, damaged.stdout, damaged.stderr], [0, "", ""]);
});

test("after /clear the Claude memory command waits for the Session link the ordinary command writes", async (t) => {
  const f = setup(t);
  f.remember(SESSION);
  const instance = async () => ({ platform: "win32", environment: "a".repeat(64), pid: 12345, ppid: 1, birth: "windows-filetime-123456789" });
  const caller = { runtime: "claude", nativeSessionId: "after-clear", agentId: null };
  const options = { runtime: "claude", environment: f.environment, processObserver: instance };
  const pending = () => nativeClearHandoffPending({ root: f.root, caller, environment: f.environment });
  assert.equal(pending(), false);
  await observeNativeHook({ ...options, event: { hook_event_name: "SessionEnd", reason: "clear", cwd: f.root, session_id: "memory-native" } });
  assert.equal(pending(), true);

  const start = f.event({ source: "clear", session_id: "after-clear" });
  let settled = false;
  const waiting = startMemoryOutput({ event: start, environment: f.environment, deadlineAt: Date.now() + 60_000 }).finally(() => (settled = true));
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(settled, false, "it waits while the link is still to come");
  await runSessionHostHook({ ...options, event: start });
  assert((await waiting).hookSpecificOutput.additionalContext.includes(SESSION.text));
  assert.equal(pending(), false);

  // No link can come: it gives up by itself, and never passes its deadline.
  const other = f.event({ source: "clear", session_id: "unrelated" });
  assert.equal(await startMemoryOutput({ event: other, environment: f.environment, deadlineAt: Date.now() + 60_000 }), null);
  assert.equal(await startMemoryOutput({ event: other, environment: f.environment, deadlineAt: 0 }), null);
});

test("Claude Code runs the memory command beside the ordinary start command; Codex keeps its one handler", () => {
  const read = (name) => JSON.parse(fs.readFileSync(path.join(pluginRoot, "hooks", name), "utf8")).hooks.SessionStart;
  const [ordinary, memory, ...others] = read("claude.json");
  assert.equal(others.length, 0);
  assert.equal(ordinary.hooks[0].command, 'node "${CLAUDE_PLUGIN_ROOT}/scripts/session-host-hook.mjs" --runtime claude');
  assert.deepEqual(memory, {
    matcher: "startup|clear|compact",
    hooks: [{ type: "command", command: ordinary.hooks[0].command + " --memory", timeout: 10 }],
  });
  assert.equal(read("codex.json").length, 1);
});
