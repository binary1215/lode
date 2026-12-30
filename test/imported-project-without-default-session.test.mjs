import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fixture, pluginRoot, snapshot } from "./helpers/session-work-linkage-fixture.mjs";
import { runCommand } from "../scripts/lode.mjs";
import { dispatch } from "../scripts/mcp-server.mjs";
import { exportProjectBundle, importProjectBundle } from "../scripts/lib/storage/project-portability.mjs";

// What works in a Project that came from a bundle of a named Session: such a
// Project has no default Session. These tests state what Lode does TODAY, right
// or wrong. A row or test marked `wrong` is a known defect, not a promise. Each
// row pins how the call fails too (exit code and status, or the tool's error),
// so a repair of the message cannot move that unnoticed.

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
    const { status } = importProjectBundle({ root, bundleRoot: bundles[bundle].bundleRoot, expectedBundleId: bundles[bundle].bundleId, pluginRoot });
    return { root, status };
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
    ["resume", () => cli("resume", root), "exit 1 failed INVALID_CANON", "wrong"],
    ["init", () => cli("init", root), "exit 1 failed INVALID_CANON", "wrong"],
    ["conversation-enter", () => cli("conversation-enter", root), "exit 1 failed INVALID_CANON", "wrong"],
    ["compact-status", () => cli("compact-status", root), "exit 1 failed INVALID_CANON", "wrong"],
    ["checkpoint-basis", () => cli("checkpoint-basis", root), "exit 1 failed INVALID_CANON", "wrong"],
    ["world-index", () => cli("world-index", root), "exit 1 failed INVALID_CANON", "wrong"],
    ["project-export", () => cli("project-export", root, "--destination", path.join(base, "again")), "exit 1 failed ENOENT", "wrong"],
    ["lode_project_status", () => tool("lode_project_status", root), `result ${ABSENT}`],
    ["lode_conversation_enter", () => tool("lode_conversation_enter", root), "error -32000 INVALID_CANON", "wrong"],
    ["lode_project_initialize_or_resume", () => tool("lode_project_initialize_or_resume", root), "error -32000 INVALID_CANON", "wrong"],
  ]);
  assert.deepEqual(everything(base), before, "None of these wrote anything.");
});

test("a Project imported from a named Session: no new Session can be made (wrong)", async (t) => {
  const { take } = await source(t),
    { root } = take("imported", "named"),
    purpose = "A third line of work",
    before = everything(root);
  await check([
    ["session-create", () => cli("session-create", root, "--purpose", purpose), "exit 1 failed INVALID_SESSION_CANON", "wrong"],
    ["lode_session_create", () => tool("lode_session_create", root, { purpose }), "error -32000 INVALID_SESSION_CANON", "wrong"],
  ]);
  assert.deepEqual(everything(root), before);
});

test("a Project imported from a named Session: a managed file with other line endings turns the failed resume into a result (wrong)", async (t) => {
  const { named, take } = await source(t),
    { root } = take("imported", "named"),
    role = path.join(root, ".lode/roles/lode.md");
  fs.writeFileSync(role, fs.readFileSync(role, "utf8").replace(/\r?\n/g, "\r\n"));
  const before = everything(root);
  await check([
    ["resume", () => cli("resume", root), `exit 0 ${ABSENT}`, "wrong"],
    ["init", () => cli("init", root), `exit 0 ${ABSENT}`, "wrong"],
    ["lode_project_initialize_or_resume", () => tool("lode_project_initialize_or_resume", root), `result ${ABSENT}`, "wrong"],
    ["conversation-enter", () => cli("conversation-enter", root), "exit 1 failed INVALID_CANON", "wrong"],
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
    ["resume", () => cli("resume", root), "exit 1 failed INVALID_SESSION_CANON", "wrong"],
    ["init", () => cli("init", root), "exit 1 failed INVALID_SESSION_CANON", "wrong"],
  ]);
  assert.deepEqual(everything(root), before);
  assert.equal(cli("resume", root, ...named), "exit 0 core_ready");
  assert.equal(cli("status", root), `exit 0 ${ABSENT}`);
});

test("a Project imported from a named Session: what a person reads when resume names no Session", async (t) => {
  const { take } = await source(t),
    { root } = take("imported", "named"),
    run = lode("resume", root),
    text = (run.stdout + run.stderr).replace(/\s*\n\s*\|\s*/g, " ");
  assert.equal(run.status, 1);
  // Wrong twice: nothing is invalid JSON, and nothing names the Session that is there.
  assert.match(text, /Session canon is invalid JSON: ENOENT/);
  assert.doesNotMatch(text, /--session/);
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
  assert.equal(list.defaultAvailability.reasonCode, "ENOENT");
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
  assert.equal(cli("resume", root), "exit 1 failed INVALID_CANON");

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
