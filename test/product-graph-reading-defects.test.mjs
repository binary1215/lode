// Defects in how the product graph reads code, each with the smallest input
// that showed it and, next to it, the nearest spelling that was read right all
// along. Every input is synthetic and written here.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { buildProductGraph } from "../scripts/lib/world/product-graph.mjs";
import { analyzeSourceFile, extractSourceDependencies } from "../scripts/lib/world/source-analysis.mjs";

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
  // A module-level value: data is none, what a call returns can be a function.
  const held = (value) => reason({ "a.js": lines(`const cells = ${value};`, "export const row = {};", "row.map = cells;") });
  for (const data of ["[1, 2]", "3", "'x'", "{ a: 1 }", "new Map()"]) assert.deepEqual(held(data), ["member-nowhere"], data);
  assert.deepEqual(held("pick()"), ["unknown-receiver"]);
  // A wrapped function is not seen under such a name (a stated limit).
  assert.deepEqual(reason({ "a.js": declared + "export const api = {};\napi.map = memoize(mapImpl);\n" }), ["member-nowhere"]);
});

// ---------- tables of a .sql file and of a string ----------

const tablesOf = (built) =>
  built.graph.nodes
    .filter((node) => node.type === "DB" && node.kind === "table")
    .map((table) => {
      const columns = built.graph.nodes.filter((node) => node.kind === "column" && node.table === table.name).map((node) => node.name);
      return `${table.name}(${columns.join(" ")})`;
    })
    .sort();

test("a table's options do not swallow the next CREATE TABLE", (t) => {
  const both = ["a(x)", "b(w z)"];
  const sql = (...text) => tablesOf(build(t, { "t.sql": lines(...text) }));
  const second = "CREATE TABLE b (z INT, w INT);";
  for (const options of ["ENGINE=InnoDB", "WITH (fillfactor = 70)", "PARTITION BY RANGE (x)", "DEFAULT CHARSET = utf8mb4 COMMENT = 'a (b'", "\nGO"])
    assert.deepEqual(sql(`CREATE TABLE a (x INT) ${options};`, second), both, options);
  assert.deepEqual(sql("CREATE TABLE a (x INT);", second), both);
  assert.deepEqual(sql("CREATE TABLE a (x INT) WITHOUT ROWID;", second), both);
  // Brackets in a string, a comment or a type belong to the columns.
  assert.deepEqual(sql("CREATE TABLE a (x TEXT DEFAULT ')', y DECIMAL(10, 2) -- one ) here", ");", second), ["a(x y)", "b(w z)"]);
  // A string that never closes: read to the first end of a statement, as before.
  assert.deepEqual(sql("CREATE TABLE a (x INT # the user's", ");", second), ["a(x)", "b(w z)"]);
  assert.deepEqual(sql("CREATE TABLE a (x TEXT DEFAULT 'it''s (', y INT);", second), ["a(x y)", "b(w z)"]);
  assert.deepEqual(sql("CREATE TABLE a (x TEXT DEFAULT 'it\\'s (', y INT);", second), ["a(x y)", "b(w z)"]);
});

test("a table in a string is read with its options; prose about one is not", (t) => {
  const inCode = (text) => tablesOf(build(t, { "a.js": lines(`export const SQL = ${JSON.stringify(text)};`) }));
  assert.deepEqual(inCode("CREATE TABLE a (x INT) ENGINE=InnoDB; CREATE TABLE b (z INT, w INT)"), ["a(x)", "b(w z)"]);
  assert.deepEqual(inCode("CREATE TABLE a (x INT); CREATE TABLE b (z INT, w INT)"), ["a(x)", "b(w z)"]);
  for (const prose of ["fails when it exists", "with care", "using the tool", "comment on it"])
    assert.deepEqual(inCode(`CREATE TABLE a (see above) ${prose}`), [], prose);
});

test("whatever stands after a table's columns in a string, the table main read stays and the next one is read", (t) => {
  const inCode = (text) => tablesOf(build(t, { "a.js": lines(`export const SQL = ${JSON.stringify(text)};`) }));
  const second = "CREATE TABLE b (z INT, w INT)";
  for (const options of [
    "ENGINE InnoDB",
    "ENGINE InnoDB DEFAULT CHARSET utf8",
    "AUTO_INCREMENT 5",
    "ROW_FORMAT DYNAMIC",
    "ON [PRIMARY]",
    "WITH (fillfactor = 70)",
    "USING heap",
    "WITHOUT ROWID",
    "COMMENT 'a (b'",
    "AS SELECT 1 FROM t WHERE y IN (1)",
    "-- the old one (see b)\n",
    "/* the old one */",
    "\nGO\n",
  ]) {
    assert.deepEqual(inCode(`CREATE TABLE a (x INT) ${options}`), ["a(x)"], options);
    assert.deepEqual(inCode(`CREATE TABLE a (x INT) ${options};${second}`), ["a(x)", "b(w z)"], options);
  }
  // A word no list knows: a table while the text still ends a statement.
  assert.deepEqual(inCode(`CREATE TABLE a (x INT) SOMETHING new; ${second}`), ["a(x)", "b(w z)"]);
  assert.deepEqual(inCode("CREATE TABLE a (x INT) SOMETHING (new)"), ["a(x)"]);
  // Columns that never close, with options.
  assert.deepEqual(inCode(`CREATE TABLE a (x INT # the user's) ENGINE=InnoDB; ${second}`), ["a(x)", "b(w z)"]);
});

test("a CREATE TABLE in a comment of another table is none", (t) => {
  const both = (text, expected) => {
    assert.deepEqual(tablesOf(build(t, { "t.sql": text })), expected, text);
    assert.deepEqual(tablesOf(build(t, { "a.js": `export const SQL = ${JSON.stringify(text)};\n` })), expected, text);
  };
  both(lines("CREATE TABLE a (", "  x INT -- was: CREATE TABLE a_old (x INT)", ");"), ["a(x)"]);
  both(lines("CREATE TABLE a (", "  x INT /* CREATE TABLE a_old (x INT); */", ");", "CREATE TABLE b (z INT);"), ["a(x)", "b(z)"]);
  both(lines("CREATE TABLE a (x INT) ENGINE=InnoDB -- was CREATE TABLE a_old (x INT)", ";", "CREATE TABLE b (z INT);"), ["a(x)", "b(z)"]);
  both("CREATE TABLE a (x INT) ENGINE=InnoDB -- was CREATE TABLE a_old (x INT)", ["a(x)"]);
  // The next table behind a comment is one.
  both(lines("CREATE TABLE a (x INT) -- the first", "CREATE TABLE b (z INT);"), ["a(x)", "b(z)"]);
});

// ---------- 화면 → 기능 ----------

test("two 화면 that cite one drawing class each get its 기능", (t) => {
  const screen = (id) =>
    lines(
      `# ${id} 화면`,
      "",
      "## 이 화면이 무엇인가",
      "",
      "| 항목 | 내용 |",
      "|---|---|",
      `| ID | ${id} |`,
      "| 이름 | 화면 |",
      "| IA 묶음 | CHT |",
      "| 그리는 코드 | panel.jsx#Panel |",
      "| 추정 | 코드만 보고 쓴 추정 |",
      "",
      "## 화면요소",
      "",
      "| ID | 한 줄 | 위치 | 조작하면 실행되는 기능 | 보여 주는 기능 |",
      "|---|---|---|---|---|",
      `| ${id}#1 | 목록 | panel.jsx:3 | | |`,
    );
  const panel = lines(
    'import { useEffect } from "react";',
    "export function Panel() {",
    "  useEffect(() => { refresh(); }, []);",
    "  return null;",
    "}",
    "export function refresh() { return 1; }",
  );
  const edges = (...ids) =>
    build(
      t,
      { "panel.jsx": panel },
      { documents: Object.fromEntries(ids.map((id) => [`화면설계서/${id}.md`, screen(id)])), includeEstimates: true },
    ).graph.edges.filter((edge) => edge.type === "화면→기능");
  const target = edges("CHT-01").map((edge) => edge.to);
  assert.equal(target.length, 1);
  assert.deepEqual(
    edges("CHT-01", "CHT-02").map((edge) => `${edge.from} ${edge.to}`),
    [`CHT-01 ${target[0]}`, `CHT-02 ${target[0]}`],
  );
});

// ---------- a name used as a value ----------

test("a bare name in an object literal's method is not the literal's own member", (t) => {
  const literal = (body, extra = []) =>
    build(t, {
      "b.js": lines(
        "const api = {",
        "  run() {",
        "    return 1;",
        "  },",
        "  stop(list) {",
        ...body.map((line) => `    ${line}`),
        "  },",
        "};",
        ...extra,
        "export { api };",
      ),
    }).edges.filter((edge) => /^(?:call|callback|value|reference)\b/.test(edge) || edge.includes("run"));
  const toMember = (edges) => edges.filter((edge) => edge.includes("b.js#api.stop -> b.js#api.run"));
  assert.deepEqual(toMember(literal(["return list.map(run);"])), []);
  // The same name called: already read as a name from outside the literal.
  assert.deepEqual(toMember(literal(["return run(list);"])), []);
  // A function the same method declares inside itself is what the name means.
  const local = literal(["const step = () => 1;", "return list.map(step);"]);
  assert.equal(
    local.some((edge) => edge.includes("b.js#api.stop -> b.js#step")),
    true,
    JSON.stringify(local),
  );
  // A declaration of the file by that name.
  const outside = literal(["return list.map(run);"], ["function run() {", "  return 2;", "}"]);
  assert.equal(
    outside.some((edge) => edge.includes("b.js#api.stop -> b.js#run")),
    true,
    JSON.stringify(outside),
  );
});

test("a name in an import list over lines is not a use of it", (t) => {
  const module = { "m.py": lines("def a():", "    return 1", "def b():", "    return 2") };
  const uses = (...text) => build(t, { "u.py": lines(...text), ...module }).edges.filter((edge) => /u\.py\S* -> m\.py#/.test(edge));
  assert.deepEqual(uses("from m import a, b"), []);
  assert.deepEqual(uses("from m import (a, b)"), []);
  assert.deepEqual(uses("from m import (", "    a,", "    b,", ")"), []);
  assert.deepEqual(uses("from m import a, \\", "    b"), []);
  // The line after the statement is still read.
  assert.equal(uses("from m import (", "    a,", "    b,", ")", "table = [a]").length, 1);
  assert.equal(uses("from m import a", "table = [a]").length, 1);
});

// ---------- what a Python file imports ----------

const M = lines("def a():", "    return 1", "def b():", "    return 2");
const callsOf = (built, from) => built.edges.filter((edge) => edge.startsWith(`call ${from} -> `)).map((edge) => edge.split(" -> ")[1]);
const imported = (text) => extractSourceDependencies(text, "python", "u.py").map((item) => item.specifier);

test("every module of one import statement is read", (t) => {
  const calls = (statement, call = "m.a()") => callsOf(build(t, { "u.py": lines(statement, "def f():", `    ${call}`), "m.py": M }), "u.py#f");
  assert.deepEqual(calls("import os, m"), ["m.py#a"]);
  assert.deepEqual(calls("import os\nimport m"), ["m.py#a"]);
  assert.deepEqual(calls("import os, sys as s, m as other  # both", "other.a()"), ["m.py#a"]);
  assert.deepEqual(calls("import os, \\\n    m"), ["m.py#a"]);
  assert.deepEqual(calls("import os, m; x = 1"), ["m.py#a"]);
  assert.deepEqual(imported("import os, shutil as s, a.b\nimport json\n"), ["a.b", "json", "os", "shutil"]);
  // A sentence that starts with the word gives nothing past its first word.
  assert.deepEqual(imported('"""\nimport tables, charts and maps\n"""\n'), ["tables"]);
});

test("a bracket in a comment does not end an import list", (t) => {
  const calls = (...statement) => callsOf(build(t, { "u.py": lines(...statement, "def f():", "    b()"), "m.py": M }), "u.py#f");
  assert.deepEqual(calls("from m import (", "    a,  # first (old)", "    b,", ")"), ["m.py#b"]);
  assert.deepEqual(calls("from m import (", "    a,  # first", "    b,", ")"), ["m.py#b"]);
  assert.deepEqual(calls("from m import (  # the names :)", "    a, b)"), ["m.py#b"]);
});

// ---------- functions held by a class field or a key ----------

const symbols = (text, language = "typescript") =>
  analyzeSourceFile(text, language, language === "typescript" ? "a.ts" : "a.js", { maxSymbols: 1000 })
    .symbols.map((symbol) => `${symbol.qualifiedName} ${symbol.line}-${symbol.endLine}`)
    .sort();

test("a class field holding an arrow is a member whatever its types and parameters", (t) => {
  const field = (head) =>
    build(t, {
      "a.ts": lines("function g() {", "  return 1;", "}", "export class C {", `  save${head} {`, "    const inner = () => g();", "    inner();", "  };", "}"),
    });
  const plain = field(" = (x: string) =>");
  assert.deepEqual(callsOf(plain, "a.ts#C.save"), ["a.ts#C.inner"]);
  for (const head of [
    " = (x: string): void =>",
    " = async (x: string): Promise<void> =>",
    ": Handler = (x: string) =>",
    ": (x: string) => void = (x) =>",
    "!: Handler = (x: string) =>",
    " = (x = make(1), y = 2) =>",
    " = <T>(x: T): T =>",
    " = function (x = {}): void",
  ]) {
    const built = field(head);
    assert.deepEqual(built.ids, plain.ids, head);
    assert.deepEqual(built.edges, plain.edges, head);
  }
});

test("a key holding an arrow is a member whatever its types and parameters", () => {
  const plain = symbols(lines("const api = {", "  run: (x) => {", "    return x;", "  },", "  stop: (x) => x,", "};"));
  assert.deepEqual(plain, ["api.run 2-4", "api.stop 5-5"]);
  assert.deepEqual(
    symbols(lines("const api = {", "  run: (x: string): void => {", "    return x;", "  },", "  stop: (x = make(1)): number => x,", "};")),
    plain,
  );
});

test("what stands inside a parameter list or on the next line is no member", () => {
  assert.deepEqual(symbols(lines("class C {", "  m(x, y = () => 1) {", "    return y;", "  }", "}"), "javascript"), ["C 1-5", "C.m 2-4"]);
  assert.deepEqual(
    symbols(lines("const api = {", "  m(a, cb: (x) => void) {", "    return cb;", "  },", "};")).filter((item) => item.startsWith("api.")),
    ["api.m 2-4"],
  );
  assert.deepEqual(symbols(lines("class C {", "  a: string", "  b = () => 2", "}")), ["C 1-4", "C.b 3-3"]);
  assert.deepEqual(symbols(lines("class C {", "  a: string;", "  b = () => 2;", "}")), ["C 1-4", "C.b 3-3"]);
  // Every way the next member can start, after every way the type can end.
  for (const first of ["a", "a: string", "a?: string[]", "a: 'x'", `a: "it's"`, "a: 'x' | 'y'", "a: string // it's", "a: T<U> /* 'q */", "a: 1"])
    for (const [second, name] of [
      ["b = () => 2", "C.b 3-3"],
      ["#b = () => 2", "C.#b 3-3"],
      ["static b = () => 2", "C.b 3-3"],
      ["[k] = () => 2", null],
      ["'b' = () => 2", null],
      ["@dec b = () => 2", null],
      ["*b() { return 2; }", "C.b 3-3"],
    ])
      assert.deepEqual(symbols(lines("class C {", `  ${first}`, `  ${second}`, "}")), ["C 1-4", ...(name ? [name] : [])], `${first} / ${second}`);
  // A type that goes on over lines still belongs to its member, and gives none of its own.
  for (const [type, last] of [
    ["\n    Handler", 3],
    ["\n    | 'x'\n    | Handler", 4],
    [" 'x' // note's\n   ", 3],
    [" A.\n    B", 3],
  ])
    assert.deepEqual(symbols(lines("class C {", `  f:${type} = () => 2;`, "}")), [`C 1-${last + 1}`, `C.f 2-${last}`], type);
});

test("a field or key whose value is an immediately invoked arrow stays a member", (t) => {
  const built = build(t, {
    "a.js": lines("export function build() {", "  return 1;", "}", "export class C {", "  static cache = (() => {", "    return build();", "  })();", "}"),
  });
  assert.deepEqual(callsOf(built, "a.js#C.cache"), ["a.js#build"]);
  const plain = symbols(lines("class C {", "  f = () => {", "    return 1;", "  };", "}"));
  assert.deepEqual(plain, ["C 1-5", "C.f 2-4"]);
  for (const value of ["(() => {", "((x) => {", "(async () => {"])
    assert.deepEqual(symbols(lines("class C {", `  f = ${value}`, "    return 1;", "  })();", "}")), plain, value);
  assert.deepEqual(symbols(lines("const api = {", "  value: (() => {", "    return 1;", "  })(),", "  next: async => 1,", "};")), [
    "api.next 5-5",
    "api.value 2-4",
  ]);
  // As read before: a call that takes an arrow is no member.
  assert.deepEqual(symbols(lines("class C {", "  f = wrap(() => 1);", "}")), ["C 1-3"]);
});

test("reading types beside strings, templates and regular expressions takes time by the size of the file", () => {
  const count = 8000;
  for (const [name, line] of [
    ["a ternary in a template", (index) => `const s${index} = \`\${ok ? fmt(x) : ""} tail\`;`],
    ["a ternary in a template within one", (index) => `const n${index} = \`\${ok ? fmt(x) : \`\${a(b)}\`} it's\`;`],
    ["a quote in a regular expression", (index) => `const r${index} = ok ? fmt(x) : /it's/;`],
    ["an apostrophe in JSX text", (index) => `const j${index} = <p>{ok ? fmt(x) : y} it's</p>;`],
    ["keys of string types, with comments", (index) => `f${index}: 'a' | 'b' /* c */ // d`],
  ])
    for (const between of ["\n", " "]) {
      const text = Array.from({ length: count }, (_, index) => line(index)).join(between) + "\n";
      const start = performance.now();
      analyzeSourceFile(text, "typescript", "a.tsx", { maxSymbols: 1000 });
      const spent = performance.now() - start;
      // Under 0.1 s when read once; 28 s and more when each line is read to the end of the file.
      assert.ok(spent < 8000, `${name}: ${spent.toFixed(0)} ms`);
    }
});
