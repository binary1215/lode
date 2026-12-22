import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { addMemory, listMemory } from "../scripts/lib/session/bounded-memory.mjs";
import { inspectProject } from "../scripts/lib/session/lode-core.mjs";
import { createLodeSession, withSessionRoute } from "../scripts/lib/session/session-routing.mjs";
import { recordSessionWorkEvidence } from "../scripts/lib/session/session-work-context.mjs";
import { exportProjectBundle, importProjectBundle, inspectProjectBundle, projectBundleSummary } from "../scripts/lib/storage/project-portability.mjs";
import { fixture, pluginRoot, snapshot } from "./helpers/session-work-linkage-fixture.mjs";

const environment = {};
const sha = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");
const note = (text) => `- [m1] 2026-12-22 · ${text} · basis: test\n`;
const PROJECT = ".lode/memory.md";

function project(t) {
  const f = fixture(t),
    id = f.session.sessionId,
    SESSION = `.lode/sessions/by-id/${id}/memory.md`;
  let count = 0;
  const at = (root, relative) => path.join(root, relative),
    write = (relative, content, root = f.root) => fs.writeFileSync(at(root, relative), content),
    read = (root, relative) => fs.readFileSync(at(root, relative), "utf8"),
    folder = () => {
      const target = path.join(f.base, `target-${(count += 1)}`);
      fs.mkdirSync(target);
      return target;
    },
    bundle = (options = {}, sessionId = id) =>
      withSessionRoute(f.root, sessionId, () =>
        exportProjectBundle({ root: f.root, destination: path.join(f.base, `bundle-${(count += 1)}`), environment, ...options }),
      ),
    load = (bundleRoot, root, options = {}) => importProjectBundle({ root, bundleRoot, pluginRoot, environment, ...options });
  return { ...f, id, SESSION, write, read, folder, bundle, load };
}

// Changes a bundle's manifest and gives it the identity of its new bytes.
function forge(bundleRoot, change) {
  const file = path.join(bundleRoot, "manifest.json"),
    manifest = JSON.parse(fs.readFileSync(file));
  change(manifest);
  const bytes = Buffer.from(JSON.stringify(manifest, null, 2) + "\n"),
    manifestSha256 = sha(bytes),
    intentFile = path.join(bundleRoot, "export-intent.json");
  fs.writeFileSync(file, bytes);
  const intent = JSON.parse(fs.readFileSync(intentFile));
  fs.writeFileSync(intentFile, JSON.stringify({ ...intent, bundleId: `project-bundle-${manifestSha256.slice(0, 24)}`, manifestSha256 }, null, 2) + "\n");
}

test("a Project without memory files exports and imports without any mention of memory", (t) => {
  const p = project(t);
  let scope;
  const exported = p.bundle({ onExportScope: (notice) => void (scope = notice) }),
    inspected = inspectProjectBundle({ bundleRoot: exported.bundleRoot });
  for (const value of [exported, inspected.manifest, projectBundleSummary(inspected), p.load(exported.bundleRoot, p.folder())])
    assert(!Object.hasOwn(value, "memory"));
  assert(!Object.hasOwn(scope, "memoryFilesIncluded"));
});

test("both files travel in their own manifest entry and arrive byte for byte in a new folder", (t) => {
  const p = project(t),
    projectText = "\uFEFFmy own line\r\n" + note("project"),
    sessionText = note("session") + "no line ending";
  p.write(PROJECT, projectText);
  p.write(p.SESSION, sessionText);
  p.write(".lode/sessions/memory.md", note("OTHER_SESSION"));
  let scope;
  const exported = p.bundle({ onExportScope: (notice) => void (scope = notice) });
  assert.deepEqual(exported.memory.carried, [PROJECT, p.SESSION]);
  assert.deepEqual(exported.memory.notCarried, []);
  assert.match(exported.memory.note, /before 0\.3\.0-beta\.145 import everything else in it and leave memory out/);
  assert.deepEqual(scope.memoryFilesIncluded, [PROJECT, p.SESSION]);
  const inspected = inspectProjectBundle({ bundleRoot: exported.bundleRoot }),
    { manifest } = inspected;
  assert(!manifest.files.some((file) => file.path.endsWith("memory.md")));
  assert.deepEqual(manifest.memory, {
    schemaVersion: 1,
    files: [
      { path: PROJECT, bytes: Buffer.byteLength(projectText), sha256: sha(projectText) },
      { path: p.SESSION, bytes: Buffer.byteLength(sessionText), sha256: sha(sessionText) },
    ],
  });
  const { memory } = projectBundleSummary(inspected);
  assert.equal(memory.status, "present");
  assert.deepEqual(
    memory.files.map((file) => file.scope),
    ["project", "session"],
  );
  for (const name of fs.readdirSync(path.join(exported.bundleRoot, "objects")))
    assert.doesNotMatch(fs.readFileSync(path.join(exported.bundleRoot, "objects", name), "utf8"), /OTHER_SESSION/);
  const target = p.folder(),
    imported = p.load(exported.bundleRoot, target);
  assert.equal(imported.status, "imported");
  assert.deepEqual(imported.memory, { written: [PROJECT, p.SESSION], alreadyPresent: [], archived: [] });
  assert.equal(p.read(target, PROJECT), projectText);
  assert.equal(p.read(target, p.SESSION), sessionText);
  assert.equal(withSessionRoute(target, p.id, () => inspectProject(target)).status, "ready");
  assert.equal(withSessionRoute(target, p.id, () => listMemory({ root: target, environment })).items[0].text, "session");
  // The imported Project is an ordinary one: it exports its memory again.
  const again = withSessionRoute(target, p.id, () => exportProjectBundle({ root: target, destination: path.join(p.base, "again"), environment }));
  assert.deepEqual(inspectProjectBundle({ bundleRoot: again.bundleRoot }).manifest.memory, manifest.memory);
});

test("importing the same bundle again leaves edited target memory alone and archives the bundle's", (t) => {
  const p = project(t);
  p.write(PROJECT, note("from source"));
  p.write(p.SESSION, note("from source session"));
  const { bundleRoot, bundleId } = p.bundle(),
    target = p.folder(),
    folder = `.lode/sessions/by-id/${p.id}/imports/${bundleId}/memory`;
  p.load(bundleRoot, target);
  const same = p.load(bundleRoot, target);
  assert.equal(same.status, "existing-project-originals-identical");
  assert.equal(same.persisted, false);
  assert.deepEqual(same.memory, { written: [], alreadyPresent: [PROJECT, p.SESSION], archived: [] });
  p.write(PROJECT, "edited by hand\n", target);
  fs.rmSync(path.join(target, p.SESSION));
  const second = p.load(bundleRoot, target);
  assert.deepEqual(second.memory.written, [p.SESSION]);
  assert.deepEqual(
    second.memory.archived.map(({ scope, target: name, archivedAs }) => [scope, name, archivedAs]),
    [["project", PROJECT, `${folder}/project.md`]],
  );
  assert.match(second.memory.archived[0].reason, /already has its own memory file/);
  assert.match(second.memory.note, /copy the lines you want into the target file/);
  assert.equal(second.persisted, true);
  assert.equal(p.read(target, PROJECT), "edited by hand\n");
  assert.equal(p.read(target, `${folder}/project.md`), note("from source"));
  // Repeating it adds nothing, and an archived copy a person edited is kept beside a new one.
  const before = snapshot(target);
  assert.equal(p.load(bundleRoot, target).memory.archived[0].archivedAs, `${folder}/project.md`);
  assert.deepEqual(snapshot(target), before);
  p.write(`${folder}/project.md`, "annotated\n", target);
  assert.equal(p.load(bundleRoot, target).memory.archived[0].archivedAs, `${folder}/project-2.md`);
  assert.equal(p.read(target, `${folder}/project.md`), "annotated\n");
});

test("a Session imported into the same existing Project brings its own memory and never the Project's", (t) => {
  const p = project(t),
    target = p.folder();
  p.load(p.bundle().bundleRoot, target);
  // Two more Sessions in the source; the target holds the Project but not them.
  const [first, second] = ["first", "second"].map((name) => {
    const { sessionId } = createLodeSession({ root: p.root, purpose: name });
    withSessionRoute(p.root, sessionId, () => {
      recordSessionWorkEvidence({ root: p.root, input: { summary: name } });
      addMemory({ root: p.root, text: `${name} note`, basis: "b", environment });
    });
    return sessionId;
  });
  p.write(PROJECT, note("SOURCE PROJECT"));
  const file = (id) => `.lode/sessions/by-id/${id}/memory.md`;
  // The target has no Project memory: that is its state, so the source's is archived.
  const one = p.load(p.bundle({}, first).bundleRoot, target);
  assert.equal(one.status, "selected-session-imported");
  assert.deepEqual(one.memory.written, [file(first)]);
  assert.match(one.memory.archived[0].reason, /stays as it is: empty/);
  assert.equal(p.read(target, one.memory.archived[0].archivedAs), note("SOURCE PROJECT"));
  assert(!fs.existsSync(path.join(target, PROJECT)));
  assert.match(p.read(target, file(first)), /first note/);
  // Both differ in the target: the import still succeeds and both stay.
  p.write(PROJECT, note("TARGET PROJECT"), target);
  p.write(file(first), "target's own\n", target);
  withSessionRoute(p.root, first, () => addMemory({ root: p.root, text: "later note", basis: "b", environment }));
  const two = p.load(p.bundle({}, first).bundleRoot, target);
  assert.deepEqual(two.memory.written, []);
  assert.deepEqual(
    two.memory.archived.map((entry) => entry.scope),
    ["project", "session"],
  );
  assert.equal(p.read(target, PROJECT), note("TARGET PROJECT"));
  assert.equal(p.read(target, file(first)), "target's own\n");
  assert.match(p.read(target, two.memory.archived[1].archivedAs), /later note/);
  // Something that is not a file in the memory file's place does not stop it either.
  fs.rmSync(path.join(target, PROJECT));
  fs.mkdirSync(path.join(target, PROJECT));
  const three = p.load(p.bundle({}, second).bundleRoot, target);
  assert.deepEqual(three.memory.written, [file(second)]);
  assert.equal(three.memory.archived.length, 1);
});

test("a folder without a Project keeps a memory file it already had", (t) => {
  const p = project(t),
    target = p.folder();
  p.write(PROJECT, note("source"));
  fs.mkdirSync(path.join(target, ".lode"));
  p.write(PROJECT, "was here\n", target);
  const imported = p.load(p.bundle().bundleRoot, target);
  assert.equal(imported.status, "imported");
  assert.equal(p.read(target, PROJECT), "was here\n");
  assert.equal(p.read(target, imported.memory.archived[0].archivedAs), note("source"));
});

test("an unusable memory file is named, not carried, and does not stop the export", (t) => {
  const p = project(t);
  p.write(PROJECT, note("kept"));
  for (const [reasonCode, content] of [
    ["MEMORY_FILE_NOT_UTF8", Buffer.from([0xff, 0xfe, 0x41])],
    ["MEMORY_FILE_TOO_LARGE", "z".repeat(64 * 1024 + 1)],
    ["MEMORY_FORMAT_UNSUPPORTED", "<!-- lode-memory 2 next=1 -->\n"],
  ]) {
    p.write(p.SESSION, content);
    const exported = p.bundle();
    assert.equal(exported.status, "exported");
    assert.deepEqual(exported.memory.carried, [PROJECT]);
    assert.deepEqual(
      exported.memory.notCarried.map((entry) => [entry.path, entry.reasonCode]),
      [[p.SESSION, reasonCode]],
    );
  }
  fs.rmSync(path.join(p.root, PROJECT));
  const none = p.bundle();
  assert(!Object.hasOwn(inspectProjectBundle({ bundleRoot: none.bundleRoot }).manifest, "memory"));
  assert.equal(none.memory.notCarried.length, 1);
  assert(!Object.hasOwn(none.memory, "note"));
});

test("LODE_AGENT_MEMORY governs export and import", (t) => {
  const p = project(t);
  p.write(PROJECT, note("project"));
  p.write(p.SESSION, note("session"));
  const using = (value) => ({ environment: { LODE_AGENT_MEMORY: value } }),
    paths = (entries) => entries.map((entry) => entry.path ?? entry.target);
  for (const value of ["session", "misspelt"]) {
    const { memory } = p.bundle(using(value));
    assert.deepEqual(memory.carried, [p.SESSION]);
    assert.deepEqual(paths(memory.notCarried), [PROJECT]);
    assert.equal(memory.notCarried[0].reasonCode, "MEMORY_SCOPE_DISABLED");
  }
  const none = p.bundle(using("none"));
  assert.deepEqual([none.memory.carried, paths(none.memory.notCarried)], [[], [PROJECT, p.SESSION]]);
  assert(!Object.hasOwn(inspectProjectBundle({ bundleRoot: none.bundleRoot }).manifest, "memory"));
  const { bundleRoot } = p.bundle();
  for (const [value, written, archived] of [
    ["session", [p.SESSION], [PROJECT]],
    ["none", [], [PROJECT, p.SESSION]],
  ]) {
    const target = p.folder(),
      { memory } = p.load(bundleRoot, target, using(value));
    assert.deepEqual([memory.written, paths(memory.archived)], [written, archived]);
    assert.match(memory.archived[0].reason, /LODE_AGENT_MEMORY/);
    for (const name of [PROJECT, p.SESSION]) assert.equal(fs.existsSync(path.join(target, name)), written.includes(name));
    for (const entry of memory.archived) assert.match(p.read(target, entry.archivedAs), /project|session/);
  }
});

test("a bad memory entry is refused before anything is written", (t) => {
  const p = project(t);
  p.write(PROJECT, note("project"));
  const put = (manifest, bundleRoot, bytes) => {
    fs.writeFileSync(path.join(bundleRoot, "objects", `${sha(bytes)}.bin`), bytes);
    Object.assign(manifest.memory.files[0], { bytes: bytes.length, sha256: sha(bytes) });
  };
  const cases = [
    (manifest) => (manifest.memory = null),
    (manifest) => (manifest.memory.schemaVersion = 2),
    (manifest) => (manifest.memory.files = []),
    (manifest) => (manifest.memory.extra = true),
    (manifest) => (manifest.memory.files[0].extra = true),
    (manifest) => manifest.memory.files.push({ ...manifest.memory.files[0] }),
    (manifest) => (manifest.memory.files[0].path = ".lode/project.json"),
    (manifest) => (manifest.memory.files[0].path = "../memory.md"),
    (manifest) => (manifest.memory.files[0].sha256 = "../../elsewhere"),
    (manifest, bundleRoot) => put(manifest, bundleRoot, Buffer.from([0xff])),
    (manifest, bundleRoot) => put(manifest, bundleRoot, Buffer.alloc(64 * 1024 + 1, 0x61)),
  ];
  const source = p.bundle().bundleRoot;
  for (const [index, change] of cases.entries()) {
    const bundleRoot = path.join(p.base, `forged-${index}`),
      target = p.folder();
    fs.cpSync(source, bundleRoot, { recursive: true });
    forge(bundleRoot, (manifest) => change(manifest, bundleRoot));
    assert.throws(() => inspectProjectBundle({ bundleRoot }), { code: "PROJECT_BUNDLE_MANIFEST_INVALID" }, `case ${index}`);
    assert.throws(() => p.load(bundleRoot, target), { code: "PROJECT_BUNDLE_MANIFEST_INVALID" }, `case ${index}`);
    assert.deepEqual(fs.readdirSync(target), []);
  }
  const target = p.folder();
  fs.appendFileSync(path.join(source, "objects", `${sha(note("project"))}.bin`), "tampered");
  assert.throws(() => p.load(source, target), { code: "PROJECT_COPY_SOURCE_CHANGED" });
  assert.deepEqual(fs.readdirSync(target), []);
});

test("an interrupted import finishes on repeat without archiving its own files", (t) => {
  const p = project(t);
  p.write(PROJECT, note("project"));
  p.write(p.SESSION, note("session"));
  const { bundleRoot } = p.bundle();
  for (const stage of ["memory", "generated", "project"]) {
    const target = p.folder();
    assert.throws(
      () =>
        p.load(bundleRoot, target, {
          onPublication(kind) {
            if (kind === stage) throw new Error("interrupted");
          },
        }),
      /interrupted/,
    );
    const { status, memory } = p.load(bundleRoot, target);
    assert.equal(status, "imported");
    assert.deepEqual([...memory.written, ...memory.alreadyPresent].sort(), [PROJECT, p.SESSION].sort());
    assert.deepEqual(memory.archived, []);
    assert.equal(p.read(target, p.SESSION), note("session"));
  }
});
