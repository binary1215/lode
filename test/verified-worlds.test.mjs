import assert from "node:assert/strict";
import fs from "node:fs";
import { registerHooks } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import zlib from "node:zlib";
import { sha256Hex } from "../scripts/lib/core/digest.mjs";

// A refresh reads and verifies a stored World once and compares its stored bytes
// afterwards. Each case here runs twice from the same start: as it is, and with every
// read a full one, which is what a refresh did before. Both must end alike.

// Where something is made to happen in the middle of a refresh or a status read.
const POINTS = {
  "incremental-refresh.mjs": {
    "after the first read": "const preflight = preparePostRefreshProjection({",
    "before the scan": "const repositoryScanExecution = await executeIncrementalRepositoryScan({",
    "before the receipt": "const receipt = buildReceipt({\n    request,\n    previousSnapshot,",
    "before the storing build": "let world = stored;",
    "after publication": "const receiptEntry = persistImmutable(\n    receiptFile(projectRoot, receipt.refreshReceiptId, inspected.storage),",
    "before the last status read": "const freshness = await inspectWorldModel(",
  },
  "world-model.mjs": {
    "before the last read": "const currentPointerEntry = adapter.readPointer();",
    "after the last read": "const existingSnapshot = await adapter.readSnapshot(worldModelId);",
  },
};
let fullReads = false,
  reach = () => {};
globalThis.__verifiedWorldsTest = { reach: (point) => reach(point), fullReads: () => fullReads };
const hook = registerHooks({
  load(url, context, next) {
    const loaded = next(url, context),
      name = url.split("/").pop();
    if (!url.includes("/scripts/lib/world/") || !(POINTS[name] || name === "verified-worlds.mjs")) return loaded;
    let source = loaded.source.toString().replaceAll("\r\n", "\n");
    const put = (mark, text) => {
      assert.equal(source.split(mark).length, 2, `The place is not there exactly once in ${name}: ${mark}`);
      source = source.replace(mark, () => text);
    };
    for (const [point, mark] of Object.entries(POINTS[name] ?? {})) put(mark, `globalThis.__verifiedWorldsTest.reach(${JSON.stringify(point)});\n${mark}`);
    if (name === "verified-worlds.mjs")
      put("  const state = { active: true,", "  if (globalThis.__verifiedWorldsTest.fullReads()) return { close() {} };\n  const state = { active: true,");
    return { ...loaded, source };
  },
});
const { initializeProject, inspectProject } = await import("../scripts/lib/session/lode-core.mjs");
const { buildWorldModel } = await import("../scripts/lib/world/world-model.mjs");
const { inspectIncrementalRefresh, refreshWorldModel } = await import("../scripts/lib/world/incremental-refresh.mjs");
const { LocalJsonWorldModelStoreAdapter } = await import("../scripts/lib/world/world-model-store.mjs");
const { withRefreshWriterLease } = await import("../scripts/lib/world/refresh-writer-lease.mjs");
const { openVerifiedWorlds, readVerifiedWorld } = await import("../scripts/lib/world/verified-worlds.mjs");
hook.deregister();

const pluginRoot = path.resolve(import.meta.dirname, "..");
// Caches that hold the time, change time and number of every source file and a stamp of
// them. Every run here has files of its own, so they differ between any two runs, two
// with full reads included. Everything else a refresh stores holds no clock value.
const CACHES = new Set(["refresh/file-stat-cache.json", "refresh/input-generation.json"]);

let project;
test.before(async () => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "lode-verified-worlds-")));
  for (const name of ["LODE_AGENT_OPERATIONAL_STATE_ROOT", "HEAD_AGENT_OPERATIONAL_STATE_ROOT"]) process.env[name] = path.join(base, "operational");
  const root = path.join(base, "프로젝트 one"),
    write = (name, text) => fs.writeFileSync(path.join(root, name), text);
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  write("src/kept.mjs", "export function kept(value) {\n  return value;\n}\n");
  write("src/user.mjs", 'import { kept } from "./kept.mjs";\nexport const used = kept(1);\n');
  write("src/gone.mjs", "export const gone = 1;\n");
  write("src/tool.py", "def tool():\n    return 1\n");
  write("notes.md", "# Notes\n\nSee [the code](src/kept.mjs).\n");
  initializeProject({ root, pluginRoot, runtimes: ["claude"] });
  const store = path.join(root, inspectProject(root).storage.directory),
    pointer = path.join(store, "world-model/current.json");
  const firstWorld = (await buildWorldModel({ root })).snapshot.worldModelId,
    firstPointer = fs.readFileSync(pointer);
  write("src/kept.mjs", "export function kept(value) {\n  return value + 1;\n}\n");
  await refreshWorldModel({ root });
  const start = path.join(base, "start");
  fs.cpSync(root, start, { recursive: true, preserveTimestamps: true });
  project = { base, root, start, store, pointer, firstWorld, firstPointer, write };
});
test.after(() => fs.rmSync(project.base, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));

const currentWorld = () => JSON.parse(fs.readFileSync(project.pointer, "utf8")).worldModelId;
function restore() {
  fs.rmSync(project.root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  fs.cpSync(project.start, project.root, { recursive: true, preserveTimestamps: true });
}
function storedFiles() {
  const files = {};
  for (const entry of fs.readdirSync(project.store, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath, entry.name),
      name = path.relative(project.store, file).replaceAll("\\", "/");
    // A lock that was taken over stays; its owner file holds the time it was taken.
    if (!CACHES.has(name)) files[name] = name === "refresh/writer.lock/owner.json" ? "left behind" : sha256Hex(fs.readFileSync(file));
  }
  return files;
}
const flip = (file) => {
  const bytes = fs.readFileSync(file);
  bytes[bytes.length >> 1] ^= 255;
  fs.writeFileSync(file, bytes);
};

// The things that can happen to the stored World of the start.
function interference() {
  const snapshot = path.join(project.store, "world-model/snapshots", `${currentWorld()}.json.gz`),
    document = zlib.gunzipSync(fs.readFileSync(snapshot)),
    bundle = path.join(project.root, JSON.parse(document).code.address),
    owner = path.join(project.store, "refresh/writer.lock/owner.json");
  return {
    "bundle damaged": () => flip(bundle),
    "bundle damaged, size and time kept": () => {
      const { atime, mtime } = fs.statSync(bundle);
      flip(bundle);
      fs.utimesSync(bundle, atime, mtime);
    },
    "bundle removed": () => fs.rmSync(bundle),
    "snapshot damaged": () => flip(snapshot),
    "snapshot removed": () => fs.rmSync(snapshot),
    "snapshot packed again": () => {
      const again = zlib.gzipSync(document, { level: 1 });
      assert.notDeepEqual(again, fs.readFileSync(snapshot));
      fs.writeFileSync(snapshot, again);
    },
    "pointer changed": () => fs.writeFileSync(project.pointer, project.firstPointer),
    "lock taken over": () => fs.writeFileSync(owner, `${JSON.stringify({ ...JSON.parse(fs.readFileSync(owner, "utf8")), token: "0".repeat(32) }, null, 2)}\n`),
  };
}

// One run from the start; `event` happens once, at the first time `point` is reached.
// `afterwards`: also what the refresh status says when the run is over.
async function run({ change = () => {}, options = {}, event = null, point = null, read = false, afterwards = false }) {
  restore();
  const before = currentWorld(),
    act = event && interference()[event],
    passed = [];
  change();
  reach = (name) => {
    passed.push(name);
    if (name === point && passed.filter((one) => one === name).length === 1) act();
  };
  let ended;
  try {
    const answer = read ? await inspectIncrementalRefresh({ root: project.root }) : await refreshWorldModel({ root: project.root, ...options });
    ended = { status: answer.status, answer };
  } catch (error) {
    ended = { code: error.code, message: error.message };
  } finally {
    reach = () => {};
  }
  if (point) assert.ok(passed.includes(point), `${point} was not reached`);
  if (afterwards)
    ended.afterwards = await inspectIncrementalRefresh({ root: project.root }).then(
      ({ status }) => status,
      ({ code }) => code,
    );
  const now = currentWorld();
  return { ...ended, passed, pointer: now === before ? "as before" : now === project.firstWorld ? "the other World" : "new World", files: storedFiles() };
}
// Runs a case both ways and gives how it ended.
async function alike(options) {
  const ended = await run(options);
  fullReads = true;
  try {
    assert.deepEqual(ended, await run(options));
  } finally {
    fullReads = false;
  }
  return ended;
}

// Without the caches a refresh with nothing changed takes the full path as well.
const dropCaches = () => CACHES.forEach((name) => fs.rmSync(path.join(project.store, name), { force: true }));
const edit = () => project.write("src/kept.mjs", "export function kept(value) {\n  return value + 2;\n}\n");

test("a refresh stores the same bytes and gives the same answer as one that verifies every read in full", async () => {
  const changes = {
    edited: edit,
    added: () => project.write("src/added.mjs", 'import { kept } from "./kept.mjs";\nexport const added = kept(2);\n'),
    removed: () => fs.rmSync(path.join(project.root, "src/gone.mjs")),
    "all three": () => {
      changes.edited();
      changes.added();
      changes.removed();
    },
  };
  for (const [name, change] of Object.entries(changes)) {
    const ended = await alike({ change });
    assert.deepEqual([name, ended.status, ended.pointer], [name, "refreshed", "new World"]);
  }
  const full = await alike({ change: dropCaches });
  assert.equal(full.status, "unchanged");
  assert.ok(full.passed.includes("after publication"));
  assert.equal((await alike({})).status, "unchanged");
  assert.equal((await alike({ change: edit, options: { expectedChangedPaths: ["src/kept.mjs"] } })).status, "refreshed");
  assert.equal((await alike({ change: edit, options: { expectedChangedPaths: ["notes.md"] } })).code, "REFRESH_CHANGE_EXPECTATION_MISMATCH");
});

const BUNDLE = "INVALID_SNAPSHOT_BUNDLE_ENCODING",
  SNAPSHOT = "INVALID_WORLD_MODEL_STORE_DOCUMENT",
  POINTER = "REFRESH_POINTER_CONFLICT",
  LEASE = "REFRESH_WRITER_LEASE_TOKEN_MISMATCH";
// What happens, when, and how the refresh of an edited file ends.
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
  ["bundle damaged", "after the last read", "refreshed"], // Of the World before; nothing reads it again.
  ["bundle damaged, size and time kept", "before the last read", BUNDLE],
  ["bundle removed", "before the last read", "ENOENT"],
  ["snapshot damaged", "after the first read", SNAPSHOT],
  ["snapshot damaged", "before the scan", SNAPSHOT],
  ["snapshot damaged", "before the receipt", SNAPSHOT],
  ["snapshot damaged", "before the storing build", SNAPSHOT],
  ["snapshot damaged", "before the last read", SNAPSHOT],
  ["snapshot damaged", "after the last read", SNAPSHOT],
  ["snapshot removed", "before the last read", "refreshed"],
  ["snapshot packed again", "before the last read", "refreshed"], // Other bytes, the same World: read in full.
  ["lock taken over", "after the first read", LEASE],
  ["lock taken over", "before the storing build", LEASE],
];
const WITH_NOTHING_CHANGED = [
  ["bundle damaged", "after the first read", BUNDLE],
  ["bundle damaged", "before the scan", BUNDLE],
  ["bundle damaged", "before the receipt", BUNDLE],
  ["bundle damaged", "after publication", BUNDLE],
  ["pointer changed", "after the first read", "refreshed"],
  ["pointer changed", "before the scan", "unchanged"],
  ["pointer changed", "before the receipt", "unchanged"],
  ["pointer changed", "after publication", "unchanged"],
];
for (const [when, change, cases] of [
  ["a refresh of an edited file", edit, DURING_A_CHANGE],
  ["a refresh with nothing changed", dropCaches, WITH_NOTHING_CHANGED],
])
  test(`whatever happens to the stored World during ${when}, it ends as one that verifies every read in full`, async () => {
    for (const [event, point, expected] of cases) {
      const ended = await alike({ change, event, point });
      assert.deepEqual([event, point, ended.code ?? ended.status], [event, point, expected]);
    }
  });

test("what a refresh does not notice is what it did not notice before, and the next status read tells it", async () => {
  for (const [event, point, change, status, afterwards] of [
    ["bundle damaged", "after the last read", edit, "refreshed", BUNDLE],
    ["snapshot removed", "before the last read", edit, "refreshed", "WORLD_MODEL_SNAPSHOT_MISSING"],
    ["pointer changed", "before the scan", dropCaches, "unchanged", "stale"],
  ]) {
    const ended = await alike({ change, event, point, afterwards: true });
    assert.deepEqual([event, ended.status, ended.afterwards], [event, status, afterwards]);
  }
});

test("a status read gives the same answer, and reports a stored World that is damaged before or during it", async () => {
  assert.equal((await alike({ read: true })).status, "current");
  assert.equal((await alike({ read: true, change: edit })).status, "stale");
  for (const [event, code] of [
    ["bundle damaged, size and time kept", BUNDLE],
    ["snapshot damaged", SNAPSHOT],
    ["snapshot removed", "WORLD_MODEL_SNAPSHOT_MISSING"],
  ]) {
    assert.equal((await alike({ read: true, change: () => interference()[event]() })).code, code);
    assert.equal((await alike({ read: true, event, point: "before the last status read" })).code, code);
  }
  const other = await alike({ read: true, event: "pointer changed", point: "before the last status read" });
  assert.equal(other.status, "stale");
});

test("a stored World is parsed and verified again by the next operation, and less often within one", async () => {
  const { readSnapshot } = LocalJsonWorldModelStoreAdapter.prototype;
  let reads = 0;
  LocalJsonWorldModelStoreAdapter.prototype.readSnapshot = function (...args) {
    reads += 1;
    return readSnapshot.apply(this, args);
  };
  const count = async (options) => {
    reads = 0;
    await run(options);
    return reads;
  };
  try {
    const status = await count({ read: true }),
      refresh = await count({ change: edit });
    assert.equal(await count({ read: true }), status);
    fullReads = true;
    // The current World three times and the one before it once.
    assert.deepEqual([status, await count({ read: true })], [2, 4]);
    assert.ok(refresh < (await count({ change: edit })), "the refresh reads the World as often as before");
  } finally {
    fullReads = false;
    LocalJsonWorldModelStoreAdapter.prototype.readSnapshot = readSnapshot;
  }
  // Damaged between two refreshes of one process, with size and time kept.
  restore();
  edit();
  await refreshWorldModel({ root: project.root });
  interference()["bundle damaged, size and time kept"]();
  project.write("src/tool.py", "def tool():\n    return 2\n");
  await assert.rejects(refreshWorldModel({ root: project.root }), { code: BUNDLE });
});

test("a World is kept only when Lode's own store named its files, it is this Project's, and the operation is open and holds its lock", async () => {
  restore();
  const { storage } = inspectProject(project.root),
    worldModelId = currentWorld(),
    store = () => new LocalJsonWorldModelStoreAdapter({ projectRoot: project.root, storage }),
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
  const counts = [];
  await assert.rejects(
    withRefreshWriterLease({ projectRoot: project.root, projectId: storage.projectId, storage }, async (writerLease) => {
      counts.push(await verifications(store(), { writerLease }));
      counts.push(await verifications(store(), { writerLease, between: interference()["lock taken over"] }));
    }),
    { code: LEASE },
  );
  assert.deepEqual(counts, [1, 2]);
  // An adapter of someone else, even one that extends Lode's.
  assert.equal(await verifications(new (class extends LocalJsonWorldModelStoreAdapter {})({ projectRoot: project.root, storage })), 2);
  // The Git store names no files.
  const nameless = store();
  nameless.readSnapshot = (id) => LocalJsonWorldModelStoreAdapter.prototype.readSnapshot.call(nameless, id);
  assert.equal(await verifications(nameless), 2);
  // Recorded under another folder, as in a copied Project.
  const copied = store();
  copied.readSnapshot = async (id, options) => {
    const entry = await LocalJsonWorldModelStoreAdapter.prototype.readSnapshot.call(copied, id, options);
    return { ...entry, document: { ...entry.document, projectRoot: path.join(project.base, "elsewhere") } };
  };
  assert.equal(await verifications(copied), 2);
  // A value that freezing cannot protect.
  assert.equal(await verifications(store(), { document: ({ document }) => ({ ...document, extra: new Date(0) }) }), 2);
});
