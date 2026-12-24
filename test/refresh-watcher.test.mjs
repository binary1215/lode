import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { initializeProject, inspectProject } from "../scripts/lib/head-core.mjs";
import { createFileSystemRefreshWatcher, DebouncedRefreshTriggerQueue, runFileSystemRefreshWatcher } from "../scripts/lib/world/refresh-trigger.mjs";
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

// Runs the watcher the command runs, with its stop signal and its fs.watch handle in the test's hands.
function startWatcher(t, root) {
  const notices = [],
    before = new Set(process.listeners("SIGINT")),
    watch = fs.watch;
  let handle;
  fs.watch = (...args) => (handle = watch(...args));
  let running;
  try {
    running = runFileSystemRefreshWatcher({ root, debounceMs: 25, onNotice: (notice) => notices.push(notice) });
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
  return { notices, running, stop, handle, ended: () => ended, kinds: () => notices.map((notice) => notice.kind) };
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
    const named = () => watcher.kinds().filter((kind) => kind === "writer-busy").length - seen;
    edit();
    await until("a busy writer", () => named() > 0);
    // Tried again at least once more while the writer stays busy, and named once.
    await new Promise((resolve) => setTimeout(resolve, 2500));
    assert.equal(named(), 1);
    assert.equal(watcher.ended(), false);
  });
  await until("the change the busy writer turned away, with no new edit", current);

  watcher.stop();
  const summary = await watcher.running;
  assert.equal(summary.signal, "SIGINT");
  assert.equal(summary.status, "stopped-with-errors");
  assert.ok(summary.deliveryCount >= 2);
  assert.ok(summary.queue.totalBusyRetries >= 2);
  assert.deepEqual([...new Set(summary.errors.map((error) => error.code))], ["WORLD_MODEL_NOT_BUILT"]);
});

test("a change reported without a name starts a refresh only when a watched file differs", async (t) => {
  const { root } = projectWithSource(t);
  await buildWorldModel({ root, persist: true });
  const watch = fs.watch;
  let report;
  fs.watch = (_folder, _options, listener) => {
    report = listener;
    return Object.assign(new EventEmitter(), { close() {} });
  };
  let watcher;
  try {
    watcher = createFileSystemRefreshWatcher({ root, debounceMs: 60_000, armAttemptLimit: 0 });
  } finally {
    fs.watch = watch;
  }
  t.after(() => watcher.close({ flush: false }));
  const source = path.join(root, "src", "watched.mjs");
  const after = async (...events) => {
    for (const event of events) await report("change", event);
    return (await watcher.queue.flush())?.status ?? "nothing done";
  };
  fs.writeFileSync(source, "export const watched = 2;\n");
  assert.equal(await after("src/watched.mjs"), "refreshed");
  // What the refresh wrote itself, named or not.
  assert.equal(await after(null), "nothing done");
  assert.equal(await after(".lode/world-model/current.json", null), "nothing done");
  fs.writeFileSync(source, "export const watched = 3;\n");
  assert.equal(await after(null), "refreshed");
  fs.writeFileSync(path.join(root, "src", "added.mjs"), "export const added = 1;\n");
  assert.equal(await after(null), "refreshed");
  fs.rmSync(path.join(root, "src", "added.mjs"));
  assert.equal(await after(null), "refreshed");
  assert.equal(await after(null), "nothing done");
  assert.equal(await after("src/watched.mjs"), "unchanged", "a named change is always looked at");
  assert.equal(watcher.status().totalDeliveredBatches, 5);
});

test("the watcher ends when the file watcher itself breaks", async (t) => {
  const { root } = projectWithSource(t);
  const watcher = startWatcher(t, root);
  watcher.handle.emit("error", Object.assign(new Error("the folder is gone"), { code: "EPERM" }));
  const summary = await watcher.running;
  assert.equal(summary.signal, "WATCHER_ERROR");
  assert.equal(summary.status, "stopped-with-errors");
  assert.deepEqual(watcher.notices, [{ kind: "watcher-ended", code: "EPERM", message: "the folder is gone" }]);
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
