import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { initializeProject, inspectProject } from "../scripts/lib/head-core.mjs";
import {
  buildRefreshTriggerBatch,
  createFileSystemRefreshWatcher,
  DebouncedRefreshTriggerQueue,
  runFileSystemRefreshWatcher,
  verifyRefreshTriggerBatch,
} from "../scripts/lib/world/refresh-trigger.mjs";
import { sha256Hex } from "../scripts/lib/core/digest.mjs";
import { canonicalJson } from "../scripts/lib/core/canonical-json.mjs";
import { withRefreshWriterLease } from "../scripts/lib/world/refresh-writer-lease.mjs";
import { buildRepositoryScanInput, scanRepositoryReference, sourceTreeSignature } from "../scripts/lib/world/repository-scan.mjs";
import { buildWorldModel, inspectWorldModel } from "../scripts/lib/world/world-model.mjs";
import { assertOwnFsWatch } from "./helpers/own-fs-watch.mjs";

const pluginRoot = path.resolve(import.meta.dirname, "..");

function projectWithSource(t) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "lode-refresh-watcher-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
  initializeProject({ root, pluginRoot, runtimes: ["codex"] });
  fs.mkdirSync(path.join(root, "src"));
  fs.writeFileSync(path.join(root, "src", "watched.mjs"), "export const watched = 1;\n");
  const { project, storage } = inspectProject(root);
  return { root, projectId: project.projectId, storage };
}

const storedFiles = (root) => fs.readdirSync(path.join(root, ".lode"), { recursive: true }).length;

// `tell` says what was seen until then, for a wait that runs out of time.
async function until(what, condition, step = () => {}, tell = () => "") {
  for (const end = Date.now() + 30_000; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 100))) {
    if (await condition()) return;
    step();
  }
  assert.fail(`Not reached in time: ${what}\n${tell()}`);
}

// Holds the writer lock, once the watcher under test is not itself holding it.
async function whileWriterIsBusy(lease, action) {
  let held = false;
  await until("the writer lock", async () => {
    try {
      await withRefreshWriterLease(lease, () => {
        held = true;
        return action();
      });
      return true;
    } catch (error) {
      if (held || error.code !== "REFRESH_WRITER_BUSY") throw error;
      return false;
    }
  });
}

async function inTime(what, promise, tell = () => "") {
  let timer;
  const late = new Promise((_, reject) => (timer = setTimeout(() => reject(new Error(`Not reached in time: ${what}\n${tell()}`)), 60_000)));
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

// A watcher that hears only what the test reports.
function reportedWatcher(create) {
  const watch = fs.watch;
  let report;
  fs.watch = (_folder, _options, listener) => {
    report = listener;
    return Object.assign(new EventEmitter(), { close() {} });
  };
  try {
    return { made: create(), report: (name, kind = "change") => report(kind, name) };
  } finally {
    fs.watch = watch;
  }
}

// Runs the watcher the command runs, with its stop signal, its fs.watch handle and its queue in the test's hands.
function startWatcher(t, root, options = {}) {
  assertOwnFsWatch();
  const notices = [],
    before = new Set(process.listeners("SIGINT")),
    watch = fs.watch,
    schedule = DebouncedRefreshTriggerQueue.prototype.schedule;
  let handle, queue;
  fs.watch = (...args) => (handle = watch(...args));
  DebouncedRefreshTriggerQueue.prototype.schedule = function (...args) {
    queue = this;
    return schedule.apply(this, args);
  };
  t.after(() => (DebouncedRefreshTriggerQueue.prototype.schedule = schedule));
  let running;
  try {
    running = runFileSystemRefreshWatcher({ root, debounceMs: 25, ...options, onNotice: (notice) => notices.push(notice) });
  } finally {
    fs.watch = watch;
  }
  const [stop] = process.listeners("SIGINT").filter((listener) => !before.has(listener));
  let ended = false;
  void running.then(
    () => (ended = true),
    () => (ended = true),
  );
  t.after(async () => {
    if (!ended) stop();
    await running.catch(() => {});
  });
  const tell = () => JSON.stringify({ ended, notices, queue: queue?.status() ?? null });
  return { notices, running, stop, handle, tell, queue: () => queue, ended: () => ended, kinds: () => notices.map((notice) => notice.kind) };
}

test("the watcher goes on after a busy writer and after a refresh that failed", async (t) => {
  const { root, projectId, storage } = projectWithSource(t);
  const source = path.join(root, "src", "watched.mjs");
  let edits = 1;
  const edit = () => fs.writeFileSync(source, `export const watched = ${(edits += 1)};\n`);
  const watcher = startWatcher(t, root);

  // There is no World to refresh yet.
  await until("a failed refresh", () => watcher.kinds().includes("refresh-failed"), edit, watcher.tell);
  assert.deepEqual(watcher.kinds().slice(0, 2), ["no-world", "refresh-failed"]);
  assert.equal(watcher.notices[1].code, "WORLD_MODEL_NOT_BUILT");
  await until("a World", async () =>
    buildWorldModel({ root, persist: true }).then(
      () => true,
      (error) => {
        if (error.code !== "REFRESH_WRITER_BUSY") throw error;
        return false;
      },
    ),
  );
  const current = async () => (await inspectWorldModel({ root })).status === "current";
  edit();
  await until("the change after the failure", current);

  await whileWriterIsBusy({ projectRoot: root, projectId, storage }, async () => {
    const seen = watcher.kinds().filter((kind) => kind === "writer-busy").length;
    edit();
    await until("a busy writer that is asked again", () => watcher.queue()?.consecutiveBusyRetries >= 2);
    assert.equal(watcher.kinds().filter((kind) => kind === "writer-busy").length - seen, 1, "named once");
    assert.equal(watcher.ended(), false);
  });
  await until("the change the busy writer turned away, with no new edit", current);

  watcher.stop();
  const summary = await inTime("the stop", watcher.running);
  assert.equal(summary.signal, "SIGINT");
  assert.equal(summary.status, "stopped-with-errors");
  assert.ok(summary.deliveryCount >= 2);
  assert.ok(summary.queue.totalBusyRetries >= 2);
  assert.deepEqual([...new Set(summary.errors.map((error) => error.code))], ["WORLD_MODEL_NOT_BUILT"]);
});

test("one edit does not start refresh after refresh, whatever the Project holds and however small the event limit is", async (t) => {
  const anotherSpelling = (root) => fs.renameSync(path.join(root, ".lode"), path.join(root, ".Lode"));
  const noTextFile = (root) => fs.rmSync(path.join(root, "src"), { recursive: true });
  const cases = [
    { name: "a World" },
    { name: "an event limit of one", maxEvents: 1 },
    { name: "no World", world: false },
    { name: "no World and an event limit of one", world: false, maxEvents: 1 },
    { name: "a World read from no text file", prepare: noTextFile, file: "data.bin", files: 0 },
    ...(process.platform === "win32" ? [{ name: "a storage folder spelled otherwise", prepare: anotherSpelling }] : []),
  ];
  for (const { name, maxEvents = 1024, world = true, prepare = () => {}, file = "src/watched.mjs", files = 1 } of cases) {
    const { root } = projectWithSource(t);
    prepare(root);
    if (world) assert.equal((await buildWorldModel({ root, persist: true })).snapshot.files.length, files, name);
    const watcher = startWatcher(t, root, { maxEvents });
    const attempts = () => (watcher.queue()?.totalDeliveredBatches ?? 0) + watcher.kinds().filter((kind) => kind !== "no-world").length;
    assert.deepEqual(watcher.kinds(), world ? [] : ["no-world"], name);
    let edits = 1;
    await until(
      `${name}: the refresh of an edit`,
      () => attempts() > 0,
      () => fs.writeFileSync(path.join(root, file), `export const watched = ${(edits += 1)};\n`),
      watcher.tell,
    );
    let seen = -1,
      since = 0,
      stored;
    await until(`${name}: five seconds without a refresh`, () => {
      if (attempts() !== seen) [seen, since, stored] = [attempts(), Date.now(), storedFiles(root)];
      return Date.now() - since > 5000;
    });
    assert.equal(storedFiles(root), stored, `${name}: an idle Project does not grow`);
    watcher.stop();
    const summary = await inTime("the stop", watcher.running);
    assert.equal(summary.status, world ? "stopped" : "stopped-with-errors", name);
    assert.equal(summary.deliveryCount + summary.errorCount, seen, `${name}: nothing was left to do`);
  }
});

test("a change reported without a name starts a refresh only when the source files have changed", async (t) => {
  const { root } = projectWithSource(t);
  await buildWorldModel({ root, persist: true });
  const { made: watcher, report } = reportedWatcher(() => createFileSystemRefreshWatcher({ root, debounceMs: 60_000, maxEvents: 2, armAttemptLimit: 0 }));
  t.after(() => watcher.close({ flush: false }));
  const source = path.join(root, "src", "watched.mjs");
  const after = async (...names) => {
    for (const name of names) report(name);
    return (await watcher.queue.flush())?.status ?? "nothing done";
  };
  assert.equal(await after(null), "nothing done");
  // Many such reports cost one look at the tree.
  const { readdirSync } = fs;
  let looks = 0;
  fs.readdirSync = (folder, ...rest) => {
    if (folder === root) looks += 1;
    return readdirSync(folder, ...rest);
  };
  assert.equal(await after(...Array(50).fill(null)), "nothing done");
  fs.readdirSync = readdirSync;
  assert.equal(looks, 1);
  fs.writeFileSync(source, "export const watched = 2;\n");
  assert.equal(await after("src/watched.mjs"), "refreshed");
  // What the refresh wrote itself, named or not, also when there is no room for it.
  const own = ".lode/world-model/current.json";
  assert.equal(await after(null), "nothing done");
  assert.equal(await after(own, null), "nothing done");
  assert.equal(await after(own, own, own, null), "nothing done");
  fs.writeFileSync(source, "export const watched = 3;\n");
  assert.equal(await after(null), "refreshed");
  fs.writeFileSync(source, "export const watched = 4;\n");
  assert.equal(await after(own, own, "src/watched.mjs"), "refreshed", "a name there was no room for");
  fs.writeFileSync(path.join(root, "src", "added.mjs"), "export const added = 1;\n");
  assert.equal(await after(null), "refreshed");
  fs.rmSync(path.join(root, "src", "added.mjs"));
  assert.equal(await after(null), "refreshed");
  assert.equal(await after(null), "nothing done");
  fs.utimesSync(source, 1_700_000_000, 1_700_000_000);
  assert.equal(await after(null), "unchanged", "another time, the same content");
  assert.equal(await after(null), "nothing done", "and that only once");
  // A time in whole seconds, just written: another edit in the same tick could not be seen.
  const tick = Math.floor(Date.now() / 1000) + 2;
  fs.utimesSync(source, tick, tick);
  assert.equal(await after(null), "unchanged");
  assert.equal(await after(null), "unchanged", "it is looked at again");
  await until("the end of that tick", async () => (await after(null)) === "nothing done");
  assert.equal(await after("src/watched.mjs"), "unchanged", "a named change is always looked at");
  // A name that is no path of the Project says no more than that something changed.
  assert.equal(await after("../elsewhere.mjs"), "nothing done");
  await watcher.close();
  for (const late of [null, "src/watched.mjs", "../elsewhere.mjs"]) report(late);
  assert.equal(watcher.status().bufferedEventCount, 0, "what comes after the end is passed over");
});

test("a folder the scan leaves out is left out in any spelling, and an older batch that names one stays readable", (t) => {
  const { projectId, storage } = projectWithSource(t);
  const hint = (name) => ({ kind: "path-hint", operation: "change", path: name, evidenceId: null });
  const build = (names) => buildRefreshTriggerBatch({ projectId, sourceKind: "filesystem", events: names.map(hint) }, storage);
  const batch = build(["Build/out.mjs", "src/Node_Modules/x.mjs", "src/Builder/x.mjs"]);
  assert.deepEqual(
    batch.events.map((event) => event.path),
    ["src/Builder/x.mjs"],
  );
  assert.deepEqual(batch.eventSummary.discardedReasons, [{ reason: "excluded-or-managed-path", count: 2 }]);

  const { triggerBatchId, triggerBatchHash, ...older } = structuredClone(build(["src/Builder/x.mjs"]));
  older.events[0].path = "Build/out.mjs";
  const hash = sha256Hex(canonicalJson(older));
  const stored = { ...older, triggerBatchId: `refresh-trigger-batch-${hash.slice(0, 24)}`, triggerBatchHash: hash };
  assert.equal(verifyRefreshTriggerBatch(stored), stored);
});

test("the storage folder's own files are left out under the spelling the system gives, also when it changes meanwhile", async (t) => {
  const { root } = projectWithSource(t);
  await buildWorldModel({ root, persist: true });
  // Stands in for a system that ignores case, so that every system runs this.
  const { native } = fs.realpathSync;
  let spelling = ".lode";
  fs.realpathSync.native = (name, ...rest) => (path.basename(name) === ".lode" ? path.join(path.dirname(name), spelling) : native(name, ...rest));
  t.after(() => (fs.realpathSync.native = native));
  const { made: watcher, report } = reportedWatcher(() => createFileSystemRefreshWatcher({ root, debounceMs: 60_000, armAttemptLimit: 0 }));
  t.after(() => watcher.close({ flush: false }));
  const after = async (name) => {
    report(name);
    return (await watcher.queue.flush())?.status ?? "nothing done";
  };
  assert.equal(await after(".Lode/a.json"), "unchanged", "another folder of the Project");
  spelling = ".Lode";
  assert.equal(await after(".Lode/a.json"), "nothing done");
  assert.equal(await after(".Lode"), "nothing done");
  assert.equal(await after(".LODE/a.json"), "unchanged");
});

test("sources that cannot be looked at are told once, also when it is so from the start", async (t) => {
  const { root } = projectWithSource(t);
  await buildWorldModel({ root, persist: true });
  const scope = path.join(root, ".lode", "context", "repository-source-scope.json");
  fs.mkdirSync(path.dirname(scope), { recursive: true });
  fs.writeFileSync(scope, "{");
  const { made: watcher, report } = reportedWatcher(() => createFileSystemRefreshWatcher({ root, debounceMs: 60_000, armAttemptLimit: 0 }));
  t.after(() => watcher.close({ flush: false }));
  report(null);
  await assert.rejects(watcher.queue.flush());
  report(null);
  assert.equal(await watcher.queue.flush(), null);
});

test("a look at the sources ends where the scan does", (t) => {
  const { root, storage } = projectWithSource(t);
  const tree = { projectRoot: root, managedRootFiles: [".lode"], storage };
  const scan = (limits) => scanRepositoryReference(buildRepositoryScanInput(tree), { limits });
  const look = (limits) => sourceTreeSignature({ ...tree, limits });
  const maxFiles = scan().files.length;
  for (const read of [scan, look]) {
    read({ maxFiles });
    assert.throws(() => read({ maxFiles: maxFiles - 1 }), { code: "REPOSITORY_SCAN_FILE_LIMIT" });
  }
});

test("after a refresh that failed, a change without a name is looked at only when the source files have changed", async (t) => {
  const { root, projectId, storage } = projectWithSource(t);
  const { made: watcher, report } = reportedWatcher(() => createFileSystemRefreshWatcher({ root, debounceMs: 60_000, armAttemptLimit: 0 }));
  t.after(() => watcher.close({ flush: false }));
  const flush = (name) => {
    report(name);
    return watcher.queue.flush();
  };
  const edit = (value) => fs.writeFileSync(path.join(root, "src", "watched.mjs"), `export const watched = ${value};\n`);
  const noWorld = { code: "WORLD_MODEL_NOT_BUILT" };
  assert.equal(await flush(null), null, "nothing has changed since the start");
  await assert.rejects(flush("src/watched.mjs"), noWorld);
  assert.equal(await flush(null), null, "what the attempt itself wrote");
  edit(22);
  await assert.rejects(flush(null), noWorld);
  assert.equal(await flush(null), null);
  await buildWorldModel({ root, persist: true });
  edit(333);
  assert.equal((await flush(null)).status, "refreshed", "the cause is gone");

  // Settings the scan cannot read fail the refresh; that is no reason to try without end.
  const scope = path.join(root, ".lode", "context", "repository-source-scope.json");
  fs.mkdirSync(path.dirname(scope), { recursive: true });
  fs.writeFileSync(scope, "{");
  await assert.rejects(flush(null));
  assert.equal(await flush(null), null);
  fs.rmSync(scope);

  // A busy writer turned a change without a name away: it is still due, and a failure ends that.
  edit(4444);
  await whileWriterIsBusy({ projectRoot: root, projectId, storage }, () => assert.rejects(flush(null), { code: "REFRESH_WRITER_BUSY" }));
  assert.equal((await watcher.queue.flush()).status, "refreshed");
  fs.rmSync(path.join(root, ".lode", "world-model"), { recursive: true });
  edit(55555);
  await whileWriterIsBusy({ projectRoot: root, projectId, storage }, () => assert.rejects(flush(null), { code: "REFRESH_WRITER_BUSY" }));
  await assert.rejects(watcher.queue.flush(), noWorld);
  assert.equal(await flush(null), null, "the writer is no longer busy, and nothing has changed");
  report(null);
  assert.equal((await watcher.close()).closed, true, "a stop has nothing left to do");
});

test("a source file written in the running tick of a coarse clock is not settled, and one dated later is", (t) => {
  const { root, storage } = projectWithSource(t);
  const source = path.join(root, "src", "watched.mjs");
  const look = (seconds) => {
    fs.utimesSync(source, seconds, seconds);
    return sourceTreeSignature({ projectRoot: root, managedRootFiles: [".lode"], storage }).settled;
  };
  const now = Math.floor(Date.now() / 1000);
  assert.equal(look(now), false);
  assert.equal(look(now - 60), true);
  assert.equal(look(now + 3600), true, "a date in the future never settles by waiting");
});

test("the watcher ends when the file watcher itself breaks", async (t) => {
  const { root } = projectWithSource(t);
  const watcher = startWatcher(t, root);
  watcher.handle.emit("error", Object.assign(new Error("no more events"), { code: "EPERM" }));
  const summary = await inTime("the end", watcher.running);
  assert.equal(summary.signal, "WATCHER_ERROR");
  assert.equal(summary.status, "stopped-with-errors");
  assert.deepEqual(watcher.notices, [{ kind: "no-world" }, { kind: "watcher-ended", code: "EPERM", message: "no more events" }]);
});

test("a file that vanishes while node looks at the folders is a change, not the end", async (t) => {
  const { root } = projectWithSource(t);
  await buildWorldModel({ root, persist: true });
  // Node reports this on Linux only. The event is given by hand, so that every system runs what follows it.
  const watcher = startWatcher(t, root);
  const gone = (file, code = "ENOENT") => Object.assign(new Error(`${code}: ${file}`), { code, path: file });
  watcher.handle.emit("error", gone(path.join(root, ".lode", "refresh", "writer.lock")));
  watcher.handle.emit("error", gone(path.join(root, "src", "watched.mjs"), "ENOTDIR"));
  assert.ok(watcher.queue().timer, "a look at the sources is due");
  assert.deepEqual(watcher.kinds(), []);
  let edits = 1;
  await until(
    "the refresh of an edit after it",
    () => watcher.queue().totalDeliveredBatches > 0,
    () => fs.writeFileSync(path.join(root, "src", "watched.mjs"), `export const watched = ${(edits += 1)};\n`),
    watcher.tell,
  );
  assert.equal(watcher.ended(), false);
  // The watched folder itself, a place beside it, and what is wrong with a file that is there, still end it.
  for (const error of [gone(root), gone(`${root}-beside`), gone(path.join(root, "src"), "ENOSPC"), gone(undefined)]) {
    const other = startWatcher(t, root);
    other.handle.emit("error", error);
    const summary = await inTime("the end", other.running, other.tell);
    assert.deepEqual(
      summary.errors.map(({ code }) => code),
      [error.code],
    );
  }
});

test("the watcher ends once when the Project folder is gone", async (t) => {
  // Windows names the removed folder itself, over and over; elsewhere the files in it are named.
  for (const reported of ["the folder", "a file in it", "both"]) {
    const { root } = projectWithSource(t);
    const notices = [];
    const { made: running, report } = reportedWatcher(() =>
      runFileSystemRefreshWatcher({ root, debounceMs: 25, armAttemptLimit: 0, onNotice: (notice) => notices.push(notice) }),
    );
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    for (let count = 0; count < 1000; count += 1) {
      if (["a file in it", "both"].includes(reported)) report("src/watched.mjs", "rename");
      if (["the folder", "both"].includes(reported)) report(path.toNamespacedPath(root), "rename");
    }
    const summary = await inTime(`the end after ${reported}`, running);
    assert.equal(summary.signal, "WATCHER_ERROR");
    assert.equal(summary.errorCount, 1);
    assert.deepEqual(
      notices.map(({ kind, code }) => [kind, code]),
      [
        ["no-world", undefined],
        ["watcher-ended", "REFRESH_WATCHED_FOLDER_GONE"],
      ],
    );
  }
});

test("a watcher that is still starting writes nothing where a moved Project folder was", async (t) => {
  const { root } = projectWithSource(t);
  const moved = `${root}-moved`;
  t.after(() => fs.rmSync(moved, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
  // Nothing reports the start file, so it would be written again and again.
  const { made: watcher } = reportedWatcher(() => createFileSystemRefreshWatcher({ root, debounceMs: 60_000, armIntervalMs: 50 }));
  t.after(() => watcher.close({ flush: false }));
  fs.renameSync(root, moved);
  assert.deepEqual(await watcher.ready, { status: "not-armed" });
  assert.equal(fs.existsSync(root), false);
});

test("the watcher ends at the next change under a moved Project folder, and leaves the folder put in its place alone", async (t) => {
  for (const replaced of [false, true]) {
    const { root } = projectWithSource(t);
    const other = projectWithSource(t).root;
    const watcher = startWatcher(t, root);
    const moved = `${root}-moved`;
    t.after(() => fs.rmSync(moved, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
    fs.renameSync(root, moved);
    if (replaced) fs.renameSync(other, root);
    fs.writeFileSync(path.join(moved, "src", "watched.mjs"), "export const watched = 22;\n");
    const summary = await inTime("the end", watcher.running, watcher.tell);
    assert.deepEqual(
      summary.errors.map((error) => error.code),
      ["REFRESH_WATCHED_FOLDER_GONE"],
    );
    assert.deepEqual(watcher.kinds(), ["no-world", "watcher-ended"]);
    if (!replaced) assert.equal(fs.existsSync(root), false, "nothing is written where the folder was");
    if (replaced) assert.equal(fs.existsSync(path.join(root, ".lode", "refresh", "triggers")), false);
  }
});

test("the command says in one line each what goes wrong, and its answer and exit code are the same however it ends", async (t) => {
  const { root, projectId, storage } = projectWithSource(t);
  // Windows has no signal another process could send for this: a line on the input stands for it.
  const preload = 'process.stdin.once("data", () => { process.stdin.destroy(); process.emit("SIGINT"); });';
  const child = spawn(
    process.execPath,
    [
      "--import",
      `data:text/javascript,${encodeURIComponent(preload)}`,
      path.join(pluginRoot, "scripts", "lode.mjs"),
      "world-refresh-watch",
      root,
      "--debounce-ms",
      "25",
    ],
    { stdio: "pipe" },
  );
  t.after(() => child.kill());
  let stdout = "",
    stderr = "";
  child.stdout.on("data", (data) => (stdout += data));
  child.stderr.on("data", (data) => (stderr += data));
  const closed = new Promise((resolve) => child.once("close", resolve));
  let edits = 1;
  const edit = () => fs.writeFileSync(path.join(root, "src", "watched.mjs"), `export const watched = ${(edits += 1)};\n`);

  // A command that ended says nothing more: the wait stops there, with what it said.
  const tell = () => `The command ${child.exitCode === null ? "is still running" : `ended with ${child.exitCode}`}. It said:\n${stderr}${stdout}`;
  const says = (text) => () => {
    if (stderr.includes(text)) return true;
    assert.equal(child.exitCode, null, tell());
    return false;
  };

  await until("a failed refresh", says("World refresh failed"), edit, tell);
  await whileWriterIsBusy({ projectRoot: root, projectId, storage }, async () => {
    await until("a busy writer", says("World refresh waits"), edit, tell);
    child.stdin.write("stop\n");
    assert.equal(await inTime("the end", closed, tell), 1, stderr);
  });
  const [start, ...lines] = stderr.trimEnd().split("\n");
  assert.match(start, /^This Project has no World yet \(WORLD_MODEL_NOT_BUILT\)\. Build it once with the command world-index\./);
  for (const line of lines)
    assert.match(
      line,
      /^(World refresh failed \(WORLD_MODEL_NOT_BUILT\): .+ Still watching: the next changed file starts it again\.|World refresh waits: another process is writing this Project's World\. The changes are kept and tried again\.)$/,
    );
  const summary = JSON.parse(stdout);
  assert.equal(summary.signal, "SIGINT");
  assert.equal(summary.status, "stopped-with-errors");
  assert.equal(summary.errorCount, lines.filter((line) => line.startsWith("World refresh failed")).length + 1);
  assert.equal(summary.errors.at(-1).code, "REFRESH_WRITER_BUSY", "what a stop could not deliver is in the summary");
});

test("the command says why watching ends", (t) => {
  const { root } = projectWithSource(t);
  const preload = `import fs from "node:fs";
    fs.watch = (folder, options, report) => {
      const alive = setInterval(() => {}, 1000);
      setTimeout(report, 0, "rename", folder);
      return { on() {}, close: () => clearInterval(alive) };
    };`;
  const run = spawnSync(
    process.execPath,
    ["--import", `data:text/javascript,${encodeURIComponent(preload)}`, path.join(pluginRoot, "scripts", "lode.mjs"), "world-refresh-watch", root, "--json"],
    { encoding: "utf8", timeout: 120_000 },
  );
  assert.equal(run.status, 1, run.stderr);
  assert.match(run.stderr, /^This Project has no World yet [^\n]+\nWatching ends \(REFRESH_WATCHED_FOLDER_GONE\): [^\n]+\n$/);
  assert.equal(JSON.parse(run.stdout).errorCount, 1);
});

test("closing the queue delivers the changes a busy writer turned away, and says when it cannot", async (t) => {
  const { root } = projectWithSource(t);
  const run = async (busyTurns) => {
    let calls = 0,
      release;
    const held = new Promise((resolve) => (release = resolve));
    const queue = new DebouncedRefreshTriggerQueue({
      root,
      sourceKind: "filesystem",
      debounceMs: 60_000,
      deliverBatch: async (input) => {
        calls += 1;
        if (calls === 1) await held;
        if (calls <= busyTurns) throw Object.assign(new Error("writer busy"), { code: "REFRESH_WRITER_BUSY" });
        return { status: "unchanged", input };
      },
    });
    queue.enqueue({ kind: "path-hint", operation: "change", path: "src/watched.mjs", evidenceId: null });
    const first = assert.rejects(queue.flush(), { code: "REFRESH_WRITER_BUSY" });
    const closing = queue.close();
    release();
    await first;
    return { closing, calls: () => calls };
  };
  const delivered = await run(1);
  assert.equal((await delivered.closing).totalDeliveredBatches, 1);
  assert.equal(delivered.calls(), 2);
  const refused = await run(2);
  await assert.rejects(refused.closing, { code: "REFRESH_WRITER_BUSY" });
  assert.equal(refused.calls(), 2);
});
