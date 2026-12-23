import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { initializeProject, inspectProject } from "../scripts/lib/head-core.mjs";
import { formatForVerifiedOwner } from "../scripts/lib/storage/project-storage-format.mjs";
import { createHeadSession, withSessionRoute, sessionStatePath } from "../scripts/lib/session/session-routing.mjs";
import { updateProjectDirection } from "../scripts/lib/session/project-direction.mjs";
import { createSessionHostAdapter } from "../scripts/lib/session/session-host-adapter.mjs";
import { createNativeSessionHostBridge } from "../scripts/lib/session/session-native-host.mjs";
import { SESSION_HOST_REQUEST_HELPER } from "../scripts/lib/session/session-host-request.mjs";
import { recordSessionWorkEvidence } from "../scripts/lib/session/session-work-context.mjs";
import { enterConversationRecovery } from "../scripts/lib/session/compaction-lifecycle.mjs";
import { dispatch } from "../scripts/mcp-server.mjs";
import { sessionStartContext, runSessionHostHook } from "../scripts/session-host-hook.mjs";
import {
  createNativeObservationStore,
  normalizeNativeHook,
  observeNativeHook,
  projectNativeObservations,
} from "../scripts/lib/session/native-session-observations.mjs";
import { probeClaudeProcesses } from "../scripts/lib/session/native-session-process.mjs";
import { withLocalMutation } from "../scripts/lib/storage/project-mutation-lock.mjs";
import { localContinuityCommand } from "./helpers/session-continuity-process.mjs";
import {
  captureUserPrompt,
  captureVisibleAssistantReference,
  prepareUserPromptReference,
  acknowledgeUserPromptReference,
  transferNativeClearPromptReference,
  createUserPromptReferenceOperation,
} from "../scripts/lib/session/user-prompt-reference.mjs";

const pluginRoot = path.resolve(import.meta.dirname, ".."),
  caller = { runtime: "codex", nativeSessionId: "native-main", agentId: null };
function fixture(t) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "head-native-observation-")));
  const root = path.join(base, "project"),
    operational = path.join(base, "operational");
  fs.mkdirSync(root);
  initializeProject({ root, pluginRoot, runtimes: ["codex"] });
  const storage = inspectProject(root).storage;
  const layout = formatForVerifiedOwner(storage);
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const environment = { HEAD_AGENT_OPERATIONAL_STATE_ROOT: operational };
  return { base, root, storage, layout, operational, environment, store: createNativeObservationStore({ environment }) };
}
const event = (root, name, more = {}) => ({ hook_event_name: name, cwd: root, session_id: caller.nativeSessionId, ...more });
const observed = (root, id, name = "UserPromptSubmit") => normalizeNativeHook({ runtime: "codex", event: event(root, name, { turn_id: id }) }).observation;
const tree = (root) =>
  fs.existsSync(root)
    ? fs
        .readdirSync(root, { recursive: true })
        .filter((p) => fs.statSync(path.join(root, p)).isFile())
        .sort()
        .map((p) => [
          p,
          crypto
            .createHash("sha256")
            .update(fs.readFileSync(path.join(root, p)))
            .digest("hex"),
        ])
    : [];
function request(root, name = "head_project_status", args = {}, id = caller.nativeSessionId, router = null) {
  return {
    id: 1,
    method: "tools/call",
    params: {
      name: router || name,
      _meta: { threadId: id },
      arguments: router ? { name, arguments: { project_root: root, ...args } } : { project_root: root, ...args },
    },
  };
}
const invoke = (native, req) => dispatch(req, { nativeSessionBridge: native });
function select(adapter, root, sessionId) {
  const prior = adapter.read({ root });
  return adapter.select({ root, sessionId, expectedRevision: prior.revision, expectedBindingDigest: prior.bindingDigest || null });
}
function header(base, id, fields = {}) {
  const file = path.join(base, `${id}.jsonl`);
  fs.writeFileSync(
    file,
    JSON.stringify({
      timestamp: "2026-10-18T00:00:00Z",
      type: "session_meta",
      payload: { id, session_id: id, cwd: path.join(base, "project"), cli_version: "0.0.0", source: "cli", ...fields },
    }) + "\n",
  );
  return file;
}

const clearInstance = () => ({ platform: "win32", environment: "a".repeat(64), pid: 12345, ppid: 1, birth: "windows-filetime-123456789" });
const clearEvent = (f, id, ending = false) => ({
  hook_event_name: ending ? "SessionEnd" : "SessionStart",
  cwd: f.root,
  session_id: id,
  ...(ending ? { reason: "clear" } : { source: "clear" }),
});
const clearAdapter = (f, id) => createSessionHostAdapter({ runtime: "claude", nativeSessionId: id, environment: f.environment });
const hintFile = (f) => path.join(f.operational, "native-clear-handoffs", fs.readdirSync(path.join(f.operational, "native-clear-handoffs"))[0], "hints.json");
const clearOptions = (f, id, ending = false) => ({
  runtime: "claude",
  event: clearEvent(f, id, ending),
  environment: f.environment,
  processObserver: async () => clearInstance(),
});

// The two files that one caller's observations are kept in.
const observationFiles = (f) => {
  const base = path.join(f.operational, "native-observations"),
    directory = path.join(base, fs.readdirSync(base)[0]);
  return { snapshot: path.join(directory, "snapshot.json"), lastSeen: path.join(directory, "last-seen.json") };
};
const shown = async (f) => (await projectNativeObservations({ root: f.root, caller, environment: f.environment })).observations;
const laterThan = async (time) => {
  while (Date.now() <= Date.parse(time)) await new Promise((resolve) => setTimeout(resolve, 2));
};

test("last seen: a repeated event moves the time and the count, adds no row and leaves the observation file as it is", async (t) => {
  const f = fixture(t),
    see = (id) => f.store.observe({ root: f.root, caller, observation: observed(f.root, id) });
  await see("one");
  await see("two");
  const files = observationFiles(f),
    written = fs.readFileSync(files.snapshot),
    [one, two] = await shown(f);
  assert.equal(one.lastSeenAt, one.receivedAt);
  assert.equal(two.lastSeenAt, two.receivedAt);
  assert.deepEqual([one.seenCount, two.seenCount], [1, 1]);
  await laterThan(two.receivedAt);
  assert.deepEqual(await see("one"), { retained: true, replay: true });
  const [repeated, untouched, ...rest] = await shown(f);
  assert.deepEqual(rest, []);
  assert.ok(Date.parse(repeated.lastSeenAt) > Date.parse(two.receivedAt));
  assert.deepEqual({ ...repeated, lastSeenAt: one.lastSeenAt }, { ...one, seenCount: 2 });
  assert.deepEqual(untouched, two);
  assert.deepEqual(fs.readFileSync(files.snapshot), written);
});

test("last seen: the observation file keeps exactly the version and fields that older readers require", async (t) => {
  // A reader up to 0.3.0-beta.146 refuses the whole file for another version or
  // one unknown field. This checks the file; it does not run an old reader. The
  // code of 0.3.0-beta.145 was run by hand on such a file when this was added.
  const f = fixture(t);
  for (const id of ["one", "two", "one"]) await f.store.observe({ root: f.root, caller, observation: observed(f.root, id) });
  const { snapshotDigest, ...body } = JSON.parse(fs.readFileSync(observationFiles(f).snapshot, "utf8"));
  assert.equal(body.version, 1);
  assert.deepEqual(Object.keys(body).sort(), ["kind", "omitted", "owner", "replay", "rows", "sequence", "version"]);
  assert.equal(body.rows.length, 2);
  for (const row of body.rows) assert.deepEqual(Object.keys(row).sort(), ["key", "observation", "receivedAt", "sequence"]);
  assert.equal(snapshotDigest, crypto.createHash("sha256").update(JSON.stringify(body)).digest("hex"));
});

test("last seen: where the two files disagree the time is unknown and the observation stays", async (t) => {
  const cases = {
    "no side file": (file) => fs.unlinkSync(file),
    "a side file that is not JSON": (file) => fs.writeFileSync(file, "{"),
    "a side file changed by hand": (file) => fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace('"lastSeenDigest":"', '"lastSeenDigest":"0')),
    "a row without an entry": (file, write) => write((rows) => rows.slice(1)),
    "an entry for an earlier row of the same key": (file, write) => write((rows) => rows.map((r, i) => (i ? r : { ...r, sequence: r.sequence + 7 }))),
    "a time before the first one": (file, write) => write((rows) => rows.map((r, i) => (i ? r : { ...r, at: "2020-01-01T00:00:00.000Z" }))),
  };
  for (const [name, change] of Object.entries(cases)) {
    const f = fixture(t);
    for (const id of ["one", "two"]) await f.store.observe({ root: f.root, caller, observation: observed(f.root, id) });
    const before = await shown(f),
      { lastSeen } = observationFiles(f),
      whole = !["a row", "an entry", "a time"].some((start) => name.startsWith(start));
    change(lastSeen, (edit) => {
      const { lastSeenDigest, ...body } = JSON.parse(fs.readFileSync(lastSeen, "utf8"));
      body.rows = edit(body.rows);
      fs.writeFileSync(lastSeen, JSON.stringify({ ...body, lastSeenDigest: crypto.createHash("sha256").update(JSON.stringify(body)).digest("hex") }));
    });
    assert.deepEqual(
      await shown(f),
      before.map((row, i) => (whole || i === 0 ? { ...row, lastSeenAt: "unknown", seenCount: "unknown" } : row)),
      name,
    );
    // The next event of that kind gives the time back, for that row only. The
    // count starts again, except where only the time was not usable.
    await f.store.observe({ root: f.root, caller, observation: observed(f.root, "one") });
    const [one, two] = await shown(f);
    assert.notEqual(one.lastSeenAt, "unknown", name);
    assert.equal(one.seenCount, name.startsWith("a time") ? 2 : 1, name);
    assert.equal(two.lastSeenAt, whole ? "unknown" : before[1].lastSeenAt, name);
  }
});

test("last seen: an event with an id replaces its row and goes on counting; another event under the same key starts at one", async (t) => {
  const f = fixture(t),
    see = (name, eventId) => f.store.observe({ root: f.root, caller, observation: observed(f.root, "one", name), eventId });
  await see("UserPromptSubmit", "event-1");
  await see("UserPromptSubmit", "event-2");
  assert.deepEqual(await see("UserPromptSubmit", "event-2"), { retained: true, replay: true });
  const [prompt, ...others] = await shown(f);
  assert.deepEqual(others, []);
  assert.deepEqual([prompt.event, prompt.seenCount, prompt.lastSeenAt], ["UserPromptSubmit", 2, prompt.receivedAt]);
  await see("Stop", "event-3");
  const [stop] = await shown(f);
  assert.deepEqual([stop.event, stop.seenCount], ["Stop", 1]);
});

test("last seen: a side file of a newer version is left as it is", async (t) => {
  const kind = "NativeObservationLastSeen";
  for (const newer of [
    { kind, version: 2, times: ["not known here"] },
    { kind, version: "2" },
    { kind, version: 2, times: "x".repeat(128 * 1024) },
  ].map((value) => JSON.stringify(value))) {
    const f = fixture(t),
      see = (id) => f.store.observe({ root: f.root, caller, observation: observed(f.root, id) });
    await see("one");
    const { lastSeen } = observationFiles(f);
    fs.writeFileSync(lastSeen, newer);
    assert.deepEqual(await see("one"), { retained: true, replay: true });
    assert.deepEqual(await see("two"), { retained: true, replay: false });
    assert.equal(fs.readFileSync(lastSeen, "utf8"), newer);
    assert.deepEqual(
      (await shown(f)).map((row) => [row.requestId, row.lastSeenAt, row.seenCount]),
      [
        ["one", "unknown", "unknown"],
        ["two", "unknown", "unknown"],
      ],
    );
  }
});

test("last seen: an entry without an observation shows nothing, and a side file that cannot be written costs only the time", async (t) => {
  const f = fixture(t),
    see = (id) => f.store.observe({ root: f.root, caller, observation: observed(f.root, id) });
  await see("one");
  const files = observationFiles(f),
    single = fs.readFileSync(files.snapshot);
  await see("two");
  fs.writeFileSync(files.snapshot, single);
  assert.deepEqual(
    (await shown(f)).map((row) => row.requestId),
    ["one"],
  );
  fs.unlinkSync(files.lastSeen);
  fs.mkdirSync(files.lastSeen);
  assert.deepEqual(await see("one"), { retained: true, replay: true });
  assert.deepEqual(await see("three"), { retained: true, replay: false });
  assert.deepEqual(
    (await shown(f)).map((row) => [row.requestId, row.lastSeenAt]),
    [
      ["one", "unknown"],
      ["three", "unknown"],
    ],
  );
});

test("last seen: the side file follows the observation file past its 64 rows", async (t) => {
  const f = fixture(t);
  for (let i = 0; i < 70; i++) await f.store.observe({ root: f.root, caller, observation: observed(f.root, `turn-${i}`) });
  const files = observationFiles(f),
    keys = (file) => JSON.parse(fs.readFileSync(file, "utf8")).rows.map((row) => [row.key, row.sequence]);
  assert.equal(keys(files.snapshot).length, 64);
  assert.deepEqual(keys(files.lastSeen), keys(files.snapshot));
  t.diagnostic(JSON.stringify({ snapshotBytes: fs.statSync(files.snapshot).size, lastSeenBytes: fs.statSync(files.lastSeen).size }));
});

test("paired clear carries the existing masked reference to a different native ID with prior-conversation provenance only once", async (t) => {
  const f = fixture(t),
    chosen = createHeadSession({ root: f.root, purpose: "Synthetic clear prompt continuity" });
  select(clearAdapter(f, "old-prompt-native"), f.root, chosen.sessionId);
  const source = { root: f.root, runtime: "claude", nativeSessionId: "old-prompt-native", environment: f.environment };
  assert.equal(captureUserPrompt({ ...source, messageId: "prior-message", text: "EarlierPromptCrossNative sk-syntheticsecretvalue" }).captured, true);
  assert.equal(captureVisibleAssistantReference({ ...source, text: "Unapproved earlier proposal" }).captured, true);
  const originals = tree(f.root),
    promptDirectory = path.join(f.operational, "user-prompt-reference"),
    sourceFiles = tree(promptDirectory);
  await runSessionHostHook(clearOptions(f, "old-prompt-native", true));
  const output = await runSessionHostHook(clearOptions(f, "new-prompt-native")),
    text = output.hookSpecificOutput.additionalContext;
  assert(text.includes("EarlierPromptCrossNative"));
  assert(!text.includes("sk-syntheticsecretvalue"));
  assert(text.includes('"conversationOrigin":"previous-native-conversation"'));
  assert(text.includes('"originalMessageId":"prior-message"'));
  assert(text.includes('"approval":"not-inferred"'));
  assert(text.includes("Unapproved earlier proposal"));
  assert.deepEqual(tree(promptDirectory), sourceFiles, "The old record remains unchanged; only the delivered destination is acknowledged");
  const replay = await runSessionHostHook(clearOptions(f, "new-prompt-native"));
  assert(!replay.hookSpecificOutput.additionalContext.includes("EarlierPromptCrossNative"));
  assert.deepEqual(tree(promptDirectory), sourceFiles);
  assert.deepEqual(tree(f.root), originals);
});

// These are synthetic Hook/direct-capture contracts, not actual Claude UI or
// model receipt evidence. A clear retry is explicitly requested below.
test("paired clear separates inherited and current prompts with the same message ID while merging current chunks", async (t) => {
  const f = fixture(t),
    chosen = createHeadSession({ root: f.root, purpose: "Synthetic message origin boundary" });
  select(clearAdapter(f, "old-origin"), f.root, chosen.sessionId);
  const source = { root: f.root, runtime: "claude", nativeSessionId: "old-origin", environment: f.environment };
  const receiver = { ...source, nativeSessionId: "new-origin" };
  assert(captureUserPrompt({ ...source, messageId: "same-id", text: "Inherited earlier request" }).captured);
  await runSessionHostHook(clearOptions(f, "old-origin", true));
  await assert.rejects(
    runSessionHostHook({
      ...clearOptions(f, "new-origin"),
      deliver() {
        throw new Error("synthetic local delivery failure");
      },
    }),
    /synthetic local delivery failure/,
  );
  assert.equal(prepareUserPromptReference(receiver), null, "An unfrozen inherited reference is not injected on ordinary requests");
  assert(captureUserPrompt({ ...receiver, messageId: "same-id", text: "Current request first chunk" }).captured);
  assert(captureUserPrompt({ ...receiver, messageId: "same-id", text: "Current request second chunk" }).captured);
  const prepared = prepareUserPromptReference({ ...receiver, force: true });
  assert(prepared);
  const rows = prepared.text
    .split("\n")
    .filter((line) => /^\d+\. /.test(line))
    .map((line) => JSON.parse(line.replace(/^\d+\. /, "")));
  assert.equal(rows.length, 2, "Only chunks within the current conversation merge");
  assert.equal(rows[0].hostDeliveredPrompt, "Inherited earlier request");
  assert.equal(rows[0].conversationOrigin, "previous-native-conversation");
  assert.equal(rows[0].originalMessageId, "same-id");
  assert.equal(rows[1].hostDeliveredPrompt, "Current request first chunk\nCurrent request second chunk");
  assert.equal(rows[1].conversationOrigin, undefined);
  assert.equal(rows[1].originalMessageId, undefined);
  assert(acknowledgeUserPromptReference(prepared));
});

test("paired clear retains a failed or over-limit copy for an explicit forced reader without re-copy or rebinding", async (t) => {
  for (const failure of ["delivery", "output-limit"])
    await t.test(failure, async (t) => {
      const f = fixture(t),
        chosen = createHeadSession({ root: f.root, purpose: "Synthetic retained reference retry" });
      select(clearAdapter(f, "old-retry"), f.root, chosen.sessionId);
      const source = { root: f.root, runtime: "claude", nativeSessionId: "old-retry", environment: f.environment };
      const receiver = { ...source, nativeSessionId: "new-retry" },
        prompt = "Earlier bounded retry reference";
      assert(captureUserPrompt({ ...source, messageId: "earlier-retry-message", text: prompt }).captured);
      const directory = path.join(f.operational, "user-prompt-reference"),
        original = tree(directory);
      await runSessionHostHook(clearOptions(f, "old-retry", true));
      if (failure === "delivery") {
        let attempted = false;
        await assert.rejects(
          runSessionHostHook({
            ...clearOptions(f, "new-retry"),
            deliver(context) {
              attempted = true;
              assert(context.hookSpecificOutput.additionalContext.includes(prompt));
              throw new Error("synthetic rejected sink");
            },
          }),
          /synthetic rejected sink/,
        );
        assert(attempted);
      } else {
        const observed = await observeNativeHook(clearOptions(f, "new-retry"));
        assert(observed.clearHandoff);
        const deadlineAt = Date.now() + 10_000,
          operation = createUserPromptReferenceOperation({ deadlineAt });
        assert.equal(
          transferNativeClearPromptReference({
            handoff: observed.clearHandoff,
            root: f.root,
            deadlineAt,
            operation,
            caller: { runtime: "claude", nativeSessionId: "new-retry", agentId: null },
            environment: f.environment,
          }).transferred,
          true,
        );
        assert.equal(prepareUserPromptReference({ ...receiver, force: true, additionalContext: "full", limit: 4 }), null);
      }
      const retained = tree(directory);
      assert.equal(retained.length, original.length + 1);
      assert.equal(prepareUserPromptReference(receiver), null, "Default reader is deliberately not a retry");
      const binding = clearAdapter(f, "new-retry").read({ root: f.root }),
        handoffs = tree(path.join(f.operational, "native-clear-handoffs"));
      const forced = prepareUserPromptReference({ ...receiver, force: true });
      assert(forced?.text.includes(prompt));
      let delivered = false;
      const retry = await runSessionHostHook({
        ...clearOptions(f, "new-retry"),
        deliver(context) {
          delivered = true;
          assert(context.hookSpecificOutput.additionalContext.includes(prompt));
          assert.deepEqual(tree(directory), retained, "The forced retry reads the existing destination generation");
        },
      });
      assert(delivered);
      assert.equal(retry.referenceTransfer, undefined, "No new clear proof or copy on explicit retry");
      assert.deepEqual(clearAdapter(f, "new-retry").read({ root: f.root }), binding);
      assert.deepEqual(tree(path.join(f.operational, "native-clear-handoffs")), handoffs);
      assert.deepEqual(tree(directory), original, "Successful local retry acknowledges only destination; old source stays unchanged");
      const replay = await runSessionHostHook(clearOptions(f, "new-retry"));
      assert(!replay.hookSpecificOutput.additionalContext.includes(prompt));
      assert.deepEqual(tree(directory), original);
    });
});

test("paired clear reference proof rejects forged, stale and mismatched scopes without changing the selected Session", async (t) => {
  for (const variant of ["forged", "expired", "caller", "agent", "project", "old-selection", "new-selection"])
    await t.test(variant, async (t) => {
      const f = fixture(t),
        chosen = createHeadSession({ root: f.root, purpose: "Synthetic clear scope boundary" });
      select(clearAdapter(f, "scope-old"), f.root, chosen.sessionId);
      assert(
        captureUserPrompt({
          root: f.root,
          runtime: "claude",
          nativeSessionId: "scope-old",
          text: "Scope-bounded earlier reference",
          environment: f.environment,
        }).captured,
      );
      const directory = path.join(f.operational, "user-prompt-reference"),
        original = tree(directory);
      await runSessionHostHook(clearOptions(f, "scope-old", true));
      const observed = await observeNativeHook(clearOptions(f, "scope-new"));
      assert(observed.clearHandoff);
      let root = f.root,
        caller = { runtime: "claude", nativeSessionId: "scope-new", agentId: null };
      if (variant === "caller") caller.nativeSessionId = "unrelated-native";
      if (variant === "agent") caller.agentId = "unrelated-agent";
      if (variant === "project") root = fixture(t).root;
      if (variant.endsWith("selection")) {
        const other = createHeadSession({ root: f.root, purpose: "User explicitly changed selection" });
        select(clearAdapter(f, variant === "old-selection" ? "scope-old" : "scope-new"), f.root, other.sessionId);
      }
      const before = tree(f.root),
        bound = clearAdapter(f, "scope-new").read({ root: f.root });
      const deadlineAt = Date.now() + (variant === "expired" ? -1 : 10_000);
      const options = {
        root,
        caller,
        environment: f.environment,
        deadlineAt,
        operation: createUserPromptReferenceOperation({ deadlineAt }),
        handoff: variant === "forged" ? { ...observed.clearHandoff } : observed.clearHandoff,
        oldNativeId: "scope-old",
      };
      assert.equal(transferNativeClearPromptReference(options).transferred, false);
      assert.deepEqual(tree(directory), original);
      assert.deepEqual(tree(f.root), before);
      assert.deepEqual(clearAdapter(f, "scope-new").read({ root: f.root }), bound);
      if (variant !== "forged")
        assert.equal(transferNativeClearPromptReference({ ...options, deadlineAt: Date.now() + 10_000 }).reasonCode, "CLEAR_REFERENCE_UNVERIFIED");
    });
});

test("paired clear never overwrites an existing receiver reference, including an empty file", async (t) => {
  for (const empty of [false, true])
    await t.test(empty ? "empty" : "current-prompt", async (t) => {
      const f = fixture(t),
        chosen = createHeadSession({ root: f.root, purpose: "Synthetic existing receiver" });
      select(clearAdapter(f, "exists-old"), f.root, chosen.sessionId);
      for (const [id, text] of [
        ["exists-old", "Earlier source"],
        ["exists-new", "Current receiver prompt"],
      ]) {
        assert(captureUserPrompt({ root: f.root, runtime: "claude", nativeSessionId: id, text, environment: f.environment }).captured);
      }
      const directory = path.join(f.operational, "user-prompt-reference");
      if (empty)
        for (const name of fs.readdirSync(directory)) {
          const file = path.join(directory, name);
          if (fs.readFileSync(file, "utf8").includes("Current receiver prompt")) fs.writeFileSync(file, "");
        }
      const before = tree(directory);
      await runSessionHostHook(clearOptions(f, "exists-old", true));
      const observed = await observeNativeHook(clearOptions(f, "exists-new")),
        deadlineAt = Date.now() + 10_000;
      const result = transferNativeClearPromptReference({
        handoff: observed.clearHandoff,
        root: f.root,
        caller: { runtime: "claude", nativeSessionId: "exists-new", agentId: null },
        environment: f.environment,
        deadlineAt,
        operation: createUserPromptReferenceOperation({ deadlineAt }),
      });
      assert.equal(result.reasonCode, "CLEAR_REFERENCE_DESTINATION_EXISTS");
      assert.deepEqual(tree(directory), before);
      assert.equal(clearAdapter(f, "exists-new").read({ root: f.root }).sessionId, chosen.sessionId);
    });
});

test("paired clear rejects a changed source generation at publication even with unchanged revision", async (t) => {
  const f = fixture(t),
    chosen = createHeadSession({ root: f.root, purpose: "Synthetic source generation race" });
  select(clearAdapter(f, "race-old"), f.root, chosen.sessionId);
  assert(captureUserPrompt({ root: f.root, runtime: "claude", nativeSessionId: "race-old", text: "Original generation", environment: f.environment }).captured);
  const directory = path.join(f.operational, "user-prompt-reference"),
    source = path.join(directory, fs.readdirSync(directory)[0]);
  await runSessionHostHook(clearOptions(f, "race-old", true));
  const observed = await observeNativeHook(clearOptions(f, "race-new")),
    deadlineAt = Date.now() + 10_000;
  const write = fs.writeFileSync;
  let changed = false;
  t.mock.method(fs, "writeFileSync", function (file, ...args) {
    if (!changed && typeof file === "number" && String(args[0]).includes('"previousConversation":true')) {
      changed = true;
      write(source, fs.readFileSync(source, "utf8").replace("Original generation", "Modified generation"));
    }
    return write.call(this, file, ...args);
  });
  const result = transferNativeClearPromptReference({
    handoff: observed.clearHandoff,
    root: f.root,
    caller: { runtime: "claude", nativeSessionId: "race-new", agentId: null },
    environment: f.environment,
    deadlineAt,
    operation: createUserPromptReferenceOperation({ deadlineAt }),
  });
  assert(changed);
  assert.equal(result.transferred, false);
  assert.equal(result.created, false);
  assert.deepEqual(fs.readdirSync(directory), [path.basename(source)]);
  assert.equal(clearAdapter(f, "race-new").read({ root: f.root }).sessionId, chosen.sessionId);
});

test("paired clear publication and acknowledgement failures preserve independent receiver state", async (t) => {
  for (const variant of ["destination-race", "stage-unlink", "deadline", "new-capture"])
    await t.test(variant, async (t) => {
      const f = fixture(t),
        chosen = createHeadSession({ root: f.root, purpose: "Synthetic bounded publication failures" });
      select(clearAdapter(f, "publish-old"), f.root, chosen.sessionId);
      assert(
        captureUserPrompt({
          root: f.root,
          runtime: "claude",
          nativeSessionId: "publish-old",
          text: "Original publication reference",
          environment: f.environment,
        }).captured,
      );
      const directory = path.join(f.operational, "user-prompt-reference"),
        originals = tree(directory);
      const receiver = { root: f.root, runtime: "claude", nativeSessionId: "publish-new", environment: f.environment };
      await runSessionHostHook(clearOptions(f, "publish-old", true));
      if (variant === "new-capture") {
        await runSessionHostHook({
          ...clearOptions(f, "publish-new"),
          deliver(context) {
            assert(context.hookSpecificOutput.additionalContext.includes("Original publication reference"));
            assert(captureUserPrompt({ ...receiver, text: "New current request during local delivery" }).captured);
          },
        });
        const retained = prepareUserPromptReference({ ...receiver, force: true });
        assert(retained?.text.includes("New current request during local delivery"));
        assert(retained.text.includes("Original publication reference"));
        assert(acknowledgeUserPromptReference(retained));
      } else {
        const observed = await observeNativeHook(clearOptions(f, "publish-new")),
          deadlineAt = Date.now() + 10_000;
        const operation = createUserPromptReferenceOperation({ deadlineAt });
        const link = fs.linkSync,
          unlink = fs.unlinkSync;
        let changed = false,
          linked = false;
        if (variant === "destination-race")
          t.mock.method(fs, "linkSync", function (from, to) {
            changed = true;
            fs.writeFileSync(to, "Existing concurrent receiver bytes", { flag: "wx", mode: 0o600 });
            return link.call(this, from, to);
          });
        if (variant === "stage-unlink") {
          t.mock.method(fs, "linkSync", function (...args) {
            const value = link.apply(this, args);
            linked = true;
            return value;
          });
          t.mock.method(fs, "unlinkSync", function (file) {
            if (linked && !changed && String(file).endsWith(".tmp")) {
              changed = true;
              throw Object.assign(new Error("Synthetic stage unlink failure"), { code: "EIO" });
            }
            return unlink.call(this, file);
          });
        }
        const result = transferNativeClearPromptReference({
          handoff: observed.clearHandoff,
          root: f.root,
          caller: { runtime: "claude", nativeSessionId: "publish-new", agentId: null },
          environment: f.environment,
          deadlineAt,
          operation,
        });
        if (variant === "destination-race") {
          assert(changed);
          assert.equal(result.transferred, false);
          assert.equal(result.created, false);
          const receiverFiles = tree(directory).filter(([name]) => !originals.some(([old]) => old === name));
          assert.equal(receiverFiles.length, 1);
          assert.equal(fs.readFileSync(path.join(directory, receiverFiles[0][0]), "utf8"), "Existing concurrent receiver bytes");
        } else {
          assert.equal(result.created, true);
          assert.equal(result.transferred, variant === "deadline");
          if (variant === "stage-unlink") {
            assert(changed);
            assert.equal(result.reasonCode, "CLEAR_REFERENCE_CREATED_UNCONFIRMED");
          }
          const prepared = prepareUserPromptReference({ ...receiver, force: true, operation });
          assert(prepared);
          if (variant === "deadline") {
            const now = Date.now;
            t.mock.method(Date, "now", () => now() + 11_000);
            assert.equal(acknowledgeUserPromptReference(prepared), false, "Acknowledgement shares the expired operation budget");
            t.mock.restoreAll();
          }
          const retry = prepareUserPromptReference({ ...receiver, force: true });
          assert(retry?.text.includes("Original publication reference"));
          assert(acknowledgeUserPromptReference(retry));
          assert.deepEqual(tree(directory), originals);
        }
      }
      assert.equal(clearAdapter(f, "publish-new").read({ root: f.root }).sessionId, chosen.sessionId);
      assert(
        fs.readdirSync(directory).every((name) => !name.endsWith(".tmp")),
        "No owned staging file is left",
      );
    });
});

test("host-c: actual Hook writer carries a verified old clear to the same Session and consumes it once", async (t) => {
  const f = fixture(t),
    chosen = createHeadSession({ root: f.root, purpose: "Selected clear task, independent of default" });
  select(clearAdapter(f, "old-native"), f.root, chosen.sessionId);
  withSessionRoute(f.root, chosen.sessionId, () => recordSessionWorkEvidence({ root: f.root, input: { summary: "Retained exact reason across clear" } }));
  updateProjectDirection({ root: f.root, input: { goal: "Continue local investigation", cancelledActions: ["deploy"] } });
  const before = tree(f.root),
    observer = async () => clearInstance();
  assert.deepEqual(
    await runSessionHostHook({ runtime: "claude", event: clearEvent(f, "old-native", true), environment: f.environment, processObserver: observer }),
    {},
  );
  const end = f.store.read({ root: f.root, caller: { runtime: "claude", nativeSessionId: "old-native", agentId: null } });
  assert(end.rows.some((row) => row.observation.event === "SessionEnd" && row.observation.reason === "clear" && row.observation.instance));
  const hintsBefore = tree(path.join(f.operational, "native-clear-handoffs"));
  await runSessionHostHook({ runtime: "claude", event: clearEvent(f, "old-native", true), environment: f.environment, processObserver: observer });
  assert.deepEqual(tree(path.join(f.operational, "native-clear-handoffs")), hintsBefore, "Duplicate end does not extend/reopen a hint");
  const output = await runSessionHostHook({ runtime: "claude", event: clearEvent(f, "new-native"), environment: f.environment, processObserver: observer });
  const context = JSON.parse(output.hookSpecificOutput.additionalContext);
  assert.equal(context.logicalSessionId, chosen.sessionId);
  assert.equal(context.currentProjectDirection.input.cancelledActions[0], "deploy");
  assert(context.records.some((row) => row.content.summary === "Retained exact reason across clear"));
  const bound = clearAdapter(f, "new-native").read({ root: f.root });
  assert.equal(bound.status, "bound");
  await runSessionHostHook({ runtime: "claude", event: clearEvent(f, "new-native"), environment: f.environment, processObserver: observer });
  assert.deepEqual(clearAdapter(f, "new-native").read({ root: f.root }), bound);
  await runSessionHostHook({ runtime: "claude", event: clearEvent(f, "third-native"), environment: f.environment, processObserver: observer });
  assert.equal(clearAdapter(f, "third-native").read({ root: f.root }).status, "absent");
  assert.deepEqual(tree(f.root), before);
});

test("host-c: changed instance, missing pair, changed mapping and existing receiver never infer a selection", async (t) => {
  for (const variant of ["birth", "environment", "pid", "missing-end", "old-selection", "receiver-bound", "receiver-pending", "receiver-lost"]) {
    const f = fixture(t),
      chosen = createHeadSession({ root: f.root, purpose: "Old explicit choice" }),
      other = createHeadSession({ root: f.root, purpose: "Different explicit choice" });
    select(clearAdapter(f, "old-native"), f.root, chosen.sessionId);
    if (variant !== "missing-end")
      await runSessionHostHook({
        runtime: "claude",
        event: clearEvent(f, "old-native", true),
        environment: f.environment,
        processObserver: async () => clearInstance(),
      });
    if (variant === "old-selection") select(clearAdapter(f, "old-native"), f.root, other.sessionId);
    const next = clearAdapter(f, "new-native");
    if (["receiver-bound", "receiver-lost"].includes(variant)) select(next, f.root, other.sessionId);
    if (variant === "receiver-lost") next.lose({ root: f.root, expectedRevision: next.read({ root: f.root }).revision });
    if (variant === "receiver-pending") next.prepareSelection({ root: f.root, sessionId: other.sessionId, expectedRevision: 0, expectedBindingDigest: null });
    const prior = next.read({ root: f.root }),
      before = tree(f.root),
      instance = clearInstance();
    if (variant === "birth") instance.birth = "windows-filetime-999";
    if (variant === "environment") instance.environment = "b".repeat(64);
    if (variant === "pid") instance.pid++;
    await runSessionHostHook({ runtime: "claude", event: clearEvent(f, "new-native"), environment: f.environment, processObserver: async () => instance });
    assert.deepEqual(next.read({ root: f.root }), prior, variant);
    assert.deepEqual(tree(f.root), before, variant);
  }
});

test("host-c: separate Hook processes use an actual owned process witness and synthetic CLI registry", async (t) => {
  const f = fixture(t),
    chosen = createHeadSession({ root: f.root, purpose: "Exact cross-process clear continuity" });
  select(clearAdapter(f, "old-process-native"), f.root, chosen.sessionId);
  const config = path.join(f.base, "synthetic-claude"),
    sessions = path.join(config, "sessions");
  fs.mkdirSync(sessions, { recursive: true });
  const environment = { ...f.environment, CLAUDE_CONFIG_DIR: config };
  const registry = path.join(sessions, `${process.pid}.json`),
    script = path.join(f.base, "hook-driver.mjs");
  fs.writeFileSync(
    script,
    `import fs from "node:fs";\nimport {runSessionHostHook} from ${JSON.stringify(pathToFileURL(path.join(pluginRoot, "scripts/session-host-hook.mjs")).href)};\nimport {observeClaudeProcess} from ${JSON.stringify(pathToFileURL(path.join(pluginRoot, "scripts/lib/session/native-session-process.mjs")).href)};\nconst input=JSON.parse(fs.readFileSync(process.argv[2],"utf8"));\nconst started=Date.now();const output=await runSessionHostHook({...input,processObserver:options=>observeClaudeProcess({...options,onProcess:event=>process.stderr.write(JSON.stringify({...event,elapsedMs:Date.now()-started})+"\\n")})});\nprocess.stdout.write(JSON.stringify(output));\n`,
  );
  const before = tree(f.root),
    outputs = [];
  for (const ending of [true, false]) {
    const id = ending ? "old-process-native" : "new-process-native",
      input = path.join(f.base, ending ? "end.json" : "start.json");
    fs.writeFileSync(registry, JSON.stringify({ sessionId: id, pid: process.pid }));
    fs.writeFileSync(input, JSON.stringify({ runtime: "claude", event: clearEvent(f, id, ending), environment }));
    const output = await localContinuityCommand([script, input], { cwd: pluginRoot });
    assert.equal(output.code, 0, output.stderr);
    t.diagnostic(
      JSON.stringify({
        phase: ending ? "end" : "start",
        probeEvents: output.stderr
          .split(/\r?\n/)
          .filter(Boolean)
          .map((line) => {
            try {
              const e = JSON.parse(line);
              return { event: e.event, pid: e.pid, exitCode: e.exitCode, signal: e.signal, elapsedMs: e.elapsedMs, rows: e.rows };
            } catch {
              return { unparsed: true };
            }
          }),
      }),
    );
    outputs.push(JSON.parse(output.stdout));
  }
  assert.deepEqual(outputs[0], {});
  assert.equal(JSON.parse(outputs[1].hookSpecificOutput.additionalContext).logicalSessionId, process.platform === "darwin" ? null : chosen.sessionId);
  const rebound = createSessionHostAdapter({ runtime: "claude", nativeSessionId: "new-process-native", environment }).read({ root: f.root });
  if (process.platform === "darwin") assert.equal(rebound.status, "absent");
  else assert.equal(rebound.sessionId, chosen.sessionId);
  assert.deepEqual(tree(f.root), before);
  t.diagnostic("Actual owned Node hosting instance + synthetic CLI registry + two new Hook driver processes. Not actual Claude/Host/model delivery.");
  if (process.platform === "darwin")
    t.diagnostic("macOS process attestation is unsupported: actual Hook entry remains unbound, without fabricating selection.");
});

test("host-c: expiry never renews on replay; ambiguous clears and agent/root changes stay unlinked", async (t) => {
  for (const variant of ["expired", "ambiguous", "same-caller", "agent", "other-root", "reordered"]) {
    const f = fixture(t),
      chosen = createHeadSession({ root: f.root, purpose: "Exact clear source" });
    select(clearAdapter(f, "old-native"), f.root, chosen.sessionId);
    if (variant === "reordered") await runSessionHostHook(clearOptions(f, "new-native"));
    await runSessionHostHook(clearOptions(f, "old-native", true));
    const original = fs.readFileSync(hintFile(f), "utf8"),
      options = clearOptions(f, variant === "same-caller" ? "old-native" : "new-native");
    if (variant === "ambiguous") {
      select(clearAdapter(f, "competing-native"), f.root, chosen.sessionId);
      await runSessionHostHook(clearOptions(f, "competing-native", true));
      assert.equal(JSON.parse(fs.readFileSync(hintFile(f))).rows[0].state, "ambiguous");
    }
    if (variant === "agent") options.event.agent_id = "different-agent";
    if (variant === "other-root") options.event.cwd = fixture(t).root;
    const before = tree(f.root),
      now = Date.now;
    try {
      if (variant === "expired") {
        const future = now() + 600_001;
        Date.now = () => future;
        await runSessionHostHook(clearOptions(f, "old-native", true));
        assert.equal(fs.readFileSync(hintFile(f), "utf8"), original, "An expired end replay cannot refresh TTL");
      }
      await runSessionHostHook(options);
    } finally {
      Date.now = now;
    }
    assert.equal(clearAdapter(f, "new-native").read({ root: f.root }).status, "absent", variant);
    assert.deepEqual(tree(f.root), before, variant);
  }
});

test("host-c: a clear that found no link leaves none for a later conversation of the same process", async (t) => {
  // One process holds one conversation after another: X is cleared and its end
  // recorded, but the start after it gets no link. W is the last to start. Each
  // step between them is also run alone, as if every other Hook had been stopped.
  const none = async () => null,
    slow = ({ deadlineAt }) => new Promise((resolve) => setTimeout(resolve, Math.max(0, deadlineAt - Date.now()) + 20, null)),
    late = async (query) => (await slow(query)) ?? clearInstance();
  const sequences = {
    "Y starts, Z is resumed and cleared, none with a process identity": async (run) => {
      await run("y", "start", none);
      await run("z", "resume", none);
      await run("z", "end", none);
    },
    "only the start of Y": async (run) => await run("y", "start", none),
    "only the start of Y, with its process but too late for the link": async (run) => await run("y", "start", late),
    "only the resume of Z": async (run) => await run("z", "resume", none),
    "only the resume of Z, with its process": async (run) => await run("z", "resume"),
    "only the clear of Z, its query takes the whole second": async (run) => await run("z", "end", slow),
    "only the clear of Z, with its process": async (run) => await run("z", "end"),
    "only the clear of Y, which has no Session, with its process": async (run) => await run("y", "end"),
    "only the end of Y, without a clear": async (run) => await run("y", "leave", none),
  };
  for (const [name, between] of Object.entries({ ...sequences, control: async () => {} })) {
    const f = fixture(t),
      chosen = createHeadSession({ root: f.root, purpose: "The Session of X" }),
      another = createHeadSession({ root: f.root, purpose: "The Session of Z" }),
      sessions = path.join(f.base, "synthetic-claude", "sessions");
    // The CLI's own entry of the process names none of the callers throughout:
    // when the CLI writes it is not known, so nothing here may depend on it.
    fs.mkdirSync(sessions, { recursive: true });
    f.environment.CLAUDE_CONFIG_DIR = path.dirname(sessions);
    fs.writeFileSync(path.join(sessions, `${clearInstance().pid}.json`), JSON.stringify({ sessionId: "another-conversation" }));
    select(clearAdapter(f, "x"), f.root, chosen.sessionId);
    select(clearAdapter(f, "z"), f.root, another.sessionId);
    const run = async (id, kind, processObserver = async () => clearInstance()) => {
      const event = clearEvent(f, id, ["end", "leave"].includes(kind));
      if (kind === "resume") event.source = "resume";
      if (kind === "leave") event.reason = "resume";
      await runSessionHostHook({ runtime: "claude", event, environment: f.environment, processObserver });
    };
    await run("x", "end");
    await between(run);
    await run("w", "start");
    const binding = clearAdapter(f, "w").read({ root: f.root });
    if (name === "control") assert.equal(binding.sessionId, chosen.sessionId, name);
    else assert.equal(binding.status, "absent", name);
  }
});

test("host-c: a start seen in another process keeps the waiting clear; what else costs a rightful link is known", async (t) => {
  const elsewhere = async () => ({ ...clearInstance(), pid: 54321 }),
    cases = [
      ["a new conversation elsewhere", "SessionStart", { source: "startup" }, elsewhere, true],
      ["a start after a clear elsewhere", "SessionStart", { source: "clear" }, elsewhere, true],
      ["a start without a process identity", "SessionStart", { source: "startup" }, async () => null, false],
      ["a resume without a process identity", "SessionStart", { source: "resume" }, async () => null, false],
      ["a start after a clear without a process identity", "SessionStart", { source: "clear" }, async () => null, false],
      ["an end elsewhere", "SessionEnd", { reason: "other" }, elsewhere, false],
      ["the new conversation ends before its start Hook has linked it", "SessionEnd", { reason: "clear", session_id: "new-native" }, elsewhere, false],
    ];
  for (const [name, hook_event_name, fields, processObserver, kept] of cases) {
    const f = fixture(t),
      chosen = createHeadSession({ root: f.root, purpose: "The other window" });
    select(clearAdapter(f, "old-native"), f.root, chosen.sessionId);
    await runSessionHostHook(clearOptions(f, "old-native", true));
    const event = { hook_event_name, cwd: f.root, session_id: "elsewhere", ...fields };
    await runSessionHostHook({ runtime: "claude", event, environment: f.environment, processObserver });
    await runSessionHostHook(clearOptions(f, "new-native"));
    assert.equal(clearAdapter(f, "new-native").read({ root: f.root }).sessionId ?? null, kept ? chosen.sessionId : null, name);
  }
});

test("host-c: a link lost to another window costs only that link; the next clear in the same process is linked", async (t) => {
  const f = fixture(t),
    lost = createHeadSession({ root: f.root, purpose: "Lost to another window" }),
    chosen = createHeadSession({ root: f.root, purpose: "Chosen after it" });
  select(clearAdapter(f, "one"), f.root, lost.sessionId);
  await runSessionHostHook(clearOptions(f, "one", true));
  const end = { hook_event_name: "SessionEnd", reason: "other", cwd: f.root, session_id: "elsewhere" };
  await runSessionHostHook({ runtime: "claude", event: end, environment: f.environment, processObserver: async () => null });
  await runSessionHostHook(clearOptions(f, "two"));
  assert.equal(clearAdapter(f, "two").read({ root: f.root }).status, "absent");
  select(clearAdapter(f, "two"), f.root, chosen.sessionId);
  await runSessionHostHook(clearOptions(f, "two", true));
  await runSessionHostHook(clearOptions(f, "three"));
  assert.equal(clearAdapter(f, "three").read({ root: f.root }).sessionId, chosen.sessionId);
});
test("host-c: a record whose file is locked by another Hook stays as it is after a short wait", async (t) => {
  const f = fixture(t),
    chosen = createHeadSession({ root: f.root, purpose: "The locked record" });
  select(clearAdapter(f, "old-native"), f.root, chosen.sessionId);
  await runSessionHostHook(clearOptions(f, "old-native", true));
  const file = hintFile(f),
    record = fs.readFileSync(file, "utf8");
  const end = () => {
    const output = spawnSync(process.execPath, [path.join(pluginRoot, "scripts/session-host-hook.mjs"), "--runtime", "claude", "--observe-only"], {
      env: { ...process.env, ...f.environment, CLAUDE_CONFIG_DIR: path.join(f.base, "synthetic-claude") },
      input: JSON.stringify({ hook_event_name: "SessionEnd", reason: "other", cwd: f.root, session_id: "elsewhere" }),
      encoding: "utf8",
    });
    assert.equal(output.status, 0, output.stderr);
  };
  withLocalMutation({ directory: path.join(path.dirname(file), "writer.lock"), timeoutMs: 0 }, end);
  assert.equal(fs.readFileSync(file, "utf8"), record);
  // The same end without the lock.
  end();
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).rows[0].state, "consumed");
});

test("host-c: tampered/missing sources and oversized hint cache never replace explicit selection", async (t) => {
  for (const variant of ["hint-digest", "hint-size", "cache-size", "old-missing", "old-digest", "clear-row", "clear-snapshot"]) {
    const f = fixture(t),
      chosen = createHeadSession({ root: f.root, purpose: "Source integrity" });
    select(clearAdapter(f, "old-native"), f.root, chosen.sessionId);
    await runSessionHostHook(clearOptions(f, "old-native", true));
    const file = hintFile(f),
      cache = JSON.parse(fs.readFileSync(file));
    const rewriteCache = () => {
      const { cacheDigest, ...body } = cache;
      fs.writeFileSync(file, JSON.stringify({ ...body, cacheDigest: crypto.createHash("sha256").update(JSON.stringify(body)).digest("hex") }));
    };
    if (variant === "hint-digest") {
      cache.rows[0].oldNativeId = "invented-native";
      rewriteCache();
    }
    if (variant === "hint-size") {
      const { hintDigest, ...body } = cache.rows[0];
      body.oldNativeId = "x".repeat(9000);
      cache.rows[0] = { ...body, hintDigest: crypto.createHash("sha256").update(JSON.stringify(body)).digest("hex") };
      rewriteCache();
    }
    if (variant === "cache-size") fs.writeFileSync(file, " ".repeat(128 * 1024 + 1));
    const bindings = path.join(f.operational, "session-bindings"),
      binding = fs.readdirSync(bindings, { recursive: true }).find((x) => x.endsWith("binding.json"));
    if (variant === "old-missing") fs.unlinkSync(path.join(bindings, binding));
    if (variant === "old-digest") {
      const b = JSON.parse(fs.readFileSync(path.join(bindings, binding)));
      b.sessionId = "session-00000000-0000-0000-0000-000000000000";
      fs.writeFileSync(path.join(bindings, binding), JSON.stringify(b));
    }
    if (variant.startsWith("clear-")) {
      const snapshots = path.join(f.operational, "native-observations"),
        snapshotFile = path.join(snapshots, fs.readdirSync(snapshots)[0], "snapshot.json");
      const snapshot = JSON.parse(fs.readFileSync(snapshotFile));
      snapshot.rows[0].observation.reason = "other";
      if (variant === "clear-row") {
        const { snapshotDigest, ...body } = snapshot;
        snapshot.snapshotDigest = crypto.createHash("sha256").update(JSON.stringify(body)).digest("hex");
      }
      fs.writeFileSync(snapshotFile, JSON.stringify(snapshot));
    }
    const before = tree(f.root);
    await runSessionHostHook(clearOptions(f, "new-native"));
    assert.equal(clearAdapter(f, "new-native").read({ root: f.root }).status, "absent", variant);
    assert.deepEqual(tree(f.root), before, variant);
  }
});

test("host-c: a first missing/failed clear-start witness cannot acquire ordering from a later replay", async (t) => {
  const f = fixture(t),
    chosen = createHeadSession({ root: f.root, purpose: "First received clear witness" }),
    before = tree(f.root);
  const variants = [
    "ordered-control",
    "null-before-end",
    "throw-before-end",
    "null-after-end",
    "other-known-instance",
    "unknown-overwritten",
    "unknown-evicted",
  ];
  for (const [index, variant] of variants.entries()) {
    const oldId = `old-${variant}`,
      newId = `new-${variant}`,
      instance = { ...clearInstance(), pid: 12345 + index };
    select(clearAdapter(f, oldId), f.root, chosen.sessionId);
    const run = (id, ending = false, processObserver = async () => instance, source = "clear") =>
      runSessionHostHook({
        runtime: "claude",
        event: { ...clearEvent(f, id, ending), ...(!ending ? { source } : {}) },
        environment: f.environment,
        processObserver,
      });
    if (!["ordered-control", "null-after-end"].includes(variant)) {
      await run(newId, false, async () => {
        if (variant === "throw-before-end") throw new Error("Synthetic unavailable witness");
        return variant === "other-known-instance" ? { ...instance, pid: 45678 + index } : null;
      });
      assert.equal(clearAdapter(f, newId).read({ root: f.root }).status, "absent");
      if (variant === "unknown-overwritten") await run(newId, false, async () => null, "resume");
      if (variant === "unknown-evicted")
        for (let sequence = 0; sequence < 65; sequence++)
          await f.store.observe({
            root: f.root,
            caller: { runtime: "claude", nativeSessionId: newId, agentId: null },
            observation: observed(f.root, `noise-${sequence}`),
          });
    }
    await run(oldId, true);
    if (variant === "null-after-end") await run(newId, false, async () => null);
    await new Promise((resolve) => setTimeout(resolve, 8));
    await run(newId);
    const expected = ["ordered-control", "other-known-instance"].includes(variant) ? "bound" : "absent";
    const binding = clearAdapter(f, newId).read({ root: f.root });
    assert.equal(binding.status, expected, variant);
    if (expected === "bound") assert.equal(binding.sessionId, chosen.sessionId, variant);
    else assert.equal(select(clearAdapter(f, newId), f.root, chosen.sessionId).retained, true, "Explicit selection remains available");
    assert.deepEqual(tree(f.root), before, variant);
  }
});

test("host-c: a process query that uses its whole second does not take the start's own row with it", async (t) => {
  const f = fixture(t),
    chosen = createHeadSession({ root: f.root, purpose: "Cut query after clear" }),
    store = createNativeObservationStore({ environment: f.environment }),
    // The real query gives up when its deadline has passed, and answers nothing.
    cut = async ({ deadlineAt }) => {
      await new Promise((resolve) => setTimeout(resolve, Math.max(0, deadlineAt - Date.now()) + 5));
      return null;
    };
  select(clearAdapter(f, "old-native"), f.root, chosen.sessionId);
  await runSessionHostHook(clearOptions(f, "old-native", true));
  await runSessionHostHook({ ...clearOptions(f, "new-native"), processObserver: cut, deadlineAt: Date.now() + 10_000 });
  const { rows } = store.read({ root: f.root, caller: { runtime: "claude", nativeSessionId: "new-native", agentId: null } });
  assert.deepEqual(
    rows.map(({ observation }) => [observation.event, observation.source, observation.instance]),
    [["SessionStart", "clear", undefined]],
  );
  // The row shows that the start came. Without a witness it still links nothing.
  assert.equal(clearAdapter(f, "new-native").read({ root: f.root }).status, "absent");
});

test("host-c: bounded hints preserve 64 live instances and refuse overflow without a lookup scan", async (t) => {
  const f = fixture(t),
    chosen = createHeadSession({ root: f.root, purpose: "Bounded instance lookup" });
  select(clearAdapter(f, "old-native"), f.root, chosen.sessionId);
  for (let index = 0; index < 65; index++)
    await runSessionHostHook({ ...clearOptions(f, "old-native", true), processObserver: async () => ({ ...clearInstance(), pid: 12345 + index }) });
  const cache = JSON.parse(fs.readFileSync(hintFile(f)));
  assert.equal(cache.rows.length, 64);
  assert(fs.statSync(hintFile(f)).size <= 128 * 1024);
  const before = tree(f.root),
    original = fs.readdirSync;
  fs.readdirSync = (directory, ...args) => {
    if (String(directory).includes("session-bindings")) throw new Error("No global binding inventory");
    return original(directory, ...args);
  };
  try {
    await runSessionHostHook({ ...clearOptions(f, "new-native"), processObserver: async () => ({ ...clearInstance(), pid: 12346 }) });
  } finally {
    fs.readdirSync = original;
  }
  assert.equal(clearAdapter(f, "new-native").read({ root: f.root }).sessionId, chosen.sessionId);
  assert.deepEqual(tree(f.root), before);
});

test("host-c: expired deadlines and failed hint/binding publication leave only optional loss, never replay", async (t) => {
  for (const variant of ["expired", "probe-late", "hint-write", "binding-partial"]) {
    const f = fixture(t),
      chosen = createHeadSession({ root: f.root, purpose: "Optional write failures" });
    select(clearAdapter(f, "old-native"), f.root, chosen.sessionId);
    const before = tree(f.root),
      rename = fs.renameSync;
    if (variant === "hint-write")
      fs.renameSync = (source, target) => {
        if (path.basename(String(target)) === "hints.json") throw Object.assign(new Error("Synthetic hint denial"), { code: "EACCES" });
        return rename(source, target);
      };
    try {
      const options = clearOptions(f, "old-native", true);
      if (variant === "expired") {
        options.deadlineAt = Date.now() - 1;
        options.processObserver = async () => {
          assert.fail("Expired command must not query");
        };
      }
      if (variant === "probe-late") {
        options.deadlineAt = Date.now() + 1;
        options.processObserver = async () => {
          await new Promise((resolve) => setTimeout(resolve, 15));
          return clearInstance();
        };
      }
      await runSessionHostHook(options);
    } finally {
      fs.renameSync = rename;
    }
    if (variant === "binding-partial")
      fs.renameSync = (source, target) => {
        if (path.basename(String(target)) === "binding.json" && JSON.parse(fs.readFileSync(source)).status === "bound")
          throw Object.assign(new Error("Synthetic commit denial"), { code: "EACCES" });
        return rename(source, target);
      };
    try {
      await runSessionHostHook(clearOptions(f, "new-native"));
    } finally {
      fs.renameSync = rename;
    }
    const selected = clearAdapter(f, "new-native").read({ root: f.root });
    assert.equal(selected.status, variant === "binding-partial" ? "pending" : "absent", variant);
    await runSessionHostHook(clearOptions(f, "new-native"));
    assert.deepEqual(clearAdapter(f, "new-native").read({ root: f.root }), selected, "No automatic retry of a consumed handoff");
    assert.deepEqual(tree(f.root), before, variant);
  }
});

test("host-c: actual command stdin/stdout preserves clear selection with the existing End/Start deadlines", async (t) => {
  const f = fixture(t),
    chosen = createHeadSession({ root: f.root, purpose: "Actual command clear continuity" });
  select(clearAdapter(f, "old-command-native"), f.root, chosen.sessionId);
  const config = path.join(f.base, "synthetic-claude"),
    sessions = path.join(config, "sessions");
  fs.mkdirSync(sessions, { recursive: true });
  const environment = { ...process.env, ...f.environment, CLAUDE_CONFIG_DIR: config };
  const registry = path.join(sessions, `${process.pid}.json`),
    before = tree(f.root),
    outputs = [];
  const hook = path.join(pluginRoot, "scripts/session-host-hook.mjs");
  for (const ending of [true, false]) {
    const id = ending ? "old-command-native" : "new-command-native";
    fs.writeFileSync(registry, JSON.stringify({ sessionId: id, pid: process.pid }));
    const started = Date.now();
    const output = await localContinuityCommand([hook, "--runtime", "claude", ...(ending ? ["--observe-only"] : [])], {
      cwd: pluginRoot,
      environment,
      input: JSON.stringify(clearEvent(f, id, ending)),
    });
    const durationMs = Date.now() - started;
    t.diagnostic(JSON.stringify({ phase: ending ? "end-command" : "start-command", durationMs, limitMs: ending ? 1000 : 10_000 }));
    assert.equal(output.code, 0, output.stderr);
    assert.equal(output.stderr, "");
    // Includes harness logging, spawn, priority adjustment and close checks.
    // Keep this comparable diagnostic separate from the product's deadline.
    outputs.push(JSON.parse(output.stdout));
  }
  assert.deepEqual(outputs[0], {});
  assert.equal(JSON.parse(outputs[1].hookSpecificOutput.additionalContext).logicalSessionId, process.platform === "darwin" ? null : chosen.sessionId);
  const rebound = createSessionHostAdapter({ runtime: "claude", nativeSessionId: "new-command-native", environment }).read({ root: f.root });
  if (process.platform === "darwin") assert.equal(rebound.status, "absent");
  else assert.equal(rebound.sessionId, chosen.sessionId);
  assert.deepEqual(tree(f.root), before);
  t.diagnostic("Actual packaged command entry + synthetic registry and owned Node host only; no actual Claude/model reception claim.");
  if (process.platform === "darwin")
    t.diagnostic("macOS process attestation is unsupported: actual Hook entry remains unbound, without fabricating selection.");
});

test("host-c: occupied hint or existing Project CAS locks cannot inherit the ordinary ten-second wait", async (t) => {
  for (const scope of ["hint", "binding"]) {
    const f = fixture(t),
      chosen = createHeadSession({ root: f.root, purpose: "Bounded clear lock contention" });
    select(clearAdapter(f, "old-native"), f.root, chosen.sessionId);
    await runSessionHostHook(clearOptions(f, "old-native", true));
    const before = tree(f.root),
      lock =
        scope === "hint"
          ? path.join(path.dirname(hintFile(f)), "writer.lock")
          : path.join(f.root, f.layout.directory, ".operations", "host-session-binding.lock");
    fs.mkdirSync(lock);
    const owner = path.join(lock, `owner-${"f".repeat(16)}-12345-${"e".repeat(32)}.json`);
    fs.writeFileSync(owner, "synthetic foreign lock; do not steal");
    let elapsedMs;
    try {
      const started = Date.now();
      await runSessionHostHook({ ...clearOptions(f, "new-native"), deadlineAt: started + 80 });
      elapsedMs = Date.now() - started;
      assert.equal(fs.readFileSync(owner, "utf8"), "synthetic foreign lock; do not steal");
      assert.equal(clearAdapter(f, "new-native").read({ root: f.root }).status, "absent");
      assert(elapsedMs < 500, "Optional clear must not use the existing ten-second ordinary CAS wait");
    } finally {
      fs.unlinkSync(owner);
      fs.rmdirSync(lock);
    }
    assert.deepEqual(tree(f.root), before);
    assert.equal(select(clearAdapter(f, "explicit-native"), f.root, chosen.sessionId).retained, true);
    t.diagnostic(JSON.stringify({ scope, elapsedMs, ordinaryExplicitSelection: "available-after-contention" }));
  }
});

test("ABC: excerpt-only related history and Session preview keep source ownership without inheriting parent P2", async (t) => {
  const f = fixture(t),
    native = createNativeSessionHostBridge({ runtime: "codex", environment: f.environment });
  const parentId = createHeadSession({ root: f.root, purpose: "PARENT P2 MUST STAY IN PARENT" }).sessionId;
  const childId = createHeadSession({ root: f.root, purpose: "Current child task" }).sessionId;
  withSessionRoute(f.root, parentId, () =>
    recordSessionWorkEvidence({
      root: f.root,
      input: {
        summary: "S".repeat(14000),
        observedWork: ["O".repeat(19000)],
        judgments: [{ assessment: "Keep the exact parent source", reason: "RelatedPartialReasonMarker", alternatives: ["Do not inherit direction"] }],
        pending: ["RelatedPartialPendingMarker"],
        unknowns: ["Later reference read only"],
      },
    }),
  );
  select(createSessionHostAdapter({ ...caller, nativeSessionId: "abc-parent", environment: f.environment }), f.root, parentId);
  await invoke(native, request(f.root, "head_project_initialize_or_resume", { session_id: childId }, "abc-child"));
  await observeNativeHook({
    runtime: "codex",
    event: event(f.root, "SessionStart", {
      session_id: "abc-child",
      source: "fork",
      transcript_path: header(f.base, "abc-child", { forked_from_id: "abc-parent" }),
    }),
    environment: f.environment,
  });
  updateProjectDirection({ root: f.root, input: { goal: "Current local work", cancelledActions: ["deploy"] } });
  const before = tree(f.root).concat(tree(f.operational));
  const response = await invoke(native, request(f.root, "head_conversation_enter", {}, "abc-child"));
  const related = response.result.structuredContent.relatedNativeWorkContext.sources[0];
  assert.equal(related.workContext.sessionId, parentId);
  assert.deepEqual(related.workContext.records, []);
  assert(related.workContext.recordExcerpts.length);
  assert.equal(related.recordRead.scope, "later-reference-read");
  assert.equal(related.workContext.recordExcerpts[0].source.sessionId, parentId);
  for (const marker of ["RelatedPartialReasonMarker", "RelatedPartialPendingMarker", "Partial original excerpts"])
    assert(response.result.content[0].text.includes(marker), marker);
  assert.equal(JSON.stringify(related).includes("PARENT P2 MUST STAY IN PARENT"), false);
  assert.equal(response.result.structuredContent.workContext.sessionId, childId);
  const preview = await invoke(native, request(f.root, "head_session_list", { session_id: parentId }, "abc-child", "head_tools_read"));
  assert(preview.result.structuredContent.preview.workContext.recordExcerpts.length);
  assert.equal(preview.result.structuredContent.preview.workContext.sessionId, parentId);
  assert.deepEqual(tree(f.root).concat(tree(f.operational)), before);
});

test("actual Hook identity: exact Codex leaf, shared-root membership, no fake missing Claude prompt key", () => {
  const sub = normalizeNativeHook({ runtime: "codex", event: event("synthetic", "SubagentStart", { agent_id: "child-B", turn_id: "turn-B" }) });
  assert.deepEqual(sub.caller, { runtime: "codex", nativeSessionId: "child-B", agentId: null });
  assert.equal(sub.membership.caller.nativeSessionId, caller.nativeSessionId);
  assert.equal(sub.membership.observation.member.nativeSessionId, "child-B");
  assert.equal(Object.hasOwn(sub.observation, "edge"), false);
  const claude = normalizeNativeHook({ runtime: "claude", event: event("synthetic", "Stop", { agent_id: "worker", last_assistant_message: "SECRET" }) });
  assert.equal(claude.observation.requestId, null);
  assert.equal(claude.caller.agentId, "worker");
  assert.equal(JSON.stringify(claude).includes("SECRET"), false);
  assert.equal(normalizeNativeHook({ runtime: "codex", event: event("synthetic", "SessionStart", { agent_id: "unsupported" }) }), null);
});

test("packaged event -> P5 -> actual native direct/router status and successful entry; no canonical/binding/read writes", async (t) => {
  const f = fixture(t),
    before = tree(f.root),
    native = createNativeSessionHostBridge({ runtime: "codex", environment: f.environment });
  await runSessionHostHook({
    runtime: "codex",
    event: event(f.root, "UserPromptSubmit", { turn_id: "P1", prompt: "secret text" }),
    environment: f.environment,
    observeOnly: true,
  });
  await runSessionHostHook({ runtime: "codex", event: event(f.root, "UserPromptSubmit", { turn_id: "P2" }), environment: f.environment, observeOnly: true });
  await runSessionHostHook({
    runtime: "codex",
    event: event(f.root, "Stop", { turn_id: "P1", last_assistant_message: "SECRET" }),
    environment: f.environment,
    observeOnly: true,
  });
  const persisted = tree(f.operational);
  for (const name of ["head_project_status", "head_conversation_enter"])
    for (const router of [null, "head_tools_read", "head_tools_call"]) {
      const baseline = await dispatch(request(f.root, name));
      const res = await invoke(native, request(f.root, name, {}, caller.nativeSessionId, router));
      assert.deepEqual(res.result.content.slice(0, baseline.result.content.length), baseline.result.content);
      const { nativeContext, ...canonical } = res.result.structuredContent;
      assert.deepEqual(canonical, baseline.result.structuredContent);
      assert.deepEqual(JSON.parse(res.result.content.at(-1).text.split("\n").slice(1).join("\n")), nativeContext);
      assert.equal(nativeContext.observations.find((x) => x.requestId === "P2").phase, "prompt-observed");
      assert.equal(nativeContext.observations.find((x) => x.requestId === "P1").phase, "response-end-observed");
      assert.ok(Buffer.byteLength(JSON.stringify(res.result)) - Buffer.byteLength(JSON.stringify(baseline.result)) <= 16384);
    }
  assert.deepEqual(tree(f.root), before);
  assert.deepEqual(tree(f.operational), persisted);
  assert.equal(fs.existsSync(path.join(f.operational, "session-bindings")), false);
  assert.equal(JSON.stringify(persisted).includes("SECRET"), false);
});

test("optional native entry appendix cannot replace primary recovery failure, selection conflict or no-replay", async (t) => {
  const f = fixture(t),
    native = createNativeSessionHostBridge({ runtime: "codex", environment: f.environment });
  await f.store.observe({ root: f.root, caller, observation: observed(f.root, "seed") });
  const before = tree(f.root).concat(tree(f.operational));
  for (const status of ["session_selection_unresolved", "recovery_attention_required", "conversation_recovery_unavailable"]) {
    const response = {
      jsonrpc: "2.0",
      id: 1,
      result: {
        content: [{ type: "text", text: "Keep primary cancellation/unknown" }],
        structuredContent: { status, reasonCode: "SYNTHETIC_CONFLICT", executionReplayAllowed: false, cancelledActions: ["deploy"] },
      },
    };
    const actual = await native.dispatch(request(f.root, "head_conversation_enter"), () => response);
    assert.strictEqual(actual, response);
    assert.equal(actual.result.structuredContent.executionReplayAllowed, false);
    assert.deepEqual(actual.result.structuredContent.cancelledActions, ["deploy"]);
  }
  const primary = {
    jsonrpc: "2.0",
    id: 1,
    result: { isError: true, content: [{ type: "text", text: "primary error" }], structuredContent: { status: "conversation_ready" } },
  };
  assert.strictEqual(await native.dispatch(request(f.root, "head_conversation_enter"), () => primary), primary);
  assert.deepEqual(tree(f.root).concat(tree(f.operational)), before);
});

test("entry with no caller observations stays byte-identical; other callers cannot fill the gap", async (t) => {
  const f = fixture(t),
    native = createNativeSessionHostBridge({ runtime: "codex", environment: f.environment });
  const baseline = await dispatch(request(f.root, "head_conversation_enter"));
  await f.store.observe({ root: f.root, caller: { ...caller, nativeSessionId: "other-caller" }, observation: observed(f.root, "unrelated") });
  const before = tree(f.root).concat(tree(f.operational));
  for (const router of [null, "head_tools_read", "head_tools_call"])
    assert.deepEqual(await invoke(native, request(f.root, "head_conversation_enter", {}, caller.nativeSessionId, router)), baseline);
  assert.deepEqual(tree(f.root).concat(tree(f.operational)), before);
});

test("continuation, caller end, missing key and bounded eviction never become task completion", async (t) => {
  const f = fixture(t);
  for (const [name, fields] of [
    ["UserPromptSubmit", { turn_id: "P1" }],
    ["Stop", { turn_id: "P1" }],
    ["SessionEnd", { reason: "other", turn_id: "P1" }],
    ["UserPromptSubmit", { turn_id: "P1" }],
  ])
    await observeNativeHook({ runtime: "codex", event: event(f.root, name, fields), environment: f.environment });
  let state = f.store.read({ root: f.root, caller });
  assert.equal(state.rows.find((x) => x.observation.requestId === "P1").observation.phase, "prompt-observed");
  assert.equal(state.rows.find((x) => x.observation.event === "SessionEnd").observation.requestId, null);
  for (let n = 0; n < 70; n++) await f.store.observe({ root: f.root, caller, observation: observed(f.root, "turn-" + n) });
  state = f.store.read({ root: f.root, caller });
  assert.equal(state.rows.length, 64);
  assert.ok(state.omitted > 0);
  assert.ok(Buffer.byteLength(JSON.stringify(state)) < 128 * 1024);
  // A repeat moves the last-seen time in its own file and changes nothing else.
  const others = () => tree(f.operational).filter(([file]) => path.basename(file) !== "last-seen.json"),
    prior = others(),
    files = tree(f.operational).length;
  await f.store.observe({ root: f.root, caller, observation: observed(f.root, "turn-69") });
  assert.deepEqual(others(), prior);
  assert.equal(tree(f.operational).length, files);
});

test("missing/unsafe/corrupt/locked optional storage preserves ordinary Core and original primary errors", async (t) => {
  const f = fixture(t),
    native = createNativeSessionHostBridge({ runtime: "codex", environment: f.environment });
  await invoke(native, request(f.root));
  assert.equal(fs.existsSync(f.operational), false);
  await f.store.observe({ root: f.root, caller, observation: observed(f.root, "seed") });
  const dir = path.join(f.operational, "native-observations", fs.readdirSync(path.join(f.operational, "native-observations"))[0]);
  const bytes = fs.readFileSync(path.join(dir, "snapshot.json"));
  fs.writeFileSync(path.join(dir, "writer.lock"), "unowned-crashed-lock");
  const started = Date.now();
  await assert.rejects(f.store.observe({ root: f.root, caller, observation: observed(f.root, "busy") }));
  assert.ok(Date.now() - started < 1000);
  assert.deepEqual(fs.readFileSync(path.join(dir, "snapshot.json")), bytes);
  assert.equal(fs.readFileSync(path.join(dir, "writer.lock"), "utf8"), "unowned-crashed-lock");
  fs.writeFileSync(path.join(dir, "snapshot.json"), "{broken");
  const before = tree(f.operational),
    res = await invoke(native, request(f.root));
  assert.equal(res.result.isError, undefined);
  assert.deepEqual(tree(f.operational), before);
  const baselineEntry = await dispatch(request(f.root, "head_conversation_enter"));
  assert.deepEqual(await invoke(native, request(f.root, "head_conversation_enter")), baselineEntry);
  const error = await native
    .dispatch(request(f.root), () => {
      throw Object.assign(new Error("Primary"), { code: "PRIMARY_PERMISSION" });
    })
    .catch((e) => e);
  assert.equal(error.code, "PRIMARY_PERMISSION");
});

test("explicit logical A / caller B remain separate and missing Host ID is never invented", async (t) => {
  const f = fixture(t),
    native = createNativeSessionHostBridge({ runtime: "codex", environment: f.environment });
  const a = createHeadSession({ root: f.root, purpose: "Logical A" }).sessionId;
  await f.store.observe({ root: f.root, caller: { ...caller, nativeSessionId: "native-B" }, observation: observed(f.root, "native-B-observed") });
  for (const name of ["head_project_status", "head_conversation_enter"]) {
    const response = await invoke(native, request(f.root, name, { session_id: a }, "native-B"));
    assert.equal(response.result.structuredContent.nativeContext.caller.nativeSessionId, "native-B");
    assert.deepEqual(response.result.structuredContent.nativeContext.hostTarget, { threadId: "native-B" });
    assert.equal(response.result.structuredContent.nativeContext.scope, "native-caller-not-logical-session-execution");
    assert.equal(JSON.stringify(response.result.structuredContent.nativeContext).includes(a), false);
  }
});

test("own fork/header -> observed parent S1 -> actual useful P3 entry text; later S2 cannot replace it", async (t) => {
  const f = fixture(t),
    native = createNativeSessionHostBridge({ runtime: "codex", environment: f.environment });
  const s1 = createHeadSession({ root: f.root, purpose: "PARENT P2 MUST NOT INHERIT" }).sessionId;
  const s2 = createHeadSession({ root: f.root, purpose: "Unrelated newer parent" }).sessionId;
  const child = createHeadSession({ root: f.root, purpose: "CURRENT CHILD" }).sessionId;
  withSessionRoute(f.root, s1, () =>
    recordSessionWorkEvidence({
      root: f.root,
      input: {
        judgments: [{ assessment: "Keep exact provenance", reason: "A later binding is not the old fork source", alternatives: ["Guess current parent"] }],
        unknowns: ["Deployment effect remains unknown"],
        observedWork: ["Verified historical result"],
      },
    }),
  );
  const parent = createSessionHostAdapter({ ...caller, nativeSessionId: "parent", environment: f.environment });
  select(parent, f.root, s1);
  await invoke(native, request(f.root, "head_project_initialize_or_resume", { session_id: child }, "child"));
  const file = header(f.base, "child", { forked_from_id: "parent", parent_thread_id: "parent" });
  const fork = event(f.root, "SessionStart", { session_id: "child", source: "fork", transcript_path: file });
  await observeNativeHook({ runtime: "codex", event: fork, environment: f.environment });
  select(parent, f.root, s2);
  await observeNativeHook({ runtime: "codex", event: fork, environment: f.environment });
  const later = withSessionRoute(f.root, s1, () =>
    recordSessionWorkEvidence({
      root: f.root,
      input: {
        summary: "POST-FORK later reference; never proven historical input",
      },
    }),
  );
  updateProjectDirection({ root: f.root, input: { goal: "Inspect only", cancelledActions: ["deploy"] } });
  const before = tree(f.root).concat(tree(f.operational));
  const res = await invoke(native, request(f.root, "head_conversation_enter", {}, "child"));
  const related = res.result.structuredContent.relatedNativeWorkContext;
  assert.equal(related.sources.length, 1);
  assert.equal(related.sources[0].workContext.sessionId, s1);
  assert.ok(related.sources[0].workContext.records.some((record) => record.evidenceId === later.evidence.evidenceId));
  assert.equal(related.sources[0].selectionBasis.sessionId, s1);
  assert.equal(related.sources[0].recordRead.scope, "later-reference-read");
  assert.equal(related.sources[0].recordRead.historicalInput, "unknown");
  for (const field of ["preparedInput", "delivery", "modelUse"]) assert.equal(related.sources[0].recordRead[field], "not-established");
  assert.match(res.result.content[0].text, /records read later/u);
  assert.deepEqual(res.result.structuredContent.projectStatus.currentProjectDirection.input.cancelledActions, ["deploy"]);
  assert.ok(res.result.content[0].text.includes("A later binding is not the old fork source"));
  assert.ok(res.result.content[0].text.includes("Deployment effect remains unknown"));
  assert.equal(JSON.stringify(related).includes("PARENT P2 MUST NOT INHERIT"), false);
  assert.equal(res.result.structuredContent.workContext.sessionId, child);
  assert.deepEqual(tree(f.root).concat(tree(f.operational)), before);
});

test("S1-S6: native direct/router preview leaves persisted binding and outer route unchanged", async (t) => {
  const f = fixture(t),
    native = createNativeSessionHostBridge({ runtime: "codex", environment: f.environment });
  const a = createHeadSession({ root: f.root, purpose: "Same title" }),
    b = createHeadSession({ root: f.root, purpose: "Same title" });
  const adapter = createSessionHostAdapter({ ...caller, environment: f.environment });
  select(adapter, f.root, a.sessionId);
  const selected = adapter.read({ root: f.root }),
    before = tree(f.root).concat(tree(f.operational));
  await withSessionRoute(f.root, a.sessionId, async () => {
    const file = sessionStatePath(f.root, f.storage);
    for (const router of [null, "head_tools_read", "head_tools_call"]) {
      const response = await invoke(native, request(f.root, "head_session_list", { session_id: b.sessionId }, caller.nativeSessionId, router));
      assert.equal(response.result.structuredContent.preview.sessionId, b.sessionId);
      assert.equal(response.result.structuredContent.preview.workContext.sessionId, b.sessionId);
      assert.deepEqual(adapter.read({ root: f.root }), selected);
      assert.equal(sessionStatePath(f.root, f.storage), file);
    }
  });
  assert.deepEqual(tree(f.root).concat(tree(f.operational)), before);
});

test("edge-only stays unmapped after later binding; wrong/inherited header cannot invent ancestry", async (t) => {
  const f = fixture(t),
    native = createNativeSessionHostBridge({ runtime: "codex", environment: f.environment });
  const file = header(f.base, "child", { forked_from_id: "missing-parent" });
  const fork = event(f.root, "SessionStart", { session_id: "child", source: "fork", transcript_path: file });
  await observeNativeHook({ runtime: "codex", event: fork, environment: f.environment });
  for (let n = 0; n < 70; n++)
    await f.store.observe({ root: f.root, caller: { ...caller, nativeSessionId: "child" }, observation: observed(f.root, `eviction-${n}`) });
  assert.equal(
    f.store.read({ root: f.root, caller: { ...caller, nativeSessionId: "child" } }).rows.some((x) => x.observation.kind === "edge"),
    true,
    "A retained first mapping must survive event-slot pressure, including a null mapping.",
  );
  select(
    createSessionHostAdapter({ ...caller, nativeSessionId: "missing-parent", environment: f.environment }),
    f.root,
    inspectProject(f.root).state.sessionId,
  );
  await observeNativeHook({ runtime: "codex", event: fork, environment: f.environment });
  const state = f.store.read({ root: f.root, caller: { ...caller, nativeSessionId: "child" } });
  assert.equal(state.rows.find((x) => x.observation.kind === "edge").observation.edge.mapping, null);
  assert.equal((await invoke(native, request(f.root, "head_conversation_enter", {}, "child"))).result.structuredContent.relatedNativeWorkContext, undefined);
  await observeNativeHook({ runtime: "codex", event: { ...fork, session_id: "different-child" }, environment: f.environment });
  const wrong = f.store.read({ root: f.root, caller: { ...caller, nativeSessionId: "different-child" } });
  assert.equal(
    wrong.rows.some((x) => x.observation.kind === "edge"),
    false,
  );
});

test("child source own header uses leaf/direct parent, never shared root or parent's transcript", async (t) => {
  const f = fixture(t),
    own = header(f.base, "leaf", { parent_thread_id: "immediate-parent" });
  await observeNativeHook({
    runtime: "codex",
    event: event(f.root, "SubagentStop", {
      session_id: "shared-root",
      agent_id: "leaf",
      turn_id: "turn",
      agent_transcript_path: own,
      transcript_path: "never-read-parent",
    }),
    environment: f.environment,
  });
  const child = f.store.read({ root: f.root, caller: { ...caller, nativeSessionId: "leaf" } });
  assert.equal(child.rows.find((x) => x.observation.edge)?.observation.edge.sourceNativeId, "immediate-parent");
  const root = f.store.read({ root: f.root, caller: { ...caller, nativeSessionId: "shared-root" } });
  assert.equal(
    root.rows.some((x) => x.observation.kind === "edge"),
    false,
  );
  assert.equal(root.rows[0].observation.member.nativeSessionId, "leaf");
});

test("Claude private Hook correlation uses explicit logical routing without changing binding or Canon", async (t) => {
  const f = fixture(t),
    config = path.join(f.base, "claude-config");
  fs.mkdirSync(path.join(config, "sessions"), { recursive: true });
  f.environment.CLAUDE_CONFIG_DIR = config;
  fs.writeFileSync(path.join(config, "sessions", `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: "claude-caller" }));
  // A second Session keeps the refusal (beta.118: with exactly one Session an
  // absent binding is answered by that Session; see
  // single-session-claude-entry.test.mjs).
  createHeadSession({ root: f.root, purpose: "Another task" });
  const before = tree(f.root);
  await runSessionHostHook({
    runtime: "claude",
    event: event(f.root, "UserPromptSubmit", { session_id: "claude-caller", prompt_id: "actual-prompt", prompt: "SECRET" }),
    environment: f.environment,
    observeOnly: true,
  });
  const operational = tree(f.operational),
    native = createNativeSessionHostBridge({ runtime: "claude", environment: f.environment });
  // Native Hook identity is not a logical Session selection. Keep the absent
  // binding refusal, then prove that an exact explicit route still reads this
  // caller's observations without inventing a binding or selecting a default.
  const logicalSessionId = inspectProject(f.root).state.sessionId;
  const cases = [
    ["head_project_status", {}, false],
    ["head_conversation_enter", {}, false],
    ["head_project_status", { session_id: logicalSessionId }, true],
    ["head_conversation_enter", { session_id: logicalSessionId }, true],
  ];
  for (const [index, [name, args, routed]] of cases.entries()) {
    const toolId = `exact-tool-${name}-${index}`,
      wire = request(f.root, name, args);
    wire.params._meta = { "claudecode/toolUseId": toolId };
    const prepared = await invoke(native, {
      id: 2,
      method: "tools/call",
      params: {
        name: SESSION_HOST_REQUEST_HELPER,
        arguments: {
          native_session_id: "claude-caller",
          native_agent_id: "",
          tool_use_id: toolId,
          outer_tool_name: `mcp__lode__${name}`,
          original_arguments: JSON.stringify(wire.params.arguments),
        },
      },
    });
    assert.equal(prepared.result.isError, undefined);
    const res = await invoke(native, wire);
    if (!routed) {
      assert.equal(res.result.structuredContent.status, "session_selection_unresolved");
      assert.equal(res.result.structuredContent.nativeContext, undefined);
      continue;
    }
    const obs = res.result.structuredContent.nativeContext;
    assert(obs, `Expected caller observations for case ${index} ${name}; primary status=${res.result.structuredContent.status}`);
    assert.equal(obs.caller.nativeSessionId, "claude-caller");
    assert.equal(obs.observations[0].requestId, "actual-prompt");
    if (["win32", "linux"].includes(process.platform)) assert.equal(obs.observations[0].processObservation?.state, "live-at-check");
  }
  assert.deepEqual(tree(f.root), before);
  assert.deepEqual(tree(f.operational), operational);
});

test("fanout partial failure retains child publication; no cross-snapshot transaction or ordinary-work failure", async (t) => {
  const f = fixture(t);
  await f.store.observe({ root: f.root, caller, observation: observed(f.root, "root-seed") });
  const dir = path.join(f.operational, "native-observations", fs.readdirSync(path.join(f.operational, "native-observations"))[0]);
  fs.writeFileSync(path.join(dir, "snapshot.json"), "broken-root");
  const result = await observeNativeHook({
    runtime: "codex",
    event: event(f.root, "SubagentStart", { agent_id: "partial-child", turn_id: "start" }),
    environment: f.environment,
  });
  assert.equal(result.retained, true);
  assert.ok(f.store.read({ root: f.root, caller: { ...caller, nativeSessionId: "partial-child" } }).rows.length);
  assert.equal(fs.readFileSync(path.join(dir, "snapshot.json"), "utf8"), "broken-root");
});

test("corrupt child snapshot does not suppress independent reported-root membership", async (t) => {
  const f = fixture(t),
    child = { ...caller, nativeSessionId: "corrupt-child" };
  await f.store.observe({ root: f.root, caller: child, observation: observed(f.root, "child-seed") });
  const dir = path.join(f.operational, "native-observations", fs.readdirSync(path.join(f.operational, "native-observations"))[0]);
  fs.writeFileSync(path.join(dir, "snapshot.json"), "broken-child");
  const result = await observeNativeHook({
    runtime: "codex",
    event: event(f.root, "SubagentStart", { agent_id: "corrupt-child", turn_id: "start" }),
    environment: f.environment,
  });
  assert.equal(result.retained, false);
  assert.equal(f.store.read({ root: f.root, caller }).rows[0].observation.member.nativeSessionId, "corrupt-child");
  assert.equal(fs.readFileSync(path.join(dir, "snapshot.json"), "utf8"), "broken-child");
});

test("process projection joins full platform/environment/PID/birth tuple, never another environment's matching PID/birth", async (t) => {
  const f = fixture(t),
    claude = { runtime: "claude", nativeSessionId: "same-native", agentId: null };
  const ownEnvironment = "a".repeat(64),
    foreignEnvironment = "b".repeat(64);
  for (const environment of [ownEnvironment, foreignEnvironment]) {
    await f.store.observe({
      root: f.root,
      caller: claude,
      observation: { ...observed(f.root, "same-request"), instance: { pid: 12345, ppid: 1, birth: "100", platform: "linux", environment } },
    });
  }
  const projection = await projectNativeObservations({
    root: f.root,
    caller: claude,
    environment: f.environment,
    processProbe: (options) =>
      probeClaudeProcesses({ ...options, platform: "linux", probe: async () => ({ environment: ownEnvironment, rows: [{ pid: 12345, state: "gone" }] }) }),
  });
  assert.deepEqual(
    projection.observations.map((x) => x.processObservation.state),
    ["ended-at-check", "unknown"],
  );
  assert.deepEqual(
    projection.observations.map((x) => x.processObservation.environment),
    [ownEnvironment, foreignEnvironment],
  );
});

test("writer never removes a replaced lock owned by another writer", async (t) => {
  const f = fixture(t);
  await f.store.observe({ root: f.root, caller, observation: observed(f.root, "seed") });
  const dir = path.join(f.operational, "native-observations", fs.readdirSync(path.join(f.operational, "native-observations"))[0]),
    lock = path.join(dir, "writer.lock");
  const rename = fs.renameSync;
  fs.renameSync = (from, to) => {
    if (to === path.join(dir, "snapshot.json")) {
      fs.unlinkSync(lock);
      fs.writeFileSync(lock, "other-owner");
    }
    return rename(from, to);
  };
  try {
    await f.store.observe({ root: f.root, caller, observation: observed(f.root, "next") });
  } finally {
    fs.renameSync = rename;
  }
  assert.equal(fs.readFileSync(lock, "utf8"), "other-owner");
});

test("large transcript accepts bounded first own header; oversized/unsupported first line stays edge-less", async (t) => {
  const f = fixture(t),
    good = header(f.base, "large-child", { parent_thread_id: "direct" });
  fs.appendFileSync(good, "PRIVATE BODY MUST NOT BE READ".repeat(5000));
  await observeNativeHook({
    runtime: "codex",
    event: event(f.root, "SessionStart", { session_id: "large-child", source: "fork", transcript_path: good }),
    environment: f.environment,
  });
  assert.ok(f.store.read({ root: f.root, caller: { ...caller, nativeSessionId: "large-child" } }).rows.some((x) => x.observation.kind === "edge"));
  const bad = header(f.base, "bad-child", { cli_version: {}, parent_thread_id: "direct" });
  await observeNativeHook({
    runtime: "codex",
    event: event(f.root, "SessionStart", { session_id: "bad-child", source: "fork", transcript_path: bad }),
    environment: f.environment,
  });
  assert.equal(
    f.store.read({ root: f.root, caller: { ...caller, nativeSessionId: "bad-child" } }).rows.some((x) => x.observation.kind === "edge"),
    false,
  );
  fs.writeFileSync(bad, "x".repeat(65536));
  await observeNativeHook({
    runtime: "codex",
    event: event(f.root, "SessionStart", { session_id: "bad-child", source: "fork", transcript_path: bad }),
    environment: f.environment,
  });
  assert.equal(
    f.store.read({ root: f.root, caller: { ...caller, nativeSessionId: "bad-child" } }).rows.some((x) => x.observation.kind === "edge"),
    false,
  );
});

test("ordinary startup serializer remains byte-identical; observer failure/uninitialized Project stays optional", async (t) => {
  const f = fixture(t),
    start = event(f.root, "SessionStart", { source: "startup", transcript_path: "never-read" });
  const original = await sessionStartContext({ runtime: "codex", event: start, environment: f.environment });
  assert.deepEqual(await runSessionHostHook({ runtime: "codex", event: start, environment: f.environment }), original);
  const fresh = path.join(f.base, "untouched");
  fs.mkdirSync(fresh);
  assert.deepEqual(await runSessionHostHook({ runtime: "codex", event: event(fresh, "SessionStart", { source: "startup" }), environment: f.environment }), {});
  assert.equal(fs.existsSync(path.join(fresh, ".head")), false);
  assert.equal(fs.existsSync(path.join(fresh, ".lode")), false);
});

test("entry still performs final child basis check after optional source callback", async (t) => {
  const f = fixture(t),
    current = path.join(f.root, f.layout.directory, "sessions", "current.json");
  const res = await enterConversationRecovery({
    root: f.root,
    readRelatedNativeContext: () => {
      const state = JSON.parse(fs.readFileSync(current, "utf8"));
      state.purpose = "LATER CANCELLATION";
      fs.writeFileSync(current, JSON.stringify(state));
      return { sources: [{ wrong: "old result" }] };
    },
  });
  assert.equal(res.reasonCode, "CONVERSATION_ENTRY_BASIS_CHANGED");
  assert.equal(res.relatedNativeWorkContext, undefined);
  assert.equal(res.ordinaryWorkBlocked, false);
});

// Logs ownership before spawning; returns only after exact owned child closes.
function ownedNode(t, args, input, environment = {}) {
  t.diagnostic(
    JSON.stringify({ event: "planned", command: process.execPath, arguments: args, cwd: pluginRoot, parent: process.pid, ports: [], windowsHide: true }),
  );
  const child = spawn(process.execPath, args, { cwd: pluginRoot, windowsHide: true, env: { ...process.env, ...environment }, stdio: ["pipe", "pipe", "pipe"] });
  t.diagnostic(
    JSON.stringify({ event: "started", pid: child.pid, parent: process.pid, command: process.execPath, arguments: args, cwd: pluginRoot, ports: [] }),
  );
  let stdout = "",
    stderr = "";
  child.stdout.on("data", (b) => {
    stdout += b;
  });
  child.stderr.on("data", (b) => {
    stderr += b;
  });
  const timer = setTimeout(() => child.kill("SIGTERM"), 10000);
  const done = new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      t.diagnostic(JSON.stringify({ event: "closed", pid: child.pid, code, signal, ports: [] }));
      code === 0 ? resolve(stdout) : reject(new Error(stderr || "owned test child failed"));
    });
  });
  child.stdin.end(input);
  return { child, done };
}

test("actual packaged observer command consumes UTF8 stdin neutrally; oversized input writes nothing", async (t) => {
  const f = fixture(t),
    config = JSON.parse(fs.readFileSync(path.join(pluginRoot, "hooks/codex.json"), "utf8"));
  assert.ok(config.hooks.UserPromptSubmit[0].hooks[0].command.endsWith("--runtime codex --observe-only"));
  // The child receives only a synthetic root plus operational override, not a
  // real user's project, transcript or Claude registry.
  const args = [path.join(pluginRoot, "scripts/session-host-hook.mjs"), "--runtime", "codex", "--observe-only"];
  const input = JSON.stringify(event(f.root, "UserPromptSubmit", { turn_id: "turn-한글😀", prompt: "SECRET" }));
  const first = ownedNode(t, args, input, f.environment);
  assert.equal((await first.done).trim(), "{}");
  assert.equal(f.store.read({ root: f.root, caller }).rows[0].observation.requestId, "turn-한글😀");
  const before = tree(f.operational);
  const huge = ownedNode(t, args, JSON.stringify(event(f.root, "UserPromptSubmit", { prompt: "x".repeat(70 * 1024) })), f.environment);
  assert.equal((await huge.done).trim(), "{}");
  assert.deepEqual(tree(f.operational), before);
});

test("two actual overlapping processes merge under one lock without lost updates; owned children exit", async (t) => {
  const f = fixture(t);
  await f.store.observe({ root: f.root, caller, observation: observed(f.root, "seed") });
  const dir = path.join(f.operational, "native-observations", fs.readdirSync(path.join(f.operational, "native-observations"))[0]);
  fs.writeFileSync(path.join(dir, "writer.lock"), "fixture-owner");
  const module = pathToFileURL(path.join(pluginRoot, "scripts/lib/session/native-session-observations.mjs")).href,
    gate = path.join(f.base, "gate");
  const children = [];
  try {
    for (const id of ["concurrent-A", "concurrent-B"]) {
      const ready = path.join(f.base, id),
        data = { root: f.root, caller, observation: observed(f.root, id) };
      const script = `import fs from 'node:fs';import {createNativeObservationStore} from ${JSON.stringify(module)};fs.writeFileSync(${JSON.stringify(ready)},'ready');while(!fs.existsSync(${JSON.stringify(gate)}))await new Promise(r=>setTimeout(r,5));await createNativeObservationStore({environment:${JSON.stringify(f.environment)}}).observe(${JSON.stringify(data)});`;
      children.push(ownedNode(t, ["--input-type=module", "-e", script], ""));
    }
    const until = Date.now() + 5000;
    while (!["concurrent-A", "concurrent-B"].every((id) => fs.existsSync(path.join(f.base, id)))) {
      assert.ok(Date.now() < until);
      await new Promise((r) => setTimeout(r, 10));
    }
    fs.writeFileSync(gate, "go");
    await new Promise((r) => setTimeout(r, 40));
    fs.unlinkSync(path.join(dir, "writer.lock"));
    await Promise.all(children.map((c) => c.done));
    const state = f.store.read({ root: f.root, caller });
    assert.deepEqual(new Set(state.rows.map((x) => x.observation.requestId)), new Set(["seed", "concurrent-A", "concurrent-B"]));
    assert.equal(fs.existsSync(path.join(dir, "writer.lock")), false);
  } finally {
    for (const { child } of children) if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
    await Promise.allSettled(children.map((c) => c.done));
  }
});

test("Claude prompt: the capture runs while the process lookup works, and the stored observation is what the old order stores", async (t) => {
  const prompt = (f) => ({ hook_event_name: "UserPromptSubmit", cwd: f.root, session_id: "claude-overlap", prompt: "overlap prompt" });
  const claudeCaller = { runtime: "claude", nativeSessionId: "claude-overlap", agentId: null };
  const referenceExists = (f) => prepareUserPromptReference({ root: f.root, ...claudeCaller, environment: f.environment, force: true }) !== null;
  // Old order, for comparison: the observation alone, then the capture.
  const old = fixture(t);
  await observeNativeHook({ runtime: "claude", event: prompt(old), environment: old.environment, processObserver: async () => clearInstance() });
  captureUserPrompt({ root: old.root, ...claudeCaller, text: "overlap prompt", environment: old.environment });
  // The hook: the lookup reports its input written, then answers only after the capture.
  const f = fixture(t);
  let capturedBeforeAnswer = null;
  await runSessionHostHook({
    runtime: "claude",
    event: prompt(f),
    environment: f.environment,
    observeOnly: true,
    processObserver: async (options) => {
      options.onProcess({ event: "input-written" });
      await new Promise((resolve) => setTimeout(resolve, 0));
      capturedBeforeAnswer = referenceExists(f);
      return clearInstance();
    },
  });
  assert.equal(capturedBeforeAnswer, true, "the capture ran before the lookup answered");
  const rows = (fixtureState) =>
    createNativeObservationStore({ environment: fixtureState.environment })
      .read({ root: fixtureState.root, caller: claudeCaller })
      .rows.map(({ receivedAt, ...row }) => row);
  const stored = rows(f);
  assert.equal(stored.length, 1);
  assert.deepEqual(stored[0].observation.instance, clearInstance());
  assert.deepEqual(stored, rows(old));
  assert.equal(referenceExists(f), true);
  // A lookup that never reports its input still finishes first: the old order.
  const sequential = fixture(t);
  let capturedBefore = null;
  await runSessionHostHook({
    runtime: "claude",
    event: prompt(sequential),
    environment: sequential.environment,
    observeOnly: true,
    processObserver: async () => {
      capturedBefore = referenceExists(sequential);
      return clearInstance();
    },
  });
  assert.equal(capturedBefore, false);
  assert.deepEqual(rows(sequential), rows(old));
});
