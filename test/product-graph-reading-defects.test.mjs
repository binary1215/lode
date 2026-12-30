// Defects in how the product graph reads code, each with the smallest input
// that showed it and, next to it, the nearest spelling that was read right all
// along. Every input is synthetic and written here.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { buildProductGraph } from "../scripts/lib/world/product-graph.mjs";
import { extractProductGraphCode } from "../scripts/lib/world/product-graph-extraction.mjs";
import { definedMemberNames } from "../scripts/lib/world/product-graph-scopes.mjs";
import { analyzeSourceFile, extractSourceDependencies, maskSourceText, signatureSites } from "../scripts/lib/world/source-analysis.mjs";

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

// ---------- 오래 걸리는 읽기 ----------

test("looking for names before brackets takes steps by the length of the text, whatever blanks stand there", () => {
  const LONG = 100_000;
  for (const [name, text] of [
    ["a string behind a word", `class C {\n  run() {\n    return "${"x".repeat(LONG)}";\n  }\n}\n`],
    ["a template", `class C {\n  static styles = css\`${"color: red;\n".repeat(LONG / 11)}\`;\n  run() { return 1; }\n}\n`],
    ["a comment behind a field", `class C {\n  a: string /* ${"x".repeat(LONG)} */\n  b() { return 1; }\n}\n`],
    ["comment lines behind a type", `interface I {\n  a?: string\n${"  // a line of it\n".repeat(LONG / 18)}  run(): void;\n}\n`],
    ["words, brackets and blanks", `interface I {\n${"  a ? < b > ( c : ( d ) )  \n".repeat(LONG / 28)}}\n`],
  ]) {
    const masked = maskSourceText(text, "typescript");
    const bodies = [masked.indexOf("{")];
    for (const [where, look] of [
      ["signatures", (work) => signatureSites(masked, bodies, null, work)],
      ["defined names", (work) => definedMemberNames(text, masked, "typescript", [], [], work)],
    ]) {
      const work = { steps: 0 };
      look(work);
      assert.ok(work.steps > 0 && work.steps <= 2 * text.length, `${where}, ${name}: ${work.steps} steps for ${text.length} characters`);
    }
    // The whole scan of the file ends too, and reads what stands behind.
    const { symbols } = analyzeSourceFile(`${text}export function last() {}\n`, "typescript", "a.ts", { maxSymbols: 1000 });
    assert.ok(
      symbols.some((symbol) => symbol.name === "last"),
      name,
    );
  }
});

test("a name before a bracket is found with whatever may stand between", () => {
  const sites = (...body) => {
    const masked = lines("interface I {", ...body, "}");
    return signatureSites(masked, []).map((site) => site.name);
  };
  assert.deepEqual(
    sites("  a(): void;", "  b?(): void;", "  c<T>(): void;", "  d ? < T > (): void;", "  e", "    (): void;", "  #f(): void;", "  $g1(): void;"),
    ["a", "b", "c", "d", "e", "#f", "$g1"],
  );
  assert.deepEqual(sites("  x.a(): void;", "  1(): void;", "  if(): void;", "  b<T<U>>(): void;", "  c!(): void;", "  (): void;", "  d: (): void;"), []);
  const names = (text) => [...definedMemberNames(text, text, "typescript")];
  assert.deepEqual(names("type T = { a: (x) => void; b?: (x) => void; c ? : (x) => void; d(x): void; e<T>: (x) => void; 1: (x) => void };"), ["a", "b", "c"]);
});

// Time by size, for what no step count can bound: run(text) is timed on the text
// textOf(size, turn) gives. Relative only: of each size the least of three runs,
// less what the text of size 0 takes; sizes in steps of two, and no step takes
// more than three times as long as the one before. A step counts from 100 ms on;
// two are compared, or as many as there are below 1 MiB, the most a build reads
// of a file. A shape too cheap for one says "run, not compared". It shows a square
// and what grows faster; not one hidden under a larger linear part, nor a power
// below about 1.6. What explodes at the first step that counts ends only with the
// test runner's limit.
function assertGrowsNoFaster(t, name, first, textOf, run) {
  let turn = 0;
  const least = (size) => {
    const took = [];
    for (let done = 0; done < 3; done += 1) {
      // Each run its own text: what is kept from the one before must not help.
      const text = textOf(size, (turn += 1));
      if (Buffer.byteLength(text) >= 1024 * 1024) return null;
      const start = performance.now();
      run(text);
      took.push(performance.now() - start);
    }
    return Math.min(...took);
  };
  const base = least(0);
  let small = least(first);
  assert.notEqual(small, null, `${name}: the first size is more than a build reads`);
  let compared = 0;
  for (let size = first; compared < 2; size *= 2) {
    const large = least(size * 2);
    if (large === null) break;
    if (small - base >= 100) {
      compared += 1;
      const [before, after] = [small - base, large - base];
      assert.ok(after <= 3 * before, `${name}: size ${size} ${before.toFixed(0)} ms, size ${size * 2} ${after.toFixed(0)} ms`);
    }
    small = large;
  }
  if (!compared)
    t.diagnostic(`${name}: run, not compared: no size with twice as much still below 1 MiB takes 100 ms (the largest takes ${(small - base).toFixed(0)} ms)`);
}

// The same by lines: line(index) gives one, and end stands behind them all.
function assertGrowsWithSize(t, name, line, count, run, { join = "\n", end = "" } = {}) {
  assertGrowsNoFaster(t, name, count, (size, turn) => Array.from({ length: size }, (_, index) => line(index)).join(join) + "\n".repeat(turn) + end, run);
}

// Reads one file as a build does, without what the build does around it.
function readsAs(t, name) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(process.env.HEAD_AGENT_TEST_TMP || os.tmpdir(), "lode-reading-defects-")));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  return (text) => {
    fs.writeFileSync(path.join(base, name), text);
    extractProductGraphCode({ sourceRoot: base });
  };
}

test("the time to look for a path in a long string grows no faster than the string", (t) => {
  assertGrowsNoFaster(t, "a string", 1000, (size, turn) => `export const s = "${"x".repeat(size)}";\n${"\n".repeat(turn)}`, readsAs(t, "a.js"));
});

// ---------- import 읽기 ----------

const facts = (language) => (text) => analyzeSourceFile(text, language, "a");
// Several readings in a run, so that the largest sizes take the 100 ms.
const often = (read) => (text) => {
  for (let count = 0; count < 5; count += 1) read(text);
};
const dependenciesOf = (language) => (text) => extractSourceDependencies(text, language, "a");
const units = (unit) => (size) => unit.repeat(Math.ceil(size / unit.length));
const between = (before, unit, after) => (size) => before + units(unit)(size) + after;

for (const [name, textOf, run, compared = false, first = 4000] of [
  ['JavaScript: many "import" on a line without a "from"', units("import x "), often(facts("javascript")), true],
  ["JavaScript: blanks and a line break in an import list", between("import {", " ", "\n} from 'm';\n"), often(facts("javascript")), true],
  // Its time went up with the third power: 4,000 blanks took more than 20 s.
  ['JavaScript: blanks behind an "import"', between("import ", " ", "x;\n"), often(facts("javascript")), true, 250],
  ["JavaScript: no-break spaces behind an imported name", between("import a", "\u00a0", "b;\n"), facts("javascript")],
  ['JavaScript: blanks behind a "from"', between("from", " ", "x;\n"), facts("javascript")],
  [
    'JavaScript: many "import" before one line break and blanks',
    (size) => `${units("import x ")(size / 2)}\n${" ".repeat(size / 2)}y from 'm'`,
    facts("javascript"),
  ],
  ["JavaScript: many import lists that do not close", units("import {"), facts("javascript")],
  ["JavaScript: many import lists that end at one bracket", between("", "import {a\n", "}\n"), facts("javascript")],
  ["JavaScript: many comments that do not close in an import list", between("import {", "/* ", "} from 'm';\n"), facts("javascript")],
  ["JavaScript: many brackets that do not close in an import", between("import ", "{", " from 'm';\n"), facts("javascript")],
  ["JavaScript: many destructured lists that do not close", units("const {"), facts("javascript")],
  ["JavaScript: many destructured lists that end at one bracket", between("", "const {a ", "} = 5;\n"), facts("javascript")],
  ["JavaScript: blanks inside a name of a required list", between("const {a", " ", "b} = require('m');\n"), facts("javascript")],
  ["Python: blank lines", between("x = 1\n", "\n", "x = 2\n"), dependenciesOf("python")],
  ["Python: blank lines that end in CRLF", between("x = 1\r\n", "      \r\n", "x = 2\r\n"), facts("python")],
  ["Python: lone carriage returns", between("x = 1\n", "\r", "import a\n"), facts("python")],
  ["Python: blanks inside an item of an import list", between("from m import a", " ", "b\n"), facts("python")],
])
  test(`the time to read ${name} grows no faster than the text${compared ? "" : " (run, not compared: under 100 ms)"}`, (t) => {
    assertGrowsNoFaster(t, name, first, (size, turn) => textOf(size) + "\n".repeat(turn), run);
  });

test("the time to read Python: blank lines with blanks in them grows no faster than the text", (t) => {
  assertGrowsWithSize(t, "blank lines", () => "       ", 500, often(facts("python")), { end: "import a\n" });
});

// [specifier, line] of each dependency, [local, imported, specifier] of each binding.
function importsIn(text, language) {
  const { dependencies, semanticFacts } = analyzeSourceFile(text, language, "a");
  return {
    modules: dependencies.map((item) => [item.specifier, item.line]),
    names: semanticFacts.bindings.map((item) => [item.local, item.imported, item.specifier]),
  };
}

test("a Python import behind blank lines is read with the line its blanks start on", () => {
  assert.deepEqual(importsIn("import a\n\n\n  \n\nimport b.c as d\nfrom .e import f as g, h\n", "python"), {
    // "b.c" stands on line 6; the blank lines before it start on line 2.
    modules: [
      ["a", 1],
      ["b.c", 2],
    ],
    names: [
      ["a", "*", "a"],
      ["d", "*", "b.c"],
      ["g", "f", ".e"],
      ["h", "h", ".e"],
    ],
  });
  // A CRLF line starts behind its "\r" already, so "b" is given the line of "a".
  assert.deepEqual(importsIn("import a\r\nimport b\r\n\r\nimport c\r\n", "python").modules, [
    ["a", 1],
    ["b", 1],
    ["c", 2],
  ]);
  assert.deepEqual(importsIn("x = 1\n\f\n\u00a0\nfrom a import b\n", "python").modules, [["a", 2]]);
  // Behind something else on its line none is read, whatever stands before.
  assert.deepEqual(importsIn("\n\nx import a\n\\\n y from b import c\n", "python"), { modules: [], names: [] });
});

test("an item of a Python import list keeps the blanks inside it", () => {
  assert.deepEqual(importsIn("from m import a   as   b, c   d, e\tas as f\n", "python").names, [
    ["as f", "e", "m"],
    ["b", "a", "m"],
    ["c   d", "c   d", "m"],
  ]);
});

test('a JavaScript import on one line is read from its first "from" with a string', () => {
  const read = (text) => importsIn(text, "javascript").names;
  assert.deepEqual(read("import a from 'm';\nimport b, { c as d }  from \"n\";\nimport * as e from 'o'\n"), [
    ["a", "default", "m"],
    ["b", "default", "n"],
    ["d", "c", "n"],
    ["e", "*", "o"],
  ]);
  // The clause itself holds no line break; the blanks around it may.
  assert.deepEqual(read("import\n\n  a\n\n  from\n  'm'\n"), [["a", "default", "m"]]);
  assert.deepEqual(read("import a\nb from 'm'\n"), []);
  assert.deepEqual(read("import a; b from 'm'\n"), []);
  assert.deepEqual(read("import from from 'm'\n"), [["from", "default", "m"]]);
  // An "import" with no "from" of its own takes that of the next one on the line.
  assert.deepEqual(read("import {x} import {y} from 'm'\n"), [["x", "x", "m"]]);
  // With blanks enough for one to be the clause this names nothing, and what
  // stands in its string is not read either.
  assert.deepEqual(read("import   from '; import a from 'm'\n"), []);
  assert.deepEqual(read("import from '; import a from 'm'\n"), [["a", "default", "m"]]);
  assert.deepEqual(read("import from 'x'; import a from 'm'\n"), [["a", "default", "m"]]);
});

test("a JavaScript import list over lines is read to its first bracket, and an import inside one that is none is still read", () => {
  const read = (text) => importsIn(text, "typescript").names;
  assert.deepEqual(read("import type {\n  a as b, // c\n  d,\n} from 'm';\nimport e, {\n  f\n}from\"n\";\n"), [
    ["b", "a", "m"],
    ["d", "d", "m"],
    ["e", "default", "n"],
    ["f", "f", "n"],
  ]);
  assert.deepEqual(read("import {\nimport *\nas a\nfrom 'm'\n} from 5\n"), [["a", "*", "m"]]);
  assert.deepEqual(read("import {\nimport {\n a } from 'm'\n"), [["import { a", "import { a", "m"]]);
});

test('a required list is read with its renamed names, and only when "= require(…)" stands behind it', () => {
  const read = (text) => importsIn(text, "javascript").names;
  assert.deepEqual(read("const { a, b : c, d  e, f::g } = require( 'm' );\nlet { h } = other;\nvar i = require('n');\n"), [
    ["a", "a", "m"],
    ["c", "b", "m"],
    ["d  e", "d  e", "m"],
    ["f", "f", "m"],
    ["i", "*", "n"],
  ]);
  assert.deepEqual(read("const { a } = b; const { c } = require('m');\nconst {} = require('n'); let { d"), [["c", "c", "m"]]);
});
