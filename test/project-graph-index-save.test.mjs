import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { readSessionWorkEvidenceOwner } from "../scripts/lib/session/session-work-context.mjs";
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
    index = () => {
      const { entries, sessionWorkNavigation, sessionTodoNavigation } = JSON.parse(fs.readFileSync(indexFile, "utf8"));
      return { entries, sessionWorkNavigation, sessionTodoNavigation };
    },
    listed = (file) => ({
      entry: index().entries.some((entry) => entry.path === relative(file)),
      row: index().sessionWorkNavigation.rows.some((row) => row.path === relative(file)),
      todoRow: index().sessionTodoNavigation.rows.some((row) => row.path === relative(file)),
    }),
    owner = readSessionWorkEvidenceOwner({ root: f.root, sessionId: f.session.sessionId, storage: f.storage }),
    // A reader each: one that has met the damaged record no longer uses the index.
    answers = () => ["first", "second", "none"].map((name) => sessionTodoReader(owner)(`todo-${name}`));
  return { ...f, indexFile, saved, index, listed, answers };
}

const DAMAGE = {
  "other bytes of the same size": [(file) => fs.writeFileSync(file, " ".repeat(fs.statSync(file).size)), true],
  "more bytes than a record may have": [(file) => fs.writeFileSync(file, " ".repeat(64 * 1024 + 1)), false],
  "no file": [(file) => fs.rmSync(file), false],
  "a folder": [(file) => (fs.rmSync(file), fs.mkdirSync(file)), false],
  "a link": [(file) => (fs.rmSync(file), fs.symlinkSync(path.dirname(path.dirname(file)), file, "junction")), false],
};
for (const [name, [damage, entry]] of Object.entries(DAMAGE))
  test(`a save sees that another record became: ${name}`, (t) => {
    const p = project(t),
      { second } = p.saved,
      original = fs.readFileSync(second);
    damage(second);
    if (fs.lstatSync(second, { throwIfNoEntry: false })?.isFile()) fs.utimesSync(second, DAMAGED_AT, DAMAGED_AT);
    const later = p.save(todo("fourth"));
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

test("a record that could not be read is listed again once it can be, also with its old file time", (t) => {
  const p = project(t),
    { second } = p.saved,
    aside = path.join(p.root, "aside");
  fs.renameSync(second, aside);
  fs.mkdirSync(second);
  p.save(todo("fourth"));
  assert.deepEqual(p.listed(second), { entry: false, row: false, todoRow: false });
  fs.rmdirSync(second);
  fs.renameSync(aside, second);
  p.save(todo("fifth"));
  assert.deepEqual(p.listed(second), { entry: true, row: true, todoRow: true });
});

test("a save in an unchanged Project reads no other record and keeps the rows", (t) => {
  const p = project(t),
    before = p.index(),
    read = new Set(),
    readFileSync = fs.readFileSync;
  fs.readFileSync = (file, ...rest) => {
    if (/work-evidence-[a-f0-9]{24}\.json$/.test(String(file))) read.add(path.basename(String(file)));
    return readFileSync(file, ...rest);
  };
  let later;
  try {
    later = p.save(todo("fourth"));
  } finally {
    fs.readFileSync = readFileSync;
  }
  assert.deepEqual([...read], [path.basename(later.file)]);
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
