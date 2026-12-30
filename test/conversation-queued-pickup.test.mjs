import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { initializeProject } from "../scripts/lib/session/lode-core.mjs";
import { runSessionHostHook } from "../scripts/session-host-hook.mjs";
import plugin from "../scripts/opencode-plugin.mjs";
import {
  prepareHookInjection,
  prepareStopInjection,
  registerConversationPresence,
  registerHookPresence,
  sendProjectConversation,
} from "../scripts/lib/session/conversation-messaging.mjs";

// Queued conversation mail is picked up without waiting for the recipient's
// next user prompt: at Stop (Claude Code, Codex), with a later live send (B),
// after a resume (presence), and in OpenCode at watcher start and on idle.

const pluginRoot = path.resolve(import.meta.dirname, "..");
// The whole suite runs in one process, so a stand-in left in place changes every later test.
const replaceable = () => [fs.watch, fs.realpathSync, fs.renameSync, fs.unlinkSync, Date.now];
const originals = replaceable();
const caller = (runtime, nativeSessionId) => ({ runtime, nativeSessionId, agentId: null, subagent: false });

function isolated(t) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "lode-pickup-")));
  const home = path.join(base, "home");
  const root = path.join(base, "project");
  fs.mkdirSync(home);
  fs.mkdirSync(root);
  const environment = {
    HOME: home,
    USERPROFILE: home,
    CLAUDE_CONFIG_DIR: path.join(home, "claude"),
    CODEX_HOME: path.join(home, "codex"),
    XDG_DATA_HOME: path.join(home, "xdg"),
    XDG_STATE_HOME: path.join(home, "state"),
    HEAD_AGENT_OPERATIONAL_STATE_ROOT: path.join(base, "operational"),
    LODE_AGENT_OPERATIONAL_STATE_ROOT: path.join(base, "operational"),
    LODE_CONVERSATION_DELIVERY_WAIT_MS: "0",
  };
  for (const directory of [
    environment.CLAUDE_CONFIG_DIR,
    environment.CODEX_HOME,
    environment.XDG_DATA_HOME,
    environment.XDG_STATE_HOME,
    environment.HEAD_AGENT_OPERATIONAL_STATE_ROOT,
  ])
    fs.mkdirSync(directory, { recursive: true });
  const keys = Object.keys(environment);
  const previous = new Map(keys.map((key) => [key, process.env[key]]));
  for (const [key, value] of Object.entries(environment)) process.env[key] = value;
  initializeProject({ root, pluginRoot, runtimes: ["claude", "codex", "opencode"] });
  t.after(() => {
    for (const key of keys) {
      if (previous.get(key) === undefined) delete process.env[key];
      else process.env[key] = previous.get(key);
    }
    fs.rmSync(base, { recursive: true, force: true });
  });
  return { base, home, root, environment };
}

function register(root, environment, runtime, id, channel) {
  return registerConversationPresence({
    root,
    identity: { runtime, nativeSessionId: id, agentId: null, subagent: false, parentSessionId: null },
    channel,
    environment,
    now: Date.now,
  });
}

// Strictly increasing real time, so createdAt orders the queue without ties.
let last = 0;
const nextNow = () => (last = Math.max(Date.now(), last + 5));

async function queue(root, environment, to, body, from = caller("claude", "sender")) {
  const result = await sendProjectConversation({
    root,
    caller: from,
    environment,
    to,
    body,
    now: nextNow,
    waitMs: 0,
    deliver: async () => ({ outcome: "unavailable", evidence: "test-unavailable" }),
  });
  assert.equal(result.state, "queued");
  return result;
}

function mailbox(root) {
  const out = {};
  for (const kind of ["inbox", "inflight", "archive"]) {
    const directory = path.join(root, ".lode", "messaging", kind);
    out[kind] = [];
    if (!fs.existsSync(directory)) continue;
    for (const slot of fs.readdirSync(directory))
      for (const name of fs.readdirSync(path.join(directory, slot))) out[kind].push(JSON.parse(fs.readFileSync(path.join(directory, slot, name), "utf8")));
  }
  return out;
}
const archived = (root, id) => mailbox(root).archive.find((message) => message.id === id);
const queuedIds = (root) => mailbox(root).inbox.map((message) => message.id);
const elsewhereId = (root) => mailbox(root).inbox.find((message) => message.to.address === "codex:elsewhere")?.id;

function tree(directory, base = directory) {
  if (!fs.existsSync(directory)) return [];
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(directory, entry.name);
    return entry.isDirectory() ? [path.relative(base, full) + "/", ...tree(full, base)] : [path.relative(base, full)];
  });
}

const stop = (runtime, root, sessionId, extra = {}) => ({ hook_event_name: "Stop", cwd: root, session_id: sessionId, stop_hook_active: false, ...extra });

test("Claude Code Stop hands queued mail over as continuing feedback and commits only after the output was written", async (t) => {
  const { root, environment } = isolated(t);
  register(root, environment, "claude", "receiver", { kind: "claude-next-prompt" });
  const sent = await queue(root, environment, "claude:receiver", "the migration review is ready");
  let seen = null;
  const output = await runSessionHostHook({
    runtime: "claude",
    environment,
    observeOnly: true,
    event: stop("claude", root, "receiver", { last_assistant_message: "done" }),
    deliver: async (value) => {
      // Before the output is written the message is held, not yet handed over.
      seen = { inflight: mailbox(root).inflight.map((message) => message.id), archived: archived(root, sent.id) ?? null };
      assert.equal(value.hookSpecificOutput.hookEventName, "Stop");
    },
  });
  assert.deepEqual(seen, { inflight: [sent.id], archived: null });
  assert.deepEqual(Object.keys(output), ["hookSpecificOutput"]);
  assert.equal(output.decision, undefined);
  const text = output.hookSpecificOutput.additionalContext;
  assert.match(text, /the migration review is ready/);
  assert.match(text, /peer evidence/);
  assert.match(text, new RegExp(`^id: ${sent.id}$`, "m"));
  const handed = archived(root, sent.id);
  assert.equal(handed.handedToHost, true);
  assert.equal(handed.state, "sent");
  assert.equal(handed.evidence, "stop-hook");
  // The next Stop with nothing queued produces the ordinary output.
  assert.deepEqual(
    await runSessionHostHook({ runtime: "claude", environment, observeOnly: true, event: stop("claude", root, "receiver"), deliver: async () => {} }),
    {},
  );
  // A message handed at Stop is not injected again at the next prompt.
  assert.equal(
    prepareHookInjection({ runtime: "claude", event: { hook_event_name: "UserPromptSubmit", cwd: root, session_id: "receiver" }, environment }),
    null,
  );
});

test("Codex Stop continues through decision block with the mail as its reason and no other field", async (t) => {
  const { root, environment } = isolated(t);
  register(root, environment, "codex", "receiver", { kind: "codex-next-prompt" });
  const sent = await queue(root, environment, "codex:receiver", "codex please continue");
  const output = await runSessionHostHook({
    runtime: "codex",
    environment,
    observeOnly: true,
    event: stop("codex", root, "receiver", { turn_id: "turn-1" }),
    deliver: async () => {},
  });
  assert.deepEqual(Object.keys(output).sort(), ["decision", "reason"]);
  assert.equal(output.decision, "block");
  assert.match(output.reason, /codex please continue/);
  assert.equal(archived(root, sent.id).evidence, "stop-hook");
});

test("no Lode cap: five Stops in a row each hand over a fresh message and continue, and no new state appears under .lode", async (t) => {
  const { root, environment } = isolated(t);
  register(root, environment, "claude", "receiver", { kind: "claude-next-prompt" });
  await queue(root, environment, "claude:receiver", "warm-up");
  await runSessionHostHook({ runtime: "claude", environment, observeOnly: true, event: stop("claude", root, "receiver"), deliver: async () => {} });
  const before = tree(path.join(root, ".lode")).filter((entry) => !/^messaging[\\/](inbox|inflight|archive)[\\/]./.test(entry));
  for (let round = 1; round <= 6; round += 1) {
    const sent = await queue(root, environment, "claude:receiver", `round ${round}`);
    const output = await runSessionHostHook({
      runtime: "claude",
      environment,
      observeOnly: true,
      // The Host says it is already continuing because of a Stop hook.
      event: stop("claude", root, "receiver", { stop_hook_active: true }),
      deliver: async () => {},
    });
    assert.match(output.hookSpecificOutput.additionalContext, new RegExp(`round ${round}`), `round ${round}`);
    assert.equal(archived(root, sent.id).handedToHost, true);
  }
  const after = tree(path.join(root, ".lode")).filter((entry) => !/^messaging[\\/](inbox|inflight|archive)[\\/]./.test(entry));
  assert.deepEqual(after, before);
});

test("a failed Stop output write keeps the message as unknown, never queued or injected again", async (t) => {
  const { root, environment } = isolated(t);
  register(root, environment, "claude", "receiver", { kind: "claude-next-prompt" });
  const sent = await queue(root, environment, "claude:receiver", "write fails");
  await assert.rejects(
    runSessionHostHook({
      runtime: "claude",
      environment,
      observeOnly: true,
      event: stop("claude", root, "receiver"),
      deliver: async () => {
        throw Object.assign(new Error("EPIPE"), { code: "EPIPE" });
      },
    }),
    /EPIPE/,
  );
  const record = archived(root, sent.id);
  assert.equal(record.state, "unknown");
  assert.equal(record.evidence, "prompt-handoff-unconfirmed");
  assert.equal(record.replayAllowed, false);
  assert.deepEqual(queuedIds(root), []);
  assert.equal(
    prepareHookInjection({ runtime: "claude", event: { hook_event_name: "UserPromptSubmit", cwd: root, session_id: "receiver" }, environment }),
    null,
  );
  assert.deepEqual(
    await runSessionHostHook({ runtime: "claude", environment, observeOnly: true, event: stop("claude", root, "receiver"), deliver: async () => {} }),
    {},
  );
});

test("SubagentStop and a Stop from a subagent or teammate leave the parent's mail queued", async (t) => {
  const { root, environment } = isolated(t);
  register(root, environment, "claude", "parent", { kind: "claude-next-prompt" });
  register(root, environment, "codex", "parent-codex", { kind: "codex-next-prompt" });
  const claude = await queue(root, environment, "claude:parent", "for the parent");
  const codex = await queue(root, environment, "codex:parent-codex", "for the codex parent");
  for (const [runtime, event] of [
    ["claude", { ...stop("claude", root, "parent"), hook_event_name: "SubagentStop", agent_id: "child", agent_type: "Explore" }],
    ["claude", { ...stop("claude", root, "parent"), agent_id: "teammate" }],
    ["codex", { ...stop("codex", root, "parent-codex"), hook_event_name: "SubagentStop", agent_id: "child-thread" }],
    ["codex", { ...stop("codex", root, "parent-codex"), agent_id: "child-thread" }],
  ]) {
    const output = await runSessionHostHook({ runtime, environment, observeOnly: true, event, deliver: async () => {} });
    assert.equal(output.decision, undefined);
    assert.equal(output.hookSpecificOutput, undefined);
  }
  assert.deepEqual(queuedIds(root).sort(), [claude.id, codex.id].sort());
});

test("an empty inbox Stop opens no Project and writes nothing; the real hook exits well inside its timeout", async (t) => {
  const { root, environment } = isolated(t);
  const before = tree(root);
  const original = fs.realpathSync;
  let resolved = 0;
  t.mock.method(fs, "realpathSync", function (...args) {
    resolved += 1;
    return original.apply(this, args);
  });
  assert.equal(prepareStopInjection({ runtime: "claude", event: stop("claude", root, "nobody"), environment }), null);
  assert.equal(resolved, 0, "no Project storage was resolved");
  t.mock.restoreAll();
  // A messaging directory with other addresses' mail but none for this one.
  register(root, environment, "claude", "other", { kind: "claude-next-prompt" });
  await queue(root, environment, "claude:other", "not for you");
  const withMail = tree(root);
  assert.equal(prepareStopInjection({ runtime: "claude", event: stop("claude", root, "nobody"), environment }), null);
  assert.deepEqual(tree(root), withMail);
  assert.ok(before.length < withMail.length);
  const hook = path.join(pluginRoot, "scripts/session-host-hook.mjs");
  for (const runtime of ["claude", "codex"]) {
    const started = Date.now();
    const run = await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [hook, "--runtime", runtime, "--observe-only"], {
        cwd: root,
        env: { ...process.env, ...environment },
        windowsHide: true,
      });
      let out = "";
      child.stdout.on("data", (chunk) => (out += chunk));
      child.on("error", reject);
      child.on("close", (code) => resolve({ code, out }));
      child.stdin.end(JSON.stringify(stop(runtime, root, "nobody")));
    });
    assert.equal(run.code, 0);
    assert.equal(run.out.trim(), "{}");
    assert.ok(Date.now() - started < 3000, `${runtime} Stop finished in ${Date.now() - started} ms`);
  }
  assert.deepEqual(tree(root), withMail);
});

test("the real Claude Stop hook process prints the mail as continuing feedback", async (t) => {
  const { root, environment } = isolated(t);
  register(root, environment, "claude", "receiver", { kind: "claude-next-prompt" });
  const sent = await queue(root, environment, "claude:receiver", "through the real hook");
  const hook = path.join(pluginRoot, "scripts/session-host-hook.mjs");
  const run = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [hook, "--runtime", "claude", "--observe-only"], {
      cwd: root,
      env: { ...process.env, ...environment },
      windowsHide: true,
    });
    let out = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, out }));
    child.stdin.end(JSON.stringify(stop("claude", root, "receiver")));
  });
  assert.equal(run.code, 0);
  const output = JSON.parse(run.out);
  assert.equal(output.hookSpecificOutput.hookEventName, "Stop");
  assert.match(output.hookSpecificOutput.additionalContext, /through the real hook/);
  assert.equal(archived(root, sent.id).handedToHost, true);
});

test("queued mail is handed over oldest first at a prompt and at Stop", async (t) => {
  const { root, environment } = isolated(t);
  register(root, environment, "codex", "receiver", { kind: "codex-next-prompt" });
  const bodies = ["first-body", "second-body", "third-body", "fourth-body", "fifth-body"];
  for (const body of bodies) await queue(root, environment, "codex:receiver", body);
  const prompt = prepareHookInjection({ runtime: "codex", event: { hook_event_name: "UserPromptSubmit", cwd: root, session_id: "receiver" }, environment });
  const positions = bodies.map((body) => prompt.text.indexOf(body));
  assert.ok(positions.every((value) => value >= 0));
  assert.deepEqual(
    [...positions].sort((a, b) => a - b),
    positions,
  );
  prompt.commit();
  for (const body of ["sixth-body", "seventh-body", "eighth-body"]) await queue(root, environment, "codex:receiver", body);
  const output = await runSessionHostHook({
    runtime: "codex",
    environment,
    observeOnly: true,
    event: stop("codex", root, "receiver"),
    deliver: async () => {},
  });
  const order = ["sixth-body", "seventh-body", "eighth-body"].map((body) => output.reason.indexOf(body));
  assert.deepEqual(
    [...order].sort((a, b) => a - b),
    order,
  );
});

function liveCodex(t, root, environment, id = "receiver") {
  const socket = path.join(environment.CODEX_HOME, "app-server-control.sock");
  fs.writeFileSync(socket, "");
  return register(root, environment, "codex", id, { kind: "codex-immediate", socketPath: socket });
}

test("B: a send through a live channel hands the older queued message first, then its own", async (t) => {
  const { root, environment } = isolated(t);
  liveCodex(t, root, environment);
  const older = await queue(root, environment, "codex:receiver", "older message");
  const order = [];
  const second = await sendProjectConversation({
    root,
    caller: caller("claude", "sender"),
    environment,
    to: "codex:receiver",
    body: "newer message",
    now: nextNow,
    waitMs: 0,
    deliver: async ({ message }) => {
      order.push(message.body);
      return { outcome: "delivered", evidence: "test-live" };
    },
  });
  assert.deepEqual(order, ["older message", "newer message"]);
  assert.equal(second.state, "delivered");
  assert.deepEqual(second.earlier, { handed: 1, unknown: 0, queued: 0 });
  assert.equal(archived(root, older.id).state, "delivered");
  assert.deepEqual(queuedIds(root), []);
});

test("B: an older message with an unknown outcome is kept unknown and not sent again; the new message is still attempted", async (t) => {
  const { root, environment } = isolated(t);
  liveCodex(t, root, environment);
  const older = await queue(root, environment, "codex:receiver", "older lost");
  const calls = [];
  const deliver = async ({ message }) => {
    calls.push(message.body);
    return message.body === "older lost" ? { outcome: "unknown", evidence: "test-lost-answer" } : { outcome: "delivered", evidence: "test-live" };
  };
  const second = await sendProjectConversation({
    root,
    caller: caller("claude", "sender"),
    environment,
    to: "codex:receiver",
    body: "new one",
    now: nextNow,
    waitMs: 0,
    deliver,
  });
  assert.deepEqual(calls, ["older lost", "new one"]);
  assert.equal(second.state, "delivered");
  assert.deepEqual(second.earlier, { handed: 0, unknown: 1, queued: 0 });
  assert.equal(archived(root, older.id).state, "unknown");
  assert.equal(archived(root, older.id).replayAllowed, false);
  const third = await sendProjectConversation({
    root,
    caller: caller("claude", "sender"),
    environment,
    to: "codex:receiver",
    body: "third",
    now: nextNow,
    waitMs: 0,
    deliver,
  });
  assert.deepEqual(calls, ["older lost", "new one", "third"]);
  assert.equal(third.earlier, undefined);
});

test("B: the first unavailable answer ends the pass and everything stays queued in order; the pass is bounded", async (t) => {
  const { root, environment } = isolated(t);
  liveCodex(t, root, environment);
  for (let index = 0; index < 12; index += 1) await queue(root, environment, "codex:receiver", `queued ${String(index).padStart(2, "0")}`);
  const unavailable = await sendProjectConversation({
    root,
    caller: caller("claude", "sender"),
    environment,
    to: "codex:receiver",
    body: "still nobody",
    now: nextNow,
    waitMs: 0,
    deliver: async () => ({ outcome: "unavailable", evidence: "test-unavailable" }),
  });
  assert.equal(unavailable.state, "queued");
  assert.deepEqual(unavailable.earlier, { handed: 0, unknown: 0, queued: 12 });
  assert.equal(queuedIds(root).length, 13);
  const order = [];
  const live = await sendProjectConversation({
    root,
    caller: caller("claude", "sender"),
    environment,
    to: "codex:receiver",
    body: "live now",
    now: nextNow,
    waitMs: 0,
    deliver: async ({ message }) => {
      order.push(message.body);
      return { outcome: "delivered", evidence: "test-live" };
    },
  });
  // At most 10 older messages per send; on a loaded machine the 3 s bound can
  // end the pass earlier. Either way the oldest go first and the rest stay queued.
  const { handed } = live.earlier;
  assert.ok(handed >= 1 && handed <= 10, JSON.stringify(live.earlier));
  assert.deepEqual(live.earlier, { handed, unknown: 0, queued: 13 - handed });
  assert.deepEqual(order, [...Array.from({ length: handed }, (_, index) => `queued ${String(index).padStart(2, "0")}`), "live now"]);
  assert.equal(queuedIds(root).length, 13 - handed);
});

test("presence follows a resume: the recorded channel is the resumed process's", async (t) => {
  const { root, environment } = isolated(t);
  const event = { hook_event_name: "SessionStart", source: "startup", session_id: "receiver", cwd: root };
  for (const name of ["old.sock", "new.sock"]) fs.writeFileSync(path.join(environment.HOME, name), "");
  const first = registerHookPresence({
    runtime: "claude",
    event,
    environment: { ...environment, CLAUDE_CODE_MESSAGING_SOCKET: path.join(environment.HOME, "old.sock") },
  });
  assert.equal(first.channel.socketPath, path.join(environment.HOME, "old.sock"));
  const resumed = registerHookPresence({
    runtime: "claude",
    event: { ...event, source: "resume" },
    environment: { ...environment, CLAUDE_CODE_MESSAGING_SOCKET: path.join(environment.HOME, "new.sock") },
  });
  assert.equal(resumed.channel.socketPath, path.join(environment.HOME, "new.sock"));
  for (const source of ["clear", "compact", "fork"]) assert.equal(registerHookPresence({ runtime: "claude", event: { ...event, source }, environment }), null);
});

async function openCodeHost(t, root, environment, prompts, sessions = ["ses_one"]) {
  const projectID = "host-project";
  const client = {
    session: {
      async get(input) {
        const id = input?.path?.id;
        return sessions.includes(id) ? { data: { id, projectID, directory: root } } : { data: null };
      },
      async prompt(input) {
        prompts.push({ id: input.path.id, text: input.body.parts[0].text });
        return { data: { id: "msg_" + prompts.length } };
      },
    },
  };
  const hooks = await plugin.server({ client, project: { id: projectID }, directory: root }, { environment });
  t.after(() => hooks.dispose?.());
  return hooks;
}

const settle = async (check, rounds = 25) => {
  for (let index = 0; index < rounds && !check(); index += 1) await new Promise((resolve) => setTimeout(resolve, 20));
};

// File events are switched off so only the watcher-start scan and the idle
// event can deliver; a real inbox event would otherwise race these checks.
const quietWatch = (t) => t.mock.method(fs, "watch", () => ({ on() {}, unref() {}, close() {} }));

test("OpenCode: mail queued before the watcher exists is delivered by the scan when the watcher starts", async (t) => {
  const { root, environment } = isolated(t);
  quietWatch(t);
  register(root, environment, "opencode", "ses_one", { kind: "opencode-async" });
  const early = await queue(root, environment, "opencode:ses_one", "queued before the watcher");
  const prompts = [];
  const hooks = await openCodeHost(t, root, environment, prompts);
  // The first event for a session in this Project creates the watcher.
  await hooks.event({ event: { id: "evt-busy", type: "session.status", properties: { sessionID: "ses_one", status: { type: "busy" } } } });
  await settle(() => prompts.length >= 1);
  assert.equal(prompts.length, 1);
  assert.equal(prompts[0].id, "ses_one");
  assert.match(prompts[0].text, /queued before the watcher/);
  assert.equal(archived(root, early.id).handedToHost, true);
});

test("OpenCode: a session's queued mail is delivered on its idle event, and only that session's", async (t) => {
  const { root, environment } = isolated(t);
  quietWatch(t);
  register(root, environment, "opencode", "ses_one", { kind: "opencode-async" });
  register(root, environment, "opencode", "ses_two", { kind: "opencode-async" });
  // The mailbox exists before the Host starts (mail for someone else).
  register(root, environment, "codex", "elsewhere", { kind: "codex-next-prompt" });
  await queue(root, environment, "codex:elsewhere", "not for OpenCode");
  const prompts = [];
  const hooks = await openCodeHost(t, root, environment, prompts, ["ses_one", "ses_two"]);
  await hooks.event({ event: { id: "evt-busy", type: "session.status", properties: { sessionID: "ses_one", status: { type: "busy" } } } });
  await settle(() => false);
  assert.equal(prompts.length, 0, "nothing was queued when the watcher started");
  const one = await queue(root, environment, "opencode:ses_one", "for one");
  const two = await queue(root, environment, "opencode:ses_two", "for two");
  await hooks.event({ event: { id: "evt-busy-2", type: "session.status", properties: { sessionID: "ses_one", status: { type: "busy" } } } });
  await settle(() => false);
  assert.equal(prompts.length, 0, "a busy status delivers nothing");
  await hooks.event({ event: { id: "evt-idle-one", type: "session.idle", properties: { sessionID: "ses_one" } } });
  await settle(() => prompts.length >= 1);
  assert.deepEqual(
    prompts.map((prompt) => prompt.id),
    ["ses_one"],
  );
  assert.match(prompts[0].text, /for one/);
  assert.equal(archived(root, one.id).handedToHost, true);
  assert.deepEqual(
    queuedIds(root).filter((id) => id !== elsewhereId(root)),
    [two.id],
  );
});

// ---- Time budget, Host text limits and a lock left by a stopped hook ----

test("past the pick-up budget nothing is claimed and the mail stays queued", async (t) => {
  const { root, environment } = isolated(t);
  register(root, environment, "claude", "receiver", { kind: "claude-next-prompt" });
  const sent = [];
  for (const body of ["one", "two", "three"]) sent.push((await queue(root, environment, "claude:receiver", body)).id);
  for (const event of [stop("claude", root, "receiver"), { hook_event_name: "UserPromptSubmit", cwd: root, session_id: "receiver", prompt: "next" }]) {
    const output = await runSessionHostHook({
      runtime: "claude",
      environment,
      observeOnly: true,
      event,
      pickupDeadlineAt: Date.now() - 1,
      deliver: async () => {},
    });
    assert.equal(output.hookSpecificOutput, undefined, event.hook_event_name);
    assert.deepEqual(mailbox(root).inflight, []);
    assert.deepEqual(queuedIds(root).sort(), [...sent].sort());
  }
  // Within the budget the same mail is handed over.
  const output = await runSessionHostHook({
    runtime: "claude",
    environment,
    observeOnly: true,
    event: stop("claude", root, "receiver"),
    deliver: async () => {},
  });
  assert.match(output.hookSpecificOutput.additionalContext, /three/);
  assert.deepEqual(queuedIds(root), []);
});

test("a claim that is not attempted by the deadline goes back to the inbox as queued", async (t) => {
  const { root, environment } = isolated(t);
  register(root, environment, "codex", "receiver", { kind: "codex-next-prompt" });
  const ids = [];
  for (const body of ["first", "second", "third"]) ids.push((await queue(root, environment, "codex:receiver", body)).id);
  // The clock passes the deadline after the claims and before the attempts.
  const realNow = Date.now;
  const deadlineAt = realNow() + 60_000;
  let claimsTaken = 0;
  const originalRename = fs.renameSync;
  t.mock.method(fs, "renameSync", function (from, to, ...rest) {
    if (String(to).includes(`${path.sep}inflight${path.sep}`) && String(from).includes(`${path.sep}inbox${path.sep}`)) claimsTaken += 1;
    return originalRename.call(this, from, to, ...rest);
  });
  t.mock.method(Date, "now", () => (claimsTaken >= 3 ? deadlineAt + 1 : realNow()));
  const prepared = prepareStopInjection({ runtime: "codex", event: stop("codex", root, "receiver"), environment, deadlineAt });
  t.mock.restoreAll();
  assert.equal(prepared, null);
  assert.deepEqual(mailbox(root).inflight, []);
  assert.deepEqual(queuedIds(root).sort(), [...ids].sort());
  assert.deepEqual(mailbox(root).archive, []);
});

test("Claude Code: a hand-over stays within 10,000 characters; the rest stays queued for the next Stop, in order", async (t) => {
  const { root, environment } = isolated(t);
  register(root, environment, "claude", "receiver", { kind: "claude-next-prompt" });
  const bodies = Array.from({ length: 20 }, (_, index) => `short message ${String(index).padStart(2, "0")} ` + "x".repeat(190));
  for (const body of bodies) await queue(root, environment, "claude:receiver", body);
  const seen = [];
  let rounds = 0;
  while (queuedIds(root).length && rounds < 5) {
    rounds += 1;
    const output = await runSessionHostHook({
      runtime: "claude",
      environment,
      observeOnly: true,
      event: stop("claude", root, "receiver"),
      deliver: async () => {},
    });
    const text = output.hookSpecificOutput.additionalContext;
    assert.ok(text.length <= 10_000, `${text.length} characters`);
    const left = queuedIds(root).length;
    if (left) assert.match(text, new RegExp(`More same-project messages remain queued: ${left}\.`));
    for (const match of text.matchAll(/short message (\d\d)/g)) seen.push(Number(match[1]));
  }
  assert.ok(rounds >= 2, "20 messages of this size do not fit one hand-over");
  assert.deepEqual(
    seen,
    Array.from({ length: 20 }, (_, index) => index),
  );
  // Two messages of the maximum body size go one per Stop.
  const big = ["A", "B"].map((letter) => letter.repeat(6000));
  for (const body of big) await queue(root, environment, "claude:receiver", body);
  for (const letter of ["A", "B"]) {
    const output = await runSessionHostHook({
      runtime: "claude",
      environment,
      observeOnly: true,
      event: stop("claude", root, "receiver"),
      deliver: async () => {},
    });
    const text = output.hookSpecificOutput.additionalContext;
    assert.ok(text.length <= 10_000, `${text.length} characters`);
    assert.ok(text.includes(letter.repeat(6000)));
  }
  assert.deepEqual(queuedIds(root), []);
});

test("Claude Code prompt path uses the same limit; Codex counts UTF-8 bytes against its 10,000-byte spill limit", async (t) => {
  const { root, environment } = isolated(t);
  register(root, environment, "claude", "receiver", { kind: "claude-next-prompt" });
  register(root, environment, "codex", "receiver-codex", { kind: "codex-next-prompt" });
  for (const letter of ["A", "B"]) await queue(root, environment, "claude:receiver", letter.repeat(6000));
  const prompt = prepareHookInjection({ runtime: "claude", event: { hook_event_name: "UserPromptSubmit", cwd: root, session_id: "receiver" }, environment });
  assert.ok(prompt.text.length <= 10_000);
  assert.match(prompt.text, /More same-project messages remain queued: 1\./);
  prompt.commit();
  // 3,000 Hangul syllables are 9,000 UTF-8 bytes: one message per Codex Stop.
  for (const syllable of ["가", "나"]) await queue(root, environment, "codex:receiver-codex", syllable.repeat(3000));
  for (const syllable of ["가", "나"]) {
    const output = await runSessionHostHook({
      runtime: "codex",
      environment,
      observeOnly: true,
      event: stop("codex", root, "receiver-codex"),
      deliver: async () => {},
    });
    assert.ok(Buffer.byteLength(output.reason, "utf8") <= 10_000, `${Buffer.byteLength(output.reason, "utf8")} bytes`);
    assert.ok(output.reason.includes(syllable.repeat(3000)));
  }
});

test("a mailbox lock left by a stopped hook does not make the next Stop skip the pick-up", async (t) => {
  const { root, environment } = isolated(t);
  register(root, environment, "claude", "receiver", { kind: "claude-next-prompt" });
  const sent = await queue(root, environment, "claude:receiver", "after a killed hook");
  const { sha256Hex } = await import("../scripts/lib/core/digest.mjs");
  const host = sha256Hex(os.hostname()).slice(0, 16);
  // A pid that is not running: spawn a short process and wait for it to exit.
  const dead = await new Promise((resolve) => {
    const child = spawn(process.execPath, ["-e", ""], { windowsHide: true });
    child.on("exit", () => resolve(child.pid));
  });
  const lock = path.join(root, ".lode", "messaging", ".delivery-locks", sha256Hex("claude:receiver") + ".lock");
  fs.mkdirSync(lock, { recursive: true });
  fs.writeFileSync(path.join(lock, `owner-${host}-${dead}-${"0".repeat(32)}.json`), JSON.stringify({ pid: dead }));
  const output = await runSessionHostHook({
    runtime: "claude",
    environment,
    observeOnly: true,
    event: stop("claude", root, "receiver"),
    deliver: async () => {},
  });
  assert.match(output.hookSpecificOutput.additionalContext, /after a killed hook/);
  assert.equal(archived(root, sent.id).handedToHost, true);
});

// A lock cleanup failure inside the earlier pass ends it. The message it touched
// is counted from what the mailbox shows; nothing is handed over again, and the
// new message is not handed over while the slot's lock is unconfirmed.
for (const stage of ["claim", "handed"]) {
  for (const owner of ["retained", "released"]) {
    test(`B: a lock cleanup failure at the earlier ${stage} step (${owner} owner) never repeats a hand-over`, async (t) => {
      const { root, environment } = isolated(t);
      liveCodex(t, root, environment);
      const older = await queue(root, environment, "codex:receiver", "older message");
      const locks = path.join(root, ".lode", "messaging", ".delivery-locks");
      const directory = path.join(locks, crypto.createHash("sha256").update("codex:receiver").digest("hex") + ".lock");
      const delivered = [];
      const olderAt = (kind) => mailbox(root)[kind].some((message) => message.id === older.id);
      const armed = () => (stage === "claim" ? delivered.length === 0 && olderAt("inflight") : delivered.length === 1 && olderAt("archive"));
      const originalUnlink = fs.unlinkSync;
      let failures = 0;
      t.mock.method(fs, "unlinkSync", (file, ...rest) => {
        if (path.dirname(String(file)) !== directory || failures >= 3 || !armed()) return originalUnlink(file, ...rest);
        failures += 1;
        if (owner === "released") {
          originalUnlink(file, ...rest);
          failures = 3;
        }
        throw Object.assign(new Error("fixture lock cleanup failure"), { code: "UNKNOWN" });
      });
      const deliver = async ({ message }) => {
        delivered.push(message.body);
        return { outcome: "delivered", evidence: "test-live" };
      };
      const result = await sendProjectConversation({
        root,
        caller: caller("claude", "sender"),
        environment,
        to: "codex:receiver",
        body: "newer message",
        now: nextNow,
        waitMs: 0,
        deliver,
      });
      t.mock.restoreAll();
      assert.ok(failures > 0);
      // The new message is never handed over after the failure.
      assert.deepEqual(delivered, stage === "claim" ? [] : ["older message"]);
      const handed = stage === "handed" ? 1 : 0;
      // A claim that was never offered goes back to the queue when the slot can
      // be taken again. A retained entry is this process's own: its next
      // attempt removes it, so the slot can be taken in both cases.
      const requeued = stage === "claim" ? 1 : 0;
      assert.deepEqual(result.earlier, {
        handed,
        unknown: 1 - handed - requeued,
        queued: requeued,
        cleanup: { code: "UNKNOWN", ownerReleased: owner === "released" },
      });
      if (stage === "handed") assert.equal(archived(root, older.id).state, "delivered");
      // The slot could be taken again, so the new message went back to the queue.
      assert.equal(result.state, "queued");
      assert.deepEqual(queuedIds(root).sort(), (requeued ? [older.id, result.id] : [result.id]).sort());
      // The retained owner belongs to this process; a later process would find
      // it stale. Remove it here, then send again: nothing is handed over twice.
      fs.rmSync(directory, { recursive: true, force: true });
      const later = await sendProjectConversation({
        root,
        caller: caller("claude", "sender"),
        environment,
        to: "codex:receiver",
        body: "later message",
        now: nextNow,
        waitMs: 0,
        deliver,
      });
      assert.equal(later.state, "delivered");
      // Each message is handed over at most once; a re-queued older message
      // is handed over for the first time by the later pass.
      const count = (body) => delivered.filter((item) => item === body).length;
      assert.equal(count("older message"), handed + requeued);
      assert.equal(count("newer message"), 1);
    });
  }
}

// ---- Pick-up when a slot lock cannot be removed (the step itself completed) ----

const { deliverQueuedOpenCode } = await import("../scripts/lib/session/conversation-messaging.mjs");
const slotLock = (root, address) =>
  path.join(root, ".lode", "messaging", ".delivery-locks", crypto.createHash("sha256").update(address).digest("hex") + ".lock");
// Fails the next three removals of that slot's owner entry once armed.
function failSlotCleanup(t, directory) {
  const originalUnlink = fs.unlinkSync;
  const state = { armed: false, failures: 0 };
  t.mock.method(fs, "unlinkSync", (file, ...rest) => {
    if (state.armed && path.dirname(String(file)) === directory && state.failures < 3) {
      state.failures += 1;
      throw Object.assign(new Error("fixture lock cleanup failure"), { code: "EBUSY" });
    }
    return originalUnlink(file, ...rest);
  });
  return state;
}

test("Stop pick-up whose claim step's lock cannot be removed still hands the prepared mail over, once", async (t) => {
  const { root, environment } = isolated(t);
  register(root, environment, "claude", "receiver", { kind: "claude-next-prompt" });
  const sent = await queue(root, environment, "claude:receiver", "mail behind a stuck lock");
  const state = failSlotCleanup(t, slotLock(root, "claude:receiver"));
  state.armed = true;
  const output = await runSessionHostHook({
    runtime: "claude",
    environment,
    observeOnly: true,
    event: stop("claude", root, "receiver"),
    deliver: async () => {},
  });
  t.mock.restoreAll();
  assert.equal(state.failures, 3);
  assert.match(output.hookSpecificOutput.additionalContext, /mail behind a stuck lock/);
  assert.equal(archived(root, sent.id).state, "sent");
  assert.equal(archived(root, sent.id).handedToHost, true);
  assert.deepEqual(mailbox(root).inflight, []);
  const again = await runSessionHostHook({
    runtime: "claude",
    environment,
    observeOnly: true,
    event: stop("claude", root, "receiver"),
    deliver: async () => {},
  });
  assert.deepEqual(again, {});
});

test("OpenCode pick-up whose claim step's lock cannot be removed still delivers the claimed mail, once", async (t) => {
  const { root, environment } = isolated(t);
  register(root, environment, "opencode", "ses_one", { kind: "opencode-async" });
  const sent = await queue(root, environment, "opencode:ses_one", "opencode mail behind a stuck lock");
  const prompts = [];
  const client = {
    session: {
      async prompt(input) {
        prompts.push(input);
        return { data: { id: "msg_accepted" } };
      },
    },
  };
  const state = failSlotCleanup(t, slotLock(root, "opencode:ses_one"));
  state.armed = true;
  const results = await deliverQueuedOpenCode({ root, client, directory: root, environment, sessionId: "ses_one" });
  t.mock.restoreAll();
  assert.equal(state.failures, 3);
  assert.equal(prompts.length, 1);
  assert.deepEqual(
    results.map((item) => [item.id, item.state]),
    [[sent.id, "delivered"]],
  );
  assert.equal(archived(root, sent.id).handedToHost, true);
  assert.deepEqual(await deliverQueuedOpenCode({ root, client, directory: root, environment, sessionId: "ses_one" }), []);
  assert.equal(prompts.length, 1);
});

test("after one stuck slot lock, later sends from the same process are handed over on a healthy file system", async (t) => {
  const { root, environment } = isolated(t);
  liveCodex(t, root, environment);
  const state = failSlotCleanup(t, slotLock(root, "codex:receiver"));
  state.armed = true;
  const delivered = [];
  const send = (body) =>
    sendProjectConversation({
      root,
      caller: caller("claude", "sender"),
      environment,
      to: "codex:receiver",
      body,
      now: nextNow,
      waitMs: 0,
      deliver: async ({ message }) => {
        delivered.push(message.body);
        return { outcome: "delivered", evidence: "test-live" };
      },
    });
  const first = await send("first");
  t.mock.restoreAll();
  assert.equal(first.reasonCode, "LOCAL_MUTATION_CLEANUP_FAILED");
  const second = await send("second");
  assert.equal(second.state, "delivered");
  // The first message was claimed but never offered: it goes first now, once.
  assert.deepEqual(delivered, first.state === "queued" ? ["first", "second"] : ["second"]);
});

test("a preservation that completed with only its lock removal failing is not reported as a preservation error", async (t) => {
  const { root, environment } = isolated(t);
  liveCodex(t, root, environment);
  const state = failSlotCleanup(t, slotLock(root, "codex:receiver"));
  const result = await sendProjectConversation({
    root,
    caller: caller("claude", "sender"),
    environment,
    to: "codex:receiver",
    body: "lost answer",
    now: nextNow,
    waitMs: 0,
    deliver: async () => {
      state.armed = true; // the next slot step is the preservation
      throw Object.assign(new Error("fixture lost answer"), { code: "CONVERSATION_DELIVERY_OUTCOME_UNKNOWN" });
    },
  });
  t.mock.restoreAll();
  assert.equal(state.failures, 3);
  assert.equal(result.state, "unknown");
  assert.equal(result.preservationError, null);
  const kept = archived(root, result.id);
  assert.equal(kept.state, "unknown");
  assert.equal(kept.replayAllowed, false);
});

// ---- Review round 2: a slot that stays stuck (K4) ----

function failSlotAlways(t, directory) {
  const originalUnlink = fs.unlinkSync;
  const state = { armed: false, failures: 0 };
  t.mock.method(fs, "unlinkSync", (file, ...rest) => {
    if (state.armed && path.dirname(String(file)) === directory) {
      state.failures += 1;
      throw Object.assign(new Error("fixture lock cleanup failure"), { code: "EBUSY" });
    }
    return originalUnlink(file, ...rest);
  });
  return state;
}

test("K4: OpenCode pick-up with a slot that stays stuck hands nothing over and throws no TypeError", async (t) => {
  const { root, environment } = isolated(t);
  register(root, environment, "opencode", "ses_one", { kind: "opencode-async" });
  const sent = await queue(root, environment, "opencode:ses_one", "mail behind a stuck slot");
  const prompts = [];
  const client = {
    session: {
      async prompt(input) {
        prompts.push(input);
        return { data: { id: "msg_accepted" } };
      },
    },
  };
  const state = failSlotAlways(t, slotLock(root, "opencode:ses_one"));
  state.armed = true;
  const results = await deliverQueuedOpenCode({ root, client, directory: root, environment, sessionId: "ses_one" });
  t.mock.restoreAll();
  assert(state.failures >= 3);
  assert.deepEqual(results, []);
  assert.equal(prompts.length, 0);
  assert.equal(archived(root, sent.id), undefined, "nothing is recorded as handed over");
});

test("K4: when the slot still cannot be taken after an earlier-pass failure, the new message is reported unknown", async (t) => {
  const { root, environment } = isolated(t);
  liveCodex(t, root, environment);
  const older = await queue(root, environment, "codex:receiver", "older message");
  const directory = slotLock(root, "codex:receiver");
  const state = failSlotAlways(t, directory);
  const delivered = [];
  const olderInFlight = () => mailbox(root).inflight.some((message) => message.id === older.id);
  // Armed once the older message is claimed (its claim step's cleanup fails), and stays failing.
  const originalUnlink = fs.unlinkSync;
  t.mock.restoreAll();
  t.mock.method(fs, "unlinkSync", (file, ...rest) => {
    if (path.dirname(String(file)) === directory && (state.armed || (delivered.length === 0 && olderInFlight()))) {
      state.armed = true;
      state.failures += 1;
      throw Object.assign(new Error("fixture lock cleanup failure"), { code: "EBUSY" });
    }
    return originalUnlink(file, ...rest);
  });
  const result = await sendProjectConversation({
    root,
    caller: caller("claude", "sender"),
    environment,
    to: "codex:receiver",
    body: "newer message",
    now: nextNow,
    waitMs: 0,
    deliver: async ({ message }) => {
      delivered.push(message.body);
      return { outcome: "delivered", evidence: "test-live" };
    },
  });
  t.mock.restoreAll();
  assert.deepEqual(delivered, []);
  assert.equal(result.state, "unknown");
  assert.equal(result.reasonCode, "LOCAL_MUTATION_CLEANUP_FAILED");
  assert.equal(result.persisted, true);
  assert.equal(result.earlier.cleanup.code, "EBUSY");
});

// Stays the last test of this file.
test("this file leaves no stand-in behind", () => {
  replaceable().forEach((now, index) => assert.equal(now, originals[index], originals[index].name));
});
