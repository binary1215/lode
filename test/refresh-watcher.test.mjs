import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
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
import { buildWorldModel, inspectWorldModel } from "../scripts/lib/world/world-model.mjs";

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

async function until(what, condition, step = () => {}) {
  for (const end = Date.now() + 30_000; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 100))) {
    if (await condition()) return;
    step();
  }
  assert.fail(`Not reached in time: ${what}`);
}

async function inTime(what, promise) {
  let timer;
  const late = new Promise((_, reject) => (timer = setTimeout(() => reject(new Error(`Not reached in time: ${what}`)), 60_000)));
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
  return { notices, running, stop, handle, queue: () => queue, ended: () => ended, kinds: () => notices.map((notice) => notice.kind) };
}

test("the watcher goes on after a busy writer and after a refresh that failed", async (t) => {
  const { root, projectId, storage } = projectWithSource(t);
  const source = path.join(root, "src", "watched.mjs");
  let edits = 1;
  const edit = () => fs.writeFileSync(source, `export const watched = ${(edits += 1)};\n`);
  const watcher = startWatcher(t, root);

  // There is no World to refresh yet.
  await until("a failed refresh", () => watcher.kinds().includes("refresh-failed"), edit);
  assert.equal(watcher.notices[0].code, "WORLD_MODEL_NOT_BUILT");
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

  await withRefreshWriterLease({ projectRoot: root, projectId, storage }, async () => {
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

test("one edit does not start refresh after refresh, however small the event limit is", async (t) => {
  for (const maxEvents of [1024, 1]) {
    const { root } = projectWithSource(t);
    await buildWorldModel({ root, persist: true });
    const watcher = startWatcher(t, root, { maxEvents });
    let edits = 1;
    await until(
      "the refresh of an edit",
      () => watcher.queue()?.totalDeliveredBatches > 0,
      () => fs.writeFileSync(path.join(root, "src", "watched.mjs"), `export const watched = ${(edits += 1)};\n`),
    );
    let seen = -1,
      since = 0;
    await until("three seconds without a refresh", () => {
      const count = watcher.queue().totalDeliveredBatches;
      if (count !== seen) [seen, since] = [count, Date.now()];
      return Date.now() - since > 3000;
    });
    watcher.stop();
    assert.equal((await inTime("the stop", watcher.running)).status, "stopped");
  }
});

test("a change reported without a name starts a refresh only when the source files are not the World's", async (t) => {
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

test("after a refresh that failed, changes without a name are tried again, but not without a pause", async (t) => {
  const { root } = projectWithSource(t);
  const { made: watcher, report } = reportedWatcher(() => createFileSystemRefreshWatcher({ root, debounceMs: 60_000, armAttemptLimit: 0 }));
  t.after(() => watcher.close({ flush: false }));
  const flush = (name) => {
    report(name);
    return watcher.queue.flush();
  };
  const noWorld = { code: "WORLD_MODEL_NOT_BUILT" };
  await assert.rejects(flush("src/watched.mjs"), noWorld);
  await buildWorldModel({ root, persist: true });
  fs.writeFileSync(path.join(root, "src", "watched.mjs"), "export const watched = 2;\n");
  assert.equal((await flush(null)).status, "refreshed", "the cause is gone");

  fs.rmSync(path.join(root, ".lode", "world-model"), { recursive: true });
  fs.writeFileSync(path.join(root, "src", "watched.mjs"), "export const watched = 3;\n");
  await assert.rejects(flush(null), noWorld);
  assert.equal(await flush(null), null, "it waits");
  assert.equal(watcher.status().bufferedEventCount, 1, "and is kept");
  await assert.rejects(watcher.close(), noWorld, "a stop does not wait and does not drop it");
});

test("the watcher ends when the file watcher itself breaks", async (t) => {
  const { root } = projectWithSource(t);
  const watcher = startWatcher(t, root);
  watcher.handle.emit("error", Object.assign(new Error("no more events"), { code: "EPERM" }));
  const summary = await inTime("the end", watcher.running);
  assert.equal(summary.signal, "WATCHER_ERROR");
  assert.equal(summary.status, "stopped-with-errors");
  assert.deepEqual(watcher.notices, [{ kind: "watcher-ended", code: "EPERM", message: "no more events" }]);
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
      if (reported !== "the folder") report("src/watched.mjs", "rename");
      if (reported !== "a file in it") report(path.toNamespacedPath(root), "rename");
    }
    const summary = await inTime(`the end after ${reported}`, running);
    assert.equal(summary.signal, "WATCHER_ERROR");
    assert.equal(summary.errorCount, 1);
    assert.deepEqual(
      notices.map(({ kind, code }) => [kind, code]),
      [["watcher-ended", "REFRESH_WATCHED_FOLDER_GONE"]],
    );
  }
});

test("the command names a failed refresh at once, in one line, and its exit code tells of it", (t) => {
  const { root } = projectWithSource(t);
  // fs.watch reports one edit, and the folder's end as soon as the failure has been written.
  const preload = `import fs from "node:fs";
    fs.watch = (folder, options, report) => {
      const alive = setInterval(() => {}, 1000), write = process.stderr.write.bind(process.stderr);
      process.stderr.write = (text, ...rest) => {
        if (String(text).startsWith("World refresh failed")) setTimeout(report, 0, "rename", folder);
        return write(text, ...rest);
      };
      setTimeout(report, 0, "change", "src/watched.mjs");
      return { on() {}, close: () => clearInterval(alive) };
    };`;
  const run = spawnSync(
    process.execPath,
    ["--import", `data:text/javascript,${encodeURIComponent(preload)}`, path.join(pluginRoot, "scripts", "lode.mjs"), "world-refresh-watch", root, "--json"],
    { encoding: "utf8", timeout: 120_000 },
  );
  assert.equal(run.status, 1, run.stderr);
  assert.match(
    run.stderr,
    /^World refresh failed \(WORLD_MODEL_NOT_BUILT\): [^\n]+ Still watching: [^\n]+\nWatching ends \(REFRESH_WATCHED_FOLDER_GONE\): [^\n]+\n$/m,
  );
  const summary = JSON.parse(run.stdout);
  assert.equal(summary.status, "stopped-with-errors");
  assert.equal(summary.errorCount, 2);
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
