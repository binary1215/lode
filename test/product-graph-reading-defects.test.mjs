// Defects in how the product graph reads code, each with the smallest input
// that showed it and, next to it, the nearest spelling that was read right all
// along. Every input is synthetic and written here.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { buildProductGraph } from "../scripts/lib/world/product-graph.mjs";

const RULES = { schemaVersion: 1, kind: "LodeProductGraphEntryRules", rules: [] };
const lines = (...items) => `${items.join("\n")}\n`;

function build(t, files, { documents = {}, includeEstimates = false } = {}) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(process.env.HEAD_AGENT_TEST_TMP || os.tmpdir(), "lode-reading-defects-")));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const write = (folder, entries) => {
    fs.mkdirSync(path.join(base, folder), { recursive: true });
    for (const [relative, text] of Object.entries(entries)) {
      fs.mkdirSync(path.dirname(path.join(base, folder, relative)), { recursive: true });
      fs.writeFileSync(path.join(base, folder, relative), text);
    }
  };
  write("source", files);
  write("documents", documents);
  fs.writeFileSync(path.join(base, "rules.json"), JSON.stringify(RULES));
  const out = path.join(base, "out");
  const result = buildProductGraph({
    sourceRoot: path.join(base, "source"),
    documentsDirectory: path.join(base, "documents"),
    rulesFile: path.join(base, "rules.json"),
    outputDirectory: out,
    includeEstimates,
  });
  const graph = JSON.parse(fs.readFileSync(path.join(out, "graph.json"), "utf8"));
  const check = JSON.parse(fs.readFileSync(path.join(out, "check.json"), "utf8"));
  const reasonOf = (callee) =>
    check.lists.unresolvedReferences.byReason.filter((reason) => reason.callees.some((item) => item.callee === callee)).map((reason) => reason.reason);
  return {
    result,
    graph,
    check,
    reasonOf,
    ids: graph.nodes.map((node) => node.id).sort(),
    edges: graph.edges.map((edge) => `${edge.type} ${edge.from} -> ${edge.to}`).sort(),
  };
}

// ---------- 화면 코드인데 규칙이 없음 ----------

test("a UI file whose only match is no wiring at all is still listed as screen code without a rule", (t) => {
  const screen = ["const el = document.querySelector('#a');", "const save = () => 1;"];
  // "state.online = save" looks like an on<event> property, but online is no event of the pattern.
  const discarded = build(t, { "a.js": lines(...screen, "const state = {};", "state.online = save;") });
  assert.deepEqual(
    discarded.check.lists.uiWithoutRule.map((item) => item.path),
    ["a.js"],
  );
  assert.match(discarded.result.text, /화면 코드인데 규칙이 없음: 1개/);
  assert.deepEqual(discarded.check.lists.notTakenBindings, []);
  // The same file without that line.
  assert.deepEqual(build(t, { "a.js": lines(...screen) }).check.lists.uiWithoutRule, discarded.check.lists.uiWithoutRule);
  // A real wiring, taken as 기능 or listed as not taken, is read by a rule.
  assert.deepEqual(build(t, { "a.js": lines(...screen, "el.onclick = save;") }).check.lists.uiWithoutRule, []);
  assert.deepEqual(build(t, { "a.js": lines(...screen, "el.addEventListener('saved', save);") }).check.lists.uiWithoutRule, []);
});

// ---------- a method held by name ----------

const callF = { "b.js": lines("export function f(x) {", "  return x.runx();", "}") };
const HELD = {
  "a key naming a function": lines("function runImpl() {", "  return 1;", "}", "export const api = { runx: runImpl };"),
  "a key over lines, after a comment": lines(
    "function runImpl() {",
    "  return 1;",
    "}",
    "export const api = {",
    "  a: 1, // the rest",
    "  runx: runImpl,",
    "};",
  ),
  "a quoted key": lines("function runImpl() {", "  return 1;", "}", 'export const api = { "runx": runImpl };'),
  "a member of a member": lines("import { all } from './c.js';", "export const api = { inner: { runx: all.first } };"),
  "a wrapped function": lines("export function make(wrap, runImpl) {", "  return { runx: wrap(runImpl) };", "}"),
  "a local by its own name": lines("export function make(pick) {", "  const runx = pick();", "  return { runx };", "}"),
  "a property": lines("function runImpl() {", "  return 1;", "}", "export const api = {};", "api.runx = runImpl;"),
  "a property by a quoted name": lines("function runImpl() {", "  return 1;", "}", "export const api = {};", 'api["runx"] = runImpl;'),
  "a parameter kept on this": lines("export class A {", "  constructor(callback) {", "    this.runx = callback;", "  }", "}"),
  "a class field": lines("function runImpl() {", "  return 1;", "}", "export class A {", "  runx = runImpl;", "}"),
  "a key holding an arrow (read right before)": lines("export const api = { runx: () => 1 };"),
};
const NOT_HELD = {
  "a number": lines("export const api = { runx: 3 };"),
  "a string": lines('export const api = { runx: "run" };'),
  "a regular expression": lines("export const api = { runx: /run/ };"),
  "a list and an object": lines("export const api = { runx: [1] };", "export const other = { runx: { a: 1 } };"),
  "an instance": lines("export const api = { runx: new Map() };"),
  "a destructuring pattern": lines("export function g(x) {", "  const { runx: local } = x;", "  return local;", "}"),
  "a parameter pattern": lines("export function g({ runx: local }) {", "  return local;", "}", "export const h = ({ runx }) => 1;"),
  "a comparison": lines("export function g(x) {", "  return x.runx === x;", "}"),
};

test("a member that holds a function by name keeps its calls among those that can be product code", (t) => {
  for (const [name, text] of Object.entries(HELD)) {
    const built = build(t, { "a.js": text, ...callF });
    assert.deepEqual(built.reasonOf("x.runx"), ["unknown-receiver"], name);
  }
  for (const [name, text] of Object.entries(NOT_HELD)) {
    const built = build(t, { "a.js": text, ...callF });
    assert.deepEqual(built.reasonOf("x.runx"), ["member-nowhere"], name);
  }
});

test("a standard method's name is the product's only when the member names something the product declares", (t) => {
  const callMap = { "b.js": lines("export function f(x) {", "  return x.map(1);", "}") };
  const reason = (files) => build(t, { ...files, ...callMap }).reasonOf("x.map");
  const declared = lines("function mapImpl() {", "  return 1;", "}");
  assert.deepEqual(reason({ "a.js": declared + "export const api = { map: mapImpl };\n" }), ["unknown-receiver"]);
  assert.deepEqual(reason({ "a.js": declared + "export const api = {};\napi.map = mapImpl.bind(api);\n" }), ["unknown-receiver"]);
  assert.deepEqual(reason({ "a.js": lines("import { mapImpl as m } from './c.js';", "export const api = { map: m };"), "c.js": `export ${declared}` }), [
    "unknown-receiver",
  ]);
  // Data under that name, as in "{ map }" of a list's result.
  assert.deepEqual(reason({ "a.js": lines("export function g(list) {", "  const map = list.join();", "  return { map };", "}") }), ["member-nowhere"]);
  assert.deepEqual(reason({ "a.js": lines("export function g(x, y) {", "  x.map = y.size;", "}") }), ["member-nowhere"]);
});
