import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { spawnSync } from "node:child_process";
import { initializeProject } from "../scripts/lib/session/lode-core.mjs";
import { dispatch } from "../scripts/mcp-server.mjs";
import { resolveProjectStorage } from "../scripts/lib/storage/project-storage-format.mjs";
import { conversationMailboxStorage, conversationHostDirectory } from "../scripts/lib/session/conversation-mailbox-storage.mjs";
import { absoluteSystemExecutable, processBirth } from "../scripts/lib/session/native-session-process.mjs";
import { ensureProjectStorageIgnore, ensureMessagingDirectoryIgnore } from "../scripts/lib/storage/project-storage-ignore.mjs";
import {
  registerConversationPresence,
  registerHookPresence,
  listProjectConversations,
  openCodeListCallerMark,
  registerOpenCodePresence,
  sendProjectConversation,
  writeOpenCodeCallerTicket,
  prepareHookInjection,
} from "../scripts/lib/session/conversation-messaging.mjs";
import { deliverCodexTurn } from "../scripts/lib/session/conversation-messaging-codex.mjs";
import { resolveVerifiedProcessSupervisor } from "../scripts/lib/runtime/runtime-process-supervisor.mjs";
import { deliverClaudeInbox } from "../scripts/lib/session/conversation-messaging-claude.mjs";
import { deliverOpenCodePrompt } from "../scripts/lib/session/conversation-messaging-opencode.mjs";
import { inspectCopiedProjectFiles } from "../scripts/lib/storage/project-copy-evidence.mjs";
import { withLocalMutation } from "../scripts/lib/storage/project-mutation-lock.mjs";
import plugin from "../scripts/opencode-plugin.mjs";
import { supervisorFixtureRoot } from "./helpers/native-fixtures.mjs";

const pluginRoot = path.resolve(import.meta.dirname, "..");
// The whole suite runs in one process, so a stand-in left in place changes every later test.
const replaceable = () => [fs.watch, fs.openSync, fs.linkSync, setInterval, clearInterval, performance.now];
const originals = replaceable();
const who = (runtime, nativeSessionId) => ({ runtime, nativeSessionId, agentId: null, subagent: false, parentSessionId: null });
const hash = (value) => crypto.createHash("sha256").update(value).digest("hex");
function fixture(t) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "lode-message-contract-")));
  const root = path.join(base, "project"),
    home = path.join(base, "home");
  fs.mkdirSync(root);
  fs.mkdirSync(home);
  const environment = {
    HOME: home,
    USERPROFILE: home,
    CODEX_HOME: path.join(home, "codex"),
    CLAUDE_CONFIG_DIR: path.join(home, "claude"),
    LODE_CONVERSATION_DIRECTORY: root,
  };
  initializeProject({ root, pluginRoot, runtimes: ["codex"] });
  t.after(() => {
    assert.equal(path.dirname(base), fs.realpathSync(os.tmpdir()));
    assert.ok(path.basename(base).startsWith("lode-message-contract-"));
    fs.rmSync(base, { recursive: true, force: true });
  });
  const mailbox = path.join(root, ".lode", "messaging");
  const register = (identity, channel = { kind: identity.runtime + "-next-prompt" }) => registerConversationPresence({ root, identity, channel, environment });
  const send = (extra) =>
    sendProjectConversation({ root, environment, caller: who("claude", "sender"), to: "codex:receiver", body: "synthetic peer evidence", waitMs: 0, ...extra });
  return { base, root, home, environment, mailbox, registry: path.join(conversationHostDirectory(environment, root), "registry"), register, send };
}
function inventory(root) {
  if (!fs.existsSync(root)) return [];
  return fs
    .readdirSync(root, { withFileTypes: true })
    .flatMap((entry) =>
      entry.isDirectory()
        ? inventory(path.join(root, entry.name)).map((x) => entry.name + "/" + x)
        : [entry.name + ":" + hash(fs.readFileSync(path.join(root, entry.name)))],
    )
    .sort();
}

test("direct and typed read-only list never create mailbox, keys, registration or retention", async (t) => {
  const f = fixture(t),
    before = inventory(f.root),
    home = inventory(f.home);
  assert.equal(listProjectConversations({ root: f.root, environment: f.environment }).conversations.length, 0);
  const response = await dispatch(
    {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "lode_tools_read", arguments: { name: "lode_conversation_list", arguments: { project_root: f.root } } },
    },
    { hostEnvironment: f.environment },
  );
  assert.equal(response.error, undefined);
  assert.deepEqual(inventory(f.root), before);
  assert.deepEqual(inventory(f.home), home);
  assert.equal(fs.existsSync(f.mailbox), false);
});

// Every file and folder below the fixture, with content and write time: a folder
// made, or a file written again with the same bytes, shows too.
function everything(base) {
  return fs
    .readdirSync(base, { recursive: true })
    .map((name) => {
      const file = path.join(base, name),
        stat = fs.lstatSync(file, { bigint: true });
      return [name, stat.isFile() ? hash(fs.readFileSync(file)) : "folder", String(stat.mtimeNs)].join(" ");
    })
    .sort();
}
async function openCode(f, sessions) {
  const prompts = [];
  const client = {
    session: {
      get: async ({ path: { id } }) => ({ data: { id, projectID: "host-project", directory: f.root, ...sessions[id] } }),
      prompt: async (input) => {
        prompts.push(input);
        return { data: { info: { id: "msg_" + prompts.length } } };
      },
    },
  };
  const hooks = await plugin.server({ client, project: { id: "host-project" }, directory: f.root }, { environment: f.environment });
  const call = async (sessionID, name, args, routed = false) => {
    const output = { args: routed ? { name, arguments: args } : args };
    const tool = routed ? "lode_tools_read" : name;
    await hooks["tool.execute.before"]({ tool, sessionID, callID: "call-" + sessionID }, output);
    const response = await dispatch(
      { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: output.args } },
      { hostEnvironment: f.environment },
    );
    return { args, response, value: response.result?.structuredContent };
  };
  const join = (id) => registerOpenCodePresence({ root: f.root, session: { id, directory: f.root, ...sessions[id] }, client, environment: f.environment });
  const event = (sessionID, type = "session.status", status = "busy") => {
    const properties = type === "session.status" ? { sessionID, status: { type: status } } : { sessionID };
    return hooks.event({ event: { id: "evt_" + crypto.randomUUID(), type, properties } });
  };
  return { hooks, call, join, event, prompts };
}

// Stand-ins for the plugin's folder watch and its timer; a test makes the events and the looks itself.
// A test that wants another watch changes the implementation: a second t.mock.method for the
// same function would leave the first stand-in in place for every later test of the process.
function watchAndLook(t) {
  const watches = [],
    looks = [];
  const open = (folder, options, listener) => {
    const watch = Object.assign(new EventEmitter(), { folder, listener, closed: 0, unref() {}, close: () => (watch.closed += 1) });
    watches.push(watch);
    return watch;
  };
  const { mock } = t.mock.method(fs, "watch", open);
  t.mock.method(globalThis, "setInterval", (run, delay) => {
    const look = { run, delay, ended: false, unreffed: false, unref: () => (look.unreffed = true) };
    looks.push(look);
    return look;
  });
  t.mock.method(globalThis, "clearInterval", (look) => {
    if (look) look.ended = true;
  });
  return { watches, looks, refuseWatch: (refuse) => mock.mockImplementation(refuse), allowWatch: () => mock.mockImplementation(open) };
}

test("a list asked from OpenCode writes nothing, in a new Project and with registered conversations", async (t) => {
  const f = fixture(t);
  const host = await openCode(f, { ses_one: {}, ses_two: {}, ses_child: { parentID: "ses_one" } });
  t.after(() => host.hooks.dispose());
  let before = everything(f.base);
  for (const routed of [false, true]) {
    const { args, response, value } = await host.call("ses_one", "lode_conversation_list", { project_root: f.root }, routed);
    assert.equal(response.error, undefined);
    assert.equal(args.host_ticket, undefined, "without a Host key there is nothing to sign with");
    assert.equal(value.self, null);
    assert.match(value.callerNotice, /cannot tell which conversation asks/);
    assert.deepEqual(value.conversations, []);
  }
  assert.deepEqual(everything(f.base), before);

  for (const id of ["ses_one", "ses_two", "ses_child"]) assert.ok(host.join(id));
  before = everything(f.base);
  for (const [id, subagent] of [
    ["ses_one", false],
    ["ses_child", true],
  ])
    for (const routed of [false, true]) {
      const { args, value } = await host.call(id, "lode_conversation_list", { project_root: f.root }, routed);
      assert.match(args.host_ticket, /^[a-f0-9]{32}$/);
      assert.deepEqual(value.self, { address: "opencode:" + id, runtime: "opencode", subagent });
      assert.equal(value.callerNotice, undefined);
      assert.deepEqual(
        value.conversations.map((row) => row.address),
        ["opencode:ses_child", "opencode:ses_one", "opencode:ses_two"].filter((address) => address !== "opencode:" + id),
      );
    }
  const unregistered = await host.call("ses_late", "lode_conversation_list", { project_root: f.root });
  assert.equal(unregistered.value.self, null);
  assert.equal(unregistered.value.conversations.length, 3);
  assert.deepEqual(everything(f.base), before);

  // A send still registers its sender and stores the ticket it uses once.
  const sent = await host.call("ses_late", "lode_conversation_send", { project_root: f.root, to: "opencode:ses_two", body: "hello" });
  assert.equal(sent.value.state, "queued");
  assert.equal(sent.value.from, "opencode:ses_late");
  assert.equal(fs.readdirSync(path.join(f.mailbox, "tickets-consumed")).length, 1);
});

test("an OpenCode session event registers its conversation outside the Project, before any mailbox exists", async (t) => {
  const f = fixture(t);
  const host = await openCode(f, { ses_one: {}, ses_two: {}, ses_child: { parentID: "ses_one" } });
  t.after(() => host.hooks.dispose());
  let clock = 0;
  t.mock.method(performance, "now", () => clock);
  const project = everything(f.root);
  const registry = () =>
    everything(f.home)
      .filter((line) => line.includes("presence") && line.includes(".json "))
      .sort();
  await host.event("ses_one", "session.created");
  await host.event("ses_two");
  await host.event("ses_child");
  assert.equal(registry().length, 3);

  // The three see each other, the child as a subagent, and so does Claude Code.
  const listed = (value) => value.conversations.map((row) => row.address);
  const one = await host.call("ses_one", "lode_conversation_list", { project_root: f.root });
  assert.equal(one.value.self.address, "opencode:ses_one");
  assert.deepEqual(listed(one.value), ["opencode:ses_child", "opencode:ses_two"]);
  assert.equal(one.value.conversations[0].subagent, true);
  const claude = listProjectConversations({ root: f.root, environment: f.environment, caller: who("claude", "asker") });
  assert.deepEqual(listed(claude), ["opencode:ses_child", "opencode:ses_one", "opencode:ses_two"]);

  // More events within a minute write nothing; after it the registration is refreshed.
  const first = registry();
  clock = 59_999;
  await host.event("ses_one", "session.status", "idle");
  await host.event("ses_one", "session.idle");
  assert.deepEqual(registry(), first);
  clock = 60_000;
  await host.event("ses_one");
  assert.equal(registry().filter((line) => !first.includes(line)).length, 1);
  assert.deepEqual(everything(f.root), project, "nothing is written into the Project");
});

test("the first message of a Project reaches an idle OpenCode conversation at the next look for the inbox", async (t) => {
  const f = fixture(t);
  const { watches, looks } = watchAndLook(t);
  const store = path.join(f.root, ".lode"),
    messaging = path.join(store, "messaging"),
    inbox = path.join(messaging, "inbox");
  const host = await openCode(f, { ses_one: {}, ses_two: {} });
  t.after(() => host.hooks.dispose());
  assert.equal(looks.length, 0, "nobody is registered, so nobody can be written to");
  await host.event("ses_one", "session.created");
  await host.event("ses_two");
  assert.deepEqual(
    looks.map(({ delay, unreffed, ended }) => [delay, unreffed, ended]),
    [[5000, true, false]],
  );
  const project = everything(f.root);
  looks[0].run();
  assert.deepEqual(everything(f.root), project, "a look writes nothing");
  assert.equal(watches.length, 0);

  // No OpenCode event from here on.
  assert.equal((await f.send({ to: "opencode:ses_two" })).state, "queued");
  assert.equal(host.prompts.length, 0);
  looks[0].run();
  for (let i = 0; i < 200 && !host.prompts.length; i++) await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(
    host.prompts.map((prompt) => prompt.path.id),
    ["ses_two"],
  );
  assert.equal(looks[0].ended, true);
  assert.deepEqual(
    watches.map((watch) => watch.folder),
    [inbox],
  );

  // The folder goes: the plugin looks again, and the next message arrives too.
  fs.rmSync(messaging, { recursive: true });
  watches[0].listener("rename", inbox);
  assert.equal(looks.length, 2);
  assert.equal((await f.send({ to: "opencode:ses_one" })).state, "queued");
  looks[1].run();
  for (let i = 0; i < 200 && host.prompts.length < 2; i++) await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(host.prompts[1].path.id, "ses_one");
  assert.equal(looks[1].ended, true);

  // It ends with the Lode store, and with the plugin.
  fs.rmSync(messaging, { recursive: true });
  watches[1].listener("rename", inbox);
  fs.renameSync(store, store + "-gone");
  looks[2].run();
  assert.equal(looks[2].ended, true);
  fs.renameSync(store + "-gone", store);
  watches[1].emit("error", new Error("synthetic"));
  assert.equal(looks.length, 4);
  assert.equal(looks[3].ended, false);
  await host.hooks.dispose();
  assert.equal(looks[3].ended, true);
});

test("the OpenCode inbox watch ends when its folder is gone or it reports an error, and a later event opens a new one", async (t) => {
  const f = fixture(t);
  const { watches } = watchAndLook(t);
  const messaging = path.join(f.root, ".lode", "messaging"),
    inbox = path.join(messaging, "inbox");
  const host = await openCode(f, { ses_one: {} });
  t.after(() => host.hooks.dispose());
  f.register(who("codex", "receiver"));
  await f.send();
  await host.event("ses_one");
  assert.deepEqual(
    watches.map((watch) => watch.folder),
    [inbox],
  );
  watches[0].listener("change", "file");
  assert.equal(watches[0].closed, 0, "the folder is still there");

  // Windows repeats the event of a deleted folder without end: the first one ends the watch.
  fs.rmSync(messaging, { recursive: true });
  for (let i = 0; i < 3; i++) watches[0].listener("rename", inbox);
  assert.equal(watches[0].closed, 1);
  await host.event("ses_one");
  assert.equal(watches.length, 1, "there is no inbox to watch");

  await f.send();
  await host.event("ses_one");
  assert.equal(watches.length, 2);
  // A new folder of the same name is not the watched one.
  fs.rmSync(messaging, { recursive: true });
  await f.send();
  watches[1].listener("rename", inbox);
  assert.equal(watches[1].closed, 1);

  await host.event("ses_one");
  assert.equal(watches.length, 3);
  watches[2].emit("error", Object.assign(new Error("synthetic"), { code: "EPERM" }));
  assert.equal(watches[2].closed, 1);
  await host.event("ses_one");
  assert.equal(watches.length, 4);

  // Moved away the old folder may report nothing: the next registration notices the new one.
  fs.renameSync(messaging, messaging + "-moved");
  await f.send();
  await host.event("ses_one");
  assert.equal(watches[3].closed, 1);
  assert.equal(watches.length, 5);
  await host.hooks.dispose();
  assert.equal(watches[4].closed, 1);
});

test("the OpenCode plugin keeps looking while the inbox cannot be watched", async (t) => {
  const f = fixture(t);
  const { watches, looks, refuseWatch, allowWatch } = watchAndLook(t);
  let refused = 0;
  refuseWatch(() => {
    refused += 1;
    throw Object.assign(new Error("synthetic"), { code: "ENOSPC" });
  });
  const host = await openCode(f, { ses_one: {} });
  t.after(() => host.hooks.dispose());
  await host.event("ses_one", "session.created");
  assert.equal((await f.send({ to: "opencode:ses_one" })).state, "queued");
  looks[0].run();
  looks[0].run();
  assert.equal(refused, 2);
  assert.equal(looks[0].ended, false);
  allowWatch();
  looks[0].run();
  assert.equal(watches.length, 1);
  assert.equal(looks[0].ended, true);
  for (let i = 0; i < 200 && !host.prompts.length; i++) await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(host.prompts.length, 1);
});

test("an OpenCode session event in a folder without a Lode Project writes nothing", async (t) => {
  const f = fixture(t);
  fs.rmSync(path.join(f.root, ".lode"), { recursive: true });
  const host = await openCode(f, {});
  t.after(() => host.hooks.dispose());
  const before = everything(f.base);
  await host.event("ses_one", "session.created");
  await host.event("ses_one");
  assert.deepEqual(everything(f.base), before);
});

test("a list mark names its caller for a short time only, in its own Project, and cannot send", async (t) => {
  // A fixed time, the start of a time window. Every call here needs it: a
  // registration removes those that are more than a day older than its own time.
  const f = fixture(t),
    at = Date.parse("2026-12-24T00:00:00.000Z"),
    now = () => at;
  const session = { id: "ses_one", directory: f.root };
  assert.ok(registerOpenCodePresence({ root: f.root, session, client: {}, environment: f.environment, now }));
  registerConversationPresence({
    root: f.root,
    identity: who("codex", "receiver"),
    channel: { kind: "codex-next-prompt" },
    environment: f.environment,
    now,
  });
  const mark = openCodeListCallerMark({ root: f.root, session, environment: f.environment, now });
  const self = (hostTicket, extra = {}) => listProjectConversations({ root: f.root, environment: f.environment, hostTicket, now, ...extra }).self;
  assert.equal(self(mark)?.address, "opencode:ses_one");
  assert.equal(self(mark, { now: () => at + 59_000 })?.address, "opencode:ses_one");
  assert.equal(self(mark, { now: () => at + 60_000 }), null);
  assert.equal(self((mark[0] === "0" ? "1" : "0") + mark.slice(1)), null);
  assert.equal(self("not a mark"), null);
  const other = fixture(t);
  assert.ok(registerOpenCodePresence({ root: other.root, session: { id: "ses_one", directory: other.root }, client: {}, environment: other.environment, now }));
  assert.equal(listProjectConversations({ root: other.root, environment: other.environment, hostTicket: mark, now }).self, null);
  await assert.rejects(f.send({ caller: null, hostTicket: mark, now }), { code: "CONVERSATION_CALLER_UNAVAILABLE" });
  // The Host names a Claude Code or Codex caller itself; a mark never replaces it.
  assert.equal(self(mark, { caller: who("claude", "asker") })?.address, "claude:asker");
});

test("a list answers without a caller when the mark is not one or the Host key cannot be read", async (t) => {
  const f = fixture(t);
  const session = { id: "ses_one", directory: f.root };
  assert.ok(registerOpenCodePresence({ root: f.root, session, client: {}, environment: f.environment }));
  const mark = openCodeListCallerMark({ root: f.root, session, environment: f.environment });
  // The MCP caller chooses the argument's type; an array turns into a valid-looking string.
  for (const value of [[mark], [[mark]], 1, true, {}, [], mark.toUpperCase(), mark + "\n"]) {
    const response = await dispatch(
      { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "lode_conversation_list", arguments: { project_root: f.root, host_ticket: value } } },
      { hostEnvironment: f.environment },
    );
    assert.equal(response.error, undefined);
    assert.equal(response.result.structuredContent.self, null);
    assert.deepEqual(
      response.result.structuredContent.conversations.map((row) => row.address),
      ["opencode:ses_one"],
    );
  }

  const list = () => listProjectConversations({ root: f.root, environment: f.environment, hostTicket: mark });
  assert.equal(list().self?.address, "opencode:ses_one");
  const key = path.join(conversationHostDirectory(f.environment, f.root), "key");
  const open = fs.openSync;
  t.mock.method(fs, "openSync", (file, ...rest) => {
    if (file === key) throw Object.assign(new Error("synthetic refusal"), { code: "EACCES" });
    return open(file, ...rest);
  });
  assert.equal(list().self, null);
  assert.match(list().callerNotice, /cannot tell which conversation asks/);
  t.mock.restoreAll();
  fs.writeFileSync(key, Buffer.alloc(64, 0xff));
  assert.equal(list().self, null);
  assert.deepEqual(fs.readFileSync(key), Buffer.alloc(64, 0xff));
});

test("generic sender heartbeat preserves each verified rich channel and registration generation", async (t) => {
  const f = fixture(t);
  f.register(who("codex", "receiver"));
  for (const [runtime, channel] of [
    ["claude", { kind: "claude-immediate", socketPath: path.join(f.home, "claude.sock") }],
    ["codex", { kind: "codex-immediate", socketPath: path.join(f.home, "codex.sock") }],
    ["opencode", { kind: "opencode-async" }],
  ]) {
    const id = who(runtime, "rich-" + runtime),
      before = f.register(id, channel);
    const filesBeforeList = inventory(f.mailbox);
    listProjectConversations({ root: f.root, caller: id, environment: f.environment });
    assert.deepEqual(inventory(f.mailbox), filesBeforeList);
    await f.send({ caller: id, deliver: async () => ({ outcome: "unavailable" }) });
    const stored = JSON.parse(fs.readFileSync(path.join(f.registry, "presence", hash(before.address) + ".json")));
    assert.deepEqual(stored.channel, channel);
    assert.equal(stored.registrationGeneration, before.registrationGeneration);
  }
});

test("presence filename, native identity, channel and registration tamper never dispatch", async (t) => {
  const f = fixture(t),
    original = f.register(who("codex", "receiver"), { kind: "codex-immediate", socketPath: path.join(f.home, "registered.sock") });
  const file = path.join(f.registry, "presence", hash(original.address) + ".json");
  let calls = 0;
  for (const mutate of [
    (x) => (x.nativeSessionId = "foreign-thread"),
    (x) => (x.runtime = "claude"),
    (x) => (x.channel.socketPath = path.join(f.home, "foreign.sock")),
    (x) => (x.registrationGeneration = crypto.randomUUID()),
  ]) {
    const changed = structuredClone(original);
    mutate(changed);
    fs.writeFileSync(file, JSON.stringify(changed));
    assert.equal(
      (
        await f.send({
          deliver: async () => {
            calls++;
            return { outcome: "delivered" };
          },
        })
      ).state,
      "unreachable",
    );
  }
  fs.writeFileSync(file, JSON.stringify(original));
  fs.renameSync(file, path.join(path.dirname(file), "0".repeat(64) + ".json"));
  assert.equal(
    (
      await f.send({
        deliver: async () => {
          calls++;
          return { outcome: "delivered" };
        },
      })
    ).state,
    "unreachable",
  );
  assert.equal(calls, 0);
});

test("mailbox and intermediate-directory junctions cannot read or write an outside canary", async (t) => {
  const f = fixture(t),
    outside = path.join(f.base, "outside");
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, "canary"), "unchanged");
  fs.symlinkSync(outside, f.mailbox, process.platform === "win32" ? "junction" : "dir");
  try {
    await assert.rejects(() => f.send(), /CONVERSATION_PATH_ESCAPE/);
  } finally {
    fs.unlinkSync(f.mailbox);
  }
  f.register(who("codex", "receiver"));
  const presence = path.join(f.registry, "presence");
  fs.renameSync(presence, path.join(f.registry, "retained-presence"));
  fs.symlinkSync(outside, presence, process.platform === "win32" ? "junction" : "dir");
  try {
    assert.throws(() => listProjectConversations({ root: f.root, environment: f.environment }), /CONVERSATION_PATH_ESCAPE/);
  } finally {
    fs.unlinkSync(presence);
  }
  assert.deepEqual(inventory(outside), ["canary:" + hash("unchanged")]);
});

test("namespace swap during transport await preserves unknown without publishing outside", async (t) => {
  const f = fixture(t);
  f.register(who("codex", "receiver"));
  const outside = path.join(f.base, "outside"),
    original = path.join(f.base, "retained-mailbox");
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, "canary"), "unchanged");
  let result;
  try {
    result = await f.send({
      deliver: async () => {
        fs.renameSync(f.mailbox, original);
        fs.symlinkSync(outside, f.mailbox, process.platform === "win32" ? "junction" : "dir");
        await Promise.resolve();
        return { outcome: "delivered", evidence: "synthetic-accepted" };
      },
    });
    assert.equal(result.state, "unknown");
    assert.equal(result.preservationError.code, "CONVERSATION_PATH_ESCAPE");
    assert.deepEqual(inventory(outside), ["canary:" + hash("unchanged")]);
  } finally {
    if (fs.lstatSync(f.mailbox, { throwIfNoEntry: false })?.isSymbolicLink()) fs.unlinkSync(f.mailbox);
    if (fs.existsSync(original)) fs.renameSync(original, f.mailbox);
  }
  assert.equal(
    prepareHookInjection({ runtime: "codex", event: { hook_event_name: "UserPromptSubmit", cwd: f.root, session_id: "receiver" }, environment: f.environment }),
    null,
  );
});

test("ticket consumption permission failure prevents send; concurrent consumers admit only one", async (t) => {
  const f = fixture(t);
  f.register(who("codex", "receiver"));
  const args = { project_root: f.root, to: "codex:receiver", body: "ticket evidence", reply_to: null };
  const ticket = writeOpenCodeCallerTicket({ root: f.root, session: { id: "ses_sender", directory: f.root }, args, environment: f.environment });
  const original = fs.linkSync;
  let calls = 0;
  fs.linkSync = function (a, b) {
    if (String(b).includes("tickets-consumed")) throw Object.assign(Error("injected claim EACCES"), { code: "EACCES" });
    return original(a, b);
  };
  const input = {
    caller: null,
    to: args.to,
    body: args.body,
    hostTicket: ticket,
    deliver: async () => {
      calls++;
      return { outcome: "unavailable" };
    },
  };
  try {
    await assert.rejects(() => f.send(input), { code: "EACCES" });
  } finally {
    fs.linkSync = original;
  }
  assert.equal(calls, 0);
  const attempts = await Promise.allSettled([f.send(input), f.send(input)]);
  assert.equal(attempts.filter((x) => x.status === "fulfilled").length, 1);
  assert.equal(attempts.find((x) => x.status === "rejected").reason.code, "CONVERSATION_TICKET_CONSUMED_OUTCOME_UNKNOWN");
  assert.equal(calls, 1);
});

test("lost turn/start receipt is unknown and never offered again to a prompt", async (t) => {
  const f = fixture(t);
  f.register(who("codex", "receiver"));
  let accepted = 0;
  const result = await f.send({
    deliver: async () =>
      deliverCodexTurn({
        socketPath: "/synthetic.sock",
        platform: "linux",
        threadId: "receiver",
        text: "synthetic only",
        timeoutMs: 15,
        spawnImpl() {
          const stdin = new PassThrough(),
            stdout = new PassThrough(),
            stderr = new PassThrough();
          stdin.on("data", (bytes) => {
            for (const line of bytes.toString().trim().split("\n")) {
              const request = JSON.parse(line);
              if (request.id === 1 || request.id === 2) stdout.write(JSON.stringify({ id: request.id, result: {} }) + "\n");
              if (request.method === "turn/start") accepted++;
            }
          });
          return { stdin, stdout, stderr, kill() {} };
        },
      }),
  });
  assert.equal(accepted, 1);
  assert.equal(result.state, "unknown");
  assert.equal(
    prepareHookInjection({ runtime: "codex", event: { hook_event_name: "UserPromptSubmit", cwd: f.root, session_id: "receiver" }, environment: f.environment }),
    null,
  );
});

test("descriptor reads are byte-bounded and reject aliased files before decoding", (t) => {
  const f = fixture(t);
  f.register(who("codex", "receiver"));
  const io = conversationMailboxStorage(resolveProjectStorage(f.root)),
    file = path.join(f.mailbox, "large.json");
  io.mkdirSync(f.mailbox);
  fs.writeFileSync(file, Buffer.alloc(65537));
  assert.throws(() => io.readFileSync(file, "utf8"), /CONVERSATION_RECORD_TOO_LARGE/);
  const alias = path.join(f.mailbox, "alias.json");
  fs.linkSync(file, alias);
  assert.throws(() => io.readFileSync(alias, "utf8"), /CONVERSATION_UNSAFE_FILE/);
});

test("normal heartbeat during an awaited send does not invalidate the same endpoint generation", async (t) => {
  const f = fixture(t),
    before = f.register(who("codex", "receiver"));
  const result = await f.send({
    deliver: async ({ assertTarget }) => {
      await Promise.resolve();
      const next = f.register(who("codex", "receiver"));
      assert.equal(next.registrationGeneration, before.registrationGeneration);
      assertTarget();
      return { outcome: "delivered", evidence: "synthetic-current-target" };
    },
  });
  assert.equal(result.state, "delivered");
});

test("caller cancellation before enqueue has no effect and cancellation after admission cannot replay", async (t) => {
  const f = fixture(t);
  f.register(who("codex", "receiver"));
  const before = inventory(f.mailbox);
  const early = new AbortController();
  early.abort();
  await assert.rejects(() => f.send({ signal: early.signal }), /CONVERSATION_DELIVERY_CANCELLED/);
  assert.deepEqual(inventory(f.mailbox), before);
  const late = new AbortController();
  assert.equal(
    (
      await f.send({
        signal: late.signal,
        deliver: async () => {
          late.abort();
          return { outcome: "unavailable" };
        },
      })
    ).state,
    "unknown",
  );
  assert.equal(
    prepareHookInjection({ runtime: "codex", event: { hook_event_name: "UserPromptSubmit", cwd: f.root, session_id: "receiver" }, environment: f.environment }),
    null,
  );
});

test("peer messaging changes no common direction, Session, Canon or checkpoint originals", async (t) => {
  const f = fixture(t),
    before = inventory(path.join(f.root, ".lode")).filter((file) => !file.startsWith("messaging/"));
  f.register(who("codex", "receiver"));
  await f.send({ deliver: async () => ({ outcome: "unknown", evidence: "synthetic-lost-response" }) });
  listProjectConversations({ root: f.root, environment: f.environment });
  assert.deepEqual(
    inventory(path.join(f.root, ".lode")).filter((file) => !file.startsWith("messaging/")),
    before,
  );
});

test("Claude pending write and OpenCode missing receipt remain unknown at bounded deadlines", async () => {
  let closed = 0;
  const claude = await deliverClaudeInbox({
    socketPath: process.platform === "win32" ? "C:\\synthetic.sock" : "/synthetic.sock",
    platform: "linux",
    message: { id: "msg-fixture", from: { nativeSessionId: "source" }, text: "synthetic only" },
    timeoutMs: 5,
    connectImpl: async () => ({
      write() {},
      destroy() {
        closed++;
      },
    }),
  });
  assert.equal(claude.outcome, "unknown");
  assert.equal(closed, 1);
  const opencode = await deliverOpenCodePrompt({
    directory: "/synthetic",
    sessionId: "ses-fixture",
    text: "synthetic only",
    timeoutMs: 5,
    client: { session: { get() {}, prompt: () => new Promise(() => {}) } },
  });
  assert.equal(opencode.outcome, "unknown");
});

test("Claude target refusal before and after connect preserves its code with no payload fallback", async () => {
  for (const stage of ["before-connect", "after-connect"]) {
    let checks = 0,
      connections = 0,
      writes = 0,
      closed = 0;
    await assert.rejects(
      () =>
        deliverClaudeInbox({
          socketPath: process.platform === "win32" ? "C:\\synthetic.sock" : "/synthetic.sock",
          platform: "linux",
          message: { id: "synthetic", from: { nativeSessionId: "source" }, text: "fixture" },
          assertTarget() {
            if (++checks === (stage === "before-connect" ? 1 : 2)) throw Object.assign(Error("target refused"), { code: "CONVERSATION_TARGET_CHANGED" });
          },
          connectImpl: async () => {
            connections++;
            return {
              write() {
                writes++;
              },
              destroy() {
                closed++;
              },
            };
          },
        }),
      { code: "CONVERSATION_TARGET_CHANGED", conversationTargetRefused: true },
    );
    assert.equal(writes, 0);
    assert.equal(connections, stage === "before-connect" ? 0 : 1);
    assert.equal(closed, connections);
  }
});

test("Core does not queue a target refusal hidden behind a provider connection await", async (t) => {
  const f = fixture(t);
  f.register(who("codex", "receiver"));
  const result = await f.send({
    deliver: async () =>
      deliverClaudeInbox({
        socketPath: process.platform === "win32" ? "C:\\synthetic.sock" : "/synthetic.sock",
        platform: "linux",
        message: { id: "fixture", from: { nativeSessionId: "source" }, text: "synthetic" },
        assertTarget() {
          throw Object.assign(Error("refused"), { code: "CONVERSATION_TARGET_CHANGED" });
        },
        connectImpl() {
          throw Error("must not connect");
        },
      }),
  });
  assert.equal(result.state, "refused");
  assert.equal(result.reasonCode, "CONVERSATION_TARGET_CHANGED");
  assert.equal(
    prepareHookInjection({ runtime: "codex", event: { hook_event_name: "UserPromptSubmit", cwd: f.root, session_id: "receiver" }, environment: f.environment }),
    null,
  );
});

test("Project copy evidence excludes mailbox bodies, tickets and live endpoint registrations", async (t) => {
  const f = fixture(t);
  f.register(who("codex", "receiver"));
  await f.send();
  const copied = inspectCopiedProjectFiles({ root: f.root, directory: ".lode" });
  assert.equal(
    copied.files.some((file) => file.path.startsWith(".lode/messaging/")),
    false,
  );
  assert.ok(copied.excludedPaths.includes(".lode/messaging"));
});

test("literal pre75 generated ignore upgrades while mailbox history stays excluded from canon", (t) => {
  const f = fixture(t),
    file = path.join(f.root, ".lode", ".gitignore");
  const legacy =
    "# BEGIN Lode generated disposable storage rules\n/graph-discovery/index.json\n/.operations/\n/.snapshot-gc/\n/refresh/writer.lock/\n/refresh/writer.lock.*.staging/\n# END Lode generated disposable storage rules\n";
  fs.writeFileSync(file, legacy);
  assert.equal(ensureProjectStorageIgnore({ root: f.root, storage: resolveProjectStorage(f.root) }).status, "updated");
  const current = fs.readFileSync(file, "utf8");
  assert.match(current, /^\/messaging\/$/m);
  assert.match(current, /Retained history, not disposable cache/);
});

test("tracked mailbox ignore survives missing git and an unreadable git index", (t) => {
  const f = fixture(t),
    git = absoluteSystemExecutable("git") || absoluteSystemExecutable("git.exe");
  assert.ok(git, "test requires existing git");
  const run = (args) => {
    const result = spawnSync(git, ["-C", f.root, ...args], { windowsHide: true, encoding: "utf8", shell: false });
    assert.equal(result.status, 0, result.stderr);
  };
  run(["init", "--quiet"]);
  fs.mkdirSync(f.mailbox);
  const file = path.join(f.mailbox, ".gitignore"),
    before = "# Live conversation mailbox, not canon.\n*\n!.gitignore\n";
  fs.writeFileSync(file, before);
  run(["add", "-f", ".lode/messaging/.gitignore"]);
  const oldPath = process.env.PATH;
  try {
    process.env.PATH = "";
    assert.equal(ensureMessagingDirectoryIgnore({ root: f.root, directory: ".lode" }).reasonCode, "MESSAGING_IGNORE_TRACKING_UNKNOWN");
  } finally {
    process.env.PATH = oldPath;
  }
  const index = path.join(f.root, ".git", "index"),
    backup = index + ".fixture-backup";
  fs.renameSync(index, backup);
  fs.mkdirSync(index);
  try {
    assert.equal(ensureMessagingDirectoryIgnore({ root: f.root, directory: ".lode" }).reasonCode, "MESSAGING_IGNORE_TRACKING_UNKNOWN");
  } finally {
    fs.rmdirSync(index);
    fs.renameSync(backup, index);
  }
  assert.equal(fs.readFileSync(file, "utf8"), before);
});

test("peer PID birth observes reuse and recovers from a previously unavailable sample", () => {
  const row = (start) => "424242 (synthetic peer) " + [...Array(19).fill("0"), String(start)].join(" ");
  let start = 100,
    reads = 0;
  const options = {
    platform: "linux",
    readFile() {
      reads++;
      return row(start);
    },
  };
  assert.equal(processBirth(424242, options), "100");
  start = 200;
  assert.equal(processBirth(424242, options), "200");
  assert.equal(reads, 2);
  let available = false;
  const delayed = {
    platform: "linux",
    readFile() {
      if (!available) throw Object.assign(Error("temporarily missing"), { code: "ENOENT" });
      return row(300);
    },
  };
  assert.equal(processBirth(424243, delayed), null);
  available = true;
  assert.equal(processBirth(424243, delayed), "300");
});

test("unverifiable lock owners are preserved and only ESRCH permits stale-owner cleanup", (t) => {
  const f = fixture(t),
    parent = path.join(f.base, "locks");
  fs.mkdirSync(parent);
  const host = hash(os.hostname()).slice(0, 16),
    originalKill = process.kill;
  for (const [label, pid, observation, preserved] of [
    ["unsafe-pid", "9007199254740993", null, true],
    ["protected-peer", "424244", "EPERM", true],
    ["unreadable-peer", "424245", "EACCES", true],
    ["known-absent", "424246", "ESRCH", false],
  ]) {
    const directory = path.join(parent, label + ".lock"),
      file = path.join(directory, "owner-" + host + "-" + pid + "-" + "a".repeat(32) + ".json");
    fs.mkdirSync(directory);
    fs.writeFileSync(file, "synthetic owner original");
    let called = 0;
    if (observation)
      process.kill = function (target, signal) {
        if (String(target) === pid && signal === 0) throw Object.assign(Error("synthetic observation"), { code: observation });
        return originalKill(target, signal);
      };
    try {
      if (preserved) assert.throws(() => withLocalMutation({ directory, timeoutMs: 0 }, () => called++), { code: "PROJECT_MUTATION_BUSY" });
      else withLocalMutation({ directory, timeoutMs: 100 }, () => called++);
    } finally {
      process.kill = originalKill;
    }
    assert.equal(fs.existsSync(file), preserved);
    assert.equal(called, preserved ? 0 : 1);
    if (preserved) assert.equal(fs.readFileSync(file, "utf8"), "synthetic owner original");
  }
});

test("hardlinked and symlinked Host keys are rejected without creating a signed registration", (t) => {
  const f = fixture(t),
    keyDirectory = path.join(f.home, ".local", "state", "lode-agent-core", "conversation-tickets", hash(path.resolve(f.root)));
  fs.mkdirSync(keyDirectory, { recursive: true });
  const original = path.join(f.home, "retained-key"),
    key = path.join(keyDirectory, "key");
  fs.writeFileSync(original, "ab".repeat(32) + "\n");
  fs.linkSync(original, key);
  assert.throws(() => f.register(who("codex", "receiver")), /CONVERSATION_TICKET_KEY_INVALID/);
  assert.equal(fs.readFileSync(original, "utf8"), "ab".repeat(32) + "\n");
  assert.equal(fs.statSync(original).nlink, 2);
  fs.unlinkSync(key);
  if (process.platform !== "win32") {
    fs.symlinkSync(original, key);
    assert.throws(() => f.register(who("codex", "receiver")), /CONVERSATION_TICKET_KEY_INVALID/);
    fs.unlinkSync(key);
  }
  assert.equal(listProjectConversations({ root: f.root, environment: f.environment }).conversations.length, 0);
  const registered = f.register(who("codex", "receiver"));
  assert.match(registered.registrationMac, /^[a-f0-9]{64}$/);
  assert.equal(fs.readFileSync(original, "utf8"), "ab".repeat(32) + "\n");
});

test("real native supervisor owns a synthetic Codex proxy and verifies cleanup without provider calls", async (t) => {
  const f = fixture(t),
    selectionRoot = supervisorFixtureRoot() || pluginRoot;
  const selection = resolveVerifiedProcessSupervisor({ pluginRoot: selectionRoot });
  const bin = path.join(f.base, "synthetic-bin");
  fs.mkdirSync(bin);
  const script = path.join(bin, "fake.js");
  const trace = path.join(f.base, "synthetic-requests.log");
  fs.writeFileSync(
    script,
    `import readline from 'node:readline'; import fs from 'node:fs';
const input=readline.createInterface({input:process.stdin});
input.on('line',line=>{const r=JSON.parse(line);if(!r.id)return;fs.appendFileSync(${JSON.stringify(trace)},r.method+'\\n');if(r.method==='turn/start'&&r.params.input[0].text==='drop-receipt'){fs.appendFileSync(${JSON.stringify(trace)},'drop-receipt-accepted\\n');return;}const result=r.method==='turn/start'?{turn:{id:'synthetic-turn'}}:{};process.stdout.write(JSON.stringify({id:r.id,result})+'\\n');});
input.on('close',()=>process.exit(0));
`,
  );
  if (process.platform === "win32") fs.writeFileSync(path.join(bin, "codex.cmd"), '@echo off\n"%~dp0%\\fake.js"\n');
  else {
    const entry = path.join(bin, "codex");
    fs.writeFileSync(entry, `#!${process.execPath}\nimport '${new URL("file://" + script).href}';\n`);
    fs.chmodSync(entry, 0o755);
  }
  const result = await deliverCodexTurn({
    socketPath: path.join(f.base, "synthetic.sock"),
    root: f.root,
    threadId: "synthetic-receiver",
    text: "synthetic peer message only",
    supervisorSelection: selection,
    timeoutMs: 3000,
    env: { ...f.environment, PATH: bin, PATHEXT: ".CMD", SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR, TEMP: f.base, TMP: f.base },
  });
  assert.equal(result.outcome, "delivered", JSON.stringify(result));
  assert.equal(result.receipt, "synthetic-turn");
  assert.equal(result.cleanup.verified, true);
  assert.equal(result.cleanup.supervision.ownershipEstablished, true);
  assert.equal(result.cleanup.supervision.treeCleanupVerified, true);
  const environment = {
    ...f.environment,
    PATH: bin,
    PATHEXT: ".CMD",
    SystemRoot: process.env.SystemRoot,
    WINDIR: process.env.WINDIR,
    TEMP: f.base,
    TMP: f.base,
  };
  let guards = 0;
  await assert.rejects(
    () =>
      deliverCodexTurn({
        socketPath: path.join(f.base, "synthetic.sock"),
        root: f.root,
        threadId: "synthetic-receiver",
        text: "refused-payload",
        supervisorSelection: selection,
        env: environment,
        assertTarget() {
          if (++guards === 4) throw Object.assign(Error("refused before queued turn write"), { code: "CONVERSATION_TARGET_CHANGED" });
        },
      }),
    { code: "CONVERSATION_TARGET_CHANGED", conversationTargetRefused: true },
  );
  assert.equal(
    fs
      .readFileSync(trace, "utf8")
      .split("\n")
      .filter((line) => line === "turn/start").length,
    1,
  );
  const controller = new AbortController();
  const monitor = setInterval(() => {
    if (fs.readFileSync(trace, "utf8").includes("drop-receipt-accepted")) controller.abort();
  }, 5);
  const bound = setTimeout(() => controller.abort(), 5000);
  try {
    const lost = await deliverCodexTurn({
      socketPath: path.join(f.base, "synthetic.sock"),
      root: f.root,
      threadId: "synthetic-receiver",
      text: "drop-receipt",
      supervisorSelection: selection,
      env: environment,
      signal: controller.signal,
    });
    assert.ok(fs.readFileSync(trace, "utf8").includes("drop-receipt-accepted"));
    assert.equal(lost.outcome, "unknown");
    assert.equal(lost.cleanup.verified, true);
  } finally {
    clearInterval(monitor);
    clearTimeout(bound);
  }
});

test("Host startup and resume discover peers without changing Project; in-process transitions and empty lookup do not publish", (t) => {
  const f = fixture(t),
    projectBefore = inventory(f.root);
  const event = { hook_event_name: "SessionStart", source: "startup", session_id: "receiver", cwd: f.root };
  const registered = registerHookPresence({ runtime: "codex", event, environment: f.environment });
  assert.equal(registered.address, "codex:receiver");
  assert.deepEqual(inventory(f.root), projectBefore);
  assert.equal(fs.existsSync(f.mailbox), false);
  // A resume is a new Host process: its presence replaces the earlier one.
  assert.equal(
    registerHookPresence({ runtime: "codex", event: { ...event, source: "resume", session_id: "resumed" }, environment: f.environment }).address,
    "codex:resumed",
  );
  assert.deepEqual(inventory(f.root), projectBefore);
  const hostBefore = inventory(f.home);
  const listed = listProjectConversations({ root: f.root, environment: f.environment });
  assert.deepEqual(listed.conversations.map((row) => row.address).sort(), ["codex:receiver", "codex:resumed"]);
  for (const source of ["clear", "compact", "fork"]) {
    assert.equal(registerHookPresence({ runtime: "codex", event: { ...event, source, session_id: source }, environment: f.environment }), null);
  }
  assert.equal(registerHookPresence({ runtime: "codex", event, environment: f.environment, initialize: false }), null);
  assert.equal(prepareHookInjection({ runtime: "codex", event: { ...event, hook_event_name: "UserPromptSubmit" }, environment: f.environment }), null);
  assert.deepEqual(inventory(f.root), projectBefore);
  assert.deepEqual(inventory(f.home), hostBefore);
});

test("Host registry namespace replacement during transport cannot authorize or publish success", async (t) => {
  const f = fixture(t);
  f.register(who("codex", "receiver"));
  const retained = f.registry + "-original",
    outside = path.join(f.base, "registry-outside");
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, "canary"), "unchanged");
  let result;
  try {
    result = await f.send({
      deliver: async ({ assertTarget }) => {
        fs.renameSync(f.registry, retained);
        fs.symlinkSync(outside, f.registry, process.platform === "win32" ? "junction" : "dir");
        await Promise.resolve();
        assertTarget();
        return { outcome: "delivered", evidence: "must-not-occur" };
      },
    });
    assert.equal(result.state, "refused");
    assert.equal(result.reasonCode, "CONVERSATION_PATH_ESCAPE");
    assert.deepEqual(inventory(outside), ["canary:" + hash("unchanged")]);
  } finally {
    if (fs.lstatSync(f.registry, { throwIfNoEntry: false })?.isSymbolicLink()) fs.unlinkSync(f.registry);
    if (fs.existsSync(retained)) fs.renameSync(retained, f.registry);
  }
  assert.equal(
    prepareHookInjection({ runtime: "codex", event: { hook_event_name: "UserPromptSubmit", cwd: f.root, session_id: "receiver" }, environment: f.environment }),
    null,
  );
});

test("old Project presence remains diagnostic and private registry survives module replacement", async (t) => {
  const f = fixture(t);
  const legacy = path.join(f.mailbox, "presence");
  fs.mkdirSync(legacy, { recursive: true });
  fs.writeFileSync(path.join(legacy, hash("codex:old") + ".json"), JSON.stringify({ address: "codex:old" }));
  const projectBefore = inventory(f.root),
    homeBefore = inventory(f.home);
  const old = listProjectConversations({ root: f.root, environment: f.environment });
  assert.equal(old.registrationNotice.unverified, 1);
  assert.deepEqual(old.conversations, []);
  assert.deepEqual(inventory(f.root), projectBefore);
  assert.deepEqual(inventory(f.home), homeBefore);
  f.register(who("codex", "receiver"));
  const replacement = await import("../scripts/lib/session/conversation-messaging.mjs?registry-replacement");
  assert.equal(replacement.listProjectConversations({ root: f.root, environment: f.environment }).conversations[0].address, "codex:receiver");
  const marker = path.join(f.root, ".lode", "project.json"),
    raw = fs.readFileSync(marker),
    original = JSON.parse(raw);
  try {
    fs.writeFileSync(marker, JSON.stringify({ ...original, projectId: original.projectId + "-changed" }));
    assert.throws(() => replacement.listProjectConversations({ root: f.root, environment: f.environment }), { code: "PROJECT_IDENTITY_MISMATCH" });
  } finally {
    fs.writeFileSync(marker, raw);
  }
});

test("optional fresh Host registration never inherits the ordinary ten-second lock wait", (t) => {
  const f = fixture(t);
  f.register(who("claude", "receiver"));
  const event = { hook_event_name: "UserPromptSubmit", session_id: "receiver", cwd: f.root };
  for (const lock of [
    path.join(f.registry, ".registration-locks", hash("claude:receiver") + ".lock"),
    path.join(path.dirname(f.registry), "key-access.lock"),
  ]) {
    fs.mkdirSync(lock);
    const owner = path.join(lock, "owner-" + hash(os.hostname()).slice(0, 16) + "-" + process.pid + "-" + "a".repeat(32) + ".json");
    fs.writeFileSync(owner, "{}");
    const before = inventory(f.root),
      hostBefore = inventory(f.home),
      started = Date.now();
    try {
      assert.equal(registerHookPresence({ runtime: "claude", event, environment: f.environment }), null);
      assert.ok(Date.now() - started < 1500, "optional registration must not inherit the ten-second wait");
      assert.deepEqual(inventory(f.root), before);
      assert.deepEqual(inventory(f.home), hostBefore);
    } finally {
      fs.unlinkSync(owner);
      fs.rmdirSync(lock);
    }
  }
});

test("a linked Host-private ancestor is refused without reading or changing outside data", (t) => {
  const f = fixture(t);
  f.register(who("codex", "receiver"));
  const parent = path.dirname(f.registry),
    retained = parent + "-retained",
    outside = path.join(f.base, "private-ancestor-outside");
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, "canary"), "unchanged");
  fs.renameSync(parent, retained);
  fs.symlinkSync(outside, parent, process.platform === "win32" ? "junction" : "dir");
  try {
    assert.throws(() => listProjectConversations({ root: f.root, environment: f.environment }), { code: "CONVERSATION_PATH_ESCAPE" });
    assert.deepEqual(inventory(outside), ["canary:" + hash("unchanged")]);
  } finally {
    fs.unlinkSync(parent);
    fs.renameSync(retained, parent);
  }
});

test("provider await never owns the recipient transition lock and an uncertain attempt stays exact", async (t) => {
  const f = fixture(t);
  f.register(who("codex", "receiver"));
  const lock = path.join(f.mailbox, ".delivery-locks", hash("codex:receiver") + ".lock");
  let before, after;
  const result = await f.send({
    deliver: async ({ message }) => {
      assert.equal(fs.existsSync(lock), false);
      const file = path.join(f.mailbox, "inflight", hash("codex:receiver"), message.id + ".json");
      before = fs.readFileSync(file);
      assert.equal(
        prepareHookInjection({
          runtime: "codex",
          environment: f.environment,
          event: {
            hook_event_name: "UserPromptSubmit",
            cwd: f.root,
            session_id: "receiver",
          },
        }),
        null,
      );
      after = fs.readFileSync(file);
      assert.deepEqual(after, before, "an admitted live attempt cannot be rewritten by another prompt");
      await Promise.resolve();
      assert.equal(fs.existsSync(lock), false);
      return { outcome: "unknown", evidence: "synthetic receipt loss" };
    },
  });
  assert.equal(result.state, "unknown");
  assert.equal(
    prepareHookInjection({ runtime: "codex", environment: f.environment, event: { hook_event_name: "UserPromptSubmit", cwd: f.root, session_id: "receiver" } }),
    null,
  );
});

// Stays the last test of this file.
test("this file leaves no stand-in behind", () => {
  replaceable().forEach((now, index) => assert.equal(now, originals[index], originals[index].name));
});
