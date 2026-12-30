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
// or wrong. A row marked `wrong` is a known defect, not a promise; when it is
// repaired, change the row and nothing else.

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

const answer = async (call) => {
  try {
    const value = await call();
    return value.reasonCode ? `${value.status} ${value.reasonCode}` : value.status;
  } catch (error) {
    return `refused ${error.code}`;
  }
};
const tool = (name, args) => async () => {
  const response = await dispatch({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
  if (response.error) throw Object.assign(new Error(response.error.message), { code: response.error.data?.reasonCode });
  return response.result.structuredContent;
};

test("a Project imported from a named Session: what each command answers without a Session", async (t) => {
  const { take } = await source(t),
    { root, status } = take("imported", "named");
  assert.equal(status, "imported");
  assert.equal(fs.existsSync(path.join(root, DEFAULT_RECORD)), false, "The import brings no default Session.");
  const before = snapshot(root),
    cli = (...args) => [args.join(" "), () => runCommand([args[0], root, ...args.slice(1)])],
    mcp = (name, args = {}) => [name, tool(name, { project_root: root, ...args })];
  const rows = [
    [...cli("status"), "session_selection_unresolved DEFAULT_SESSION_ABSENT"],
    [...cli("doctor"), "session_selection_unresolved DEFAULT_SESSION_ABSENT"],
    [...cli("session-list"), "partial"],
    [...cli("resume"), "refused INVALID_CANON", "wrong"],
    [...cli("init"), "refused INVALID_CANON", "wrong"],
    [...cli("conversation-enter"), "refused INVALID_CANON", "wrong"],
    [...cli("compact-status"), "refused INVALID_CANON", "wrong"],
    [...cli("checkpoint-basis"), "refused INVALID_CANON", "wrong"],
    [...cli("world-index"), "refused INVALID_CANON", "wrong"],
    [...cli("project-export", "--destination", path.join(path.dirname(root), "again")), "refused ENOENT", "wrong"],
    [...cli("session-create", "--purpose", "A third line of work"), "refused INVALID_SESSION_CANON", "wrong"],
    [...mcp("lode_project_status"), "session_selection_unresolved DEFAULT_SESSION_ABSENT"],
    [...mcp("lode_conversation_enter"), "refused INVALID_CANON", "wrong"],
    [...mcp("lode_project_initialize_or_resume"), "refused INVALID_CANON", "wrong"],
    [...mcp("lode_session_create", { purpose: "A third line of work" }), "refused INVALID_SESSION_CANON", "wrong"],
  ];
  const seen = [];
  for (const [what, call] of rows) seen.push([what, await answer(call)]);
  assert.deepEqual(
    seen,
    rows.map(([what, , expected]) => [what, expected]),
  );
  assert.deepEqual(snapshot(root), before, "None of these wrote anything.");
});

test("a Project imported from a named Session: what a person reads when resume names no Session", async (t) => {
  const { take } = await source(t),
    { root } = take("imported", "named"),
    run = spawnSync(process.execPath, [path.join(pluginRoot, "scripts/lode.mjs"), "resume", root], { encoding: "utf8", windowsHide: true }),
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

test("a Project imported from a named Session: a memory item without a Session goes to a file no Session has (wrong)", async (t) => {
  const { named, take } = await source(t),
    { root } = take("imported", "named"),
    ownerless = path.join(root, ".lode/sessions/memory.md"),
    memory = (action, ...args) => runCommand(["memory", action, root, ...args]);
  await memory("add", "--text", "Kept nowhere", "--basis", "none");
  assert.match(fs.readFileSync(ownerless, "utf8"), /Kept nowhere/);
  assert.equal((await memory("list")).items.length, 1);
  assert.equal((await memory("list", ...named)).items.length, 0);
  await memory("remove", "--id", "m1");
  assert.equal((await memory("list")).items.length, 0);
  await memory("add", "--text", "Kept with the Session", "--basis", "none", ...named);
  assert.match(fs.readFileSync(path.join(root, ".lode/sessions/by-id", named[1], "memory.md"), "utf8"), /Kept with the Session/);
});

test("a second bundle gives an imported Project no default Session; the default Session's bundle first does", async (t) => {
  const { named, take } = await source(t);
  const { root } = take("named-first", "named");
  assert.equal(take("named-first", "default").status, "selected-session-imported");
  assert.equal(fs.existsSync(path.join(root, DEFAULT_RECORD)), false);
  assert.equal(await answer(() => runCommand(["resume", root])), "refused INVALID_CANON");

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
