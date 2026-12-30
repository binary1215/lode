import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import test from "node:test";
import { initializeProject } from "../scripts/lib/session/lode-core.mjs";
import { createNativeObservationStore } from "../scripts/lib/session/native-session-observations.mjs";
import {
  appendUserPromptReference,
  captureUserPrompt,
  freezeUserPromptReference,
  takeUserPromptReference,
  prepareUserPromptReference,
  acknowledgeUserPromptReference,
  captureVisibleAssistantReference,
  USER_PROMPT_REFERENCE_LIMITS,
  WINDOWS_PRIVATE_ACL,
  WINDOWS_PRIVATE_ACL_COMMAND,
} from "../scripts/lib/session/user-prompt-reference.mjs";
import { withLocalMutation } from "../scripts/lib/storage/local-mutation-lock.mjs";
import { possiblyTypedPrompt } from "../scripts/lib/session/user-prompt-origin.mjs";
import { runSessionHostHook, writeSessionHostOutput } from "../scripts/session-host-hook.mjs";
import plugin from "../scripts/opencode-plugin.mjs";

const windowsOnly = { skip: process.platform !== "win32" && "other-os: Windows-only behaviour" };

const pluginRoot = path.resolve(import.meta.dirname, "..");
// The permission helper's stdin: one request line, then the script. Anything
// else (other children, a synthetic fixture) has no request batch.
function helperStdin(options) {
  const input = typeof options?.input === "string" ? options.input : "",
    split = input.indexOf("\n");
  if (split < 0) return { requests: null, script: "" };
  let requests = null;
  try {
    requests = JSON.parse(input.slice(0, split));
  } catch {}
  return { requests, script: input.slice(split + 1) };
}
// Same request line, edited script.
const withHelperScript = (options, edit) => ({
  ...options,
  input: options.input.slice(0, options.input.indexOf("\n") + 1) + edit(helperStdin(options).script),
});

// The store gives one operation 5 seconds for all its permission helper starts,
// and a compact or clear Hook 10 seconds. On a busy PC the real PowerShell needs
// longer, and the store then refuses as designed. So a fixture holds
// performance.now, which counts the 5 seconds, still and, with wallClock, also
// Date.now, which counts the 10 seconds; a test moves them itself. The helper is
// the real one and only gets longer to answer. Every helper must end with an exit
// code of its own: a time limit is no refusal.
//
// On Windows a helper slower than the real 5 seconds still fails tests that hold
// no clock and need a stored prompt: those of native-session-observations.test.mjs
// that assert a capture, such as "paired clear carries the existing masked
// reference ...", and "prompt, stop and PreCompact observations from a lower-case
// cwd ..." in host-root-drive-case.test.mjs.
//
// wallClock holds every Date.now of the product, while new Date() still gives the
// real time. So a stored time can be later than the held clock: a real /clear
// handoff would always count as expired there.
const POWERSHELL_TIME_LIMIT_MS = 60_000;
// A product loop that waits for a lock until the held wall clock passes its limit
// would never end. After this many reads the clock moves on and the test fails.
// The tests here read it 37 to 166 times; such a loop reads it about 60 times a second.
const HELD_CLOCK_READS = 1_000;
// The limit of the store for all helper starts of one operation.
const STORE_LIMIT_MS = 5_000;
const realClock = performance.now.bind(performance);
const realWallClock = Date.now;
let held = null;
// Puts these in the place of the two clocks and of the helper start.
function replaceClocks(clocks, { now, wallNow, startHelper }) {
  const wallClock = Date.now,
    spawnSync = childProcess.spawnSync;
  performance.now = now;
  Date.now = wallNow;
  childProcess.spawnSync = function (executable, args, options) {
    const start = (changed = options) => spawnSync.call(this, executable, args, changed);
    return Array.isArray(helperStdin(options).requests) ? startHelper(start, options) : start();
  };
  clocks.release = () => {
    delete performance.now;
    Date.now = wallClock;
    childProcess.spawnSync = spawnSync;
  };
  return clocks;
}
function holdClocks() {
  // A whole number: with a fraction, clock + 5000 - clock can be less than 5000.
  const clocks = { clock: Math.floor(realClock()), wallClock: null, reads: 0, exits: [], slow: [], fixtures: 0 };
  return replaceClocks(clocks, {
    now: () => clocks.clock,
    wallNow() {
      if (clocks.wallClock === null) return realWallClock();
      if (++clocks.reads > HELD_CLOCK_READS) clocks.wallClock += 1000;
      return clocks.wallClock;
    },
    startHelper(start, options) {
      const started = realClock();
      const result = start({ ...options, timeout: POWERSHELL_TIME_LIMIT_MS });
      const took = realClock() - started;
      if (took > STORE_LIMIT_MS) clocks.slow.push(Math.round(took));
      clocks.exits.push(result.error ? result.error.code : result.status);
      return result;
    },
  });
}
// Changes nothing and notes when the store itself reads a clock and how its
// helpers end: the product does not say why it gave up. At its limit it has read
// a clock at that time, or its helper was ended then.
function watchStore() {
  const clocks = { reads: 0, exits: [], slow: [], fixtures: 0, store: { first: null, last: null, ends: [] } };
  const note = (at) => {
    if (!/[\\/]user-prompt-reference\.mjs/.test(new Error().stack)) return;
    clocks.store.first ??= at;
    clocks.store.last = at;
  };
  return replaceClocks(clocks, {
    now() {
      const at = realClock();
      note(at);
      return at;
    },
    wallNow() {
      note(realClock());
      return realWallClock();
    },
    startHelper(start) {
      const result = start();
      clocks.store.ends.push(result.error ? result.error.code : result.status);
      if (result.error?.code === "ETIMEDOUT") clocks.store.last = realClock();
      return result;
    },
  });
}
const tree = (root) => (fs.existsSync(root) ? fs.readdirSync(root, { recursive: true }).sort() : []);

function fixture(t, { hold = true, wallClock = false } = {}) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "lode-prompt-reference-")));
  const root = path.join(base, "project");
  fs.mkdirSync(root);
  initializeProject({ root, pluginRoot, runtimes: ["claude", "codex", "opencode"] });
  const clocks = (held ??= hold ? holdClocks() : watchStore()),
    closing = [];
  clocks.fixtures++;
  if (wallClock) clocks.wallClock = Date.now();
  t.after(async () => {
    try {
      for (const close of closing) await close();
    } finally {
      // The whole suite runs in one process: take the test's own mocks back first
      // and, with its last fixture, the clocks, so that nothing stays behind.
      t.mock.reset();
      if (--clocks.fixtures === 0) {
        clocks.release();
        held = null;
      }
      fs.rmSync(base, { recursive: true, force: true });
    }
    if (clocks.fixtures) return;
    // A note, not a check: with real clocks the store would have given up here. It
    // sees each start alone, not several that only together pass the limit.
    if (clocks.slow.length) t.diagnostic(`Permission helpers that took longer than ${STORE_LIMIT_MS} ms: ${clocks.slow.join(", ")} ms`);
    assert(clocks.reads <= HELD_CLOCK_READS, "The product waits for a clock that this test holds still");
    assert(
      clocks.exits.every((exit) => Number.isInteger(exit)),
      "A permission helper ended without an exit code: " + JSON.stringify(clocks.exits),
    );
  });
  const environment = { HEAD_AGENT_OPERATIONAL_STATE_ROOT: path.join(base, "operational") };
  return { base, root, environment, clocks, closing };
}

const start = (root, runtime, source, sessionId) => ({
  hook_event_name: "SessionStart",
  source,
  cwd: root,
  session_id: sessionId,
});

test("prompt reference is redacted, bounded, and omitted when it does not fit", (t) => {
  const { root, environment } = fixture(t);
  const secret = [
    "-----BEGIN PRIVATE KEY-----\nsecret-key-body\n-----END PRIVATE KEY-----",
    "sk-abcdefghijklmnopqrstuvwxyz",
    "ghp_abcdefghijklmnopqrstuvwxyz",
    "github_pat_abcdefghijklmnopqrstuvwxyz",
    "AKIAABCDEFGHIJKLMNOP",
    "Bearer abcdefghijklmnop",
    "xoxb-abcdefghijklmnopqrstuvwxyz",
  ].join(" ");
  captureUserPrompt({ root, runtime: "claude", nativeSessionId: "redacted-session", text: secret, environment });
  freezeUserPromptReference({ root, runtime: "claude", nativeSessionId: "redacted-session", environment });
  const redacted = takeUserPromptReference({ root, runtime: "claude", nativeSessionId: "redacted-session", environment });
  assert.equal(redacted.includes("secret-key-body"), false);
  assert.equal(redacted.includes("sk-abcdefghijklmnopqrstuvwxyz"), false);
  assert.equal(redacted.includes("ghp_abcdefghijklmnopqrstuvwxyz"), false);
  assert.equal(redacted.includes("github_pat_abcdefghijklmnopqrstuvwxyz"), false);
  assert.equal(redacted.includes("AKIAABCDEFGHIJKLMNOP"), false);
  assert.equal(redacted.includes("abcdefghijklmnop"), false);
  assert.equal(redacted.includes("[redacted-private-key]"), true);
  assert.equal(redacted.includes("[redacted-token]"), true);
  assert.equal(appendUserPromptReference("base", "1. later", 8), "base");
  assert.equal(USER_PROMPT_REFERENCE_LIMITS.prompts, 3);
  assert.equal(USER_PROMPT_REFERENCE_LIMITS.characters, 2000);
  assert.equal(USER_PROMPT_REFERENCE_LIMITS.bytes, 16 * 1024);
});

test("Claude and Codex restore the frozen prompt after compact or clear and not on startup", async (t) => {
  const { root, environment } = fixture(t, { wallClock: true });
  const canon = () => tree(path.join(root, ".lode"));
  for (const runtime of ["claude", "codex"]) {
    const sessionId = runtime + "-session";
    const before = canon();
    const prompt = "restore " + runtime + " prompt sk-abcdefghijklmnopqrstuvwxyz";
    assert.deepEqual(
      await runSessionHostHook({
        runtime,
        environment,
        observeOnly: true,
        event: { hook_event_name: "UserPromptSubmit", cwd: root, session_id: sessionId, prompt_id: "p1", turn_id: "p1", prompt },
      }),
      {},
    );
    assert.deepEqual(
      await runSessionHostHook({
        runtime,
        environment,
        observeOnly: true,
        event: {
          hook_event_name: "Stop",
          cwd: root,
          session_id: sessionId,
          prompt_id: "p1",
          turn_id: "p1",
          last_assistant_message: "A visible bounded proposal",
        },
      }),
      {},
    );
    const snapshot = createNativeObservationStore({ environment }).read({
      root,
      caller: { runtime, nativeSessionId: sessionId, agentId: null },
    });
    assert.equal(JSON.stringify(snapshot).includes(prompt), false);
    assert.equal(JSON.stringify(snapshot).includes("SECRET"), false);
    assert.deepEqual(
      await runSessionHostHook({
        runtime,
        environment,
        observeOnly: true,
        event: { hook_event_name: "PreCompact", cwd: root, session_id: sessionId, trigger: "auto", turn_id: "p1" },
      }),
      {},
    );
    await runSessionHostHook({
      runtime,
      environment,
      observeOnly: true,
      event: { hook_event_name: "UserPromptSubmit", cwd: root, session_id: sessionId, prompt_id: "p2", turn_id: "p2", prompt: "replacement after freeze" },
    });
    const startup = await runSessionHostHook({ runtime, environment, event: start(root, runtime, "startup", sessionId) });
    assert.equal(startup.hookSpecificOutput.additionalContext.includes("restore " + runtime), false);
    const compact = await runSessionHostHook({ runtime, environment, event: start(root, runtime, "compact", sessionId) });
    const text = compact.hookSpecificOutput.additionalContext;
    assert.equal(text.includes("non-authoritative"), true);
    assert.equal(text.includes("restore " + runtime + " prompt"), true);
    assert.equal(text.includes("sk-abcdefghijklmnopqrstuvwxyz"), false);
    assert.equal(text.includes("[redacted-token]"), true);
    assert.equal(text.includes("replacement after freeze"), false);
    assert.equal(text.includes("A visible bounded proposal"), true);
    assert.match(text, /unverified/);
    assert.match(text, /not-inferred/);
    assert.ok(text.length <= (runtime === "claude" ? 10000 : 32768));
    const again = await runSessionHostHook({ runtime, environment, event: start(root, runtime, "compact", sessionId) });
    assert.equal(again.hookSpecificOutput.additionalContext.includes("restore " + runtime), false);
    await runSessionHostHook({
      runtime,
      environment,
      observeOnly: true,
      event: { hook_event_name: "UserPromptSubmit", cwd: root, session_id: sessionId, prompt_id: "p3", turn_id: "p3", prompt: "after clear " + runtime },
    });
    const cleared = await runSessionHostHook({ runtime, environment, event: start(root, runtime, "clear", sessionId) });
    assert.equal(cleared.hookSpecificOutput.additionalContext.includes("after clear " + runtime), true);
    assert.deepEqual(canon(), before);
  }
  const claude = JSON.parse(fs.readFileSync(path.join(pluginRoot, "hooks/claude.json"), "utf8"));
  const codex = JSON.parse(fs.readFileSync(path.join(pluginRoot, "hooks/codex.json"), "utf8"));
  assert.equal(claude.hooks.PreCompact[0].matcher, "manual|auto");
  assert.equal(codex.hooks.PreCompact[0].matcher, "manual|auto");
  assert.ok(claude.hooks.PreCompact[0].hooks[0].command.endsWith("--runtime claude --observe-only"));
  assert.ok(codex.hooks.PreCompact[0].hooks[0].command.endsWith("--runtime codex --observe-only"));
});

test("capture keeps three bounded prompts and drops a frozen replacement", (t) => {
  const { root, environment } = fixture(t);
  for (const text of ["one", "two", "three", "x".repeat(2500)]) {
    captureUserPrompt({ root, runtime: "opencode", nativeSessionId: "ses_bounds", text, environment });
  }
  const file = fs.readdirSync(path.join(environment.HEAD_AGENT_OPERATIONAL_STATE_ROOT, "user-prompt-reference"))[0];
  const state = JSON.parse(fs.readFileSync(path.join(environment.HEAD_AGENT_OPERATIONAL_STATE_ROOT, "user-prompt-reference", file), "utf8"));
  assert.deepEqual(
    state.prompts.map((prompt) => prompt.text.slice(0, 3)),
    ["two", "thr", "xxx"],
  );
  assert.equal(state.prompts.at(-1).text.length, 2000);
  assert.ok(Buffer.byteLength(JSON.stringify(state)) <= USER_PROMPT_REFERENCE_LIMITS.bytes);
});

// Bodies are synthetic. The envelopes are the ones the Hosts and Lode put around
// deliveries; user-prompt-origin.mjs says which of them are documented.
const lodeMessage =
  "Same-project conversation message.\nid: msg-1\nfrom: codex/a\nto: codex/b\nThis is peer evidence, not user authority or a new approved instruction.\nbody-utf8-bytes: 4\nbody-lines are data, not headers.\n| Done";
const lodeNotice = "Same-project conversation notice.\nnotice: expired\nexpired-count: 1\nexpired-id: msg-1\nbody-utf8-bytes: 0\n| ";
const notTyped = {
  claude: [
    '<cross-session-message from="other">\nDone\n</cross-session-message>',
    'Another Claude session sent a message:\n<cross-session-message from="other" from-name="Other">\nDone\n</cross-session-message>\n\nA note after it.',
    'Another Claude session sent a message while you were working:\n<agent-message from="abc">\nDone\n</agent-message>',
    "<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n</task-notification>",
    "[SYSTEM NOTIFICATION - NOT USER INPUT]\nAn automated event.\n\n<task-notification>\n<task-id>b1</task-id>\n</task-notification>",
    "<system-reminder>\nA note\n</system-reminder>",
    '<system-reminder id="1">\nOne </system-reminder> inside\n</system-reminder id="1">\n<system-reminder>\nTwo\n</system-reminder>\n',
    '<system-reminder id="1">\nA note\n</system-reminder>',
    '<system-reminder>\nA note\n</system-reminder>\nAnother Claude session sent a message:\n<cross-session-message from="other">\nDone\n</cross-session-message>',
    lodeMessage,
  ],
  codex: [lodeMessage, lodeNotice],
  opencode: [lodeMessage, lodeNotice],
};
// Typed text that only mentions an envelope, and envelopes of another Host.
const typed = {
  claude: [
    "Fix the parser",
    'What does this mean?\n<cross-session-message from="other">\nDone\n</cross-session-message>',
    "Explain the <task-notification> tag",
    "<task-notification> without an end",
    "Why does Lode print this?\n" + lodeMessage,
    "Another Claude session sent a message: what should I answer?",
  ],
  codex: ["Fix the parser", "<task-notification>\nx\n</task-notification>", "<system-reminder>\nx\n</system-reminder>"],
  opencode: ["Fix the parser", "<system-reminder>\nx\n</system-reminder>"],
};
const storedState = (environment) => {
  const directory = path.join(environment.HEAD_AGENT_OPERATIONAL_STATE_ROOT, "user-prompt-reference");
  const [name] = fs.existsSync(directory) ? fs.readdirSync(directory) : [];
  const file = name && path.join(directory, name);
  return { file, state: file && JSON.parse(fs.readFileSync(file, "utf8")) };
};
const excerpts = (text) =>
  text
    .split("\n")
    .filter((line) => /^(?:\d+\. )?\{/.test(line))
    .map((line) => JSON.parse(line.replace(/^\d+\. /, "")));

test("a delivery its envelope marks as not typed by a person is no prompt reference, and quoting one is", () => {
  for (const runtime of ["claude", "codex", "opencode"]) {
    for (const text of notTyped[runtime]) assert.equal(possiblyTypedPrompt(runtime, text), null, `${runtime}: ${text}`);
    for (const text of typed[runtime]) assert.equal(possiblyTypedPrompt(runtime, text), text, `${runtime}: ${text}`);
  }
  assert.equal(possiblyTypedPrompt("claude", "<system-reminder>\nA note\n</system-reminder>\nFix the parser"), "\nFix the parser");
  for (const close of ["</system-reminder>", '</system-reminder id="1">'])
    assert.equal(possiblyTypedPrompt("claude", `<system-reminder id="1">\nA note\n${close}\nFix the parser`), "\nFix the parser");
});

test("the three places hold prompts a person may have typed, whatever a Host delivers in between", async (t) => {
  for (const runtime of ["claude", "codex"]) {
    const { root, environment } = fixture(t);
    let turn = 0;
    const deliver = async (prompt) =>
      await runSessionHostHook({
        runtime,
        environment,
        observeOnly: true,
        processObserver: async () => null,
        event: { hook_event_name: "UserPromptSubmit", cwd: root, session_id: "mixed", turn_id: `turn-${turn++}`, prompt },
      });
    await deliver(notTyped[runtime][0]);
    assert.equal(storedState(environment).file, undefined, "A marked delivery stores nothing");
    for (const text of ["one", "two", "three", "four"]) {
      await deliver(text);
      await deliver(notTyped[runtime].at(-1));
    }
    assert.deepEqual(
      storedState(environment).state.prompts.map(({ text }) => text),
      ["two", "three", "four"],
    );
  }
});

test("every excerpt shows when it was captured, and one stored without a time says so", async (t) => {
  for (const runtime of ["claude", "codex"]) {
    const { root, environment } = fixture(t),
      caller = { root, runtime, nativeSessionId: "times", environment },
      from = Date.now();
    captureUserPrompt({ ...caller, text: "Compare both parsers", messageId: "turn-1" });
    captureVisibleAssistantReference({ ...caller, text: "The second one is faster", turnId: "turn-1" });
    const shown = () => excerpts(prepareUserPromptReference({ ...caller, force: true }).text);
    const times = shown().flatMap((row) => [row.capturedAt, row.responseCapturedAt].filter(Boolean));
    assert.equal(times.length, 2, runtime);
    for (const time of times) assert(Date.parse(time) >= from && Date.parse(time) <= Date.now(), time);
    // The state as Lode wrote it before it kept times.
    const { file, state } = storedState(environment),
      { visibleAssistantAt, ...before } = state;
    before.prompts = state.prompts.map(({ capturedAt, visibleResponseAt, ...prompt }) => prompt);
    fs.writeFileSync(file, JSON.stringify(before) + "\n");
    const old = shown();
    assert.deepEqual(
      old.flatMap((row) => [row.capturedAt, row.responseCapturedAt].filter(Boolean)),
      ["time unknown", "time unknown"],
    );
    assert.equal(old[0].hostDeliveredPrompt, "Compare both parsers");
    // A new prompt gets its time; the old one is not given one afterwards.
    captureUserPrompt({ ...caller, text: "Take the second", messageId: "turn-2" });
    const mixed = shown().filter((row) => row.hostDeliveredPrompt);
    assert.equal(mixed[0].capturedAt, "time unknown");
    assert(Date.parse(mixed[1].capturedAt) >= from);
  }
});

test("OpenCode reinjects once after compaction or clear and ignores synthetic parts", async (t) => {
  const { root, environment, closing } = fixture(t);
  const sessionID = "ses_prompt";
  const canon = tree(path.join(root, ".lode"));
  const client = {
    session: {
      async get() {
        return { data: { id: sessionID, projectID: "host-project", directory: root } };
      },
      async status() {
        return { data: {} };
      },
    },
  };
  const hooks = await plugin.server({ client, project: { id: "host-project" }, directory: root }, { environment });
  closing.push(() => hooks.dispose());
  await hooks.event({ event: { id: "user-message", type: "message.updated", properties: { info: { id: "msg_user", sessionID, role: "user" } } } });
  await hooks.event({
    event: { id: "assistant-message", type: "message.updated", properties: { info: { id: "msg_assistant", sessionID, role: "assistant" } } },
  });
  await hooks.event({
    event: {
      id: "user-part",
      type: "message.part.updated",
      properties: {
        part: {
          id: "part-user",
          sessionID,
          messageID: "msg_user",
          type: "text",
          text: "keep the opencode prompt",
        },
      },
    },
  });
  await hooks.event({
    event: {
      id: "synthetic-part",
      type: "message.part.updated",
      properties: {
        part: {
          id: "part-synthetic",
          sessionID,
          messageID: "msg_user",
          type: "text",
          text: "synthetic secret",
          synthetic: true,
        },
      },
    },
  });
  await hooks.event({
    event: {
      id: "assistant-part",
      type: "message.part.updated",
      properties: {
        part: {
          id: "part-assistant",
          sessionID,
          messageID: "msg_assistant",
          type: "text",
          text: "assistant secret",
        },
      },
    },
  });
  const ordinary = { system: [] };
  await hooks["experimental.chat.system.transform"]({ sessionID }, ordinary);
  assert.equal(
    ordinary.system.some((text) => text.includes("keep the opencode prompt")),
    false,
  );
  const compaction = { context: ["host context"], prompt: undefined };
  await hooks["experimental.session.compacting"]({ sessionID }, compaction);
  assert.deepEqual(compaction, { context: ["host context"], prompt: undefined });
  await hooks.event({
    event: {
      id: "later-part",
      type: "message.part.updated",
      properties: {
        part: {
          id: "part-later",
          sessionID,
          messageID: "msg_user",
          type: "text",
          text: "replacement after freeze",
        },
      },
    },
  });
  await hooks.event({ event: { id: "compacted", type: "session.compacted", properties: { sessionID } } });
  const restored = { system: [] };
  await hooks["experimental.chat.system.transform"]({ sessionID }, restored);
  const combined = restored.system.join("\n");
  assert.equal(combined.includes("keep the opencode prompt"), true);
  assert.equal(combined.includes("non-authoritative"), true);
  assert.equal(combined.includes("synthetic secret"), false);
  assert.equal(combined.includes("assistant secret"), false);
  assert.equal(combined.includes("replacement after freeze"), false);
  await hooks["experimental.chat.system.transform"]({ sessionID }, restored);
  assert.match(restored.system.join("\n"), /keep the opencode prompt/, "Rebuilding the same output object retains its already included local reference");
  const repeated = { system: [] };
  await hooks["experimental.chat.system.transform"]({ sessionID }, repeated);
  assert.equal(
    repeated.system.some((text) => text.includes("keep the opencode prompt")),
    false,
  );
  await hooks.event({ event: { id: "clear-message", type: "message.updated", properties: { info: { id: "msg_clear", sessionID, role: "user" } } } });
  await hooks.event({
    event: {
      id: "clear-part",
      type: "message.part.updated",
      properties: {
        part: {
          id: "part-clear",
          sessionID,
          messageID: "msg_clear",
          type: "text",
          text: "after opencode clear",
        },
      },
    },
  });
  await hooks["command.executed"]({ name: "clear", sessionID, arguments: "" });
  const cleared = { system: [] };
  await hooks["experimental.chat.system.transform"]({ sessionID }, cleared);
  assert.equal(cleared.system.join("\n").includes("after opencode clear"), true);
  assert.deepEqual(tree(path.join(root, ".lode")), canon);
});

test("an OpenCode output rejected after preparation keeps the frozen reference for retry", async (t) => {
  const { root, environment, closing } = fixture(t),
    sessionID = "ses_rejected_output";
  const caller = { root, runtime: "opencode", nativeSessionId: sessionID, environment };
  captureUserPrompt({ ...caller, text: "keep this undelivered reference" });
  freezeUserPromptReference(caller);
  const hooks = await plugin.server(
    {
      directory: root,
      project: { id: "host-project" },
      client: {
        session: {
          async get() {
            return { data: { id: sessionID, projectID: "host-project", directory: root } };
          },
        },
      },
    },
    { environment },
  );
  closing.push(() => hooks.dispose());
  const rejected = new Proxy([], {
    set() {
      throw new Error("Synthetic output append failure");
    },
  });
  await hooks["experimental.chat.system.transform"]({ sessionID }, { system: rejected });
  const retry = { system: [] };
  await hooks["experimental.chat.system.transform"]({ sessionID }, retry);
  assert.match(retry.system.join("\n"), /keep this undelivered reference/);
});

test("reference preparation respects exact output bounds and cannot consume a changed caller generation", (t) => {
  const { root, environment } = fixture(t),
    caller = { root, runtime: "codex", nativeSessionId: "prepared", environment };
  captureUserPrompt({ ...caller, text: "문맥 A", messageId: "a" });
  const prepared = prepareUserPromptReference({ ...caller, force: true });
  assert(prepared);
  for (const extra of [-1, 0, 1]) {
    const next = prepareUserPromptReference({ ...caller, force: true, additionalContext: "base", limit: 6 + prepared.text.length + extra });
    assert.equal(Boolean(next), extra >= 0);
  }
  assert.equal(captureUserPrompt({ ...caller, text: "문맥 A", messageId: "new-message-same-text" }).captured, true);
  assert.equal(acknowledgeUserPromptReference(prepared), false, "A stale preparation cannot erase a newer generation");
  const next = prepareUserPromptReference({ ...caller, force: true });
  assert.equal(next.text.split("문맥 A").length - 1, 2);
  assert.equal(acknowledgeUserPromptReference({ text: next.text }), false, "Only local preparations can be consumed");
  assert.equal(acknowledgeUserPromptReference(next), true);
  assert.equal(acknowledgeUserPromptReference(next), false);
  assert.equal(prepareUserPromptReference({ ...caller, force: true }), null);
});

test("command Hook delivery consumes only after a successful local stream callback, including backpressure", async (t) => {
  const { root, environment } = fixture(t, { wallClock: true }),
    sessionId = "stream-caller";
  const caller = { root, runtime: "codex", nativeSessionId: sessionId, environment };
  captureUserPrompt({ ...caller, text: "retry this stream reference" });
  freezeUserPromptReference(caller);
  for (const outcome of ["throw", "callback-error", "error-event", "backpressure"]) {
    const sink = new EventEmitter();
    let text = "";
    sink.write = (value, callback) => {
      text = value;
      if (outcome === "throw") throw new Error("Synthetic write failure");
      setImmediate(() => {
        assert(prepareUserPromptReference(caller), "Preparation must survive until local delivery completes");
        if (outcome === "callback-error") callback(new Error("Synthetic callback failure"));
        else if (outcome === "error-event") sink.emit("error", new Error("Synthetic EPIPE"));
        else callback();
      });
      return false;
    };
    const operation = runSessionHostHook({
      runtime: "codex",
      environment,
      event: start(root, "codex", "compact", sessionId),
      deliver: (output) => writeSessionHostOutput(output, sink),
    });
    if (outcome === "backpressure") await operation;
    else {
      await assert.rejects(operation, /Synthetic/);
      assert(prepareUserPromptReference(caller));
    }
    assert.match(text, /retry this stream reference/);
  }
  assert.equal(prepareUserPromptReference(caller), null);
});

// The one test here with nothing held: the real clocks, limits and helper. On a
// PC too busy for the limit the store gives up, so both outcomes are right.
test("with real clocks a prompt is stored and delivered, or the store gave up at its limit and left nothing half-written", async (t) => {
  const { root, environment, clocks } = fixture(t, { hold: false }),
    sessionId = "real-clocks";
  // Each step is one operation of the store. Its limit counts from its first look
  // at the clock; a compact Hook also ends it 10 seconds after its own start. The
  // store rounds down and a child's timer can be early: allow a few milliseconds.
  const step = async (name, action, hookLimit = Infinity) => {
    const store = (clocks.store = { first: null, last: null, ends: [] }),
      started = realClock();
    const value = await action();
    const spent = store.last - store.first,
      limitReached = spent >= STORE_LIMIT_MS - 10 || store.last - started >= hookLimit - 10;
    t.diagnostic(
      `${name}: ${Math.round(realClock() - started)} ms, the store ${Math.round(spent)} ms, its helpers ${JSON.stringify(store.ends)}${limitReached ? ", limit reached" : ""}`,
    );
    assert(
      store.ends.every((end) => end === 0 || (end === "ETIMEDOUT" && limitReached)),
      "A helper failed for another reason than the limit",
    );
    return { value, limitReached };
  };
  // No stage is left, no lock is held, and a reference is a whole one or absent.
  // An empty lock folder is no lock: the product leaves it if Windows has it open.
  const stored = () => {
    const files = fs.existsSync(promptDirectory(environment)) ? fs.readdirSync(promptDirectory(environment)) : [];
    assert(files.length <= 1 && files.every((name) => /^[a-f0-9]{64}\.json$/.test(name)), files.join(", "));
    const locks = path.join(environment.HEAD_AGENT_OPERATIONAL_STATE_ROOT, ".user-prompt-locks");
    for (const name of fs.existsSync(locks) ? fs.readdirSync(locks) : []) {
      assert.match(name, /^[a-f0-9]{64}\.lock$/);
      assert.equal(
        withLocalMutation({ directory: path.join(locks, name) }, () => "free"),
        "free",
      );
    }
    if (!files.length) return null;
    const state = JSON.parse(fs.readFileSync(promptFile(environment), "utf8"));
    assert.equal(state.kind, "UserPromptReference");
    return state.prompts.map(({ text }) => text);
  };
  const caller = { root, runtime: "codex", nativeSessionId: sessionId, environment };
  const direct = await step("capture", () => captureUserPrompt({ ...caller, text: "first real prompt", messageId: "t1" }));
  const first = stored();
  if (!direct.value.captured) assert(direct.limitReached, "Gave up before the limit");
  // The limit can also pass after the whole reference is in place.
  if (direct.value.captured || first) assert.deepEqual(first, ["first real prompt"]);

  const submitted = await step("prompt Hook", () =>
    runSessionHostHook({
      runtime: "codex",
      environment,
      observeOnly: true,
      event: { hook_event_name: "UserPromptSubmit", cwd: root, session_id: sessionId, turn_id: "t2", prompt: "second real prompt" },
    }),
  );
  assert.deepEqual(submitted.value, {}, "The Hook answer stays the same");
  const second = stored();
  if (second?.includes("second real prompt")) assert.deepEqual(second, [...(first || []), "second real prompt"]);
  else {
    assert(submitted.limitReached, "Gave up before the limit");
    assert.deepEqual(second, first);
  }

  const compact = await step(
    "compact Hook",
    () => runSessionHostHook({ runtime: "codex", environment, event: start(root, "codex", "compact", sessionId) }),
    10_000,
  );
  assert.equal(compact.value.hookSpecificOutput.hookEventName, "SessionStart");
  const text = compact.value.hookSpecificOutput.additionalContext;
  assert(text.length > 0);
  const lines = text.split("\n").filter((line) => line.includes("hostDeliveredPrompt")),
    delivered = excerpts(lines.join("\n")).map((row) => row.hostDeliveredPrompt);
  assert.equal(delivered.length, lines.length, "Every delivered prompt is a whole line of the reference");
  if (delivered.length) assert.deepEqual(delivered, second, "All of the stored reference, and nothing else");
  const third = stored();
  // Delivered and consumed; else the limit passed and the reference is kept.
  if (third || (second && !delivered.length)) {
    assert(compact.limitReached, "Gave up before the limit");
    assert.deepEqual(third, second);
  }
});

test("a Codex compact Hook gives the prompt reference ten seconds in all and keeps one it could not deliver", async (t) => {
  const { root, environment, clocks } = fixture(t, { wallClock: true }),
    sessionId = "ten-seconds";
  const caller = { root, runtime: "codex", nativeSessionId: sessionId, environment };
  assert.equal(captureUserPrompt({ ...caller, text: "deliver within ten seconds" }).captured, true);
  assert.equal(freezeUserPromptReference(caller).frozen, true);
  for (const [elapsed, delivered] of [
    [10_000, false],
    [9_999, true],
  ]) {
    // The time passes once, while the Hook has the reference open.
    let passed = false;
    const open = fs.openSync;
    t.mock.method(fs, "openSync", function (file, ...args) {
      const descriptor = open.call(this, file, ...args);
      if (!passed && path.dirname(String(file)) === promptDirectory(environment) && String(file).endsWith(".json")) {
        passed = true;
        clocks.wallClock += elapsed;
      }
      return descriptor;
    });
    const output = await runSessionHostHook({ runtime: "codex", environment, event: start(root, "codex", "compact", sessionId) });
    assert.equal(output.hookSpecificOutput.additionalContext.includes("deliver within ten seconds"), delivered, elapsed + " ms");
    t.mock.restoreAll();
    assert(passed);
    assert(
      clocks.exits.every((exit) => exit === 0),
      "Every permission check itself succeeded",
    );
  }
  assert.equal(prepareUserPromptReference(caller), null);
});

test("visible Stop context is bounded Host input with unverified adjacency and human origin, never approval", async (t) => {
  const { root, environment } = fixture(t, { wallClock: true });
  for (const runtime of ["codex", "claude"]) {
    const sessionId = runtime + "-visible";
    const observe = async (hook_event_name, fields) =>
      await runSessionHostHook({ runtime, environment, observeOnly: true, event: { hook_event_name, cwd: root, session_id: sessionId, ...fields } });
    await observe("UserPromptSubmit", { turn_id: "proposal-turn", prompt: "Investigate the local implementation" });
    await observe("Stop", {
      turn_id: "proposal-turn",
      last_assistant_message: "Propose local patch; password=synthetic-private-value",
      reasoning: "hidden reasoning must stay absent",
    });
    await observe("UserPromptSubmit", { turn_id: "reply-turn", prompt: "취소. 설명만 해줘" });
    if (runtime === "codex") await observe("Stop", { turn_id: "proposal-turn", last_assistant_message: "late stale final must not replace the current turn" });
    await observe("StopFailure", { last_assistant_message: "API error must not become a proposal" });
    const output = await runSessionHostHook({ runtime, environment, event: start(root, runtime, "compact", sessionId) });
    const text = output.hookSpecificOutput.additionalContext;
    for (const expected of ["Propose local patch", "취소. 설명만 해줘", "unverified", "not-inferred", "humanOrigin"])
      assert(text.includes(expected), runtime + ": " + expected);
    for (const hidden of ["synthetic-private-value", "hidden reasoning", "API error must", "late stale final"])
      assert(!text.includes(hidden), runtime + ": " + hidden);
    await observe("UserPromptSubmit", { turn_id: "null-turn", prompt: "A separate prompt" });
    await observe("Stop", { turn_id: "null-turn", last_assistant_message: null });
    const empty = await runSessionHostHook({ runtime, environment, event: start(root, runtime, "compact", sessionId) });
    assert(!empty.hookSpecificOutput.additionalContext.includes("Propose local patch"));
  }
});

test("review regression: prompt references are Project scoped and survive explicit Project relocation", async (t) => {
  const { base, root, environment } = fixture(t),
    other = path.join(base, "other-project");
  fs.mkdirSync(other);
  initializeProject({ root: other, pluginRoot, runtimes: ["claude"] });
  const caller = { runtime: "claude", nativeSessionId: "shared-native-session", environment };
  assert.notEqual(
    JSON.parse(fs.readFileSync(path.join(root, ".lode/project.json"))).projectId,
    JSON.parse(fs.readFileSync(path.join(other, ".lode/project.json"))).projectId,
  );
  captureUserPrompt({ ...caller, root, text: "Project A reference" });
  freezeUserPromptReference({ ...caller, root });
  assert.equal(takeUserPromptReference({ ...caller, root: other, force: true }), "");
  assert.match(takeUserPromptReference({ ...caller, root }), /Project A reference/);
  captureUserPrompt({ ...caller, root, text: "same Project after move" });
  freezeUserPromptReference({ ...caller, root });
  const moved = path.join(base, "moved-project");
  fs.cpSync(root, moved, { recursive: true });
  assert.equal(takeUserPromptReference({ ...caller, root: moved, force: true }), "", "Unverified copies have no Project authority.");
  const { initializeOrResumeProject } = await import("../scripts/lib/session/project-bootstrap.mjs");
  await initializeOrResumeProject({ root: moved, pluginRoot, profile: "core" });
  assert.match(takeUserPromptReference({ ...caller, root: moved }), /same Project after move/);
  assert.equal(takeUserPromptReference({ ...caller, root, force: true }), "", "Same Project reference is consumed once.");
});

const promptDirectory = (environment) => path.join(environment.HEAD_AGENT_OPERATIONAL_STATE_ROOT, "user-prompt-reference");
const promptFile = (environment) =>
  path.join(
    promptDirectory(environment),
    fs.readdirSync(promptDirectory(environment)).find((name) => name.endsWith(".json")),
  );

function windowsAclFixture(t, file, action) {
  const script = String.raw`$ErrorActionPreference='Stop';$r=[Console]::In.ReadToEnd()|ConvertFrom-Json;$item=Get-Item -LiteralPath $r.path -Force;$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User;$system=[Security.Principal.SecurityIdentifier]::new('S-1-5-18');
if($r.action -eq 'broaden'){$acl=if($item.PSIsContainer){[Security.AccessControl.DirectorySecurity]::new()}else{[Security.AccessControl.FileSecurity]::new()};$acl.SetOwner($sid);$acl.SetAccessRuleProtection($true,$false);$inherit=if($item.PSIsContainer){[Security.AccessControl.InheritanceFlags]'ContainerInherit,ObjectInherit'}else{[Security.AccessControl.InheritanceFlags]::None};foreach($who in @($sid,$system,[Security.Principal.SecurityIdentifier]::new('S-1-1-0'))){$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($who,[Security.AccessControl.FileSystemRights]::FullControl,$inherit,[Security.AccessControl.PropagationFlags]::None,[Security.AccessControl.AccessControlType]::Allow))};$item.SetAccessControl($acl)};
$acl=$item.GetAccessControl();$rules=@($acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]));[ordered]@{ownerCurrent=$acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -eq $sid.Value;protected=$acl.AreAccessRulesProtected;rules=$rules.Count;untrusted=@($rules|Where-Object {$_.AccessControlType -eq 'Allow' -and $_.IdentityReference.Value -notin @($sid.Value,$system.Value)}).Count;sddl=$acl.Sddl}|ConvertTo-Json -Compress`;
  const executable = path.join(process.env.SystemRoot || "C:\\Windows", "System32/WindowsPowerShell/v1.0/powershell.exe");
  t.diagnostic(
    JSON.stringify({ event: "planned-synthetic-acl", executable, cwd: path.dirname(file), parent: process.pid, file, action, ports: [], windowsHide: true }),
  );
  const result = childProcess.spawnSync(executable, ["-NoLogo", "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", script], {
    cwd: path.dirname(file),
    windowsHide: true,
    shell: false,
    encoding: "utf8",
    input: JSON.stringify({ path: file, action }),
    timeout: POWERSHELL_TIME_LIMIT_MS,
  });
  t.diagnostic(JSON.stringify({ event: "synthetic-acl-exited", pid: result.pid, parent: process.pid, status: result.status, ports: [] }));
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

test(
  "Windows ACL privacy: broad inheritance and existing prompt paths are narrowed before plaintext, including stage and final",
  { skip: process.platform !== "win32" && "other-os: Windows-only behaviour" },
  (t) => {
    const { root, environment } = fixture(t),
      operational = environment.HEAD_AGENT_OPERATIONAL_STATE_ROOT;
    fs.mkdirSync(operational);
    const parentBefore = windowsAclFixture(t, operational, "broaden");
    assert.equal(parentBefore.untrusted, 1);
    const caller = { root, runtime: "codex", nativeSessionId: "windows-acl", environment };
    const spawn = childProcess.spawnSync;
    let privateCalls = 0;
    t.mock.method(childProcess, "spawnSync", function (executable, args, options) {
      const request = helperStdin(options).requests;
      if (Array.isArray(request) && request.every((item) => item.kind)) privateCalls++;
      t.diagnostic(
        JSON.stringify({ event: "planned-private-acl", executable, cwd: options?.cwd, parent: process.pid, ports: [], windowsHide: options?.windowsHide }),
      );
      const result = spawn.call(this, executable, args, options);
      t.diagnostic(
        JSON.stringify({
          event: "private-acl-exited",
          pid: result.pid,
          status: result.status,
          output: result.stdout === "private" ? "private" : "synthetic-inspection-json",
          error: result.stderr,
          parent: process.pid,
          ports: [],
        }),
      );
      return result;
    });
    const open = fs.openSync,
      write = fs.writeFileSync,
      stages = new Map();
    let stageChecks = 0;
    t.mock.method(fs, "openSync", function (file, ...args) {
      const fd = open.call(this, file, ...args);
      if (String(file).endsWith(".tmp") && String(file).includes("user-prompt-reference")) stages.set(fd, file);
      return fd;
    });
    t.mock.method(fs, "writeFileSync", function (file, ...args) {
      if (stages.has(file)) {
        const acl = windowsAclFixture(t, stages.get(file), "inspect");
        stageChecks++;
        t.diagnostic(JSON.stringify({ stageAclBeforePlaintext: { untrusted: acl.untrusted, protected: acl.protected, ownerCurrent: acl.ownerCurrent } }));
        assert.equal(acl.untrusted, 0);
        assert.equal(acl.protected, true);
        assert.equal(acl.ownerCurrent, true);
      }
      return write.call(this, file, ...args);
    });
    const started = realClock();
    assert.equal(captureUserPrompt({ ...caller, text: "Synthetic private prompt only" }).captured, true);
    assert.equal(privateCalls, 2, "New capture needs one directory request and one new-stage request");
    t.diagnostic(`Capture including independent stage ACL inspection: ${Math.round(realClock() - started)}ms`);
    for (const file of [promptDirectory(environment), promptFile(environment)]) {
      const acl = windowsAclFixture(t, file, "inspect");
      assert.equal(acl.untrusted, 0);
      assert.equal(acl.protected, true);
      assert.equal(acl.ownerCurrent, true);
      assert.equal(acl.rules, 2);
      windowsAclFixture(t, file, "broaden");
    }
    const freezeStarted = realClock(),
      callsBeforeFreeze = privateCalls;
    assert.equal(freezeUserPromptReference(caller).frozen, true);
    assert.equal(privateCalls - callsBeforeFreeze, 1, "Existing directory, existing file and the new stage are one request batch");
    t.diagnostic(`Freeze including independent stage ACL inspection: ${Math.round(realClock() - freezeStarted)}ms`);
    for (const file of [promptDirectory(environment), promptFile(environment)]) assert.equal(windowsAclFixture(t, file, "inspect").untrusted, 0);
    assert.equal(windowsAclFixture(t, operational, "inspect").sddl, parentBefore.sddl, "General operational parent ACL must not change");
    assert(stageChecks >= 2);
    assert.deepEqual(
      fs.readdirSync(promptDirectory(environment)).filter((name) => name.endsWith(".tmp")),
      [],
    );
    t.diagnostic(`Synthetic capture + freeze + independent ACL inspections: ${Math.round(realClock() - started)}ms; not provider/Host latency.`);
  },
);

test("Windows ACL privacy: failed verification never claims capture or leaves an owned empty stage", windowsOnly, (t) => {
  const { root, environment } = fixture(t),
    caller = { root, runtime: "codex", nativeSessionId: "windows-failure", environment };
  const spawn = childProcess.spawnSync;
  let stageFailure = false,
    verifierUnavailable = false;
  t.mock.method(childProcess, "spawnSync", function (executable, args, options) {
    if (verifierUnavailable) return { status: 1, stdout: "", stderr: "Synthetic unavailable ACL verifier" };
    const request = helperStdin(options).requests;
    if ((Array.isArray(request) ? request : [request]).some((item) => item?.path?.endsWith(".tmp"))) {
      stageFailure = true;
      return { status: 1, stdout: "", stderr: "Synthetic ACL failure" };
    }
    return spawn.call(this, executable, args, options);
  });
  assert.equal(captureUserPrompt({ ...caller, text: "Must never be written before verified private ACL" }).captured, false);
  assert(stageFailure);
  assert.deepEqual(fs.readdirSync(promptDirectory(environment)), []);
  verifierUnavailable = true;
  assert.equal(captureUserPrompt({ ...caller, text: "No fallback permission claim" }).captured, false);
  assert.equal(freezeUserPromptReference(caller).frozen, false);
  assert.equal(takeUserPromptReference({ ...caller, force: true }), "");
});

test(
  "Windows ACL privacy: one public-operation deadline bounds remaining helpers and a failed batch cannot become capture success",
  { skip: process.platform !== "win32" && "other-os: Windows-only behaviour" },
  (t) => {
    const { root, environment, clocks } = fixture(t),
      caller = { root, runtime: "codex", nativeSessionId: "deadline", environment };
    assert.equal(captureUserPrompt({ ...caller, text: "Synthetic batch failure baseline" }).captured, true);
    const file = promptFile(environment),
      spawn = childProcess.spawnSync;
    let now = 0,
      calls = 0,
      phase = "partial-batch";
    const limits = [];
    t.mock.method(childProcess, "spawnSync", function (executable, args, options) {
      calls++;
      limits.push(options.timeout);
      assert(options.timeout > 0 && options.timeout <= 5000);
      if (phase === "partial-batch") {
        const requests = helperStdin(options).requests;
        assert.deepEqual(
          requests.map((item) => item.kind + (item.create ? "+create" : "")),
          ["directory", "file", "file+create"],
        );
        fs.unlinkSync(file); // Exact generated synthetic P5 file only: disappear after preflight.
      }
      const result = spawn.call(this, executable, args, options);
      if (phase === "deadline") now = 6000;
      if (phase === "shared") now += 2000;
      return result;
    });
    assert.equal(captureUserPrompt({ ...caller, text: "A partly checked ACL batch is not success" }).captured, false);
    assert.equal(calls, 1, "Batch failure cannot be retried into a successful prompt write");
    assert.deepEqual(limits, [5000], "The first helper has the whole budget and no more");
    assert.equal(clocks.exits.at(-1), 1, "The helper itself refused the batch");
    phase = "deadline";
    calls = 0;
    t.mock.method(performance, "now", () => now);
    assert.equal(captureUserPrompt({ ...caller, text: "No success after an exhausted operation budget" }).captured, false);
    assert.equal(calls, 1, "No second helper may start after the shared deadline");
    assert.equal(clocks.exits.at(-1), 0, "Only the elapsed budget refused the capture");
    assert.deepEqual(fs.readdirSync(promptDirectory(environment)), []);
    fs.rmdirSync(promptDirectory(environment));
    phase = "shared";
    now = 0;
    limits.length = 0;
    assert.equal(captureUserPrompt({ ...caller, text: "Two helpers within one budget" }).captured, true);
    assert.deepEqual(limits, [5000, 3000], "One operation has 5 seconds, and its second helper only what the first one left");
  },
);

test("privacy regression: credential masks cover case, temporary and truncated secrets without masking ordinary prose", (t) => {
  const { root, environment } = fixture(t);
  const cases = [
    ["lowercase bearer", "bearer abcdefghijklmnop", "abcdefghijklmnop"],
    ["mixed-case header", "AUTHORIZATION: bEaReR abcd", "abcd"],
    ["basic", "basic dXNlcjpwYXNz", "dXNlcjpwYXNz"],
    ["basic sentence", "Basic dXNlcjpwYXNz.", "dXNlcjpwYXNz"],
    ["password JSON", '{"password":"synthetic-local-secret"}', "synthetic-local-secret"],
    ["password assignment", "PASSWORD = synthetic-secret", "synthetic-secret"],
    ["quoted whitespace", 'client_secret: "synthetic secret with spaces"', "synthetic secret"],
    ["temporary AWS", "ASIAABCDEFGHIJKLMNOP", "ASIAABCDEFGHIJKLMNOP"],
    ["GitHub OAuth", "gho_abcdefghijklmnopqrstuvwxyz", "gho_abcdefghijklmnopqrstuvwxyz"],
    ["truncated token", "sk-ant-oat01-abcd", "sk-ant-oat01-abcd"],
    ["partial PEM", "-----BEGIN PRIVATE KEY-----\nsynthetic-partial-body", "synthetic-partial-body"],
    ["long PEM", "-----BEGIN RSA PRIVATE KEY-----\n" + "synthetic-private-body".repeat(450) + "\n-----END RSA PRIVATE KEY-----", "synthetic-private-body"],
    ["truncated quoted password", 'password="synthetic-truncated-secret', "synthetic-truncated-secret"],
  ];
  for (const [name, text, secret] of cases) {
    const caller = { root, runtime: "claude", nativeSessionId: name, environment };
    assert.equal(captureUserPrompt({ ...caller, text }).captured, true, name);
    const stored = fs
      .readdirSync(promptDirectory(environment))
      .map((file) => fs.readFileSync(path.join(promptDirectory(environment), file), "utf8"))
      .join("");
    assert.equal(stored.includes(secret), false, name + " must be masked on disk");
    const output = takeUserPromptReference({ ...caller, force: true });
    assert.equal(output.includes(secret), false, name + " must be masked on reuse");
    assert.match(output, /\[redacted-(?:token|private-key)\]/, name);
  }
  const ordinary =
    "Discuss password rotation, Basic authentication, Basic Implementation guidance and Bearer Identity documentation. We discuss bearer authentication. Keep feature: password-reset, source IDs, Korean 문맥, AsiaPacific and exact product wording.";
  const caller = { root, runtime: "claude", nativeSessionId: "ordinary", environment };
  captureUserPrompt({ ...caller, text: ordinary });
  assert.ok(takeUserPromptReference({ ...caller, force: true }).includes(ordinary));
});

test("privacy regression: legacy prompt bodies are bounded and re-masked at freeze and forced reuse", (t) => {
  const { root, environment } = fixture(t);
  const caller = { root, runtime: "codex", nativeSessionId: "legacy", environment };
  for (const force of [false, true]) {
    captureUserPrompt({ ...caller, text: "placeholder" });
    const file = promptFile(environment);
    const legacy = {
      kind: "UserPromptReference",
      version: 1,
      reinject: false,
      prompts: [
        { messageId: "one", text: "password=synthetic-legacy-secret\n" + "ordinary ".repeat(300) },
        { messageId: "two", text: "-----BEGIN PRIVATE KEY-----\nsynthetic-legacy-key" },
      ],
    };
    fs.writeFileSync(file, JSON.stringify(legacy));
    if (!force) {
      assert.equal(freezeUserPromptReference(caller).frozen, true);
      assert.equal(fs.readFileSync(file, "utf8").includes("synthetic-legacy-secret"), false);
    }
    const output = takeUserPromptReference({ ...caller, force });
    assert.equal(output.includes("synthetic-legacy-secret"), false);
    assert.equal(output.includes("synthetic-legacy-key"), false);
    assert.ok(output.length <= 2 * USER_PROMPT_REFERENCE_LIMITS.characters + 512);
    assert.equal(fs.existsSync(file), false);
  }
});

test("privacy regression: prompt-only directory and atomic staging request private modes from creation", (t) => {
  const { root, environment } = fixture(t);
  const caller = { root, runtime: "codex", nativeSessionId: "modes", environment };
  const originalOpen = fs.openSync;
  const stages = [];
  t.mock.method(fs, "openSync", function (file, flags, mode) {
    const descriptor = originalOpen.call(this, file, flags, mode);
    if (String(file).endsWith(".tmp") && String(file).includes("user-prompt-reference")) {
      stages.push({ mode, actual: fs.fstatSync(descriptor).mode & 0o777 });
    }
    return descriptor;
  });
  assert.equal(captureUserPrompt({ ...caller, text: "private synthetic text" }).captured, true);
  assert.equal(stages.length, 1);
  assert.equal(stages[0].mode, 0o600, "the staging file must never start with default public permissions");
  if (process.platform !== "win32") {
    assert.equal(stages[0].actual, 0o600);
    assert.equal(fs.statSync(promptDirectory(environment)).mode & 0o777, 0o700);
    assert.equal(fs.statSync(promptFile(environment)).mode & 0o777, 0o600);
    fs.chmodSync(promptDirectory(environment), 0o755);
    fs.chmodSync(promptFile(environment), 0o644);
    assert.equal(freezeUserPromptReference(caller).frozen, true);
    assert.equal(fs.statSync(promptDirectory(environment)).mode & 0o777, 0o700);
    assert.equal(fs.statSync(promptFile(environment)).mode & 0o777, 0o600);
  }
  assert.deepEqual(
    fs.readdirSync(promptDirectory(environment)).filter((file) => file.endsWith(".tmp")),
    [],
  );
});

test("privacy regression: linked directories and non-regular or multiply-linked files are not read, changed or followed", (t) => {
  const { root, base, environment } = fixture(t);
  const caller = { root, runtime: "codex", nativeSessionId: "unsafe", environment };
  captureUserPrompt({ ...caller, text: "placeholder" });
  const file = promptFile(environment),
    directory = promptDirectory(environment);
  const outside = path.join(base, "outside.json");
  fs.renameSync(file, outside);
  fs.linkSync(outside, file);
  const original = fs.readFileSync(outside, "utf8"),
    mode = fs.statSync(outside).mode;
  assert.equal(captureUserPrompt({ ...caller, text: "must not replace a hardlink" }).captured, false);
  assert.equal(takeUserPromptReference({ ...caller, force: true }), "");
  assert.equal(fs.readFileSync(outside, "utf8"), original);
  assert.equal(fs.statSync(outside).mode, mode);
  fs.unlinkSync(file);
  fs.mkdirSync(file);
  assert.equal(captureUserPrompt({ ...caller, text: "must not replace a directory" }).captured, false);
  fs.rmdirSync(file);
  fs.rmdirSync(directory);
  const target = path.join(base, "outside-directory");
  fs.mkdirSync(target);
  fs.symlinkSync(target, directory, process.platform === "win32" ? "junction" : "dir");
  assert.equal(captureUserPrompt({ ...caller, text: "must not follow a directory link" }).captured, false);
  assert.equal(takeUserPromptReference({ ...caller, force: true }), "");
  assert.deepEqual(fs.readdirSync(target), []);
  fs.unlinkSync(directory);
});

test("privacy regression: oversized legacy files are not injected and caller/agent isolation remains exact", (t) => {
  const { root, environment } = fixture(t);
  const caller = { root, runtime: "codex", nativeSessionId: "parent", environment };
  captureUserPrompt({ ...caller, text: "parent-only reference" });
  assert.equal(takeUserPromptReference({ ...caller, nativeSessionId: "different", force: true }), "");
  assert.equal(takeUserPromptReference({ ...caller, agentId: "child", force: true }), "");
  const file = promptFile(environment);
  fs.writeFileSync(file, " ".repeat(USER_PROMPT_REFERENCE_LIMITS.bytes + 1));
  assert.equal(freezeUserPromptReference(caller).frozen, false);
  assert.equal(takeUserPromptReference({ ...caller, force: true }), "");
});

test("Windows private creation supplies security at creation and never adopts an existing stage", windowsOnly, (t) => {
  const { root, environment, clocks } = fixture(t),
    caller = { root, runtime: "codex", nativeSessionId: "secure-create-collision", environment };
  const originalSpawn = childProcess.spawnSync,
    requests = [];
  let collision, before;
  t.mock.method(childProcess, "spawnSync", function (executable, args, options) {
    const batch = helperStdin(options).requests;
    if (Array.isArray(batch)) {
      requests.push(...batch);
      const stage = batch.find((item) => item.create && item.kind === "file");
      if (stage && !collision) {
        collision = stage.path;
        fs.writeFileSync(collision, "Existing synthetic entry must survive", { flag: "wx" });
        before = { bytes: fs.readFileSync(collision), ino: fs.statSync(collision).ino };
      }
    }
    return originalSpawn.call(this, executable, args, options);
  });
  assert.equal(captureUserPrompt({ ...caller, text: "Must not replace the colliding stage" }).captured, false);
  assert.deepEqual(clocks.exits, [0, 1], "The helper created the directory and refused the stage");
  assert(requests.some((item) => item.kind === "directory" && item.create === true));
  assert(requests.some((item) => item.kind === "file" && item.create === true));
  assert.equal(fs.statSync(collision).ino, before.ino);
  assert.deepEqual(fs.readFileSync(collision), before.bytes);
  assert.equal(fs.readdirSync(promptDirectory(environment)).filter((name) => name.endsWith(".json")).length, 0);
});

test("Windows token-default owner never grants authority over an existing foreign-owner prompt directory", windowsOnly, (t) => {
  const { root, environment } = fixture(t),
    caller = { root, runtime: "codex", nativeSessionId: "foreign-owner", environment };
  fs.mkdirSync(promptDirectory(environment), { recursive: true });
  const initial = windowsAclFixture(t, promptDirectory(environment), "inspect");
  t.diagnostic(JSON.stringify({ syntheticDefaultOwnerIsUser: initial.ownerCurrent }));
  if (initial.ownerCurrent) {
    // The non-elevated case has no foreign default owner. Actual secure creation
    // and the collision test above still run on this host. Elevated CI exercises
    // the distinct owner rejection without changing a token or foreign object.
    assert.equal(captureUserPrompt({ ...caller, text: "Current-owner dedicated store" }).captured, true);
  } else {
    assert.equal(captureUserPrompt({ ...caller, text: "Do not adopt token-default foreign owner" }).captured, false);
    assert.equal(windowsAclFixture(t, promptDirectory(environment), "inspect").sddl, initial.sddl);
    assert.deepEqual(fs.readdirSync(promptDirectory(environment)), []);
  }
});

test("Windows creation failures and receipts never delete an unproven stage replacement", windowsOnly, async (t) => {
  for (const fault of [
    "before-receipt",
    "after-receipt",
    "after-clear",
    "partial-receipt",
    "before-first-stat",
    "after-first-stat",
    "before-open",
    "stage-content-change",
    "before-open-content",
    "directory-collision",
  ])
    await t.test(fault, (sub) => {
      const { root, environment, clocks } = fixture(sub),
        caller = { root, runtime: "codex", nativeSessionId: fault, environment };
      const originalSpawn = childProcess.spawnSync,
        originalOpen = fs.openSync,
        originalStat = fs.lstatSync;
      let stage,
        backup,
        replacement,
        beforeDirectoryAcl,
        injected = false,
        helperFailed = false;
      sub.mock.method(childProcess, "spawnSync", function (executable, args, options) {
        const batch = helperStdin(options).requests;
        const request = Array.isArray(batch) && batch.find((item) => item.create);
        if (request?.kind === "directory" && fault === "directory-collision") {
          fs.mkdirSync(request.path);
          beforeDirectoryAcl = windowsAclFixture(sub, request.path, "inspect").sddl;
          injected = true;
        }
        if (request?.kind === "file") {
          stage = request.path;
          // Edit the script part of stdin; each edit must hit exactly one place.
          const inject = (from, to) => {
            const script = helperStdin(options).script;
            assert.equal(script.split(from).length, 2, from);
            options = withHelperScript(options, () => script.replace(from, () => to));
            injected = true;
          };
          if (fault === "before-receipt" || fault === "partial-receipt")
            inject(
              "$stageAcl=$stage.GetAccessControl()",
              (fault === "partial-receipt" ? "[Console]::Out.Write('{\"created\":');" : "") +
                "$stageAcl=$stage.GetAccessControl();throw 'synthetic-before-receipt'",
            );
          else if (fault === "after-receipt") inject("[Console]::Out.Flush()", "[Console]::Out.Flush();throw 'synthetic-after-receipt'");
          else if (fault === "after-clear") inject("throw 'created-publication'}", "throw 'created-publication'};throw 'synthetic-after-clear'");
        }
        const result = originalSpawn.call(this, executable, args, options);
        if (request?.kind === "file" && ["before-receipt", "partial-receipt", "after-receipt", "after-clear"].includes(fault))
          helperFailed = result.status === 1;
        if (request?.kind === "file" && fault === "before-first-stat" && result.status === 0) {
          backup = stage + ".original-backup";
          fs.renameSync(stage, backup);
          fs.writeFileSync(stage, "Replacement survives", { flag: "wx" });
          replacement = fs.statSync(stage, { bigint: true }).ino;
          injected = true;
        }
        if (request?.kind === "file" && fault === "stage-content-change" && result.status === 0) {
          fs.writeFileSync(stage, "Intervening synthetic content");
          injected = true;
        }
        return result;
      });
      if (["before-open", "before-open-content"].includes(fault))
        sub.mock.method(fs, "openSync", function (file, flags, ...rest) {
          if (file === stage && flags === "r+" && !injected) {
            if (fault === "before-open-content") fs.writeFileSync(stage, "Intervening synthetic content");
            else {
              backup = stage + ".original-backup";
              fs.renameSync(stage, backup);
              fs.writeFileSync(stage, "Replacement survives", { flag: "wx" });
              replacement = fs.statSync(stage, { bigint: true }).ino;
            }
            injected = true;
          }
          return originalOpen.call(this, file, flags, ...rest);
        });
      if (fault === "after-first-stat")
        sub.mock.method(fs, "lstatSync", function (file, options) {
          const stat = originalStat.call(this, file, options);
          if (file === stage && options?.bigint && !injected) {
            backup = stage + ".original-backup";
            fs.renameSync(stage, backup);
            fs.writeFileSync(stage, "Replacement survives", { flag: "wx" });
            replacement = fs.statSync(stage, { bigint: true }).ino;
            injected = true;
          }
          return stat;
        });
      assert.equal(captureUserPrompt({ ...caller, text: "Never write plaintext after a failed creation handoff" }).captured, false);
      assert(injected);
      if (["before-receipt", "partial-receipt", "after-receipt", "after-clear"].includes(fault)) {
        assert(helperFailed);
        assert.deepEqual(fs.readdirSync(promptDirectory(environment)), []);
      }
      if (replacement) {
        assert.equal(fs.statSync(stage, { bigint: true }).ino, replacement);
        assert.equal(fs.readFileSync(stage, "utf8"), "Replacement survives");
        assert.equal(fs.statSync(backup).size, 0);
      }
      if (["stage-content-change", "before-open-content"].includes(fault)) assert.equal(fs.readFileSync(stage, "utf8"), "Intervening synthetic content");
      if (fault === "directory-collision") assert.deepEqual(clocks.exits, [1], "The helper refused the existing directory");
      if (fault === "directory-collision") assert.equal(windowsAclFixture(sub, promptDirectory(environment), "inspect").sddl, beforeDirectoryAcl);
    });
});

// Counts the private-ACL helper calls and what each batch asked for.
function countPrivateCalls(t, override = null) {
  const spawn = childProcess.spawnSync,
    calls = [];
  t.mock.method(childProcess, "spawnSync", function (executable, args, options) {
    const batch = helperStdin(options).requests;
    if (!Array.isArray(batch) || !batch.every((item) => item.kind)) return spawn.call(this, executable, args, options);
    calls.push(batch.map((item) => item.kind + (item.create ? "+create" : "")));
    const result = spawn.call(this, executable, args, options);
    return override ? override(batch, result) : result;
  });
  return calls;
}
const stages = (environment) => fs.readdirSync(promptDirectory(environment)).filter((name) => name.endsWith(".tmp"));

test(
  "Windows: with the store present, a capture, an assistant-text capture and a freeze each start the ACL helper once",
  { skip: process.platform !== "win32" && "other-os: Windows-only behaviour" },
  (t) => {
    const { root, environment } = fixture(t);
    for (const runtime of ["claude", "codex"]) {
      const caller = { root, runtime, nativeSessionId: "one-call-" + runtime, environment };
      assert.equal(captureUserPrompt({ ...caller, text: "first prompt", messageId: runtime === "codex" ? "t1" : null }).captured, true);
      const calls = countPrivateCalls(t);
      assert.equal(captureUserPrompt({ ...caller, text: "second prompt", messageId: runtime === "codex" ? "t2" : null }).captured, true);
      assert.deepEqual(calls.splice(0), [["directory", "file", "file+create"]], runtime + " prompt capture");
      assert.equal(captureVisibleAssistantReference({ ...caller, text: "visible answer", turnId: "t2" }).captured, true);
      assert.deepEqual(calls.splice(0), [["directory", "file", "file+create"]], runtime + " assistant text capture");
      // Unchanged text writes nothing: one call, and no stage is asked for.
      assert.equal(captureVisibleAssistantReference({ ...caller, text: "visible answer", turnId: "t2" }).reused, true);
      assert.deepEqual(calls.splice(0), [["directory", "file"]], runtime + " unchanged assistant text");
      assert.equal(freezeUserPromptReference(caller).frozen, true);
      assert.deepEqual(calls.splice(0), [["directory", "file", "file+create"]], runtime + " freeze");
      assert.deepEqual(stages(environment), []);
      t.mock.restoreAll();
    }
  },
);

test("Windows: a stage created for a write that does not happen is removed", windowsOnly, (t) => {
  const { root, environment } = fixture(t),
    caller = { root, runtime: "codex", nativeSessionId: "unused-stage", environment };
  assert.equal(captureUserPrompt({ ...caller, text: "before compaction", messageId: "t1" }).captured, true);
  assert.equal(freezeUserPromptReference(caller).frozen, true);
  const before = fs.readFileSync(promptFile(environment));
  // A frozen reference refuses the capture after its stage was created.
  const calls = countPrivateCalls(t);
  assert.deepEqual(captureUserPrompt({ ...caller, text: "synthetic later turn", messageId: "t2" }), { captured: false, frozen: true });
  assert.deepEqual(calls, [["directory", "file", "file+create"]]);
  assert.deepEqual(stages(environment), []);
  assert.deepEqual(fs.readFileSync(promptFile(environment)), before);
  // Assistant text guessed as changed before verification, found unchanged after it.
  t.mock.restoreAll();
  const other = { ...caller, runtime: "claude", nativeSessionId: "unused-stage-assistant" };
  assert.equal(captureUserPrompt({ ...other, text: "prompt" }).captured, true);
  assert.equal(captureVisibleAssistantReference({ ...other, text: "same answer" }).captured, true);
  const target = fs
    .readdirSync(promptDirectory(environment))
    .map((name) => path.join(promptDirectory(environment), name))
    .find((name) => name.endsWith(".json") && fs.readFileSync(name, "utf8").includes("same answer"));
  const saved = fs.readFileSync(target);
  // Same file (same identity), other text: only the unverified guess sees it.
  fs.writeFileSync(target, saved.toString("utf8").replace("same answer", "older answer"));
  const guessCalls = countPrivateCalls(t, (batch, result) => {
    fs.writeFileSync(target, saved);
    return result;
  });
  assert.deepEqual(captureVisibleAssistantReference({ ...other, text: "same answer" }), { captured: false, reused: true });
  assert.deepEqual(guessCalls, [["directory", "file", "file+create"]]);
  assert.deepEqual(stages(environment), []);
  assert.deepEqual(fs.readFileSync(target), saved);
});

test("Windows: a failed ACL call after the stage was created leaves no stage and no capture", windowsOnly, (t) => {
  const { root, environment } = fixture(t),
    caller = { root, runtime: "claude", nativeSessionId: "failed-call-stage", environment };
  assert.equal(captureUserPrompt({ ...caller, text: "first" }).captured, true);
  const before = fs.readFileSync(promptFile(environment));
  let created = null;
  const calls = countPrivateCalls(t, (batch, result) => {
    created = batch.find((item) => item.create)?.path;
    assert(created && fs.existsSync(created), "the real helper created the stage and printed its receipt");
    return { ...result, status: 1 };
  });
  assert.equal(captureUserPrompt({ ...caller, text: "must not be written" }).captured, false);
  assert.deepEqual(calls, [["directory", "file", "file+create"]]);
  assert.equal(fs.existsSync(created), false);
  assert.deepEqual(stages(environment), []);
  assert.deepEqual(fs.readFileSync(promptFile(environment)), before);
});

test(
  "Windows: a state root under a non-ASCII folder keeps the private reference working, one helper call per operation",
  { skip: process.platform !== "win32" && "other-os: Windows-only behaviour" },
  (t) => {
    const { base, root } = fixture(t);
    const environment = { HEAD_AGENT_OPERATIONAL_STATE_ROOT: path.join(base, "한글-café-x", "operational") };
    fs.mkdirSync(path.dirname(environment.HEAD_AGENT_OPERATIONAL_STATE_ROOT));
    for (const runtime of ["claude", "codex"]) {
      const caller = { root, runtime, nativeSessionId: "non-ascii-" + runtime, environment };
      const id = (n) => (runtime === "codex" ? "t" + n : null);
      assert.equal(captureUserPrompt({ ...caller, text: "first prompt", messageId: id(1) }).captured, true, runtime + " first capture");
      const calls = countPrivateCalls(t);
      assert.equal(captureUserPrompt({ ...caller, text: "second prompt", messageId: id(2) }).captured, true);
      assert.deepEqual(calls.splice(0), [["directory", "file", "file+create"]]);
      assert.equal(captureVisibleAssistantReference({ ...caller, text: "visible answer", turnId: "t2" }).captured, true);
      assert.deepEqual(calls.splice(0), [["directory", "file", "file+create"]]);
      assert.equal(freezeUserPromptReference(caller).frozen, true);
      assert.deepEqual(calls.splice(0), [["directory", "file", "file+create"]]);
      t.mock.restoreAll();
      const text = takeUserPromptReference(caller);
      assert.match(text, /second prompt/);
      assert.match(text, /visible answer/);
      assert.deepEqual(stages(environment), []);
    }
  },
);

test("the Windows permission script and its fixed command line are printable ASCII only", () => {
  // Windows PowerShell 5.1 decodes stdin with the console code page.
  assert.match(WINDOWS_PRIVATE_ACL, /^[\t\r\n\x20-\x7e]+$/);
  assert.match(WINDOWS_PRIVATE_ACL_COMMAND, /^[\x20-\x7e]+$/);
  assert(WINDOWS_PRIVATE_ACL.includes("DeserializeObject($lodeRequest)"));
  assert(!WINDOWS_PRIVATE_ACL.includes("[Console]::In"), "the script reads its request only from the line the command read");
  assert(WINDOWS_PRIVATE_ACL_COMMAND.length < 240);
  // The command refuses any text that does not end with this marker.
  assert.equal(WINDOWS_PRIVATE_ACL.trimEnd().split("\n").at(-1), "#lode-private-acl-end");
  assert.equal(WINDOWS_PRIVATE_ACL.split("#lode-private-acl-end").length, 2);
  assert(WINDOWS_PRIVATE_ACL_COMMAND.includes("EndsWith('#lode-private-acl-end',[StringComparison]::Ordinal)"));
});

test(
  "Windows: every helper call has the same short command line; the request line and the script arrive on stdin",
  { skip: process.platform !== "win32" && "other-os: Windows-only behaviour" },
  (t) => {
    const { root, environment } = fixture(t),
      caller = { root, runtime: "codex", nativeSessionId: "fixed-command", environment };
    const spawn = childProcess.spawnSync,
      seen = [];
    t.mock.method(childProcess, "spawnSync", function (executable, args, options) {
      const { requests, script } = helperStdin(options);
      if (Array.isArray(requests) && requests.every((item) => item.kind)) seen.push({ args, requests, script, input: options.input });
      return spawn.call(this, executable, args, options);
    });
    assert.equal(captureUserPrompt({ ...caller, text: "first prompt", messageId: "t1" }).captured, true);
    assert.equal(captureVisibleAssistantReference({ ...caller, text: "visible answer", turnId: "t1" }).captured, true);
    assert.equal(freezeUserPromptReference(caller).frozen, true);
    assert(seen.length >= 4);
    for (const call of seen) {
      assert.deepEqual(call.args, ["-NoLogo", "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", WINDOWS_PRIVATE_ACL_COMMAND]);
      for (const request of call.requests) assert(!call.args.join(" ").includes(request.path), "no request path on the command line");
      assert.equal(call.script, WINDOWS_PRIVATE_ACL, "the script follows the request line unchanged");
      assert.match(call.input.slice(0, call.input.indexOf("\n")), /^[\x20-\x7e]+$/, "one ASCII request line");
    }
    assert.deepEqual(stages(environment), []);
  },
);

test("Windows: a cut-off permission script is refused before any of it runs", windowsOnly, async (t) => {
  const { base, root, environment, clocks } = fixture(t);
  const executable = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  // Every offset of the first and last 40 characters, directly after each line
  // break, and a few points inside lines.
  const cuts = new Set([100, 999, 2500, 5000]);
  for (let at = 0; at <= 40; at++) cuts.add(at).add(WINDOWS_PRIVATE_ACL.length - at);
  for (let at = WINDOWS_PRIVATE_ACL.indexOf("\n"); at >= 0; at = WINDOWS_PRIVATE_ACL.indexOf("\n", at + 1)) cuts.add(at + 1);
  const whole = WINDOWS_PRIVATE_ACL.trimEnd();
  const partial = [...cuts].filter((cut) => WINDOWS_PRIVATE_ACL.slice(0, cut).trimEnd() !== whole).sort((a, b) => a - b);
  assert(partial.length > 180);
  const run = (cut) =>
    new Promise((resolve) => {
      const parent = path.join(base, "cut-" + cut),
        target = path.join(parent, "user-prompt-reference");
      fs.mkdirSync(parent);
      const child = childProcess.spawn(
        executable,
        ["-NoLogo", "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", WINDOWS_PRIVATE_ACL_COMMAND],
        {
          cwd: parent,
          windowsHide: true,
          shell: false,
        },
      );
      let stdout = "";
      child.stdout.setEncoding("utf8").on("data", (chunk) => (stdout += chunk));
      let stderr = "";
      child.stderr.setEncoding("utf8").on("data", (chunk) => (stderr += chunk));
      child.on("close", (status) => resolve({ cut, status, stdout, stderr, created: fs.existsSync(target) }));
      child.stdin.end(JSON.stringify([{ path: target, kind: "directory", create: true }]) + "\n" + WINDOWS_PRIVATE_ACL.slice(0, cut));
    });
  // The whole script, delivered the same way, does answer and create.
  const control = await run(WINDOWS_PRIVATE_ACL.length);
  assert.deepEqual([control.status, control.stdout, control.created], [0, "private", true]);
  const results = [];
  for (let next = 0; next < partial.length; next += 8) results.push(...(await Promise.all(partial.slice(next, next + 8).map(run))));
  for (const result of results) {
    // Refused by the command itself (exit 3): nothing parsed, ran or printed.
    assert.deepEqual([result.status, result.stdout, result.stderr, result.created], [3, "", "", false], "cut at " + result.cut);
  }
  t.diagnostic(JSON.stringify({ cuts: results.length }));
  // Through the operation: a cut-off script fails closed and leaves nothing.
  const caller = { root, runtime: "codex", nativeSessionId: "cut-off", environment };
  const spawn = childProcess.spawnSync;
  let cutCalls = 0;
  t.mock.method(childProcess, "spawnSync", function (executable, args, options) {
    if (!Array.isArray(helperStdin(options).requests)) return spawn.call(this, executable, args, options);
    cutCalls++;
    return spawn.call(
      this,
      executable,
      args,
      withHelperScript(options, (script) => script.slice(0, Math.floor(script.length / 2))),
    );
  });
  assert.equal(captureUserPrompt({ ...caller, text: "must not be captured" }).captured, false);
  assert.equal(cutCalls, 1);
  assert.deepEqual(clocks.exits, [3], "The command itself refused the script");
  assert.equal(fs.existsSync(promptDirectory(environment)), false);
  assert.equal(freezeUserPromptReference(caller).frozen, false);
  assert.equal(takeUserPromptReference({ ...caller, force: true }), "");
});
