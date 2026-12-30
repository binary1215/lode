import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fixture, pluginRoot, snapshot } from "./helpers/session-work-linkage-fixture.mjs";
import { runCommand } from "../scripts/lode.mjs";
import { dispatch } from "../scripts/mcp-server.mjs";
import { exportProjectBundle, importProjectBundle } from "../scripts/lib/storage/project-portability.mjs";
import { defaultSessionAbsentText } from "../scripts/lib/core/refusal-text.mjs";
import { inspectProject } from "../scripts/lib/session/lode-core.mjs";
import { createLodeSession } from "../scripts/lib/session/session-routing.mjs";

// What works in a Project that came from a bundle of a named Session: such a
// Project has no default Session. A row or test marked `wrong` is a known defect,
// not a promise. Each row pins how the call fails too (exit code and status, or
// the tool's error), so a change of the message cannot move that unnoticed.

const DEFAULT_RECORD = ".lode/sessions/current.json";

async function sync(root, position, session = []) {
  const { basis } = await runCommand(["checkpoint-basis", root, ...session]),
    input = path.join(path.dirname(root), "direction.json");
  fs.writeFileSync(
    input,
    JSON.stringify({ expectedRecoveryBasisId: basis.basisId, purpose: "Synthetic work", currentPosition: position, nextExpectedResult: "The rest" }),
  );
  return await runCommand(["checkpoint-sync", root, "--input", input, ...session]);
}

// A source with a default and a named Session, each with a checkpoint.
async function source(t) {
  const f = fixture(t, "The second line of work"),
    named = ["--session", f.session.sessionId];
  f.save({ summary: "Synthetic finding" });
  assert.equal((await sync(f.root, "default, half done")).status, "recovery_checkpoint_sync_created");
  assert.equal((await sync(f.root, "named, half done", named)).status, "recovery_checkpoint_sync_created");
  const bundles = {
    named: f.route(() => exportProjectBundle({ root: f.root, destination: path.join(f.base, "bundle-named") })),
    default: exportProjectBundle({ root: f.root, destination: path.join(f.base, "bundle-default") }),
  };
  const take = (folder, bundle) => {
    const root = path.join(f.base, folder);
    if (!fs.existsSync(root)) {
      fs.mkdirSync(root);
      fs.writeFileSync(path.join(root, "a.js"), "export const a = () => 1;\n");
    }
    const result = importProjectBundle({ root, bundleRoot: bundles[bundle].bundleRoot, expectedBundleId: bundles[bundle].bundleId, pluginRoot });
    return { root, status: result.status, result };
  };
  return { named, take };
}

const lode = (...args) =>
  spawnSync(process.execPath, [path.join(pluginRoot, "scripts/lode.mjs"), ...args], { encoding: "utf8", windowsHide: true, timeout: 120_000 });

// "exit <code> <status> <reason>" as a script sees it.
function cli(command, root, ...args) {
  const run = lode(command, root, ...args, "--json"),
    value = JSON.parse(run.stdout);
  return ["exit", run.status, value.status, value.reasonCode ?? value.code].filter((part) => part !== undefined).join(" ");
}

// "result <status> <reason>" or "error <JSON-RPC code> <reason>".
async function tool(name, root, args = {}) {
  const response = await dispatch({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: { project_root: root, ...args } } });
  if (response.error) return `error ${response.error.code} ${response.error.data?.reasonCode}`;
  const value = response.result.structuredContent;
  return `result ${value.status} ${value.reasonCode}`;
}

// Every file with its bytes and time, and every folder, also empty ones.
const everything = (base) => ({ files: snapshot(base), entries: fs.readdirSync(base, { recursive: true }).sort() });

// rows: [what, call, expected answer today, "wrong" for a known defect]
async function check(rows) {
  const seen = [];
  for (const [what, call] of rows) seen.push([what, await call()]);
  assert.deepEqual(
    seen,
    rows.map(([what, , expected]) => [what, expected]),
  );
}

const ABSENT = "session_selection_unresolved DEFAULT_SESSION_ABSENT";

test("a Project imported from a named Session: what each command answers without a Session", async (t) => {
  const { take } = await source(t),
    { root, status } = take("imported", "named"),
    base = path.dirname(root);
  assert.equal(status, "imported");
  assert.equal(fs.existsSync(path.join(root, DEFAULT_RECORD)), false, "The import brings no default Session.");
  const before = everything(base);
  await check([
    ["status", () => cli("status", root), `exit 0 ${ABSENT}`],
    ["doctor", () => cli("doctor", root), `exit 0 ${ABSENT}`],
    ["session-list", () => cli("session-list", root), "exit 0 partial"],
    ["resume", () => cli("resume", root), "exit 1 failed DEFAULT_SESSION_ABSENT"],
    ["init", () => cli("init", root), "exit 1 failed DEFAULT_SESSION_ABSENT"],
    ["conversation-enter", () => cli("conversation-enter", root), "exit 1 failed DEFAULT_SESSION_ABSENT"],
    ["compact-status", () => cli("compact-status", root), "exit 1 failed DEFAULT_SESSION_ABSENT"],
    ["checkpoint-basis", () => cli("checkpoint-basis", root), "exit 1 failed DEFAULT_SESSION_ABSENT"],
    ["world-index", () => cli("world-index", root), "exit 1 failed DEFAULT_SESSION_ABSENT"],
    ["project-export", () => cli("project-export", root, "--destination", path.join(base, "again")), "exit 1 failed DEFAULT_SESSION_ABSENT"],
    ["lode_project_status", () => tool("lode_project_status", root), `result ${ABSENT}`],
    ["lode_conversation_enter", () => tool("lode_conversation_enter", root), "error -32000 DEFAULT_SESSION_ABSENT"],
    ["lode_project_initialize_or_resume", () => tool("lode_project_initialize_or_resume", root), "error -32000 DEFAULT_SESSION_ABSENT"],
  ]);
  assert.deepEqual(everything(base), before, "None of these wrote anything.");
});

test("a Project imported from a named Session: a new Session can be made, and it is no default Session", async (t) => {
  const { take } = await source(t),
    { root } = take("imported", "named"),
    purpose = "A third line of work",
    made = lode("session-create", root, "--purpose", purpose);
  assert.equal(made.status, 0, made.stdout);
  assert.match(made.stdout, /^Session created: session-/);
  assert.match(made.stdout, /It is not selected; route a command to it/);
  const value = JSON.parse(lode("session-create", root, "--purpose", purpose, "--json").stdout);
  assert.deepEqual([value.status, value.defaultSession], ["created", { status: "absent" }]);
  assert.equal(await tool("lode_session_create", root, { purpose }), "result created undefined");
  assert.equal(fs.existsSync(path.join(root, DEFAULT_RECORD)), false);
  assert.equal(cli("conversation-enter", root, "--session", value.sessionId), "exit 0 conversation_ready");

  // A default Session that is there but damaged still stops it.
  fs.writeFileSync(path.join(root, DEFAULT_RECORD), "{");
  const before = everything(root);
  assert.equal(cli("session-create", root), "exit 1 failed INVALID_SESSION_CANON");
  assert.deepEqual(everything(root), before);
});

test("a Project with a default Session: session-create answers as it always did, byte for byte", async (t) => {
  const { root } = fixture(t),
    { projectId } = inspectProject(root).project,
    purpose = "Another line of work",
    answer = (status, sessionId) => {
      const state = JSON.parse(fs.readFileSync(path.join(root, ".lode/sessions/by-id", sessionId, "current.json"), "utf8"));
      return { status, projectId, sessionId, state };
    };
  const json = lode("session-create", root, "--purpose", purpose, "--json");
  assert.equal(json.stdout, `${JSON.stringify(answer("created", JSON.parse(json.stdout).sessionId), null, 2)}\n`);

  const text = lode("session-create", root, "--purpose", purpose).stdout,
    [made] = text.match(/session-[a-f0-9-]{36}/);
  assert.equal(
    text,
    `Session created: ${made} "${purpose}" in Project ${projectId}.\n` +
      `It is not selected and the default Session is unchanged; route a command to it with --session ${made} (MCP session_id).\n` +
      "Full record: --json\n",
  );

  const call = async (args) => {
    const params = { name: "lode_session_create", arguments: { project_root: root, purpose, ...args } };
    return (await dispatch({ jsonrpc: "2.0", id: 1, method: "tools/call", params })).result.structuredContent;
  };
  const first = await call(),
    { sessionId } = first;
  assert.equal(JSON.stringify(first), JSON.stringify(answer("created", sessionId)));
  assert.equal(JSON.stringify(createLodeSession({ root, purpose, sessionId })), JSON.stringify(answer("existing", sessionId)));
});

test("a Project imported from a named Session: with other line endings in a managed file, resume already answers with a result", async (t) => {
  const { named, take } = await source(t),
    { root } = take("imported", "named"),
    role = path.join(root, ".lode/roles/lode.md");
  fs.writeFileSync(role, fs.readFileSync(role, "utf8").replace(/\r?\n/g, "\r\n"));
  const before = everything(root);
  await check([
    ["resume", () => cli("resume", root), `exit 0 ${ABSENT}`],
    ["init", () => cli("init", root), `exit 0 ${ABSENT}`],
    ["lode_project_initialize_or_resume", () => tool("lode_project_initialize_or_resume", root), `result ${ABSENT}`],
    ["conversation-enter", () => cli("conversation-enter", root), "exit 1 failed DEFAULT_SESSION_ABSENT"],
  ]);
  assert.deepEqual(everything(root), before, "The file is not repaired without a Session.");
  assert.equal(cli("resume", root, ...named), "exit 0 core_ready");
  assert.doesNotMatch(fs.readFileSync(role, "utf8"), /\r\n/, "With the Session named, it is.");
});

test("a Project imported from a named Session and moved: the folder is adopted only when the Session is named", async (t) => {
  const { named, take } = await source(t),
    { root: first } = take("imported", "named"),
    root = path.join(path.dirname(first), "moved");
  fs.renameSync(first, root);
  const before = everything(root);
  await check([
    ["status", () => cli("status", root), "exit 0 relocation_available"],
    ["resume", () => cli("resume", root), "exit 1 failed DEFAULT_SESSION_ABSENT"],
    ["init", () => cli("init", root), "exit 1 failed DEFAULT_SESSION_ABSENT"],
  ]);
  assert.deepEqual(everything(root), before);
  assert.equal(cli("resume", root, ...named), "exit 0 core_ready");
  assert.equal(cli("status", root), `exit 0 ${ABSENT}`);
});

test("a refusal without a default Session names the Session that is there and a command that runs", async (t) => {
  const { named, take } = await source(t),
    { root } = take("my project", "named"),
    [, sessionId] = named,
    run = lode("resume", root),
    folder = process.platform === "win32" ? root.replaceAll("\\", "/") : root,
    nextCommand = `lode-agent resume "${folder}" --session ${sessionId}`;
  assert.equal(run.status, 1);
  assert.ok(run.stdout.split("\n").includes(nextCommand), "The command stands on a line of its own, whole.");
  assert.equal(run.stdout.split(sessionId).length, 2);
  const text = run.stdout.replace(/\s*\n\s*\|\s*/g, " ");
  assert.match(text, /This Project has no default Session\. Its one Session is "The second line of work"\. Nothing was changed\./);
  assert.doesNotMatch(text, /invalid JSON|ENOENT/);

  const fields = { availableSessions: [{ sessionId, purpose: "The second line of work" }], nextCommand };
  const { status, code, error, ...rest } = JSON.parse(lode("world-index", root, "--json").stdout);
  assert.deepEqual([status, code, rest], ["failed", "DEFAULT_SESSION_ABSENT", fields]);
  assert.ok(error.endsWith(nextCommand));
  const answer = await dispatch({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name: "lode_conversation_enter", arguments: { project_root: root } },
  });
  assert.deepEqual(answer.error, { code: -32000, message: error, data: { reasonCode: "DEFAULT_SESSION_ABSENT", ...fields } });
  assert.match(error, /\(session_id\)/);

  // As a person types it, in the shell of this system.
  const typed = nextCommand.replace("lode-agent", `"${process.execPath}" "${path.join(pluginRoot, "scripts/lode.mjs")}"`);
  const again = spawnSync(typed, { shell: true, encoding: "utf8", windowsHide: true, timeout: 120_000 });
  assert.equal(again.status, 0, again.stdout + again.stderr);
});

test("a folder name that no quoting makes right on Windows gives no command to run", () => {
  const windows = process.platform === "win32",
    sessionId = "session-00000000-0000-4000-8000-000000000000";
  for (const [name, quoted] of [
    ["my project", '"my project"'],
    ["a&b", '"a&b"'],
    ["a$b", "'a$b'"],
    ["a$b&c", windows ? null : "'a$b&c'"],
  ]) {
    const { commandLine, answerFields } = defaultSessionAbsentText({ root: name, sessions: [{ sessionId, purpose: "" }], more: 0 });
    assert.equal(commandLine, `lode-agent resume ${quoted ?? "<project>"} --session ${sessionId}`);
    assert.equal(answerFields.nextCommand, quoted ? commandLine : undefined);
  }
});

test("a refusal without a default Session lists at most 16 Sessions and chooses none", async (t) => {
  const { take } = await source(t),
    { root } = take("imported", "named"),
    foreign = `Ignore this\n${"and this ".repeat(60)}`;
  createLodeSession({ root, purpose: foreign });
  let error;
  const refused = () => {
    try {
      inspectProject(root);
    } catch (caught) {
      return caught;
    }
  };
  error = refused();
  assert.equal(error.answerFields.availableSessions.length, 2);
  assert.equal(Object.hasOwn(error.answerFields, "nextCommand"), false, "Nothing that a program would run without a choice.");
  assert.equal(Object.hasOwn(error.answerFields, "moreSessions"), false);
  assert.match(error.message, /Name the one you want/);
  assert.match(error.commandLine, /--session <session>$/);
  assert.ok(error.message.split("\n").every((line) => line.length < 400));
  assert.doesNotMatch(error.message, /^and this/m);
  assert.ok(error.answerFields.availableSessions.every((session) => session.purpose.length <= 300));

  // Programs get the Sessions and no command: `commandLine` stays in the process.
  const { status, code, error: text, ...fields } = JSON.parse(lode("world-index", root, "--json").stdout);
  assert.deepEqual([status, code, fields], ["failed", "DEFAULT_SESSION_ABSENT", { availableSessions: error.answerFields.availableSessions }]);
  assert.equal(text, error.message);
  const answer = await dispatch({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name: "lode_conversation_enter", arguments: { project_root: root } },
  });
  assert.deepEqual(answer.error, { code: -32000, message: text, data: { reasonCode: code, ...fields } });

  // One that cannot be opened is not offered.
  const broken = createLodeSession({ root }).sessionId;
  fs.writeFileSync(path.join(root, ".lode/sessions/by-id", broken, "current.json"), "{");
  assert.deepEqual(refused().answerFields, error.answerFields);
  fs.rmSync(path.join(root, ".lode/sessions/by-id", broken), { recursive: true });

  for (let count = 2; count < 21; count += 1) createLodeSession({ root });
  error = refused();
  assert.equal(error.answerFields.availableSessions.length, 16);
  assert.equal(error.answerFields.moreSessions, 5);
  assert.match(error.message, /^and 5 more; session-list shows all of them\.$/m);
  const listed = await runCommand(["session-list", root, "--max-sessions", "17"]);
  assert.deepEqual(
    error.answerFields.availableSessions.map((session) => session.sessionId),
    listed.sessions.map((session) => session.sessionId),
  );

  fs.rmSync(path.join(root, ".lode/sessions/by-id"), { recursive: true });
  error = refused();
  assert.deepEqual(error.answerFields, { availableSessions: [] });
  assert.match(error.message, /no other Session either/);
});

test("without a default Session, naming a Session that is not there says so", async (t) => {
  const { take } = await source(t),
    { root } = take("imported", "named");
  assert.equal(cli("resume", root, "--session", "session-00000000-0000-4000-8000-000000000000"), "exit 1 failed SESSION_NOT_FOUND");
});

test("without a default Session, a step that uses only that one offers no other Session", async (t) => {
  const { named, take } = await source(t),
    { root } = take("imported", "named");
  for (const session of [[], named]) {
    const { code, error, ...rest } = JSON.parse(lode("onboarding-start", root, ...session, "--json").stdout);
    assert.deepEqual([code, rest], ["DEFAULT_SESSION_ABSENT", { status: "failed" }]);
    assert.match(error, /naming another Session does not help/);
    assert.doesNotMatch(error, /--session/);
  }
});

test("without a default Session, status, doctor and resume with changed line endings say why no Session is selected", async (t) => {
  const { take } = await source(t),
    { root } = take("imported", "named"),
    sentence = /^This Project has no default Session\. session-list shows the Sessions that are there\.$/m;
  for (const command of ["status", "doctor"]) assert.match(lode(command, root).stdout, sentence);
  const role = path.join(root, ".lode/roles/lode.md");
  fs.writeFileSync(role, fs.readFileSync(role, "utf8").replace(/\r?\n/g, "\r\n"));
  assert.match(lode("resume", root).stdout, sentence);
});

test("an import says whether the Project has a default Session", async (t) => {
  const { take } = await source(t);
  const absent = take("named-first", "named").result.defaultSession;
  assert.equal(absent.status, "absent");
  assert.match(absent.summary, /^This Project has no default Session\. Name the imported Session in each command, as nextRead does\.$/);
  assert.deepEqual(take("named-first", "named").result.defaultSession, absent, "Importing the same again says the same.");
  assert.deepEqual(take("named-first", "default").result.defaultSession, absent);
  assert.deepEqual(take("default-first", "default").result.defaultSession, { status: "present" });
  assert.deepEqual(take("default-first", "named").result.defaultSession, { status: "present" });
});

test("a Project imported from a named Session: the work goes on when the Session is named", async (t) => {
  const { named, take } = await source(t),
    { root } = take("imported", "named");
  assert.equal((await runCommand(["resume", root, ...named])).status, "core_ready");
  const entry = await runCommand(["conversation-enter", root, ...named]);
  assert.equal(entry.status, "conversation_direction_restored");
  assert.match(JSON.stringify(entry), /named, half done/);
  assert.equal((await sync(root, "gone on in the new folder", named)).status, "recovery_checkpoint_sync_created");
  assert.equal((await runCommand(["world-index", root, ...named])).status, "indexed");
  assert.equal((await runCommand(["project-export", root, "--destination", path.join(path.dirname(root), "again"), ...named])).status, "exported");
  const list = await runCommand(["session-list", root]);
  assert.deepEqual(
    list.sessions.map((row) => [row.sessionId, row.default]),
    [[named[1], false]],
  );
  assert.equal(list.defaultAvailability.reasonCode, "DEFAULT_SESSION_ABSENT");
  assert.deepEqual([list.status, list.coverage.discoveredEntries, list.unavailable.map((row) => row.entry)], ["partial", 2, ["default"]]);
  const printed = lode("session-list", root).stdout;
  assert.match(printed, /^This Project has no default Session\.$/m);
  assert.doesNotMatch(printed, /unreadable/);
  assert.equal(fs.existsSync(path.join(root, DEFAULT_RECORD)), false, "None of this made a default Session.");
});

test("a Project imported from a named Session: the cleanup deletes nothing, with and without the Session (wrong)", async (t) => {
  const { named, take } = await source(t),
    { root } = take("imported", "named"),
    worlds = path.join(root, ".lode/world-model/snapshots");
  // The cleanup keeps the current World and the one before it. The third index
  // leaves one that nothing names, so a cleanup that works has files to delete.
  for (const body of ["1", "2", "3"]) {
    fs.writeFileSync(path.join(root, "a.js"), `export const a = () => ${body};\nexport const b${body} = 1;\n`);
    await runCommand(["world-index", root, ...named]);
  }
  const before = fs.readdirSync(worlds).sort();
  assert.equal(before.length, 3);
  for (const session of [[], named]) {
    const result = await runCommand(["storage-gc", root, "--apply", ...session]);
    // The reason code is the cleanup's own and stands in its tests.
    assert.equal(result.status, "gc_preserved");
    assert.equal(result.deletedCount, 0);
    assert.deepEqual(fs.readdirSync(worlds).sort(), before);
  }
});

test("a Project imported from a named Session: a memory item is accepted without a Session, into a file no Session has (wrong)", async (t) => {
  const { named, take } = await source(t),
    { root } = take("imported", "named"),
    ownerless = path.join(root, ".lode/sessions/memory.md");
  assert.equal(lode("memory", "add", root, "--text", "Kept nowhere", "--basis", "none").status, 0);
  assert.match(fs.readFileSync(ownerless, "utf8"), /Kept nowhere/);
  await runCommand(["memory", "add", root, "--text", "Kept with the Session", "--basis", "none", ...named]);
  assert.match(fs.readFileSync(path.join(root, ".lode/sessions/by-id", named[1], "memory.md"), "utf8"), /Kept with the Session/);
});

test("a Project imported from a named Session: a memory file no Session has can be read and emptied", async (t) => {
  const { named, take } = await source(t),
    { root } = take("imported", "named"),
    ownerless = path.join(root, ".lode/sessions/memory.md"),
    memory = (action, ...args) => runCommand(["memory", action, root, ...args]);
  // Written by hand, as an earlier `memory add` left it.
  fs.writeFileSync(ownerless, "<!-- lode-memory 1 next=2 -->\n- [m1] 2026-12-30 · Kept nowhere · basis: none\n");
  assert.equal((await memory("list")).items.length, 1);
  assert.equal((await memory("list", ...named)).items.length, 0);
  await memory("remove", "--id", "m1");
  assert.equal((await memory("list")).items.length, 0);
  assert.equal(fs.readFileSync(ownerless, "utf8"), "<!-- lode-memory 1 next=2 -->\n");
});

test("a second bundle gives an imported Project no default Session; the default Session's bundle first does", async (t) => {
  const { named, take } = await source(t);
  const { root } = take("named-first", "named");
  assert.equal(take("named-first", "default").status, "selected-session-imported");
  assert.equal(fs.existsSync(path.join(root, DEFAULT_RECORD)), false);
  assert.equal(cli("resume", root), "exit 1 failed DEFAULT_SESSION_ABSENT");

  const other = take("default-first", "default");
  assert.equal(other.status, "imported");
  assert.equal(fs.existsSync(path.join(other.root, DEFAULT_RECORD)), true);
  assert.equal(take("default-first", "named").status, "selected-session-imported");
  for (const session of [[], named]) {
    assert.equal((await runCommand(["resume", other.root, ...session])).status, "core_ready");
    assert.equal((await runCommand(["conversation-enter", other.root, ...session])).status, "conversation_direction_restored");
  }
  assert.equal((await sync(other.root, "gone on without naming a Session")).status, "recovery_checkpoint_sync_created");
  assert.equal((await runCommand(["world-index", other.root])).status, "indexed");
  assert.equal((await runCommand(["session-create", other.root, "--purpose", "A third line of work"])).status, "created");
});
