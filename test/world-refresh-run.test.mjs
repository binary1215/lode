import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { initializeProject, inspectProject } from "../scripts/lib/session/lode-core.mjs";
import { buildWorldModel, readWorldModel } from "../scripts/lib/world/world-model.mjs";
import { refreshWorldModel } from "../scripts/lib/world/incremental-refresh.mjs";
import { boundedRefreshAnswer, inspectWorldRefresh, startWorldRefresh, WORLD_REFRESH_ANSWER_CHARACTERS } from "../scripts/lib/runtime/world-refresh-run.mjs";
import { dispatch } from "../scripts/mcp-server.mjs";

const pluginRoot = path.resolve(import.meta.dirname, "..");
const LONG = 600_000;

function project(t) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "lode-refresh-run-")));
  const saved = Object.fromEntries(["LODE_AGENT_OPERATIONAL_STATE_ROOT", "HEAD_AGENT_OPERATIONAL_STATE_ROOT"].map((name) => [name, process.env[name]]));
  for (const name of Object.keys(saved)) process.env[name] = path.join(base, "operational");
  t.after(() => {
    for (const [name, value] of Object.entries(saved))
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });
  const root = path.join(base, "it's a 프로젝트 (v2)");
  fs.mkdirSync(root);
  initializeProject({ root, pluginRoot, runtimes: ["codex", "claude", "opencode"] });
  const source = path.join(root, "kept.py");
  fs.writeFileSync(source, "def kept_value():\n    return 1\n");
  fs.writeFileSync(path.join(root, "other.py"), "def other_value():\n    return 1\n");
  return {
    base,
    root,
    source,
    store: path.join(root, inspectProject(root).storage.directory),
    clearLocalState: () => fs.rmSync(path.join(base, "operational"), { recursive: true, maxRetries: 20, retryDelay: 100 }),
    edit: (value) => fs.writeFileSync(source, `def kept_value():\n    return ${value}\n`),
  };
}

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
async function until(check, what) {
  for (const end = Date.now() + LONG; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 10))) {
    const value = await check();
    if (value) return value;
  }
  throw new Error(`Never seen: ${what}`);
}
const lockOwner = (f) => {
  try {
    return JSON.parse(fs.readFileSync(path.join(f.store, "refresh/writer.lock/owner.json"), "utf8")).pid;
  } catch {
    return null;
  }
};

// Starts what `start` starts so that its refresh stops right after it took the writer lock,
// where it loads the code of the refresh. It goes on when the file is removed, or when the
// process that started it is gone, so a test that fails leaves nothing waiting. The refresh
// gets this through NODE_OPTIONS: startWorldRefresh hands its own environment on unchanged.
function held(f, start) {
  const file = path.join(f.base, "hold"),
    before = process.env.NODE_OPTIONS,
    code = `import fs from "node:fs";
      import { registerHooks } from "node:module";
      const parent = process.ppid, pause = new Int32Array(new SharedArrayBuffer(4));
      const wanted = () => { try { return process.kill(parent, 0); } catch { return false; } };
      registerHooks({ resolve(name, context, next) {
        if (name === "../world/incremental-refresh.mjs" && context.parentURL.endsWith("/world-refresh-run.mjs"))
          while (fs.existsSync(${JSON.stringify(file)}) && wanted()) Atomics.wait(pause, 0, 0, 20);
        return next(name, context);
      } });`;
  fs.writeFileSync(file, "");
  process.env.NODE_OPTIONS = `${before ?? ""} --import data:text/javascript,${encodeURIComponent(code)}`;
  try {
    return { started: start(), release: () => fs.rmSync(file) };
  } finally {
    if (before === undefined) delete process.env.NODE_OPTIONS;
    else process.env.NODE_OPTIONS = before;
  }
}

// What the command answers on this tree; the store is put back as it was before it.
async function commandThenBack(f, options = {}) {
  const copy = path.join(f.base, "store");
  fs.cpSync(f.store, copy, { recursive: true });
  const command = await refreshWorldModel({ root: f.root, triggerKind: "manual", ...options });
  fs.rmSync(f.store, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  fs.cpSync(copy, f.store, { recursive: true });
  return command;
}

test("a refresh from a conversation gives the receipt of the command, and builds the World when there is none", async (t) => {
  const f = project(t);
  await assert.rejects(startWorldRefresh({ root: f.root, waitMs: LONG, expectedChangedPaths: ["kept.py"] }), { code: "WORLD_MODEL_NOT_BUILT" });
  const refused = await inspectWorldRefresh({ root: f.root });
  assert.equal(refused.status, "not-built");
  assert.equal(refused.lastRun.status, "failed");
  assert.equal(refused.lastRun.outcome.reasonCode, "WORLD_MODEL_NOT_BUILT");

  const built = await startWorldRefresh({ root: f.root, waitMs: LONG });
  assert.equal(built.status, "rebuilt");
  assert.equal(built.receipt, null);
  assert.equal(built.worldModel.worldModelId, (await readWorldModel({ root: f.root })).snapshot.worldModelId);
  assert.equal((await inspectWorldRefresh({ root: f.root })).lastRun.outcome.status, "rebuilt");

  f.edit(2);
  const command = await commandThenBack(f, { expectedChangedPaths: ["kept.py"] });
  const answer = await startWorldRefresh({ root: f.root, waitMs: LONG, expectedChangedPaths: ["kept.py"] });
  assert.equal(answer.status, "refreshed");
  assert.deepEqual(answer.receipt, command.receipt);
  assert.deepEqual(answer.worldModel, command.worldModel);
  assert.equal(answer.files.analyzed, 1);

  assert.equal((await startWorldRefresh({ root: f.root, waitMs: LONG })).status, "unchanged");
  await assert.rejects(startWorldRefresh({ root: f.root, waitMs: LONG, expectedChangedPaths: ["other.py"] }), { code: "REFRESH_CHANGE_EXPECTATION_MISMATCH" });
  const after = await inspectWorldRefresh({ root: f.root });
  assert.equal(after.status, "current");
  assert.equal(after.lastRun.outcome.reasonCode, "REFRESH_CHANGE_EXPECTATION_MISMATCH");
  // A later refresh by the command makes that answer old news.
  await refreshWorldModel({ root: f.root, triggerKind: "manual" });
  assert.equal((await inspectWorldRefresh({ root: f.root })).lastRun, undefined);
});

test("a finished refresh stays finished and its answer short, however many files changed", async (t) => {
  const f = project(t);
  await buildWorldModel({ root: f.root });
  // A result that waits for review: the refresh has to say so, however long its receipt is.
  const stateFile = path.join(f.store, "sessions/current.json"),
    pendingReview = { runId: "run-waiting", wholePlanId: `whole-plan-${"a".repeat(24)}`, resultPacketId: `result-packet-${"b".repeat(24)}` };
  fs.writeFileSync(stateFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(stateFile, "utf8")), pendingReview }));
  const folder = path.join(f.root, "a-folder-with-a-long-name-for-많은-files");
  fs.mkdirSync(folder);
  let total = 0;
  const refreshWith = async (added) => {
    for (const end = total + added; total < end; total += 1)
      fs.writeFileSync(path.join(folder, `a-document-whose-name-makes-a-long-path-${String(total).padStart(40, "0")}.md`), "x\n");
    const answer = await startWorldRefresh({ root: f.root, waitMs: LONG });
    assert.equal(answer.status, "refreshed");
    assert.equal(answer.receipt.executionDrift.requiredHeadAction, "review-result-against-recorded-contract-and-current-drift");
    assert.deepEqual(answer.leftOut.changedPaths, { added, changed: 0, removed: 0 });
    assert.match(answer.nextStep, new RegExp(`incremental_refresh_receipt.*world-refresh-read <project> --receipt ${answer.leftOut.refreshReceiptId}`));
    assert.ok(JSON.stringify(answer).length <= WORLD_REFRESH_ANSWER_CHARACTERS);
    return answer;
  };
  const { receipt: shown, leftOut } = await refreshWith(1_000);
  const status = await inspectWorldRefresh({ root: f.root });
  assert.equal(status.status, "current");
  assert.equal(status.lastRun.status, "finished");
  assert.deepEqual(status.receipt, shown);
  assert.deepEqual(status.leftOut, leftOut);
  // The call it names, made as returned with the Project it leaves to the caller, reads this receipt whole.
  const { tool, arguments: given } = leftOut.readAloneWith,
    params = { name: tool, arguments: { ...given, project_root: f.root } },
    { result } = await dispatch({ jsonrpc: "2.0", id: 1, method: "tools/call", params });
  assert.equal(result.isError, undefined, JSON.stringify(result.content));
  const { receipt } = result.structuredContent;
  assert.equal(receipt.refreshReceiptId, leftOut.refreshReceiptId);
  assert.equal(receipt.observedChanges.added.length, 1_000);
  assert.deepEqual({ ...shown, observedChanges: receipt.observedChanges }, receipt);
  assert.equal(JSON.stringify(receipt).length, leftOut.receiptCharacters);
  // Its receipt is longer than one megabyte.
  assert.ok((await refreshWith(10_000)).leftOut.receiptCharacters > 1024 * 1024);
});

test("an answer of 64 Ki characters keeps its paths and one more character leaves them out", () => {
  const answer = (path) => ({ status: "refreshed", receipt: { refreshReceiptId: "one", observedChanges: { added: [path], changed: [], removed: [] } } });
  const fits = answer("가".repeat(WORLD_REFRESH_ANSWER_CHARACTERS - JSON.stringify(answer("")).length));
  assert.equal(boundedRefreshAnswer(fits), fits);
  const long = answer(`${fits.receipt.observedChanges.added[0]}가`),
    { action, ...leftOut } = boundedRefreshAnswer(long).leftOut;
  assert.equal(WORLD_REFRESH_ANSWER_CHARACTERS, 65_536);
  assert.deepEqual(boundedRefreshAnswer(long).receipt, { refreshReceiptId: "one" });
  assert.deepEqual(leftOut, {
    limitCharacters: 65_536,
    readAloneWith: { tool: "lode_projection", arguments: { action: "incremental_refresh_receipt", refresh_receipt_id: "one" } },
    refreshReceiptId: "one",
    receiptCharacters: JSON.stringify(long.receipt).length,
    changedPaths: { added: 1, changed: 0, removed: 0 },
  });
  assert.match(action, /incremental_refresh_receipt.*world-refresh-read <project> --receipt one/);
});

test("a refresh that takes longer than the wait is running, never done, and its end can be read afterwards", async (t) => {
  const f = project(t);
  await buildWorldModel({ root: f.root });
  f.edit(3);
  const command = await commandThenBack(f);
  const first = held(f, () => startWorldRefresh({ root: f.root, waitMs: 1 })),
    started = await first.started;
  assert.equal(started.status, "running");
  assert.equal(started.receipt, null);
  assert.match(started.nextStep, /not done.*incremental_refresh_status/);
  const pid = await until(() => lockOwner(f), "the writer lock");
  assert.equal((await inspectWorldRefresh({ root: f.root })).status, "running");
  await assert.rejects(startWorldRefresh({ root: f.root, waitMs: LONG }), {
    code: "REFRESH_WRITER_BUSY",
    message: /incremental_refresh_status/,
  });
  first.release();
  await until(() => !alive(pid), "the end of the refresh");
  const ended = await inspectWorldRefresh({ root: f.root });
  assert.equal(ended.status, "current");
  assert.equal(ended.lastRun.status, "finished");
  assert.equal(ended.lastRun.outcome.refreshReceiptId, ended.receipt.refreshReceiptId);
  assert.deepEqual(ended.receipt, command.receipt);
});

test("a refresh whose process ended says so, leaves the World as it was, and the next one works", async (t) => {
  const f = project(t);
  const { snapshot } = await buildWorldModel({ root: f.root });
  f.edit(4);
  const lastRun = async () => (await inspectWorldRefresh({ root: f.root })).lastRun,
    failOnce = () =>
      assert.rejects(startWorldRefresh({ root: f.root, waitMs: LONG, expectedChangedPaths: ["other.py"] }), { code: "REFRESH_CHANGE_EXPECTATION_MISMATCH" });
  await failOnce();
  assert.equal((await lastRun()).status, "failed");
  let child;
  const { started: interrupted, release } = held(f, () => startWorldRefresh({ root: f.root, waitMs: LONG, onProcess: (event) => (child = event.pid) }));
  const refusal = assert.rejects(interrupted, { code: "WORLD_REFRESH_PROCESS_ENDED" });
  await until(() => lockOwner(f), "the writer lock");
  process.kill(child, "SIGKILL");
  await refusal;
  release();
  const left = await inspectWorldRefresh({ root: f.root });
  assert.equal(left.status, "not-refreshed");
  assert.equal(left.currentWorldModelId, snapshot.worldModelId);
  assert.equal(left.lastRun.status, "ended-without-receipt");
  assert.equal(left.lastRun.outcome, null);
  // Told by the lock in the Project, not by this computer's own record.
  f.clearLocalState();
  assert.equal((await lastRun()).status, "ended-without-receipt");
  // The same lock under another computer's name, whether its process number is alive here or not.
  const ownerFile = path.join(f.store, "refresh/writer.lock/owner.json"),
    owner = fs.readFileSync(ownerFile, "utf8");
  for (const pid of [process.pid, JSON.parse(owner).pid]) {
    fs.writeFileSync(ownerFile, JSON.stringify({ ...JSON.parse(owner), hostIdentity: "0".repeat(16), pid }));
    const elsewhere = await inspectWorldRefresh({ root: f.root });
    assert.equal(elsewhere.status, "not-refreshed");
    assert.equal(elsewhere.lastRun.status, "held-under-another-computer-name");
    assert.match(elsewhere.lastRun.summary, /another computer took it, or this one was renamed.*cannot be seen from here/);
    await assert.rejects(startWorldRefresh({ root: f.root, waitMs: LONG }), {
      code: "REFRESH_WRITER_BUSY",
      message: /another or unverified computer\. .*incremental_refresh_status\) says what is known about it\.$/,
    });
  }
  // What the document tells a user to do with such a lock.
  fs.rmSync(path.dirname(ownerFile), { recursive: true });
  await failOnce();
  assert.equal((await lastRun()).status, "failed");
  f.clearLocalState();
  assert.equal(await lastRun(), undefined);
  // The interrupted lock itself: the next refresh takes it over.
  fs.mkdirSync(path.dirname(ownerFile));
  fs.writeFileSync(ownerFile, owner);
  assert.equal((await startWorldRefresh({ root: f.root, waitMs: LONG })).status, "refreshed");
  assert.equal((await lastRun()).status, "finished");
  f.clearLocalState();
  assert.equal(await lastRun(), undefined);
});

test("the end of the server ends the refresh on Windows and leaves it running elsewhere", async (t) => {
  const f = project(t);
  await buildWorldModel({ root: f.root });
  f.edit(5);
  const module = pathToFileURL(path.join(pluginRoot, "scripts/lib/runtime/world-refresh-run.mjs")).href;
  const { started: server } = held(f, () =>
    spawn(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `const { startWorldRefresh } = await import(${JSON.stringify(module)}); await startWorldRefresh({ root: ${JSON.stringify(f.root)} });`,
      ],
      { stdio: "ignore" },
    ),
  );
  const pid = await until(() => lockOwner(f), "the writer lock");
  server.kill("SIGKILL");
  await until(() => !alive(pid), "the end of the refresh");
  const { lastRun } = await inspectWorldRefresh({ root: f.root });
  assert.equal(lastRun.status, process.platform === "win32" ? "ended-without-receipt" : "finished");
});
