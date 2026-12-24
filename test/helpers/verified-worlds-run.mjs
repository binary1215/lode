// Child process of test/verified-worlds.test.mjs: `node verified-worlds-run.mjs <empty folder>`
// with a JSON list of cases on standard input and their results on standard output.
// It is a process of its own because it marks the source of three modules as they load,
// which only works where none of them is loaded yet. The product knows no test switch.
//
// Each case runs twice from the same start: as the code is, and with every read of a
// World a full one, which is what a refresh did before. A result says how the first run
// ended and what, if anything, the second did otherwise.
import assert from "node:assert/strict";
import fs from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import zlib from "node:zlib";
import { sha256Hex } from "../../scripts/lib/core/digest.mjs";

// Where something is made to happen in the middle of a refresh or a status read.
const POINTS = {
  "incremental-refresh.mjs": {
    "in the fast path": "const covered = sourceTreeMatchesPublishedFiles({",
    "after the first read": "const preflight = preparePostRefreshProjection({",
    "before the scan": "const repositoryScanExecution = await executeIncrementalRepositoryScan({",
    "before the receipt": "const receipt = buildReceipt({\n    request,\n    previousSnapshot,",
    "before the storing build": "let world = stored;",
    "after publication": "if (!requiresRefresh) {",
    "after the receipt": "const pointer = buildPointer(receipt);\n  atomicWrite(currentFile(projectRoot, inspected.storage),",
    "before the last status read": "const freshness = await inspectWorldModel(",
  },
  "world-model.mjs": {
    "before the last read": "const currentPointerEntry = adapter.readPointer();",
    "after the last read": "const existingSnapshot = await adapter.readSnapshot(worldModelId);",
    "before the last comparison": "const previousFiles = requirePreviousWorld ?",
    "before the pointers move": "if (!untouchedSince(previousFiles)) return false;",
    "after the last comparison": "graphPointerAttempted = true;",
  },
};
const base = process.argv[2];
for (const name of ["LODE_AGENT_OPERATIONAL_STATE_ROOT", "HEAD_AGENT_OPERATIONAL_STATE_ROOT"]) process.env[name] = path.join(base, "operational");

const marked = [];
let fullReads = false,
  reach = () => {};
globalThis.__verifiedWorldsTest = { reach: (point) => reach(point), fullReads: () => fullReads };
const hook = registerHooks({
  load(url, context, next) {
    const loaded = next(url, context),
      name = url.split("/").pop();
    if (!url.includes("/scripts/lib/world/") || !(POINTS[name] || name === "verified-worlds.mjs")) return loaded;
    let source = loaded.source.toString().replaceAll("\r\n", "\n");
    const put = (point, mark, text) => {
      assert.equal(source.split(mark).length, 2, `The place is not there exactly once in ${name}: ${mark}`);
      source = source.replace(mark, () => text);
      marked.push(point);
    };
    for (const [point, mark] of Object.entries(POINTS[name] ?? {}))
      put(point, mark, `globalThis.__verifiedWorldsTest.reach(${JSON.stringify(point)});\n${mark}`);
    if (name === "verified-worlds.mjs")
      put(
        "full reads",
        "  const state = { active: true,",
        "  if (globalThis.__verifiedWorldsTest.fullReads()) return { close() {} };\n  const state = { active: true,",
      );
    return { ...loaded, source };
  },
});
const { initializeProject, inspectProject } = await import("../../scripts/lib/session/lode-core.mjs");
const { initializeOrResumeProject } = await import("../../scripts/lib/session/project-bootstrap.mjs");
const { adoptVerifiedProjectCopy } = await import("../../scripts/lib/storage/project-copy-adoption.mjs");
const { buildWorldModel } = await import("../../scripts/lib/world/world-model.mjs");
const { inspectIncrementalRefresh, refreshWorldModel } = await import("../../scripts/lib/world/incremental-refresh.mjs");
const { setPostRefreshProjectionPolicy } = await import("../../scripts/lib/world/post-refresh-projection.mjs");
const { LocalJsonWorldModelStoreAdapter } = await import("../../scripts/lib/world/world-model-store.mjs");
const { graphProjectionCanonicalJson } = await import("../../scripts/lib/world/graph-projection-adapter.mjs");
const { HistoricalWorldModelStoreAdapter } = await import("./historical-snapshot-writers.mjs");
hook.deregister();

const pluginRoot = path.resolve(import.meta.dirname, "../..");
const root = path.join(base, "프로젝트 one"),
  elsewhere = path.join(base, "elsewhere");
const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const remove = (folder) => fs.rmSync(folder, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
const copy = (from, to) => {
  remove(to);
  fs.cpSync(from, to, { recursive: true, preserveTimestamps: true });
};
const write = (name, text, folder = root) => fs.writeFileSync(path.join(folder, name), text);
let store, pointer, firstWorld, firstPointer;
const currentWorld = () => readJson(pointer).worldModelId;
const snapshotFile = () => {
  const plain = path.join(store, "world-model/snapshots", `${currentWorld()}.json`);
  return fs.existsSync(plain) ? plain : `${plain}.gz`;
};

async function plainProject(folder) {
  fs.mkdirSync(path.join(folder, "src"), { recursive: true });
  write("src/kept.mjs", "export function kept(value) {\n  return value;\n}\n", folder);
  write("src/user.mjs", 'import { kept } from "./kept.mjs";\nexport const used = kept(1);\n', folder);
  write("src/gone.mjs", "export const gone = 1;\n", folder);
  write("src/tool.py", "def tool():\n    return 1\n", folder);
  write("notes.md", "# Notes\n\nSee [the code](src/kept.mjs).\n", folder);
  initializeProject({ root: folder, pluginRoot, runtimes: ["claude"] });
  store = path.join(folder, inspectProject(folder).storage.directory);
  pointer = path.join(store, "world-model/current.json");
  firstWorld = (await buildWorldModel({ root: folder })).snapshot.worldModelId;
  firstPointer = fs.readFileSync(pointer);
  write("src/kept.mjs", "export function kept(value) {\n  return value + 1;\n}\n", folder);
  await refreshWorldModel({ root: folder });
}
// A Project whose World was recorded under another folder.
async function fromElsewhere(adopt) {
  await plainProject(elsewhere);
  copy(elsewhere, root);
  await adopt();
}
// The states a refresh can start from. Each is made once and copied for every run.
const STARTS = {
  plain: () => plainProject(root),
  "automatic documents": async () => {
    await plainProject(root);
    setPostRefreshProjectionPolicy({ root, mode: "automatic" });
    await refreshWorldModel({ root });
  },
  // The pointers as beta.80 wrote them, without the reader they need.
  "older pointers": async () => {
    await plainProject(root);
    const rewrite = (file, change) => {
      const document = readJson(file);
      delete document.readerRequirements.minimumReader;
      delete document.readerRequirements.writer;
      change(document);
      fs.writeFileSync(file, JSON.stringify(document));
    };
    rewrite(pointer, () => {});
    rewrite(path.join(store, "graph-projection/current.json"), (document) => {
      delete document.pointerId;
      delete document.pointerHash;
      const pointerHash = sha256Hex(graphProjectionCanonicalJson(document));
      Object.assign(document, { pointerId: `graph-projection-pointer-${pointerHash.slice(0, 24)}`, pointerHash });
    });
  },
  // The current World in a plain file, as older versions wrote it.
  "plain file": async () => {
    await plainProject(root);
    const file = snapshotFile();
    fs.writeFileSync(file.slice(0, -".gz".length), zlib.gunzipSync(fs.readFileSync(file)));
    fs.rmSync(file);
  },
  // The current World is in the Git snapshot store, which only older versions wrote.
  "Git store": async () => {
    await plainProject(root);
    const { storage } = inspectProject(root),
      { document } = await new LocalJsonWorldModelStoreAdapter({ projectRoot: root, storage }).readSnapshot(currentWorld());
    fs.rmSync(snapshotFile());
    await new HistoricalWorldModelStoreAdapter({ projectRoot: root, storage, snapshotEncoding: "git" }).writeSnapshot(document.worldModelId, document);
    assert.equal(fs.existsSync(snapshotFile()), false);
  },
  moved: () =>
    fromElsewhere(async () => {
      remove(elsewhere);
      await initializeOrResumeProject({ root, pluginRoot, instructionIntegration: "preserve" });
    }),
  copied: () =>
    fromElsewhere(() => {
      // The folder it came from cannot be proved.
      const project = path.join(store.replace(elsewhere, root), "project.json"),
        manifest = path.join(store.replace(elsewhere, root), "generated/manifest.json");
      fs.writeFileSync(project, `${JSON.stringify({ ...readJson(project), projectRoot: "C:/unproved/another-folder" }, null, 2)}\n`);
      const document = readJson(manifest);
      document.managed.find((entry) => entry.path.endsWith("/project.json")).sha256 = sha256Hex(fs.readFileSync(project));
      fs.writeFileSync(manifest, `${JSON.stringify(document, null, 2)}\n`);
      remove(elsewhere);
      adoptVerifiedProjectCopy({ root, pluginRoot });
    }),
};
const starts = new Map();
async function restore(name) {
  if (!starts.has(name)) {
    remove(root);
    await STARTS[name]();
    // utimes sets whole milliseconds; from such a time a damaged bundle gets exactly its own back.
    const bundles = path.join(store.replace(elsewhere, root), "snapshot-bundles");
    for (const name of fs.readdirSync(bundles)) {
      const { atime, mtime } = fs.statSync(path.join(bundles, name));
      fs.utimesSync(path.join(bundles, name), atime, mtime);
    }
    const saved = path.join(base, `start ${starts.size}`);
    copy(root, saved);
    starts.set(name, { saved, firstWorld, firstPointer, directory: path.basename(store) });
  }
  const start = starts.get(name);
  copy(start.saved, root);
  ({ firstWorld, firstPointer } = start);
  store = path.join(root, start.directory);
  pointer = path.join(store, "world-model/current.json");
}

// Two caches hold the times and numbers of files and stamps of them. Each run has files
// of its own, so those differ between any two runs; everything else in them is compared.
const TIMES = new Set(["mtimeNs", "ctimeNs", "ino", "dev", "stamp", "snapshotStore"]);
const CACHES = ["refresh/file-stat-cache.json", "refresh/input-generation.json"];
function filesNow() {
  const files = {};
  for (const entry of fs.readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath, entry.name),
      name = path.relative(root, file).replaceAll("\\", "/"),
      stored = path.relative(store, file).replaceAll("\\", "/");
    if (CACHES.includes(stored)) files[name] = JSON.parse(fs.readFileSync(file, "utf8"), (key, value) => (TIMES.has(key) ? typeof value : value));
    // A lock that was taken over stays; its owner file holds the time it was taken.
    else files[name] = stored === "refresh/writer.lock/owner.json" ? "left behind" : sha256Hex(fs.readFileSync(file));
  }
  return files;
}
// What a refresh publishes: the graph pointer, its own pointer and the receipts.
const requests = () => Object.keys(filesNow()).filter((name) => name.includes("/refresh/requests/")).length;
const published = () => Object.entries(filesNow()).filter(([name]) => /\/(graph-projection|refresh)\/current\.json$|\/incremental-refresh-receipt-/.test(name));
const flip = (file) => {
  const bytes = fs.readFileSync(file);
  bytes[bytes.length >> 1] ^= 255;
  fs.writeFileSync(file, bytes);
};

const edited = () => write("src/kept.mjs", "export function kept(value) {\n  return value + 2;\n}\n"),
  added = () => write("src/added.mjs", 'import { kept } from "./kept.mjs";\nexport const added = kept(2);\n'),
  removed = () => fs.rmSync(path.join(root, "src/gone.mjs"));
const CHANGES = {
  nothing: () => {},
  edited,
  added,
  removed,
  "all three": () => [edited, added, removed].forEach((change) => change()),
  // Without the caches a refresh with nothing changed takes the full path as well.
  "caches dropped": () => CACHES.forEach((name) => fs.rmSync(path.join(store, name), { force: true })),
};

// What can happen to the stored World of the start. Each finds its files at once and
// gives what then does it.
const onBundle = (act) => () => {
  const bundle = path.join(root, JSON.parse(zlib.gunzipSync(fs.readFileSync(snapshotFile()))).code.address);
  return () => act(bundle);
};
const onSnapshot = (act) => () => {
  const file = snapshotFile();
  return () => act(file);
};
const onEarlierSnapshot = (act) => () => {
  const file = path.join(store, "world-model/snapshots", `${readJson(pointer).previousWorldModelId}.json.gz`);
  return () => act(file);
};
const EVENTS = {
  "bundle damaged": onBundle(flip),
  "bundle damaged, size and time kept": onBundle((bundle) => {
    const { atime, mtime } = fs.statSync(bundle);
    flip(bundle);
    fs.utimesSync(bundle, atime, mtime);
  }),
  // Damaged, and for that moment another World is named: the second time the pointer is put back.
  "bundle damaged, pointer changed and put back": () => {
    const damage = EVENTS["bundle damaged"](),
      own = fs.readFileSync(pointer);
    let times = 0;
    return () => {
      times += 1;
      if (times === 1) damage();
      fs.writeFileSync(pointer, times === 1 ? firstPointer : own);
    };
  },
  "snapshot packed again twice, then removed": () => {
    const again = EVENTS["snapshot packed again"](),
      remove = EVENTS["snapshot removed"]();
    let times = 0;
    return () => (++times < 3 ? again() : remove());
  },
  "bundle removed": onBundle((bundle) => fs.rmSync(bundle)),
  "snapshot damaged": onSnapshot(flip),
  "snapshot removed": onSnapshot((file) => fs.rmSync(file)),
  "snapshot packed again": onSnapshot((file) => {
    const before = fs.readFileSync(file),
      again = [1, 9].map((level) => zlib.gzipSync(zlib.gunzipSync(before), { level })).find((bytes) => !bytes.equals(before));
    assert.ok(again);
    fs.writeFileSync(file, again);
  }),
  "snapshot touched": onSnapshot((file) => {
    const { atime, mtimeMs } = fs.statSync(file);
    fs.utimesSync(file, atime, new Date(mtimeMs + 60_000));
  }),
  // As a backup that copies by link does.
  "snapshot linked": onSnapshot((file) => {
    const link = path.join(base, "linked from outside");
    fs.rmSync(link, { force: true });
    fs.linkSync(file, link);
  }),
  "snapshot holds null": onSnapshot((file) => fs.writeFileSync(file, zlib.gzipSync("null"))),
  // The World before the current one, which the pointer names and no build reads.
  "earlier snapshot holds null": onEarlierSnapshot((file) => fs.writeFileSync(file, zlib.gzipSync("null"))),
  "earlier snapshot damaged": onEarlierSnapshot(flip),
  "earlier snapshot removed": onEarlierSnapshot((file) => fs.rmSync(file)),
  "pointer changed": () => () => fs.writeFileSync(pointer, firstPointer),
  "pointer removed": () => () => fs.rmSync(pointer),
  "lock taken over": () => () => {
    const owner = path.join(store, "refresh/writer.lock/owner.json");
    fs.writeFileSync(owner, `${JSON.stringify({ ...readJson(owner), token: "0".repeat(32) }, null, 2)}\n`);
  },
};

// Where a document that leaves the refresh is frozen. Constants of the scan rules are.
function frozenIn(value, at = "") {
  if (value === null || typeof value !== "object") return [];
  return Object.isFrozen(value) ? [at] : Object.entries(value).flatMap(([key, nested]) => frozenIn(nested, `${at}/${key}`));
}
// World stores that are not Lode's own. `handed` gets what they gave and were given.
const METHODS = ["describe", "readPointer", "readSnapshot", "writePointer", "writeSnapshot", "listSnapshotIds"];
const lodeStore = () => new LocalJsonWorldModelStoreAdapter({ projectRoot: root, storage: inspectProject(root).storage });
const keeping = (handed, readSnapshot) =>
  async function (...args) {
    const entry = await readSnapshot(...args);
    if (entry) handed.push(entry.document);
    return entry;
  };
const STORES = {
  "another object": (handed) => {
    const inner = lodeStore(),
      outer = { adapterVersion: inner.adapterVersion };
    for (const name of METHODS) outer[name] = (...args) => inner[name](...args);
    outer.readSnapshot = keeping(handed, outer.readSnapshot);
    outer.writeSnapshot = (id, document) => {
      handed.push(document);
      return inner.writeSnapshot(id, document);
    };
    return outer;
  },
  "Lode's with a method of its own": (handed) => {
    const store = lodeStore();
    store.readSnapshot = keeping(handed, store.readSnapshot.bind(store));
    return store;
  },
};

let worldReads = 0;
const { readSnapshot } = LocalJsonWorldModelStoreAdapter.prototype;
LocalJsonWorldModelStoreAdapter.prototype.readSnapshot = function (...args) {
  worldReads += 1;
  return readSnapshot.apply(this, args);
};

// One run from the start; `event` happens once, at the first time `point` is reached, or
// before the run when there is no point; with `every`, each time it is reached. `second`: the run is the second of two, so it
// finds the caches the first one wrote. `afterwards`: also what a status read says then;
// `build`: an explicit build instead of a refresh. `rebuild`: what an explicit rebuild does then, after pointer and files were looked at.
async function run({ start = "plain", change = "nothing", options = {}, worldStore, event, point, every = false, second = false, read = false, build = false, afterwards = false, rebuild = false }) {
  await restore(start);
  if (second) await refreshWorldModel({ root });
  const before = currentWorld(),
    act = event && EVENTS[event](),
    passed = [],
    handed = [];
  CHANGES[change]();
  if (event && !point) act();
  const earlier = JSON.stringify(published()),
    earlierRequests = requests();
  const given = { root, ...options, ...(worldStore ? { storeAdapter: STORES[worldStore](handed) } : {}) };
  let acted = 0;
  reach = (name) => {
    passed.push(name);
    if (name === point && (every || !acted)) {
      acted += 1;
      act();
    }
  };
  worldReads = 0;
  let ended;
  try {
    const answer = await (read ? inspectIncrementalRefresh : build ? buildWorldModel : refreshWorldModel)(given);
    ended = { status: answer.status, documents: answer.postRefreshProjection?.status, answer, frozen: frozenIn(answer) };
  } catch (error) {
    ended = { code: error.code, message: error.message };
  } finally {
    reach = () => {};
  }
  const reads = worldReads;
  if (point) assert.ok(acted > 0, `${point} was not reached`);
  if (worldStore) {
    assert.ok(handed.length > 0, "The store was not asked");
    ended.frozen?.push(...handed.flatMap((document) => frozenIn(document)));
  }
  if (afterwards)
    ended.afterwards = await inspectIncrementalRefresh({ root }).then(
      ({ status }) => status,
      ({ code }) => code,
    );
  ended.published = JSON.stringify(published()) !== earlier;
  ended.requested = requests() - earlierRequests;
  const now = fs.existsSync(pointer) ? currentWorld() : null;
  ended.pointer = now === null ? "gone" : now === before ? "as before" : now === firstWorld ? "the other World" : "new World";
  const files = filesNow();
  if (rebuild)
    ended.rebuilt = await buildWorldModel({ root }).then(
      ({ status }) => status,
      ({ code }) => code,
    );
  return { ended: { ...ended, passed, files }, reads };
}

const results = [];
for (const one of JSON.parse(fs.readFileSync(0, "utf8"))) {
  const now = await run(one);
  fullReads = true;
  const full = await run(one);
  fullReads = false;
  let difference = null;
  try {
    assert.deepEqual(now.ended, full.ended);
  } catch (error) {
    difference = error.message;
  }
  const { answer, files, ...ended } = now.ended;
  results.push({ ...ended, difference, reads: now.reads, fullReads: full.reads });
}
process.stdout.write(JSON.stringify({ marked: marked.sort(), results }));
