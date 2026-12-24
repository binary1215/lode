import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { initializeProject, inspectProject } from "../scripts/lib/session/lode-core.mjs";
import { refreshWorldModel } from "../scripts/lib/world/incremental-refresh.mjs";
import { withRefreshWriterLease } from "../scripts/lib/world/refresh-writer-lease.mjs";
import { openVerifiedWorlds, ownGraph, readVerifiedWorld } from "../scripts/lib/world/verified-worlds.mjs";
import { buildWorldModel } from "../scripts/lib/world/world-model.mjs";
import { LocalJsonWorldModelStoreAdapter } from "../scripts/lib/world/world-model-store.mjs";

// A refresh reads and verifies a stored World once and compares its stored bytes
// afterwards. The cases here run in a child process, each twice from the same start: as
// the code is, and with every read a full one, which is what a refresh did before. Both
// must end alike: the same answer or refusal, the same steps, the same files, and nothing
// frozen that was not before.
const pluginRoot = path.resolve(import.meta.dirname, "..");
const runner = path.join(pluginRoot, "test/helpers/verified-worlds-run.mjs");
const MARKED = [
  "after publication",
  "after the first read",
  "after the last comparison",
  "after the last read",
  "after the receipt",
  "before the last comparison",
  "before the last read",
  "before the last status read",
  "before the pointers move",
  "before the receipt",
  "before the scan",
  "before the storing build",
  "full reads",
  "in the fast path",
];

function temporaryFolder(t) {
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "lode-verified-worlds-")));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
  return folder;
}
function alike(t, cases) {
  const child = spawnSync(process.execPath, [runner, temporaryFolder(t)], {
    cwd: pluginRoot,
    input: JSON.stringify(cases),
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    timeout: 540_000,
    windowsHide: true,
  });
  assert.equal(child.status, 0, child.stderr || String(child.error ?? child.signal));
  const { marked, results } = JSON.parse(child.stdout);
  assert.deepEqual(marked, MARKED);
  assert.equal(results.length, cases.length);
  results.forEach((ended, index) => {
    const name = JSON.stringify(cases[index]);
    assert.equal(ended.difference, null, `${name} ended otherwise than with full reads: ${ended.difference}`);
    // Seen again here: the child fails too when a place is not reached.
    if (cases[index].point) assert.ok(ended.passed.includes(cases[index].point), `${name} was not reached`);
  });
  return results;
}

const BUNDLE = "INVALID_SNAPSHOT_BUNDLE_ENCODING",
  SNAPSHOT = "INVALID_WORLD_MODEL_STORE_DOCUMENT",
  MISSING = "WORLD_MODEL_SNAPSHOT_MISSING",
  POINTER = "REFRESH_POINTER_CONFLICT",
  LEASE = "REFRESH_WRITER_LEASE_TOKEN_MISMATCH",
  DRIFT = "SNAPSHOT_STORAGE_DRIFT",
  UNSAFE = "UNSAFE_SNAPSHOT_PATH",
  TARGET_GONE = "SNAPSHOT_POINTER_TARGET_MISSING",
  TARGET_OTHER = "SNAPSHOT_POINTER_TARGET_MISMATCH";

test("a refresh stores the same bytes and gives the same answer as one that verifies every read in full", (t) => {
  const cases = [
    [{ change: "edited" }, "refreshed", "new World"],
    [{ change: "added" }, "refreshed", "new World"],
    [{ change: "removed" }, "refreshed", "new World"],
    [{ change: "all three" }, "refreshed", "new World"],
    [{ change: "caches dropped" }, "unchanged", "as before"],
    [{ second: true }, "unchanged", "as before"],
    [{ change: "edited", options: { expectedChangedPaths: ["src/kept.mjs"] } }, "refreshed", "new World"],
    [{ change: "edited", options: { expectedChangedPaths: ["notes.md"] } }, "REFRESH_CHANGE_EXPECTATION_MISMATCH", "as before"],
  ];
  const results = alike(
    t,
    cases.map(([one]) => one),
  );
  assert.deepEqual(
    results.map((ended) => [ended.code ?? ended.status, ended.pointer]),
    cases.map(([, ...expected]) => expected),
  );
  assert.ok(results[0].reads < results[0].fullReads, "the refresh reads the World as often as before");
  // With the caches dropped it takes the full path; after another refresh it reads no World.
  assert.ok(results[4].passed.includes("after publication"));
  assert.deepEqual([results[5].passed.includes("after publication"), results[5].reads], [false, 0]);
});

// What happens, when, and how the refresh then ends.
const DURING_A_CHANGE = [
  ["pointer changed", "after the first read", "refreshed"], // It goes on from the other World.
  ["pointer changed", "before the scan", POINTER],
  ["pointer changed", "before the receipt", POINTER],
  ["pointer changed", "before the storing build", POINTER],
  ["pointer changed", "before the last read", POINTER],
  ["pointer changed", "after the last read", POINTER],
  ["bundle damaged", "after the first read", BUNDLE],
  ["bundle damaged", "before the scan", BUNDLE],
  ["bundle damaged", "before the receipt", BUNDLE],
  ["bundle damaged", "before the storing build", BUNDLE],
  ["bundle damaged", "before the last read", BUNDLE],
  ["bundle damaged", "after the last read", BUNDLE], // Of the World before: compared once more before the pointers move.
  ["bundle damaged, size and time kept", "before the last read", BUNDLE],
  ["bundle removed", "before the last read", "ENOENT"],
  ["snapshot damaged", "after the first read", SNAPSHOT],
  ["snapshot damaged", "before the scan", SNAPSHOT],
  ["snapshot damaged", "before the receipt", SNAPSHOT],
  ["snapshot damaged", "before the storing build", SNAPSHOT],
  ["snapshot damaged", "before the last read", SNAPSHOT],
  ["snapshot damaged", "after the last read", SNAPSHOT],
  ["snapshot removed", "before the scan", MISSING],
  ["snapshot removed", "before the last read", MISSING],
  ["snapshot removed", "after the last read", MISSING],
  ["snapshot packed again", "before the last read", "refreshed"], // Other bytes, the same World: read in full.
  ["snapshot packed again", "after the last read", "refreshed"],
  ["snapshot holds null", "before the last read", "INVALID_WORLD_MODEL"],
  ["lock taken over", "after the first read", LEASE],
  ["lock taken over", "before the storing build", LEASE],
];
const WITH_NOTHING_CHANGED = [
  ["bundle damaged", "after the first read", BUNDLE],
  ["bundle damaged", "before the scan", BUNDLE],
  ["bundle damaged", "before the receipt", BUNDLE],
  ["bundle damaged", "after publication", BUNDLE],
  ["pointer changed", "after the first read", "refreshed"],
  ["pointer changed", "before the scan", POINTER],
  ["pointer changed", "before the receipt", POINTER],
  ["pointer changed", "after publication", POINTER],
];
for (const [when, change, cases] of [
  ["a refresh of an edited file", "edited", DURING_A_CHANGE],
  ["a refresh with nothing changed", "caches dropped", WITH_NOTHING_CHANGED],
])
  test(`whatever happens to the stored World during ${when}, it ends as one that verifies every read in full`, (t) => {
    const results = alike(
      t,
      cases.map(([event, point]) => ({ change, event, point })),
    );
    assert.deepEqual(
      results.map((ended, index) => [...cases[index].slice(0, 2), ended.code ?? ended.status]),
      cases,
    );
  });

test("a World that is damaged or gone, or another current one, is refused before a pointer moves or a receipt is written", (t) => {
  const cases = [
      ["edited", "bundle damaged", "after the last read"],
      ["edited", "snapshot removed", "before the last read"],
      ["edited", "pointer changed", "after the last read"],
      ["caches dropped", "pointer changed", "after publication"],
      ["edited", "bundle damaged", "before the pointers move"], // Compared, then touched before the pointers move.
      ["edited", "bundle damaged, size and time kept", "before the pointers move"], // Seen by its change time.
      ["edited", "snapshot removed", "before the pointers move"],
      // Each time it compares: the World it works from is what it reads again, not the one named meanwhile.
      ["edited", "bundle damaged, pointer changed and put back", "before the last comparison"],
      ["edited", "snapshot packed again twice, then removed", "before the last comparison"],
    ],
    results = alike(
      t,
      cases.map(([change, event, point]) => ({ change, event, point, every: point === "before the last comparison" })),
    );
  assert.deepEqual(
    results.map((ended) => [ended.code, ended.pointer, ended.published, ended.requested]),
    [
      // The refresh request is stored before the building that is refused here.
      [BUNDLE, "as before", false, 1],
      [MISSING, "as before", false, 1],
      [POINTER, "the other World", false, 1],
      [POINTER, "the other World", false, 1],
      [BUNDLE, "as before", false, 1],
      [BUNDLE, "as before", false, 1],
      [MISSING, "as before", false, 1],
      [POINTER, "the other World", false, 1],
      [MISSING, "as before", false, 1],
    ],
  );
  for (const { message } of results) assert.doesNotMatch(message, /publication|published/);
  // The fast path sees it too, and leaves the refresh to the full path.
  const [changed, removed] = alike(
    t,
    ["pointer changed", "pointer removed"].map((event) => ({ second: true, event, point: "in the fast path" })),
  );
  assert.deepEqual([changed.status, changed.published, changed.passed.includes("before the scan")], ["refreshed", true, true]);
  assert.deepEqual([removed.code, removed.pointer, removed.published], ["WORLD_MODEL_NOT_BUILT", "gone", false]);
});

test("the World before is compared again when its files were touched, and a refresh gives up when they are touched every time", (t) => {
  const last = "before the last comparison",
    move = "before the pointers move",
    linked = { start: "plain file", change: "edited", event: "snapshot linked" },
    // How it ends, and how often it compared.
    cases = [
      [{ change: "edited" }, "refreshed", 1],
      [{ change: "edited", event: "snapshot packed again", point: last }, "refreshed", 2],
      [{ change: "edited", event: "snapshot packed again", point: last, every: true }, DRIFT, 3],
      [{ change: "edited", event: "snapshot touched", point: move }, "refreshed", 2],
      [{ change: "edited", event: "snapshot touched", point: move, every: true }, DRIFT, 3],
      // A plain file is read with a second link to it, so it is compared with one as well.
      [{ start: "plain file", change: "edited" }, "refreshed", 1],
      [linked, "refreshed", 1],
      [{ ...linked, point: move }, "refreshed", 2],
      // A packed one is not read with a second link: refused before anything is stored.
      [{ change: "edited", event: "snapshot linked" }, UNSAFE, 0],
      [{ change: "edited", event: "snapshot linked", point: last }, UNSAFE, 1],
    ],
    results = alike(
      t,
      cases.map(([one]) => one),
    );
  assert.deepEqual(
    results.map((ended, index) => [cases[index][0], ended.code ?? ended.status, ended.passed.filter((point) => point === last).length]),
    cases,
  );
  for (const { code, published, pointer, message } of results)
    if (code) {
      assert.deepEqual([published, pointer], [false, "as before"]);
      if (code === DRIFT) assert.match(message, /changed at each of 3 comparisons; no pointer was moved\./);
    }
});

test("an explicit build does not compare the World before once more", (t) => {
  const results = alike(
    t,
    ["bundle damaged", "snapshot packed again"].map((event) => ({ build: true, change: "edited", event, point: "before the last comparison", every: true })),
  );
  assert.deepEqual(
    results.map((ended) => [ended.code ?? ended.status, ended.pointer, ended.passed.filter((point) => point === "before the last comparison").length]),
    [
      ["indexed", "new World", 1],
      ["indexed", "new World", 1],
    ],
  );
});

test("an explicit build is refused with a reason, before a pointer moves, when a snapshot file its pointer would name is not that World", (t) => {
  // With nothing changed the new pointer names the World before the current one, which the
  // build does not read; with a change it names the current one, read long before.
  const last = "before the last comparison",
    cases = [
      [{ event: "earlier snapshot holds null" }, TARGET_OTHER],
      [{ event: "earlier snapshot damaged" }, SNAPSHOT],
      [{ event: "earlier snapshot removed" }, TARGET_GONE],
      [{ change: "edited", event: "snapshot holds null", point: last }, TARGET_OTHER],
      [{ change: "edited", event: "snapshot damaged", point: last }, SNAPSHOT],
      [{ change: "edited", event: "snapshot removed", point: last }, TARGET_GONE],
    ],
    results = alike(
      t,
      cases.map(([one]) => ({ build: true, ...one })),
    );
  assert.deepEqual(
    results.map((ended) => [ended.code, ended.pointer, ended.published]),
    cases.map(([, code]) => [code, "as before", false]),
  );
  for (const { message } of results) assert.doesNotMatch(message, /publication|published/);
});

test("a World before whose snapshot file goes after the last comparison stops the refresh between its two pointers", (t) => {
  const results = alike(
    t,
    ["snapshot removed", "snapshot damaged", "snapshot holds null"].map((event) => ({
      change: "edited",
      event,
      point: "after the last comparison",
      rebuild: true,
    })),
  );
  // The Graph pointer has moved by then, the World pointer has not. An explicit rebuild goes
  // on without a missing World, not without a damaged one.
  assert.deepEqual(
    results.map((ended) => [ended.code, ended.pointer, ended.published, ended.rebuilt]),
    [
      [TARGET_GONE, "as before", true, "indexed"],
      [SNAPSHOT, "as before", true, SNAPSHOT],
      [TARGET_OTHER, "as before", true, "INVALID_WORLD_MODEL"],
    ],
  );
  for (const { message } of results)
    assert.match(message, /Local Graph publication: published; World pointer publication: failed-or-uncertain\. Current pointers were not rolled back\.$/);
});

test("what a refresh does not notice, the next status read tells", (t) => {
  const results = alike(t, [
    // Between the last comparison and the move of the pointers.
    { event: "bundle damaged", point: "after the last comparison", change: "edited", afterwards: true },
    { event: "pointer changed", point: "after the receipt", change: "caches dropped", afterwards: true },
    // The fast path compares names, sizes and times only.
    { event: "bundle damaged, size and time kept", second: true, afterwards: true },
  ]);
  assert.deepEqual(
    results.map((ended) => [ended.status, ended.afterwards]),
    [
      ["refreshed", BUNDLE],
      ["unchanged", "stale"],
      ["unchanged", BUNDLE],
    ],
  );
  assert.equal(results[2].reads, 0);
});

test("a status read gives the same answer, and reports a stored World that is damaged before or during it", (t) => {
  const during = "before the last status read",
    cases = [
      [{}, "current"],
      [{}, "current"],
      [{ change: "edited" }, "stale"],
      [{ event: "pointer changed", point: during }, "stale"],
    ];
  for (const [event, code] of [
    ["bundle damaged, size and time kept", BUNDLE],
    ["snapshot damaged", SNAPSHOT],
    ["snapshot removed", MISSING],
    ["snapshot holds null", "INVALID_WORLD_MODEL"],
  ])
    cases.push([{ event }, code], [{ event, point: during }, code]);
  const results = alike(
    t,
    cases.map(([one]) => ({ ...one, read: true })),
  );
  assert.deepEqual(
    results.map((ended) => ended.code ?? ended.status),
    cases.map(([, expected]) => expected),
  );
  // The current World and the one before it, once each and not three times and once; the
  // second status read of the process as often as the first.
  assert.deepEqual(
    results.slice(0, 2).map(({ reads, fullReads }) => [reads, fullReads]),
    [
      [2, 4],
      [2, 4],
    ],
  );
});

test("from every other kind of start it ends as one that verifies every read in full, and reads less only where the World is a stored file of this Project", (t) => {
  // How it ends, what became of the documents, and how often it read a World.
  const cases = [
      ["automatic documents", { change: "edited" }, "refreshed", "projected", 4, 9],
      ["automatic documents", { change: "caches dropped" }, "unchanged", "unchanged", 1, 4],
      ["older pointers", { change: "edited" }, "refreshed", "manual-deferred", 4, 9],
      ["older pointers", { change: "caches dropped" }, "unchanged", "manual-deferred", 1, 3],
      ["moved", { change: "edited" }, "refreshed", "manual-deferred", 4, 9],
      ["moved", { read: true }, "current", undefined, 2, 4],
      ["Git store", { change: "edited" }, "refreshed", "manual-deferred", 9, 9],
      ["Git store", { change: "caches dropped" }, "unchanged", "manual-deferred", 4, 4],
      ["copied", { change: "edited" }, "refreshed", "manual-deferred", 9, 9],
      ["copied", { read: true }, "current", undefined, 4, 4],
    ],
    results = alike(
      t,
      cases.map(([start, one]) => ({ start, ...one })),
    );
  assert.deepEqual(
    results.map((ended, index) => [...cases[index].slice(0, 2), ended.code ?? ended.status, ended.documents, ended.reads, ended.fullReads]),
    cases,
  );
});

test("a custom store adapter is asked at every step, and no World it gave or is handed is frozen", (t) => {
  const stores = ["another object", "Lode's with a method of its own"],
    results = alike(
      t,
      stores.flatMap((worldStore) => [
        { worldStore, change: "edited" },
        { worldStore, change: "caches dropped" },
        { worldStore, read: true },
      ]),
    );
  assert.deepEqual(
    results.map((ended) => ended.status),
    stores.flatMap(() => ["refreshed", "unchanged", "current"]),
  );
  // What the store was handed holds frozen constants of the scan rules, but not a frozen graph.
  for (const { frozen } of results) assert.ok(!frozen.includes("") && !frozen.includes("/temporalProvenanceGraph"));
  for (const { reads, fullReads } of results) assert.equal(reads, fullReads);
});

// The rest needs no marks. It runs here, with the operational state of its own.
async function builtProject(t) {
  const base = temporaryFolder(t),
    names = ["LODE_AGENT_OPERATIONAL_STATE_ROOT", "HEAD_AGENT_OPERATIONAL_STATE_ROOT"],
    earlier = names.map((name) => process.env[name]);
  t.after(() => names.forEach((name, index) => (earlier[index] === undefined ? delete process.env[name] : (process.env[name] = earlier[index]))));
  for (const name of names) process.env[name] = path.join(base, "operational");
  const root = path.join(base, "project");
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, "one.mjs"), "export const one = 1;\n");
  initializeProject({ root, pluginRoot, runtimes: ["claude"] });
  const { snapshot, file } = await buildWorldModel({ root }),
    { storage } = inspectProject(root);
  return { base, root, storage, file, worldModelId: snapshot.worldModelId };
}

test("a World damaged between two refreshes of one process is refused by the second, with its size and time kept", async (t) => {
  const { root } = await builtProject(t),
    edit = (value) => fs.writeFileSync(path.join(root, "one.mjs"), `export const one = ${value};\n`);
  edit(2);
  const { worldModel } = await refreshWorldModel({ root }),
    { storage } = inspectProject(root),
    file = new LocalJsonWorldModelStoreAdapter({ projectRoot: root, storage }).snapshotLocation(worldModel.worldModelId),
    { atime, mtime } = fs.statSync(file),
    bytes = fs.readFileSync(file);
  bytes[bytes.length >> 1] ^= 255;
  fs.writeFileSync(file, bytes);
  fs.utimesSync(file, atime, mtime);
  edit(3);
  await assert.rejects(refreshWorldModel({ root }), { code: SNAPSHOT });
});

test("a World is kept only when Lode's own store named its files, it is this Project's, and the operation is open and holds its lock", async (t) => {
  const { base, root, storage, worldModelId } = await builtProject(t),
    store = () => new LocalJsonWorldModelStoreAdapter({ projectRoot: root, storage }),
    // How many of two reads in one operation parse and verify the World.
    verifications = async (adapter, { between = () => {}, document = (entry) => entry.document, writerLease = null } = {}) => {
      const verifiedWorlds = openVerifiedWorlds({ writerLease });
      let count = 0;
      const read = () => readVerifiedWorld({ verifiedWorlds, adapter, storage, worldModelId, verify: (entry) => ((count += 1), document(entry)) });
      const first = await read();
      between(verifiedWorlds);
      const second = await read();
      assert.deepEqual(second.snapshot, first.snapshot);
      return count;
    };
  assert.equal(await verifications(store()), 1);
  assert.equal(await verifications(store(), { between: (verifiedWorlds) => verifiedWorlds.close() }), 2);
  // A refresh trusts nothing once its lock belongs to another.
  const counts = [],
    owner = path.join(root, storage.directory, "refresh/writer.lock/owner.json"),
    takeOver = () => fs.writeFileSync(owner, `${JSON.stringify({ ...JSON.parse(fs.readFileSync(owner, "utf8")), token: "0".repeat(32) }, null, 2)}\n`);
  await assert.rejects(
    withRefreshWriterLease({ projectRoot: root, projectId: storage.projectId, storage }, async (writerLease) => {
      const verifiedWorlds = openVerifiedWorlds({ writerLease });
      for (const [adapter, owned] of [
        [store(), true],
        [new (class extends LocalJsonWorldModelStoreAdapter {})({ projectRoot: root, storage }), false],
      ])
        assert.equal(Object.isFrozen(ownGraph(verifiedWorlds, adapter, { nodes: [] })), owned);
      counts.push(await verifications(store(), { writerLease }));
      counts.push(await verifications(store(), { writerLease, between: takeOver }));
    }),
    { code: LEASE },
  );
  assert.deepEqual(counts, [1, 2]);
  // An adapter of someone else: one that extends Lode's, and Lode's with a method replaced,
  // even when the replacement hands everything on.
  assert.equal(await verifications(new (class extends LocalJsonWorldModelStoreAdapter {})({ projectRoot: root, storage })), 2);
  const replaced = store();
  replaced.readSnapshot = (...args) => LocalJsonWorldModelStoreAdapter.prototype.readSnapshot.apply(replaced, args);
  assert.equal(await verifications(replaced), 2);
  // Recorded under a folder that is not this Project's.
  const elsewhere = ({ document }) => ({ ...document, projectRoot: path.join(base, "elsewhere") }),
    { readSnapshot } = LocalJsonWorldModelStoreAdapter.prototype;
  t.after(() => (LocalJsonWorldModelStoreAdapter.prototype.readSnapshot = readSnapshot));
  LocalJsonWorldModelStoreAdapter.prototype.readSnapshot = async function (...args) {
    const entry = await readSnapshot.apply(this, args);
    return { ...entry, document: elsewhere(entry) };
  };
  assert.equal(await verifications(store()), 2);
  // The Git store names no files.
  LocalJsonWorldModelStoreAdapter.prototype.readSnapshot = function (id) {
    return readSnapshot.call(this, id);
  };
  assert.equal(await verifications(store()), 2);
  LocalJsonWorldModelStoreAdapter.prototype.readSnapshot = readSnapshot;
  // A value that freezing cannot protect.
  assert.equal(await verifications(store(), { document: ({ document }) => ({ ...document, extra: new Date(0) }) }), 2);
});
