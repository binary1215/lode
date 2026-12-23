import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { readSessionWorkEvidenceOwner, recordSessionWorkEvidence } from "../scripts/lib/session/session-work-context.mjs";
import { sessionTodoReader } from "../scripts/lib/session/session-work-todo.mjs";
import { refreshProjectGraphIndex } from "../scripts/lib/world/discovery-index.mjs";
import { fixture } from "./helpers/session-work-linkage-fixture.mjs";

const RECORDS_AT = new Date("2026-01-01T00:00:00Z"),
  INDEX_AT = new Date("2026-01-01T00:01:00Z"),
  DAMAGED_AT = new Date("2026-01-01T00:02:00Z");
const todo = (name) => ({ todos: [{ todoId: `todo-${name}`, task: `Do ${name}`, status: "pending", nextAction: "Start", origin: "user-directed" }] });

// Three records with one to-do each, all written before the index.
function project(t) {
  const f = fixture(t),
    indexFile = path.join(f.root, ".lode/graph-discovery/index.json"),
    saved = Object.fromEntries(["first", "second", "third"].map((name) => [name, f.save(todo(name)).file]));
  for (const file of Object.values(saved)) fs.utimesSync(file, RECORDS_AT, RECORDS_AT);
  fs.utimesSync(indexFile, INDEX_AT, INDEX_AT);
  const relative = (file) => path.relative(f.root, file).replaceAll("\\", "/"),
    index = () => JSON.parse(fs.readFileSync(indexFile, "utf8")),
    listed = (file) => ({
      entry: index().entries.some((entry) => entry.path === relative(file)),
      row: index().sessionWorkNavigation.rows.some((row) => row.path === relative(file)),
      todoRow: index().sessionTodoNavigation.rows.some((row) => row.path === relative(file)),
    }),
    owner = readSessionWorkEvidenceOwner({ root: f.root, sessionId: f.session.sessionId, storage: f.storage }),
    // A reader each: one that has met the damaged record no longer uses the index.
    answers = () => ["first", "second", "none"].map((name) => sessionTodoReader(owner)(`todo-${name}`));
  return { ...f, indexFile, saved, relative, index, listed, answers };
}

// The work records that are read while `run` runs.
function readsDuring(run) {
  const read = new Set(),
    readFileSync = fs.readFileSync;
  fs.readFileSync = (file, ...rest) => {
    if (/work-evidence-[a-f0-9]{24}\.json$/.test(String(file))) read.add(path.basename(String(file)));
    return readFileSync(file, ...rest);
  };
  try {
    return { result: run(), read: [...read].sort() };
  } finally {
    fs.readFileSync = readFileSync;
  }
}

// What is done to the file, whether it keeps an entry, and its new time when that
// is not later than the index.
const DAMAGE = {
  "other bytes of the same size": [(file) => fs.writeFileSync(file, " ".repeat(fs.statSync(file).size)), true],
  "other bytes of the same size, written in the moment of the index": [(file) => fs.writeFileSync(file, " ".repeat(fs.statSync(file).size)), true, INDEX_AT],
  "another size with its old time": [(file) => fs.writeFileSync(file, "{}"), true, RECORDS_AT],
  "more bytes than a record may have": [(file) => fs.writeFileSync(file, " ".repeat(64 * 1024 + 1)), false],
  "no file": [(file) => fs.rmSync(file), false],
  "a folder": [(file) => (fs.rmSync(file), fs.mkdirSync(file)), false],
  "a link": [(file) => (fs.rmSync(file), fs.symlinkSync(path.dirname(path.dirname(file)), file, "junction")), false],
  "a link to nothing": [(file) => (fs.rmSync(file), fs.symlinkSync(path.join(path.dirname(file), "gone"), file, "junction")), false],
};
for (const [name, [damage, entry, time = DAMAGED_AT]] of Object.entries(DAMAGE))
  test(`a save sees that another record became: ${name}`, (t) => {
    const p = project(t),
      { second } = p.saved,
      original = fs.readFileSync(second);
    damage(second);
    if (fs.lstatSync(second, { throwIfNoEntry: false })?.isFile()) fs.utimesSync(second, time, time);
    const { result: later, read } = readsDuring(() => p.save(todo("fourth")));
    for (const name of ["first", "third"]) assert(!read.includes(path.basename(p.saved[name])), "no full refresh");
    assert.equal(later.graphIndex.status, "indexed");
    assert.deepEqual(p.listed(second), { entry, row: false, todoRow: false });
    assert.deepEqual(p.listed(later.file), { entry: true, row: true, todoRow: true });
    const saved = p.index(),
      answers = p.answers();
    fs.rmSync(p.indexFile);
    assert.deepEqual(answers, p.answers(), "as without the index");
    refreshProjectGraphIndex({ root: p.root });
    assert.deepEqual(saved, p.index(), "as after a full refresh");
  });

// The record comes back as it was, with its old file time.
for (const [name, replace, update] of [
  ["was absent during a save", () => {}, (p) => p.save(todo("fourth"))],
  ["was a folder during a save", (file) => fs.mkdirSync(file), (p) => p.save(todo("fourth"))],
  ["was a link to nothing during a save", (file) => fs.symlinkSync(`${file}.gone`, file, "junction"), (p) => p.save(todo("fourth"))],
  ["was absent during a full refresh", () => {}, (p) => refreshProjectGraphIndex({ root: p.root })],
  ["was a folder during a full refresh", (file) => fs.mkdirSync(file), (p) => refreshProjectGraphIndex({ root: p.root })],
])
  test(`the next save lists a record again that ${name}`, (t) => {
    const p = project(t),
      { second } = p.saved,
      aside = path.join(p.root, "aside");
    fs.renameSync(second, aside);
    replace(second);
    update(p);
    assert.deepEqual(p.listed(second), { entry: false, row: false, todoRow: false });
    fs.rmSync(second, { recursive: true, force: true });
    fs.renameSync(aside, second);
    p.save(todo("fifth"));
    assert.deepEqual(p.listed(second), { entry: true, row: true, todoRow: true });
    const saved = p.index();
    refreshProjectGraphIndex({ root: p.root });
    assert.deepEqual(saved, p.index());
  });

test("a save lists a record whose own index update did not happen, in the default Session too", (t) => {
  const p = project(t),
    other = recordSessionWorkEvidence({ root: p.root, input: { summary: "work", ...todo("other") } }).file,
    old = p.index();
  fs.rmSync(p.indexFile);
  const later = p.save(todo("fourth")).file;
  assert.deepEqual(p.listed(other), { entry: true, row: true, todoRow: true });
  const without = (rows) => rows.filter((row) => row.path !== p.relative(other));
  old.entries = without(old.entries);
  for (const field of ["sessionWorkNavigation", "sessionTodoNavigation"]) old[field].rows = without(old[field].rows);
  fs.writeFileSync(p.indexFile, JSON.stringify(old));
  for (const file of [other, later]) assert.deepEqual(p.listed(file), { entry: false, row: false, todoRow: false });
  p.save(todo("fifth"));
  for (const file of [other, later]) assert.deepEqual(p.listed(file), { entry: true, row: true, todoRow: true });
});

test("a save in an unchanged Project reads no other record and keeps the rows", (t) => {
  const p = project(t),
    before = p.index(),
    { result: later, read } = readsDuring(() => p.save(todo("fourth")));
  assert.deepEqual(read, [path.basename(later.file)]);
  const saved = p.index();
  for (const field of ["sessionWorkNavigation", "sessionTodoNavigation"]) {
    assert.equal(saved[field].rows.length, 4);
    for (const row of before[field].rows)
      assert.deepEqual(
        saved[field].rows.find((one) => one.path === row.path),
        row,
      );
  }
  refreshProjectGraphIndex({ root: p.root });
  assert.deepEqual(saved, p.index());
});
