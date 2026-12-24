import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import plugin from "../scripts/opencode-plugin.mjs";
import { dispatch } from "../scripts/mcp-server.mjs";
import { sessionStartContext } from "../scripts/session-host-hook.mjs";
import {
  hookConversationIdentity,
  listProjectConversations,
  registerConversationPresence,
  registerOpenCodePresence,
} from "../scripts/lib/session/conversation-messaging.mjs";
import { createSessionHostAdapter } from "../scripts/lib/session/session-host-adapter.mjs";
import { startSessionId } from "../scripts/lib/session/session-host-context-projection.mjs";
import { nothingSavedLine } from "../scripts/lib/session/start-lines.mjs";
import { createNativeSessionHostBridge } from "../scripts/lib/session/session-native-host.mjs";
import { fixture, snapshot } from "./helpers/session-work-linkage-fixture.mjs";

// Synthetic Host events. The environment is passed on, never set in this process.
function setup(t) {
  const f = fixture(t),
    home = path.join(f.base, "home");
  fs.mkdirSync(home);
  const environment = {
    HOME: home,
    USERPROFILE: home,
    CODEX_HOME: path.join(home, "codex"),
    CLAUDE_CONFIG_DIR: path.join(home, "claude"),
    LODE_AGENT_OPERATIONAL_STATE_ROOT: f.operational,
    HEAD_AGENT_OPERATIONAL_STATE_ROOT: f.operational,
  };
  const defaultId = JSON.parse(fs.readFileSync(path.join(f.root, ".lode", "sessions", "current.json"), "utf8")).sessionId;
  const adapter = (runtime, nativeSessionId, agentId = null) => createSessionHostAdapter({ runtime, nativeSessionId, agentId, environment });
  const bind = (sessionId, ...caller) => assert.equal(adapter(...caller).select({ root: f.root, sessionId, expectedRevision: 0 }).retained, true);
  const event = (session_id, agent_id) => ({
    hook_event_name: "SessionStart",
    source: "startup",
    cwd: f.root,
    session_id,
    ...(agent_id ? { agent_id } : {}),
  });
  // The address the Hook gives this event, without its search for a live channel.
  const register = (runtime, ...ids) => {
    const identity = hookConversationIdentity(runtime, event(...ids));
    assert(registerConversationPresence({ root: f.root, identity, channel: { kind: `${runtime}-prompt` }, environment }), `${runtime} ${ids}`);
  };
  // The Session that a start resolved, whatever form the start has: with nothing
  // saved it is one plain sentence that names none. It comes from the entry that
  // the start is made from, and a start that does name a Session has to agree.
  // For the plain sentence this proves little by itself: a wrong key would show
  // here only because exactly one Session of this fixture has nothing saved.
  const resolved = async (text, ...caller) => {
    const sessionId = startSessionId(await adapter(...caller).enter({ root: f.root }));
    if (text === nothingSavedLine()) assert.notEqual(sessionId, null, "only a selected Session can have nothing saved here");
    else assert.equal(JSON.parse(text).logicalSessionId, sessionId);
    return sessionId;
  };
  const startSession = async (runtime, ...ids) => {
    const output = await sessionStartContext({ runtime, event: event(...ids), environment });
    return output.hookSpecificOutput ? resolved(output.hookSpecificOutput.additionalContext, runtime, ...ids) : undefined;
  };
  const rows = () => Object.fromEntries(listProjectConversations({ root: f.root, environment }).conversations.map((row) => [row.address, row]));
  return { ...f, environment, defaultId, adapter, bind, register, resolved, startSession, rows };
}
const bindingFiles = (f) =>
  fs
    .readdirSync(path.join(f.operational, "session-bindings"), { recursive: true })
    .filter((name) => name.endsWith("binding.json"))
    .map((name) => path.join(f.operational, "session-bindings", name));

test("a row names the Session that conversation's own start resolves, for each address form", async (t) => {
  const f = setup(t),
    named = f.session.sessionId;
  for (const runtime of ["claude", "codex"]) {
    f.bind(named, runtime, "main-bound");
    f.bind(f.defaultId, runtime, "main-default");
    for (const id of ["main-bound", "main-default", "main-unbound"]) f.register(runtime, id);
  }
  // Claude Code: the parent's native ID with the agent ID. The child has its own selection.
  f.bind(f.defaultId, "claude", "main-bound", "child-bound");
  for (const child of ["child-bound", "child-unbound"]) f.register("claude", "main-bound", child);
  // Codex: the child's own thread ID, which is also its caller in tool calls.
  f.bind(f.defaultId, "codex", "thread-bound");
  for (const child of ["thread-bound", "thread-unbound"]) f.register("codex", "main-bound", child);

  const before = snapshot(f.base);
  const rows = f.rows();
  assert.deepEqual(snapshot(f.base), before, "listing writes nothing");
  assert.deepEqual(Object.fromEntries(Object.entries(rows).map(([address, row]) => [address, row.session])), {
    "claude:main-bound": { status: "bound", sessionId: named },
    "claude:main-bound/child-bound": { status: "default", sessionId: f.defaultId },
    "claude:main-bound/child-unbound": { status: "absent", sessionId: null },
    "claude:main-default": { status: "default", sessionId: f.defaultId },
    "claude:main-unbound": { status: "absent", sessionId: null },
    "codex:main-bound": { status: "bound", sessionId: named },
    "codex:main-default": { status: "default", sessionId: f.defaultId },
    "codex:main-unbound": { status: "absent", sessionId: null },
    "codex:thread-bound": { status: "default", sessionId: f.defaultId },
    "codex:thread-unbound": { status: "absent", sessionId: null },
  });

  for (const row of Object.values(rows).filter((item) => item.runtime === "claude" || !item.subagent))
    assert.equal(await f.startSession(row.runtime, row.nativeSessionId, row.agentId), row.session.sessionId, row.address);
  // A Codex child's start says nothing; its first entry is what resolves its Session.
  assert.equal(await f.startSession("codex", "main-bound", "thread-bound"), undefined);
  const bridge = createNativeSessionHostBridge({ runtime: "codex", environment: f.environment });
  const enter = async (threadId) =>
    (
      await bridge.dispatch(
        {
          jsonrpc: "2.0",
          id: threadId,
          method: "tools/call",
          params: {
            name: "lode_conversation_enter",
            arguments: { project_root: f.root },
            _meta: { threadId, ...(threadId.startsWith("thread-") ? { sessionId: "main-bound" } : {}) },
          },
        },
        dispatch,
      )
    ).result.structuredContent.workContext.sessionId;
  assert.equal(await enter("thread-bound"), rows["codex:thread-bound"].session.sessionId);
  assert.equal(await enter("main-bound"), named);
});

test("OpenCode rows name the Session its request context resolves, for a main and a child session", async (t) => {
  const f = setup(t);
  f.bind(f.session.sessionId, "opencode", "ses_main");
  f.bind(f.defaultId, "opencode", "ses_child");
  const sessions = [{ id: "ses_main" }, { id: "ses_child", parentID: "ses_main" }, { id: "ses_new" }].map((session) => ({
    ...session,
    projectID: "host-project",
    directory: f.root,
  }));
  const client = { session: { get: async ({ path: { id } }) => ({ data: sessions.find((session) => session.id === id) }) } };
  for (const session of sessions) assert(registerOpenCodePresence({ root: f.root, session, client, environment: f.environment }));
  const rows = f.rows();
  assert.deepEqual(
    Object.values(rows).map((row) => row.session),
    [
      { status: "default", sessionId: f.defaultId },
      { status: "bound", sessionId: f.session.sessionId },
      { status: "absent", sessionId: null },
    ],
  );
  const hooks = await plugin.server({ client, project: { id: "host-project" }, directory: f.root }, { environment: f.environment });
  try {
    for (const { id } of sessions) {
      const output = { system: [] };
      await hooks["experimental.chat.system.transform"]({ sessionID: id, model: {} }, output);
      assert.equal(await f.resolved(output.system[0], "opencode", id), rows[`opencode:${id}`].session.sessionId, id);
    }
  } finally {
    await hooks.dispose();
  }
});

test("a selection that conversation could not use names no Session, and a failed read stays in its own row", async (t) => {
  const f = setup(t);
  for (const id of ["lost", "pending", "removed", "damaged", "healthy"]) f.register("claude", id);
  assert.equal(f.adapter("claude", "lost").lose({ root: f.root, expectedRevision: 0 }).binding.status, "lost");
  assert.equal(f.adapter("claude", "pending").prepareSelection({ root: f.root, sessionId: f.defaultId }).prepared, true);
  for (const id of ["removed", "healthy"]) f.bind(id === "removed" ? f.session.sessionId : f.defaultId, "claude", id);
  const known = new Set(bindingFiles(f));
  f.bind(f.defaultId, "claude", "damaged");
  const [damaged] = bindingFiles(f).filter((file) => !known.has(file));
  fs.writeFileSync(damaged, "{");
  fs.rmSync(path.join(f.root, ".lode", "sessions", "by-id", f.session.sessionId), { recursive: true });

  const rows = f.rows();
  const session = (id) => rows[`claude:${id}`].session;
  assert.deepEqual(session("lost"), { status: "lost", sessionId: null });
  assert.deepEqual(session("pending"), { status: "pending", sessionId: null });
  assert.deepEqual(session("healthy"), { status: "default", sessionId: f.defaultId });
  for (const id of ["removed", "damaged"]) {
    assert.equal(session(id).status, "unavailable", id);
    assert.equal(session(id).sessionId, null, id);
    assert.match(session(id).reasonCode, /^[A-Z][A-Z0-9_]+$/u, id);
  }
  for (const id of ["lost", "pending", "removed", "damaged", "healthy"]) assert.equal(await f.startSession("claude", id), session(id).sessionId, id);
});

test("without any stored selection a row changes only by the added field", (t) => {
  const f = setup(t);
  f.register("claude", "alone");
  assert.equal(fs.existsSync(path.join(f.operational, "session-bindings")), false);
  const { session, ...row } = f.rows()["claude:alone"];
  assert.deepEqual(session, { status: "absent", sessionId: null });
  assert.deepEqual(Object.keys(row), ["address", "runtime", "nativeSessionId", "agentId", "subagent", "updatedAt", "reachable", "delivery", "evidence"]);
  assert.equal(fs.existsSync(path.join(f.operational, "session-bindings")), false);
});
