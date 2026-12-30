// Defects in how the product graph reads code, each with the smallest input
// that showed it and, next to it, the nearest spelling that was read right all
// along. Every input is synthetic and written here.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { extractProductGraphCode } from "../scripts/lib/world/product-graph-extraction.mjs";
import { buildProductGraph } from "../scripts/lib/world/product-graph.mjs";
import { definedMemberNames, innermostScope } from "../scripts/lib/world/product-graph-scopes.mjs";
import {
  analyzeSourceFile,
  extractSemanticSourceFacts,
  extractSourceDependencies,
  maskSourceText,
  signatureSites,
} from "../scripts/lib/world/source-analysis.mjs";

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
  // A value that only starts like a literal is none.
  for (const value of ["!pick ? mapImpl : other", 'typeof x === "function" ? x : mapImpl', "null ?? mapImpl", "{ mapImpl }.mapImpl", "new Map(x).get(y)"])
    assert.deepEqual(held(value), ["unknown-receiver"], value);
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
  for (const prose of [
    "fails when it exists",
    "with care",
    "using the tool",
    "comment on it",
    "AS SELECT twice",
    "AS SELECT is not allowed here",
    "engine fails",
    "default charset is missing",
    "partition by is not supported",
    "tablespace is full",
    "on commit fails",
    "stored as text here",
    "insert into it fails",
    "engine innodb only",
    "tablespace users",
  ])
    assert.deepEqual(inCode(`cannot run CREATE TABLE a (id) ${prose}`), [], prose);
  // Stated limits: a sentence whose words are a whole option or statement is
  // read as one, and so is any with an end of a statement's bracket behind it.
  assert.deepEqual(inCode("cannot run CREATE TABLE a (id) AS SELECT 1 twice"), ["a(id)"]);
  assert.deepEqual(inCode("cannot run CREATE TABLE a (id) here (see above)"), ["a(id)"]);
});

// How a CREATE TABLE was read before its options were: the columns run to the
// first ")" that ends a statement. What this finds must always be found.
const PLAIN_CREATE = /\bCREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["`[]?([A-Za-z_]\w*)["`\]]?\s*\(([\s\S]*?)\)\s*(?:;|$|WITHOUT\b|STRICT\b)/gi;

const plainTables = (text) =>
  new Map([...text.matchAll(PLAIN_CREATE)].map((match) => [match[1], match[2].split(",").map((part) => /^\s*["`[]?([A-Za-z_]\w*)/.exec(part)?.[1])]));
// The indexes of the text that are code at the level of a table's columns, from
// behind its bracket on, as one dialect reads it. Written for the tests alone, one
// character after the other. A reading that a quote or bracket keeps open has what
// it read up to there.
const DIALECT_SIGNS = ["escapes", "hash", "dollars", "tags", "nested", "lone", "minus", "runs", "oracle"];
const DIALECTS = Array.from({ length: 2 ** DIALECT_SIGNS.length }, (_, bits) =>
  Object.fromEntries(DIALECT_SIGNS.map((sign, index) => [sign, Boolean(bits & (1 << index))])),
);
function columnPlaces(text, open, dialect) {
  const places = new Set();
  let [depth, square] = [1, 0];
  for (let index = open; index < text.length && depth; index += 1) {
    if (depth === 1 && !square) places.add(index);
    const rest = text.slice(index);
    const tag = /[\w$]/.test(text[index - 1] ?? "") ? null : /^\$(?:[A-Za-z_]\w*)?\$/.exec(rest)?.[0];
    // How much of the text a comment, a string or a bracket name takes.
    let taken = null;
    if (/^--/.test(rest) && !(dialect.minus && /^--[^\0-\x20]/.test(rest))) taken = (dialect.lone ? /^[^\n\r]*/ : /^[^\n]*/).exec(rest)[0];
    else if (dialect.hash && rest[0] === "#") taken = /^[^\n]*/.exec(rest)[0];
    else if (dialect.runs && /^\/\*M?!/.test(rest)) index += 1;
    else if (/^\/\*/.test(rest)) {
      let [open, end] = [1, 2];
      for (; open && end < rest.length; end += 1) {
        if (rest.startsWith("*/", end)) [open, end] = [open - 1, end + 1];
        else if (dialect.nested && rest.startsWith("/*", end)) [open, end] = [open + 1, end + 1];
      }
      taken = rest.slice(0, end);
    } else if (tag && (tag === "$$" ? dialect.dollars : dialect.tags)) {
      const end = rest.indexOf(tag, tag.length);
      if (end < 0) break;
      taken = rest.slice(0, end + tag.length);
    } else if (dialect.oracle && rest[0] === "'" && /(?:^|[^\w$])n?q$/i.test(text.slice(0, index)) && /^'[^\s\w']/.test(rest)) {
      const end = rest.indexOf(`${{ "[": "]", "(": ")", "{": "}", "<": ">" }[rest[1]] ?? rest[1]}'`, 2);
      if (end < 0) break;
      taken = rest.slice(0, end + 2);
    } else if (/^['"`]/.test(rest)) {
      let end = 1;
      while (end < rest.length && rest[end] !== rest[0]) end += dialect.escapes && rest[end] === "\\" ? 2 : 1;
      if (end >= rest.length) break;
      taken = rest.slice(0, end + 1);
    } else if (!/[\w\])[]/.test(text[index - 1] ?? "")) taken = /^\[(?!\s*['"\d\]])[^\]\n]*['"`(][^\]\n]*\]/.exec(rest)?.[0] ?? null;
    if (taken) index += taken.length - 1;
    else if (rest[0] === "(") depth += 1;
    else if (rest[0] === ")") depth -= 1;
    else if (rest[0] === "[") square += 1;
    else if (rest[0] === "]") square = Math.max(0, square - 1);
  }
  return places;
}
// Every text as a .sql file and as a code string, in one build each:
// found(index, inCode) gives the tables of one text, by name, with their columns.
function readTexts(t, texts) {
  const byName = (built) => {
    const found = new Map();
    for (const node of built.graph.nodes)
      if (node.type === "DB" && node.kind === "table")
        found.set(node.name, {
          path: node.at.path,
          line: node.at.line,
          columns: built.graph.nodes.filter((item) => item.kind === "column" && item.table === node.name).map((item) => item.name),
        });
    return found;
  };
  return [
    byName(build(t, Object.fromEntries(texts.map((text, index) => [`${index}.sql`, text])))),
    byName(build(t, { "a.js": lines(...texts.map((text, index) => `export const S${index} = ${JSON.stringify(text)};`)) })),
  ];
}

test("every table the plain pattern reads is still read with its columns, wherever quotes, escapes and comments stand", (t) => {
  const texts = [
    "user's",
    "user\\'s id",
    "user\\'s # id",
    "# user\\'s",
    "user''s",
    "see 1)",
    "a (b",
    "a; b",
    ");",
    'say "x',
    "a `b",
    "c:\\",
    "it\\'s ;)",
    "-- no",
    "# no",
    "/* no",
    "CREATE TABLE no (q INT);",
    "",
  ];
  const comments = [
    "-- user's",
    "-- see 1)",
    "-- old );",
    "# user's",
    "# see 1)",
    "# old );",
    "# c:\\",
    "/* user's */",
    "/* old ); */",
    "/* a (b */",
    "-- was: CREATE TABLE old (q INT);",
    "/* CREATE TABLE old (q INT) */",
  ];
  const places = {
    "a column's comment": (name, text) => `CREATE TABLE ${name} (x INT COMMENT '${text}', y INT);`,
    "a column's comment in double quotes": (name, text) => `CREATE TABLE ${name} (x INT COMMENT "${text}", y INT);`,
    "a default": (name, text) => `CREATE TABLE \`${name}\` (x TEXT DEFAULT '${text}', y TIMESTAMP(3) WITHOUT TIME ZONE);`,
    "a default, unknown words behind": (name, text) =>
      `CREATE TABLE ${name} (x TEXT DEFAULT '${text}', y TIMESTAMP(3) WITHOUT TIME ZONE) DISTRIBUTED RANDOMLY;`,
    "the table's comment": (name, text) => `CREATE TABLE ${name} (x INT, y INT) COMMENT='${text}';`,
    "the table's comment, in brackets behind": (name, text) => `CREATE TABLE ${name} (x INT, y INT) ENGINE=InnoDB COMMENT '${text}' UNION=(z);`,
    "a comment between columns": (name, text) => `CREATE TABLE ${name} (x INT ${text}\n, y INT);`,
    "a comment behind a comma": (name, text) => `CREATE TABLE ${name} (x INT, ${text}\n y INT);`,
    "a comment before the end": (name, text) => `CREATE TABLE ${name} (x INT, y INT ${text}\n);`,
    "a comment behind the columns": (name, text) => `CREATE TABLE ${name} (x INT, y INT) ${text}\n;`,
    "a comment behind the statement": (name, text) => `CREATE TABLE ${name} (x INT, y INT); ${text}\n`,
  };
  const cases = [];
  for (const [place, statement] of Object.entries(places))
    for (const text of place.startsWith("a comment ") ? comments : texts)
      // The table alone, then between others: over lines, on one line, with CRLF.
      for (const [before, after, between] of [
        [0, 0, "\n"],
        [0, 2, "\n"],
        [2, 2, " "],
        [1, 1, "\r\n"],
        ...(text === texts[0] || text === comments[0] ? [[3, 12, "\n"]] : []),
      ]) {
        const at = cases.length;
        const other = (index) =>
          index % 2 ? `CREATE TABLE o${at}_${index} (z TEXT DEFAULT 'r)');` : `CREATE TABLE o${at}_${index} (z INT, w TEXT DEFAULT 'q');`;
        const others = Array.from({ length: before + after }, (_, index) => other(index));
        const own = statement(`a${at}`, text.replace(/ (old|no) \(/, ` $1${at} (`)).replaceAll("\n", between === " " ? "\n" : between);
        cases.push({ at, place: `${place}: ${text}`, others: others.length, sql: [...others.slice(0, before), own, ...others.slice(before)].join(between) });
      }
  const [inFiles, inCode] = readTexts(
    t,
    cases.map((item) => item.sql),
  );
  const lost = [];
  const wrong = [];
  for (const item of cases)
    for (const [where, found, text] of [
      [".sql", inFiles, item.sql],
      // The plain pattern sees a code string as it is written.
      ["code", inCode, JSON.stringify(item.sql).slice(1, -1)],
    ]) {
      const own = new Map([
        [`a${item.at}`, ["x", "y"]],
        ...Array.from({ length: item.others }, (_, index) => [`o${item.at}_${index}`, index % 2 ? ["z"] : ["w", "z"]]),
      ]);
      const named = `${where} ${item.place} :: ${item.sql.slice(0, 300)}`;
      for (const [name, columns] of plainTables(text)) {
        if (!found.has(name)) lost.push(`${name} ${named}`);
        // What the plain pattern takes from the next statement is no column.
        else
          for (const column of own.get(name) ?? [])
            if (columns.includes(column) && !found.get(name).columns.includes(column)) lost.push(`${name}.${column} ${named}`);
      }
      for (const [name, columns] of own) {
        const read = found.get(name)?.columns.join(" ") ?? "no table";
        if (read !== columns.join(" ")) wrong.push(`${name}(${read}) ${named}`);
      }
    }
  assert.deepEqual(lost, []);
  assert.deepEqual(wrong, []);
});

test("a name that one dialect has as a column stays, in every table and whatever stands around it", (t) => {
  const columns = {
    // MySQL runs the first two, and reads the third as two minus signs.
    "x INT /*!50100 , y INT */, z INT": "x y z",
    "x INT /*M!100100 , y INT */, z INT": "x y z",
    "x INT DEFAULT 5 --3, y INT\n, z INT": "x y z",
    "x INT DEFAULT 5 --\u00a03, y INT\n, z INT": "x y z",
    // Comments in comments, in PostgreSQL and SQL Server and elsewhere.
    "x INT /* was /* int */ don't drop */,\n y INT /* was /* text */ the users' key */,\n z INT": "x y z",
    "x INT /* /* one */ and /* two */ it's, a */, y INT": "x y",
    "$$key INT, y INT, $$hash INT, z INT": "y z",
    "x INT DEFAULT $$, y INT, z INT DEFAULT $$": "x y z",
    "x INT -- one (\r, y INT -- two )\r, z INT": "x y z",
    // A string or comment everywhere.
    "x TEXT DEFAULT 'a, b', /* c, d */ y INT, -- e, f\n z INT": "x y z",
    "x DECIMAL(5, a), y INT DEFAULT f(1, b), z INT": "x y z",
  };
  const around = {
    alone: ["", ";", []],
    "before a table": ["", ";\nCREATE TABLE after (q INT);", ["after(q)"]],
    "with an option": ["", " ENGINE=InnoDB;", []],
    "with an option, before a table": ["", " ENGINE=InnoDB;\nCREATE TABLE after (q INT);", ["after(q)"]],
    "behind a table with an option": ["CREATE TABLE before (id INT) ENGINE=InnoDB;\n", ";", ["before(id)"]],
    "between two with options": [
      "CREATE TABLE before (id INT) ENGINE=InnoDB;\n",
      " ENGINE=InnoDB;\nCREATE TABLE after (q INT) ENGINE=InnoDB;",
      ["after(q)", "before(id)"],
    ],
  };
  for (const [place, [before, after, others]] of Object.entries(around))
    for (const [text, names] of Object.entries(columns)) {
      const sql = `${before}CREATE TABLE a (${text})${after}\n`;
      assert.deepEqual(tablesOf(build(t, { "t.sql": sql })), [`a(${names})`, ...others].sort(), `${place}: ${sql}`);
      assert.deepEqual(
        tablesOf(build(t, { "a.js": `export const SQL = ${JSON.stringify(sql)};\n` })),
        [`a(${names})`, ...others].sort(),
        `in code, ${place}: ${sql}`,
      );
    }
});

test("a CREATE TABLE in a string of a table's columns is none, and takes no column", (t) => {
  for (const [text, expected] of [
    ["CREATE TABLE migrations (id INT, sql_text TEXT DEFAULT 'see f(x) first; CREATE TABLE x (a INT', note TEXT);\n", ["migrations(id note sql_text)"]],
    ["CREATE TABLE a (id INT, s TEXT DEFAULT 'it''s; CREATE TABLE x (a INT, b INT', note TEXT) ENGINE=InnoDB;\n", ["a(id note s)"]],
    // A stray quote is no string: the table behind it stays.
    [
      "CREATE TABLE a (x TEXT DEFAULT 'oops) ENGINE=InnoDB;\nCREATE TABLE b (y TEXT DEFAULT 'it') ENGINE=InnoDB;\nCREATE TABLE c (z INT);\n",
      ["a(x)", "b(y)", "c(z)"],
    ],
  ])
    assert.deepEqual(tablesOf(build(t, { "t.sql": text })), expected, text);
});

test("a string that holds a next statement's CREATE TABLE is a value, whatever quote stands before it", (t) => {
  const held = ") ENGINE=InnoDB; CREATE TABLE x (p INT, q INT)";
  const read = (text) => {
    const tables = tablesOf(build(t, { "t.sql": `${text}\n` }));
    assert.deepEqual(tablesOf(build(t, { "a.js": `export const SQL = ${JSON.stringify(`${text}\n`)};\n` })), tables, `in code: ${text}`);
    return tables;
  };
  // Every dialect that knows the marks before the string has it as one: no q.
  for (const before of ["id INT,", "id INT, -- the user's id\n", "id INT /* the user's */,", "id TEXT DEFAULT 'it''s',"])
    assert.deepEqual(read(`CREATE TABLE a (${before} s TEXT DEFAULT '${held}', note TEXT);`), ["a(id note s)"], before);
  // In a way that reads the quote before it as a string's start, x is a table: its
  // second column stays, as a name of a.
  for (const before of ["id INT, # the user's id\n", "id INT, --the user's id\n", "[id's] INT,", "id TEXT DEFAULT 'it\\'s',", "id TEXT DEFAULT $$it's$$,"])
    assert.deepEqual(read(`CREATE TABLE a (${before} s TEXT DEFAULT '${held}', note TEXT);`), ["a(id note q s)"], before);
  for (const value of [`N'${held}'`, `'a'+'${held}'+'b'`, `'it''s ${held}'`, `'${held}'/* c */`, `$$${held}$$`, `$n$see ${held}$n$`, `q'[${held}]'`])
    assert.match(read(`CREATE TABLE a (id INT, # the user's id\n s TEXT DEFAULT ${value}, note TEXT);`)[0], /^a\(.*\bnote\b/, value);
  assert.deepEqual(read(`CREATE TABLE t ([a's id] INT, [b's id] TEXT DEFAULT '${held}', c INT);`), ["t(a b c q)"]);
  // Two places of a template, in two tables, are no string.
  const places = "CREATE TABLE a (x INT DEFAULT $n$, y INT);\nCREATE TABLE b (k INT DEFAULT $n$, l INT);";
  assert.deepEqual(read(places), ["a(x y)", "b(k l)"]);
  assert.deepEqual(read(places.replaceAll("$n$", () => "$$")), ["a(x y)", "b(k l)"]);
  // A stray quote before a table with a string takes neither.
  assert.deepEqual(read("CREATE TABLE a (x INT, y TEXT DEFAULT 'oops);\nCREATE TABLE b (k TEXT DEFAULT '', l INT);"), ["a(x y)", "b(k l)"]);
});

test("marks of one table's comments and strings do not pair with those of a later table", (t) => {
  for (const [text, expected] of [
    // A comment holds a "/*", and a line comment of a later table a "*/". Oracle:
    [
      "CREATE TABLE t1 (x1b DATE DEFAULT q'[it's w2]' \n, /* was /* w6 */ created_at VARCHAR2(20)\n) LOGGING;\n-- w7\nCREATE TABLE t2 (-- end */ w9\n x2b DATE\n) PCTFREE 10;\nCREATE TABLE t3 (x3b DATE  , created_at NUMBER\n);\n",
      ["t1(created_at x1b)", "t2(x2b)", "t3(created_at x3b)"],
    ],
    ["CREATE TABLE t2 (id DATE /* was /* w5 */)\n/\nCREATE TABLE t3 (\n  x3a NUMBER -- every */5 min\n);\n", ["t2(id)", "t3(x3a)"]],
    // MySQL (the second to the fourth SQLite too), then each without what makes it one:
    [
      "CREATE TABLE t1 (id INT\n, /* was /* int */ created_at DATE\n) ENGINE=InnoDB;\n-- second\nCREATE TABLE t2 (k INT, -- end */\n l DATE\n) ENGINE=InnoDB;\n",
      ["t1(created_at id)", "t2(k l)"],
    ],
    [
      "CREATE TABLE t1 (id INT, /* was /* int */ created_at DATE);\n-- second\nCREATE TABLE t2 (k INT, -- end */\n l DATE, m INT);\n",
      ["t1(created_at id)", "t2(k l m)"],
    ],
    [
      "CREATE TABLE t1 (id INT, /* was /* int */ created_at DATE);\n-- second\nCREATE TABLE t2 (k INT, l INT);\n-- third\nCREATE TABLE t3 (o INT, -- end */\n p DATE, q INT);\n",
      ["t1(created_at id)", "t2(k l)", "t3(o p q)"],
    ],
    [
      "CREATE TABLE imports (id INT, /* from /data/*.csv */ created_at DATE);\n-- the jobs\nCREATE TABLE jobs (id INT, -- cron */5 * * * *\n owner TEXT);\n",
      ["imports(created_at id)", "jobs(id owner)"],
    ],
    ["CREATE TABLE t1 (x1c VARCHAR(20) /* see /tmp/*.csv w4 */);\n/* w7 */\nCREATE TABLE t2 (id INT # end */ w9\n \n) ENGINE=InnoDB;\n", ["t1(x1c)", "t2(id)"]],
    ["CREATE TABLE t1 (id INT\n, /* was /* int */ created_at DATE\n) ENGINE=InnoDB;\n", ["t1(created_at id)"]],
    ["CREATE TABLE t1 (id INT, /* was /* int */ created_at DATE);\nCREATE TABLE t2 (k INT, -- end */\n l DATE, m INT);\n", ["t1(created_at id)", "t2(k l m)"]],
    [
      "CREATE TABLE t1 (id INT, /* was /* int */ created_at DATE);\n-- second\nCREATE TABLE t2 (k INT, -- end\n l DATE, m INT);\n",
      ["t1(created_at id)", "t2(k l m)"],
    ],
    ["CREATE TABLE imports (id INT, /* from /data/*.csv */ created_at DATE);\n", ["imports(created_at id)"]],
    // Two quotes of two tables with a string between them that is none. PostgreSQL:
    [
      "CREATE TABLE a (x TEXT DEFAULT E'it\\'s', p TEXT DEFAULT 'C:\\');\nCREATE TABLE b (k TEXT DEFAULT 'on', -- the user's\n l INT, m INT);\n",
      ["a(p x)", "b(k l m)"],
    ],
    [
      "CREATE TABLE a (\n  x VARCHAR(20) DEFAULT E'it\\'s w3'\n, p TEXT DEFAULT 'C:\\') WITH OIDS;\nCREATE TABLE b (k INT /* users'-w8 */ );\n",
      ["a(p x)", "b(k)"],
    ],
    ["CREATE TABLE a (x TEXT DEFAULT E'it\\'s', p TEXT DEFAULT 'C:\\');\n", ["a(p x)"]],
    [
      "CREATE TABLE a (x TEXT DEFAULT E'it\\'s', p TEXT DEFAULT 'C:\\');\nCREATE TABLE b (k TEXT DEFAULT 'x', -- the user's\n l INT, m INT);\n",
      ["a(p x)", "b(k l m)"],
    ],
    // MySQL:
    ["CREATE TABLE a (x INT, # 'old id\n y INT) MAX_ROWS 5;\nCREATE TABLE b (k INT, # owners'=key\n l INT, m INT) ENGINE=InnoDB;\n", ["a(x y)", "b(k l m)"]],
    ["CREATE TABLE a (x INT, # id:'old\n y INT) MAX_ROWS 5;\nCREATE TABLE b (k INT, # the owners'\n l INT, m INT) ENGINE=InnoDB;\n", ["a(x y)", "b(k l m)"]],
    [
      "CREATE TABLE t1 (\n  x1c VARCHAR(20) DEFAULT 'it\\'s w2'NOT NULL,\n  created_at INT #<'w4\n) STATS_PERSISTENT 1;\nCREATE TABLE t2 (\n  id INT #users'=w9\n);\n",
      ["t1(created_at x1c)", "t2(id)"],
    ],
    ["CREATE TABLE a (id INT, # 'old\n x INT) ENGINE=InnoDB;\nCREATE TABLE b (k INT, -- the user's key, old2 INT\n l INT, m INT);\n", ["a(id x)", "b(k l m)"]],
    [
      "CREATE TABLE a (id INT, # 'old\n x INT) ENGINE=InnoDB;\nCREATE TABLE b (k INT, -- the user's key, old2 INT\n l INT, m INT);\nCREATE TABLE d (old2 INT, z INT) ENGINE=InnoDB;\n",
      ["a(id x)", "b(k l m)", "d(old2 z)"],
    ],
    [
      "CREATE TABLE d (old2 INT, z INT) ENGINE=InnoDB;\nCREATE TABLE a (id INT, # 'old\n x INT) ENGINE=InnoDB;\nCREATE TABLE b (k INT, -- the user's key, old2 INT\n l INT, m INT);\n",
      ["a(id x)", "b(k l m)", "d(old2 z)"],
    ],
    // A "$$" before a name, and one in a comment of the next table. MySQL, where $$body
    // is a column too, which is not read; the last is valid in no dialect:
    [
      "CREATE TABLE p (id INT, $$body TEXT, created_at INT);\nCREATE TABLE q (qid INT, -- $$ , gone INT\n zz INT, k INT, created_at INT, only_q INT) ENGINE=InnoDB;\n",
      ["p(created_at id)", "q(created_at k only_q qid zz)"],
    ],
    ["CREATE TABLE p (id INT, $$body TEXT, created_at INT);\n", ["p(created_at id)"]],
    [
      "CREATE TABLE p ($$body TEXT, created_at INT) ENGINE=InnoDB;\nCREATE TABLE q (qid INT, -- price in $$ \n k INT, only_q INT) ENGINE=InnoDB;\n",
      ["p(created_at)", "q(k only_q qid)"],
    ],
    [
      "CREATE TABLE p (id INT, tags TEXT[] DEFAULT ARRAY[$$a$$, $$b], created_at INT);\nCREATE TABLE q (qid INT, -- $$ , gone INT\n k INT, only_q INT) ENGINE=InnoDB;\n",
      ["p(created_at id tags)", "q(k only_q qid)"],
    ],
    // Two that are read as named limits say, with names that are none.
    // The string from the quote behind the backslash to the one before the "," is one in
    // no dialect: m is no column of a. PostgreSQL:
    [
      "CREATE TABLE a (x TEXT DEFAULT E'it\\'s', p TEXT DEFAULT 'C:\\');\nCREATE TABLE b (k TEXT DEFAULT ' ', -- the user's\n l INT, m INT);\n",
      ["a(m p x)", "b(k l m)"],
    ],
    // The word of a "#" comment. MySQL:
    [
      "CREATE TABLE p (id INT, body TEXT # $$ , old INT\n, created_at INT) ENGINE=InnoDB;\nCREATE TABLE q (qid INT, -- $$ , gone INT\n zz INT, k INT, created_at INT, only_q INT) ENGINE=InnoDB;\n",
      ["p(body created_at id old)", "q(created_at k only_q qid zz)"],
    ],
  ])
    assert.deepEqual(tablesOf(build(t, { "t.sql": text })), expected, text);
});

// Each is a limit that docs/product-graph.md names under a table's columns.
test("SQL tables read as the named limits say: columns that are missing, and names that are none", (t) => {
  for (const [text, expected] of [
    // In MySQL the comment runs to the end of the line.
    ["CREATE TABLE a (x INT, # old, unused\n y INT) ENGINE=InnoDB;\n", ["a(unused x y)"]],
    // What the query gives: y and z are missing (MySQL).
    ["CREATE TABLE a (x INT) SELECT y, z FROM b WHERE (y > 1);\n", ["a(x)"]],
    // A comment between the comma and y that dialects do not read alike: y is a column in
    // MySQL only, where comments nest (PostgreSQL, SQL Server), and where a CR ends a line.
    ["CREATE TABLE a (x INT, /*!50100 y INT */, z INT);\n", ["a(x z)"]],
    ["CREATE TABLE a (x INT, /* a /* b */ c */ y INT, z INT);\n", ["a(c x z)"]],
    ["CREATE TABLE a (x INT, -- one\r y INT,\n z INT);\n", ["a(x z)"]],
    // A quote that never closes, in no dialect: with a comment before y, and without a
    // ")" that ends a statement.
    ["CREATE TABLE a (x TEXT DEFAULT 'oops, -- one\n y INT, z INT);\n", ["a(x z)"]],
    ["CREATE TABLE a (x DECIMAL(5, b), y TEXT DEFAULT 'oops, z INT);\n", ["a(b x y z)"]],
    ["CREATE TABLE a (x INT, y TEXT DEFAULT 'oops) ENGINE=InnoDB;\nCREATE TABLE b (k INT) ENGINE=InnoDB;\n", ["b(k)"]],
    // In every dialect.
    ["-- CREATE TABLE old (x INT, y INT);\nCREATE TABLE a (x INT);\n", ["a(x)", "old(x y)"]],
    // Names: MySQL ("$" and a digit at the start, "-" in quotes), and every dialect that
    // takes letters of other scripts.
    ["CREATE TABLE a (x INT, $y INT, `1st` INT, 이름 TEXT, `user-id` INT);\n", ["a(user x)"]],
    // A table's name with a schema or database before it: PostgreSQL, SQL Server, MySQL.
    [
      "CREATE TABLE public.users (id INT, y INT);\nCREATE TABLE [dbo].[t] (id INT, y INT);\nCREATE TABLE `shop`.`orders` (id INT, y INT);\nCREATE TABLE b (k INT);\n",
      ["b(k)"],
    ],
    // Names of tables: MySQL, three times ("$", a digit and "-"); a letter of another script
    // in every dialect that takes one; a blank in every dialect with "" for names.
    ...["$t", "`1st`", "`user-data`", "표", '"Order Items"'].map((name) => [`CREATE TABLE ${name} (x INT);\nCREATE TABLE b (k INT);\n`, ["b(k)"]]),
    // Larger than a build reads, in any dialect.
    [`CREATE TABLE a (x INT);\n${"\n".repeat(1024 * 1024)}`, []],
    // Two tables with such a comment, a quote in it (PostgreSQL; without the TABLESPACE SQL Server too).
    ...[" TABLESPACE fast", ""].map((end) => [
      `CREATE TABLE a (\n x INT, /* was /* int */ the users' old, unused */\n y INT\n)${end};\nCREATE TABLE b (\n k INT, /* was /* int */ the users' old, unused */\n l INT\n)${end};\n`,
      ["a(x)", "b(k)"],
    ]),
    // Behind a string with a ");": m is a column in MySQL only.
    ["CREATE TABLE a (x TEXT DEFAULT 'f(x);', y INT, /*!50100 z INT, m INT, */ n INT) ENGINE=InnoDB;\n", ["a(n x y)"]],
    // Each mark is read each way by itself: m is a name only where the first
    // backslash means nothing and the second one escapes, which no dialect has (MySQL).
    ["CREATE TABLE a (x TEXT DEFAULT 'a\\'b, n', y TEXT DEFAULT 'c\\'d, m', z INT);\n", ["a(m n x y z)"]],
  ])
    assert.deepEqual(tablesOf(build(t, { "t.sql": text })), expected, text);
});

test("a string with the end of a statement and a CREATE TABLE costs columns where the named limits say", (t) => {
  const open = ") ENGINE=x; CREATE TABLE b (p INT, q INT";
  const held = `${open})`;
  for (const [text, expected] of [
    // A word or a sign touches it: MySQL; MySQL 8; every dialect, three times; none.
    [`s TEXT COMMENT'${held}'`, ["a(id s)", "b(p q)"]],
    [`s TEXT DEFAULT '${held}'INVISIBLE`, ["a(id s)", "b(p q)"]],
    [`s TEXT DEFAULT '${held}'NOT NULL`, ["a(id s)", "b(p q)"]],
    [`s TEXT DEFAULT '${open}'NOT NULL`, ["a(id s)", "b(note p q)"]],
    [`s TEXT CHECK (s<>'${held}')`, ["a(id s)", "b(p q)"]],
    [`s TEXT DEFAULT '${held}'SOME y`, ["a(id s)", "b(p q)"]],
    // In square brackets: PostgreSQL.
    [`s TEXT[] DEFAULT ARRAY['x', '${held}']`, ["a(id s)", "b(p q)"]],
    // A $$ string with a quote in brackets: PostgreSQL.
    [`--the user's id\n s TEXT DEFAULT ($$it's ${held}$$)`, ["a(id)", "b(p q)"]],
  ])
    assert.deepEqual(tablesOf(build(t, { "t.sql": `CREATE TABLE a (id INT, ${text}, note INT);\n` })), expected, text);
  // In a code string whose quotes have a backslash: every dialect; MySQL, three times; Oracle.
  for (const [value, expected] of [
    [`'${held}'`, ["a(id s)", "b(p q)"]],
    ["'it\\'s )'", ["a(id s)"]],
    ["'(it\\'s)'", ["a(id s)"]],
    ["'it\\'s', t TEXT DEFAULT 'it\\'s'", ["a(id note s)"]],
    ["q'[it's )]'", ["a(id s)"]],
  ]) {
    const code = `'${`CREATE TABLE a (id INT, s TEXT DEFAULT ${value}, note INT);`.replace(/['\\]/g, "\\$&")}'`;
    assert.deepEqual(tablesOf(build(t, { "a.js": `export const SQL = ${code};\n` })), expected, code);
  }
  // One such value and options behind the bracket: no table (MySQL).
  for (const [end, expected] of [
    ["", ["a(id note s)"]],
    [" ENGINE=InnoDB", []],
  ])
    assert.deepEqual(
      tablesOf(build(t, { "a.js": `export const SQL = 'CREATE TABLE a (id INT, s TEXT DEFAULT \\'it\\\\\\'s\\', note INT)${end}';\n` })),
      expected,
      end,
    );
  // A name whose quotes have a backslash, in every dialect: y.
  assert.deepEqual(tablesOf(build(t, { "a.js": 'export const SQL = "CREATE TABLE a (x INT, \\"y\\" INT, z INT);";\n' })), ["a(x z)"]);
  assert.deepEqual(tablesOf(build(t, { "a.js": 'export const SQL = "CREATE TABLE \\"a\\" (x INT, y INT);";\n' })), []);
});

test("past the steps for a file each name behind a comma is a column, as a named limit says; a file of 48 such comments is far from it", (t) => {
  const read = (count) => {
    const own = Array.from({ length: count }, (_, index) => `c${index}`);
    const tables = tablesOf(
      build(t, {
        "t.sql": lines(
          "CREATE TABLE a (",
          ...own.map((name, index) => `  ${name} INT, # (old${index}, gone${index}`),
          "  z INT",
          ") ENGINE=InnoDB;",
          "CREATE TABLE b (p INT CHECK (p IN (one, two)), q TEXT DEFAULT 'r, s', t INT -- u, v",
          ");",
          "CREATE TABLE c (x INT) PARTITIONED BY (dt STRING, hr INT);",
        ),
      }),
    );
    const columns = tables[0].slice(2, -1).split(" ");
    assert.deepEqual(
      [...own, "z"].filter((name) => !columns.includes(name)),
      [],
    );
    return { gone: columns.filter((name) => name.startsWith("gone")).length, others: tables.slice(1) };
  };
  assert.deepEqual(read(48), { gone: 0, others: ["b(p q t)", "c(dt hr x)"] });
  // The names in brackets, a string and a comment are read, dt is not.
  assert.deepEqual(read(500), { gone: 500, others: ["b(p q s t two v)", "c(hr x)"] });
});

test("the columns in a PARTITIONED BY are the table's, and its other options and the next table give none", (t) => {
  for (const [text, expected] of [
    ["CREATE TABLE a (x INT, name STRING) PARTITIONED BY (dt STRING, hr INT);\n", ["a(dt hr name x)"]],
    [
      "CREATE TABLE a (x INT) COMMENT 'one, two' PARTITIONED BY (dt STRING COMMENT 'day, utc', p DECIMAL(5, 2)) CLUSTERED BY (x, other) INTO 4 BUCKETS STORED AS ORC;\nCREATE TABLE b (k INT, l INT);\n",
      ["a(dt p x)", "b(k l)"],
    ],
    // Behind a comment, also one that dialects do not read alike, and with a
    // bracket's end in a comment of the columns.
    ["CREATE TABLE a (x INT, -- old (q INT);\n y INT) PARTITIONED BY ( -- the day, utc\n dt STRING, /* the hour */ hr INT\n);\n", ["a(dt hr x y)"]],
    ["CREATE TABLE a (x INT) PARTITIONED BY (dt STRING, /* a /* b */ c */ hr INT);\n", ["a(c dt hr x)"]],
    ["CREATE TABLE a (x INT) PARTITIONED BY (# old, unused\n dt STRING);\n", ["a(dt unused x)"]],
    // Functions are none, and a column that is only named is there already.
    ["CREATE TABLE a (x INT, ts DATE) USING iceberg PARTITIONED BY (bucket(16, x), days(ts), ts);\n", ["a(ts x)"]],
    // In a comment or a string there is none.
    ["CREATE TABLE a (x INT) -- PARTITIONED BY (dt STRING, hr INT)\n;\n", ["a(x)"]],
    ["CREATE TABLE a (x INT) COMMENT 'PARTITIONED BY (dt STRING, hr INT)';\n", ["a(x)"]],
    ["CREATE TABLE a (x INT) PARTITIONED BY (dt STRING COMMENT 'was; CREATE TABLE y (z INT, w INT)', hr INT);\n", ["a(dt hr x)"]],
    // Comments between the words and before the bracket.
    ["CREATE TABLE a (x INT) PARTITIONED BY /* the keys */ (dt STRING, hr INT);\n", ["a(dt hr x)"]],
    ["CREATE TABLE a (x INT) PARTITIONED /* by */ BY -- keys (one, two)\n(dt STRING, hr INT);\n", ["a(dt hr x)"]],
    ["CREATE TABLE a (x INT) PARTITIONED BY # keys\n(dt STRING, hr INT);\n", ["a(dt hr x)"]],
    // A commented-out table in it.
    ["CREATE TABLE a (x INT) PARTITIONED BY (-- CREATE TABLE old (k INT, l INT\n dt STRING, hr INT);\n", ["a(dt hr x)"]],
    // A statement that is not read, behind a table without a ";": its bracket is its own.
    ["CREATE TABLE a (x INT)\nCREATE EXTERNAL TABLE b (k INT) PARTITIONED BY (day STRING, hour INT);\n", ["a(x)"]],
    ...[
      "CREATE TABLE db.b",
      "CREATE TEMPORARY TABLE b",
      "CREATE OR REPLACE GLOBAL TEMPORARY TABLE b",
      "CREATE /* c */ EXTERNAL TABLE b",
      "CREATE VIEW b",
      "CREATE MATERIALIZED VIEW b",
      "CREATE TABLE b LIKE c",
      "ALTER TABLE b",
      "alter table b",
      "MSCK REPAIR TABLE b",
      "REPAIR TABLE b",
    ].map((made) => [`CREATE TABLE a (x INT)\n${made} (k INT) PARTITIONED BY (day STRING, hour INT);\n`, ["a(x)"]]),
    // Named limits: they are missing where a comment in a comment, or one that a lone CR
    // ends, stands before their bracket (Spark, twice; before the word it costs none),
    // and behind the words of a statement that is none (valid in no dialect).
    ["CREATE TABLE a (x INT) /* a /* b */ c */ PARTITIONED BY (dt STRING, hr INT);\n", ["a(dt hr x)"]],
    ["CREATE TABLE a (x INT) PARTITIONED BY /* keys /* old */ still */ (dt STRING, hr INT);\n", ["a(x)"]],
    ["CREATE TABLE a (x INT) PARTITIONED BY -- keys\r(dt STRING, hr INT);\r", ["a(x)"]],
    ...["ON [CREATE VIEW]", "ON [CREATE TABLE]", "ON [ALTER TABLE]", "ON [REPAIR TABLE]", "COMMENT = ALTER TABLE"].map((words) => [
      `CREATE TABLE a (x INT) ${words} PARTITIONED BY (dt STRING, hr INT);\n`,
      ["a(x)"],
    ]),
    // Named limits: behind a table without a ";" (valid in no dialect) the columns of a
    // statement show in it where five words, a line comment, one with a "*" or one of 201
    // characters stand between its words, or a comment line before it has a "create".
    ...[
      "CREATE a b c d e TABLE b",
      "CREATE -- one\nEXTERNAL TABLE b",
      "CREATE /* a * b */ EXTERNAL TABLE b",
      `CREATE /*${"c".repeat(201)}*/ EXTERNAL TABLE b`,
      "-- CREATE VIEW v\nCREATE EXTERNAL TABLE b",
      "-- we create it first\nALTER TABLE b",
    ].map((made) => [`CREATE TABLE a (x INT)\n${made} (k INT) PARTITIONED BY (day STRING, hour INT);\n`, ["a(day hour x)"]]),
    ["CREATE TABLE a (x INT);\n-- we create it first\nALTER TABLE b (k INT) PARTITIONED BY (day STRING, hour INT);\n", ["a(x)"]],
    ["CREATE TABLE a (x INT) -- was CREATE EXTERNAL TABLE a\nPARTITIONED BY (dt STRING, hr INT);\n", ["a(dt hr x)"]],
    // One that does not close ends with the statement; the next one's is its own.
    ["CREATE TABLE a (x INT) PARTITIONED BY (dt STRING, hr INT;\nCREATE TABLE b (k INT, l INT);\n", ["a(dt hr x)", "b(k l)"]],
    ["CREATE TABLE a (x INT);\nCREATE TABLE b (k INT) PARTITIONED BY (dt STRING, hr INT);\n", ["a(x)", "b(dt hr k)"]],
  ]) {
    assert.deepEqual(tablesOf(build(t, { "t.sql": text })), expected, text);
    assert.deepEqual(tablesOf(build(t, { "a.js": `export const SQL = ${JSON.stringify(text)};\n` })), expected, `in code: ${text}`);
  }
  // MySQL has a "--" with no blank behind it as code: old is a table there.
  const old = "CREATE TABLE a (x INT) PARTITIONED BY (--CREATE TABLE old (k INT, l INT\n dt STRING, hr INT);\n";
  assert.deepEqual(tablesOf(build(t, { "t.sql": old })), ["a(dt hr x)", "old(hr k l)"]);
});

test("a table keeps its columns with more than 200 commented-out tables in it", (t) => {
  for (const count of [199, 201, 300]) {
    const old = Array.from({ length: count }, (_, index) => `-- CREATE TABLE old${index} (q INT\n`).join("");
    assert.deepEqual(tablesOf(build(t, { "t.sql": `CREATE TABLE a (\n${old}x INT, -- one, two\ny INT);\n` })), ["a(x y)"], `${count}`);
  }
});

test("a column is what stands between the commas of the columns themselves", (t) => {
  const both = (text, expected) => {
    assert.deepEqual(tablesOf(build(t, { "t.sql": text })), expected, text);
    assert.deepEqual(tablesOf(build(t, { "a.js": `export const SQL = ${JSON.stringify(text)};\n` })), expected, text);
  };
  // A comment behind a column's comma, beside one before it.
  both(lines("CREATE TABLE a (", "  x INT, -- the first, the only", "  y INT /* old: q INT, r INT */, # no", "  z INT", ");"), ["a(x y z)"]);
  // A "#" starts a comment, whatever that holds; from the first one on, what the
  // plain pattern reads stays too (not, never, ok, one).
  both(lines("CREATE TABLE a (", "  x INT, # no", "  y INT", ");"), ["a(x y)"]);
  both(lines("CREATE TABLE a (", "  x INT, # no, not", "  y INT", ");"), ["a(not x y)"]);
  both(lines("CREATE TABLE a (", "  x INT, # was (y INT);", "  z INT # one, two", ");"), ["a(x z)"]);
  both(lines("CREATE TABLE a (", "  x INT, # don't, never", "  y INT, # it's, [ok", "  z INT", ");"), ["a(ok x y z)"]);
  both(lines("CREATE TABLE a (x INT# the user's, one", ", y INT);"), ["a(x y)"]);
  // Not at the end of a column's name, in a "#{", or where the columns would not close.
  both("CREATE TABLE a (serial# INT, line# INT, z INT, PRIMARY KEY (serial#, line#));", ["a(line serial z)"]);
  both(lines("CREATE TABLE a (x INT DEFAULT #{v}, y INT,", " z INT);"), ["a(x y z)"]);
  both("CREATE TABLE a (x INT DEFAULT 5 # 3, y INT);", ["a(x y)"]);
  // Nor where it is an operator or a part of a name, over lines too.
  for (const [columns, expected] of [
    ["x INT DEFAULT 5 # 3, y INT,\n  z INT", "x y z"],
    ["x INT DEFAULT 5 # 3,\n  y INT,\n  z INT", "x y z"],
    [`j JSONB DEFAULT '{"a":1}'::jsonb #- '{a}', y INT,\n  z INT`, "j y z"],
    ["x INT DEFAULT seq#.NEXTVAL, y INT,\n  z INT", "x y z"],
    ["x INT REFERENCES #t (id), y INT,\n  z INT", "x y z"],
    ["x INT DEFAULT 5 # 3, y\n  INT, z INT", "x y z"],
    ["x INT DEFAULT 5 # 3\n    # 1, y INT,\n  z INT", "x y z"],
    ["x INT /* one */ DEFAULT a # 3, y INT,\n  z INT", "x y z"],
    ["x INT REFERENCES #t, y [s].[T],\n  z INT", "x y z"],
    ["x INT CHECK (x # 1 > 0), y INT,\n  z INT", "x y z"],
    ["high INT DEFAULT 1,\n  low INT DEFAULT (high) # 3,\n  id INT,\n  mask INT DEFAULT ~5 # 1,\n  note TEXT", "high id low mask note"],
  ])
    for (const end of [");", ") DISTRIBUTED BY (x);", ") DISTRIBUTED BY (x); CREATE TABLE b (k INT -- one)\n);"])
      both(`CREATE TABLE a (${columns}${end}`, [`a(${expected})`, ...(end.includes("b (") ? ["b(k)"] : [])]);
  // On one line with the next table, a commented-out one between them.
  both("CREATE TABLE a (x INT DEFAULT 5 # 3, y INT /* CREATE TABLE q (k INT); */) DISTRIBUTED BY (x); CREATE TABLE b (k INT -- one)\n);", ["a(x y)", "b(k)"]);
  // A comment all the same: what the plain pattern reads in it, and no more.
  both(lines("CREATE TABLE a (", "  x INT DEFAULT 0 # off, on", "  , y INT DEFAULT 'a' # one, two", "  # three, four", ");"), ["a(four on two x y)"]);
  both(lines("CREATE TABLE a (", "  x INT NOT NULL # was w INT, v INT", "  , y INT, # was u INT, t INT", "  z INT", ");"), ["a(t v x y z)"]);
  // Lists of values, one in another too.
  both("CREATE TABLE a (m INT[][] DEFAULT ARRAY[[lo, hi]], tags TEXT[], y INT);", ["a(m tags y)"]);
  both("CREATE TABLE a (m BOOL[][] DEFAULT ARRAY[[true,false],[false,true]], tags TEXT[], y INT);", ["a(m tags y)"]);
  both("CREATE TABLE a (m Array(Array(Int8)) DEFAULT [[lo, hi]], tags Array(String), y INT);", ["a(m tags y)"]);
  both("CREATE TABLE a (x INT[] DEFAULT ARRAY [c, d], y INT, z TEXT DEFAULT ['a]b', c]);", ["a(x y z)"]);
  // Places of a template, and a mark that ends statements: no strings.
  both("CREATE TABLE a (x INT DEFAULT $min$, y INT DEFAULT $max$, z INT DEFAULT $min$, w INT);", ["a(w x y z)"]);
  both(lines("CREATE TABLE a (x INT DEFAULT $min$, -- user's first", " y INT DEFAULT $min$, z INT);"), ["a(x y z)"]);
  // In brackets, with something behind them, and as a part of a name.
  for (const [columns, expected] of [
    ["x VARCHAR($n$), y VARCHAR($n$), z INT", "x y z"],
    ["x INT CHECK (x > $min$), y INT CHECK (y > $min$), z INT", "x y z"],
    ["x INT DEFAULT $min$::int, y INT DEFAULT $min$::int, z INT", "x y z"],
    ["x INT DEFAULT $m$||'x', y INT CHECK (y IN ($m$, 2)), z INT DEFAULT -$m$", "x y z"],
    ["x INT REFERENCES $p$t DEFAULT ($p$ + 1), y INT REFERENCES $p$u, z INT", "x y z"],
    ["x VARCHAR($n$), y TEXT DEFAULT $q$it's$q$, z VARCHAR($n$), w INT", "w x y z"],
    ["x UUID DEFAULT $s$.new_id(), y $s$.kind_t NOT NULL, z INT", "x y z"],
    ["x INT DEFAULT $fn$(1), y public.num DEFAULT $fn$(2), z INT", "x y z"],
    ["x INT DEFAULT $arr$[1], y public.t DEFAULT $arr$[2], z INT", "x y z"],
    ["x INT DEFAULT $t$[2], y $t$, z VARCHAR($t$)", "x y z"],
    ['x INT DEFAULT $t$[2],\n  y "T" DEFAULT -$t$, z INT', "x y z"],
    ["x INT DEFAULT $fn$(1), -- one\n  y public.num DEFAULT $fn$, z INT", "x y z"],
    // A string all the same: what the plain pattern reads in it, and no more.
    ["x TEXT DEFAULT $q$a, b$q$, y TEXT DEFAULT $q$-- c, d$q$, z TEXT DEFAULT $q$/* e$q$, w INT", "b w x y z"],
  ])
    both(`CREATE TABLE a (${columns});`, [`a(${expected})`]);
  both(
    lines(
      "DELIMITER $$",
      "CREATE TABLE a (x INT, y INT) $$",
      "CREATE PROCEDURE p() BEGIN CREATE TABLE tmp (k INT, l INT); END $$",
      "DELIMITER ;",
      "CREATE TABLE c (m INT, n INT);",
    ),
    ["a(x y)", "c(m n)", "tmp(k l)"],
  );
  both(lines("CREATE TABLE a (", "  x INT -- the first", "  , y INT", ");"), ["a(x y)"]);
  // Words no dialect has as columns are none, where the plain pattern reads them too.
  both(lines("CREATE TABLE a (", "  x INT, -- the first, the only", "  y INT", ");"), ["a(x y)"]);
  // MySQL has two minus signs in a "--" with no blank behind it, and runs what
  // stands in "/*! */"; from there on the plain pattern's names stay.
  both(lines("CREATE TABLE a (x INT DEFAULT 5 --3, y INT", ", z INT);"), ["a(x y z)"]);
  both(lines("CREATE TABLE a (x INT DEFAULT 5 -- 3, y INT", ", z INT);"), ["a(x z)"]);
  both(lines("CREATE TABLE a (x INT DEFAULT 5 --", ", z INT);"), ["a(x z)"]);
  both("CREATE TABLE a (x INT /*!40101 NOT NULL */ /*!50100 , y INT */, z INT);", ["a(x y z)"]);
  both("CREATE TABLE a (x INT /*M!100100 , y INT */, z INT);", ["a(x y z)"]);
  both("CREATE TABLE a (x INT /* , y INT */, z INT);", ["a(x z)"]);
  both("CREATE TABLE a (x INT /* one, two */ /*! , y INT */, z INT);", ["a(x y z)"]);
  // A "$$" in a list of values starts a string, in a bracket name it does not.
  both("CREATE TABLE a (x INT [$n$,$$ INT], y INT, z INT DEFAULT $$);", ["a(x y z)"]);
  // Names in brackets and strings are no columns of their own.
  both("CREATE TABLE a (x TEXT CHECK (x IN (one, two)), y ENUM('p', 'q, r INT'), z DECIMAL(10, 2));", ["a(x y z)"]);
  both("CREATE TABLE a (x INT, y INT, PRIMARY KEY (x, y), FOREIGN KEY (x, y) REFERENCES b (p, q));", ["a(x y)"]);
  both("CREATE TABLE a (x TEXT CHECK (x > 1), y TEXT DEFAULT 'one', z INT);", ["a(x y z)"]);
});

test("columns the plain pattern reads stay where a dialect has them, whatever a #, a $name$ or a quote among them can mean", (t) => {
  const texts = [];
  // Two readings, one of them right: each of the three columns stays.
  for (const [columns, names] of [
    ["x INT /* one */ NOT NULL # 3, y INT,\n  z INT", "x y z"],
    ["x INT -- one\n  NOT NULL # 3, y INT,\n  z INT", "x y z"],
    ["x INT /* one */ PRIMARY KEY # 3, y INT,\n  z INT", "x y z"],
    ["x INT NOT NULL # 3, y INT,\n  z INT", "x y z"],
    ["x INT DEFAULT 5 # 3,\n    # 1, y INT,\n  z INT", "x y z"],
    ["x INT DEFAULT $fn$(1), pay$ NUMERIC DEFAULT $fn$, z INT", "x pay z"],
    ["emp# NUMBER DEFAULT $seq$.NEXTVAL, dept# NUMBER DEFAULT $seq$, z INT", "emp dept z"],
    ['x INT DEFAULT $fn$(1), "my-col" INT DEFAULT $fn$, z INT', "x z"],
    ["x INT DEFAULT $fn$(1), y /* the y */ public.num DEFAULT $fn$, z INT", "x y z"],
    ["x INT DEFAULT $fn$(1), y `num` DEFAULT $fn$, z INT", "x y z"],
    ["x INT DEFAULT $fn$(1), y -- c\n  INT DEFAULT $fn$, z INT", "x y z"],
    ["x INT DEFAULT $fn$(1), größe INT DEFAULT $fn$, z INT", "x gr z"],
  ])
    texts.push({ columns, names: names.split(" ") });
  // Words, marks, quotes and brackets in any order, from a fixed seed.
  let state = 11;
  const pick = (list) => list[(state = (state * 48271) % 2147483647) % list.length];
  const words = "a INT|b|c d|,|,|, |,\n|(|)|'|'|\"|`|#|# |$n$|$n$|$q$|$$|-- x\n|/*|*/|\\'|\n|[|]|q'[|]'|x#|e.f|NOT NULL |;|\"my-col\" INT|größe INT".split("|");
  for (const start of ["x INT DEFAULT 5 # 3", "x INT DEFAULT $n$ + $n$", "x TEXT DEFAULT 'it\\'s'"])
    for (let index = 0; index < 500; index += 1)
      texts.push({ columns: `${start}, ${Array.from({ length: 1 + (index % 12) }, () => pick(words)).join(" ")}`, names: [] });
  const sql = texts.map(({ columns }, at) => `CREATE TABLE t${at} (${columns});\n`);
  const lost = [];
  for (const [at, found] of readTexts(t, sql).entries())
    for (const [index, { names }] of texts.entries()) {
      // Each text alone: what stands behind the end of its own is the next one's.
      const plain = plainTables(at ? JSON.stringify(sql[index]).slice(1, -1) : sql[index]).get(`t${index}`) ?? [];
      const read = found.get(`t${index}`)?.columns ?? [];
      const isColumn = (name) => {
        const open = sql[index].indexOf("(") + 1;
        const behindCommas = [...sql[index].matchAll(/(?<=[,(]\s*)["`[]?([A-Za-z_]\w*)/g)].filter((match) => match[1] === name);
        return DIALECTS.some((dialect) => {
          const places = columnPlaces(sql[index], open, dialect);
          return behindCommas.some((match) => places.has(match.index));
        });
      };
      for (const name of new Set([...plain, ...names]))
        if (name && !read.includes(name) && (names.includes(name) || isColumn(name))) lost.push(`${at ? "code" : ".sql"} ${name}: ${sql[index]}`);
    }
  assert.deepEqual(lost, []);
});

test("an odd quote in a dollar string, a bracket name or a q'[...]' takes no column", (t) => {
  const texts = {
    "x TEXT DEFAULT $$it's$$, y INT, z TEXT DEFAULT $$don't$$, w INT": "w x y z",
    // $q$ can be a place of a template: what the plain pattern reads stays (b).
    "x TEXT DEFAULT $q$it's$q$, y INT, z TEXT DEFAULT $q$a, b) (c$q$, w INT": "b w x y z",
    "x TEXT DEFAULT $$it's$$, y INT, z TEXT DEFAULT $$a, b) (c$$, w INT": "w x y z",
    "[user's id] INT, y INT, [owner's id] INT, w INT": "owner user w y",
    "x TEXT DEFAULT q'[it's]', y INT, z TEXT DEFAULT nq'!don't!', w INT": "w x y z",
    "x TEXT DEFAULT 'c:\\', y INT, z TEXT DEFAULT q'{it's}'": "x y z",
    "x TEXT DEFAULT 'it''s', y INT, z TEXT DEFAULT 'don''t', w INT": "w x y z",
    "x TEXT DEFAULT $$#fff$$, y INT,\n z INT": "x y z",
    "x TEXT DEFAULT $q$c:\\$q$, y INT, z TEXT DEFAULT $q$it's$q$, w INT": "w x y z",
    "x TEXT DEFAULT $$)$$,\n y INT,\n z INT": "x y z",
    // What only looks like one.
    "x INT[], y TEXT[] DEFAULT ARRAY['a','b'], z INT [3], w TEXT DEFAULT '$$', v INT": "v w x y z",
  };
  const ends = [") -- x;\n;", ") PARTITION BY RANGE (x);", ");"];
  const cases = Object.entries(texts).flatMap(([columns, expected]) => ends.map((end) => ({ columns, end, expected })));
  const sql = cases.map(({ columns, end }, at) => `CREATE TABLE a${at} (${columns}${end}\nCREATE TABLE b${at} (k INT -- one\n, l INT, m INT\n);`);
  for (const found of readTexts(t, sql))
    for (const [at, { expected }] of cases.entries())
      assert.deepEqual(
        [`a${at}`, `b${at}`].map((name) => found.get(name)?.columns.join(" ")),
        [expected, "k l m"],
        sql[at],
      );
});

test("a table in a string is read whatever option or comment follows, and the next one too", (t) => {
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
    "TABLESPACE users PCTFREE 10",
    "ENGINE Log",
    "DEFAULT CHARSET greek",
    'COLLATE "C"',
    "STORED AS KUDU",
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

test("a CREATE TABLE in a comment of another table is none unless the plain pattern reads it, and takes none of that table's columns", (t) => {
  const both = (text, expected) => {
    assert.deepEqual(tablesOf(build(t, { "t.sql": text })), expected, text);
    assert.deepEqual(tablesOf(build(t, { "a.js": `export const SQL = ${JSON.stringify(text)};\n` })), expected, text);
  };
  both(lines("CREATE TABLE a (", "  x INT -- was: CREATE TABLE a_old (x INT)", ");"), ["a(x)"]);
  both(lines("CREATE TABLE a (", "  x INT /* CREATE TABLE a_old (x INT); */", ");", "CREATE TABLE b (z INT);"), ["a(x)", "b(z)"]);
  both(lines("CREATE TABLE a (x INT) ENGINE=InnoDB -- was CREATE TABLE a_old (x INT)", ";", "CREATE TABLE b (z INT);"), ["a(x)", "b(z)"]);
  both("CREATE TABLE a (x INT) ENGINE=InnoDB -- was CREATE TABLE a_old (x INT)", ["a(x)"]);
  // The plain pattern goes on behind the first ");" and so reads the second one.
  both(lines("CREATE TABLE a (", "  x INT -- was: CREATE TABLE a_old (x INT);", ", y INT -- was: CREATE TABLE a_older (x INT);", ", z INT", ");"), [
    "a(x y z)",
    "a_older(x)",
  ]);
  // Its columns end where the plain pattern ends them, not at the end of the other's.
  both(
    lines(
      "CREATE TABLE a (",
      "-- CREATE TABLE a_old (p INT",
      "-- );",
      "-- CREATE TABLE a_older (q INT",
      "-- );",
      "  x INT,",
      "  y INT);",
      "CREATE TABLE b (z INT);",
    ),
    ["a(x y)", "a_older(q)", "b(z)"],
  );
  // Many of them.
  const old = Array.from({ length: 150 }, () => ", y INT -- was: CREATE TABLE a_old (q INT)");
  both(lines("CREATE TABLE a (", "  x INT", ...old, ", z INT", ");", "CREATE TABLE b (z INT);"), ["a(x y z)", "b(z)"]);
  // A "#" comment behind a bracket in one, and behind the columns.
  both(lines("CREATE TABLE a (", "  x INT # 1) the user", ", y INT", ") # the end", ";", "CREATE TABLE b (k INT);"), ["a(x y)", "b(k)"]);
  // Backslashes that are one each in the string, and a quoting no reading knows.
  both("CREATE TABLE a (s TEXT DEFAULT 'a\\\\' ,i TEXT DEFAULT ')' ,p TEXT DEFAULT $$it's$$) WITHOUT ROWID;", ["a(i p s)"]);
  both("CREATE TABLE a (x TEXT DEFAULT $$a)b$$, y INT);", ["a(x y)"]);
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

test("a name a class's method declares inside itself is what it means there, as a value too", (t) => {
  const inMethod = (...body) =>
    build(t, {
      "c.js": lines("export class C {", "  run() {", "    return 1;", "  }", "  stop(list) {", ...body.map((line) => `    ${line}`), "  }", "}"),
    }).edges.filter((edge) => edge.includes("c.js#C.stop -> "));
  assert.deepEqual(inMethod("const inner = () => 1;", "return list.map(inner);"), ["callback c.js#C.stop -> c.js#C.inner"]);
  assert.deepEqual(inMethod("const inner = () => 1;", "return inner();"), ["call c.js#C.stop -> c.js#C.inner"]);
  assert.deepEqual(inMethod("function inner() { return 1; }", "return list.map(inner);"), ["callback c.js#C.stop -> c.js#C.inner"]);
  // Two methods each declare one of that name: each means its own.
  const two = lines(
    "export class C {",
    "  go() {",
    "    const inner = () => 1;",
    "    return inner();",
    "  }",
    "  stop(list) {",
    "    const inner = () => 2;",
    "    return list.map(inner);",
    "  }",
    "  end() {",
    "    return inner();",
    "  }",
    "}",
  );
  assert.deepEqual(
    build(t, { "c.js": two }).edges.filter((edge) => /^call(back)? /.test(edge)),
    ["call c.js#C.go -> c.js#C.inner~1", "callback c.js#C.stop -> c.js#C.inner~2"],
  );
  // Another member of the class is not what its bare name means, also when both
  // stand on one line: there the module's own is.
  const oneLine = (text) => build(t, { "c.js": `export function run() { return 2; }\n${text}` }).edges.filter((edge) => edge.startsWith("callback "));
  assert.deepEqual(oneLine("export class C {\n  run() { return 1; } stop(list) {\n    return list.map(run);\n  }\n}\n"), ["callback c.js#C.stop -> c.js#run"]);
  assert.deepEqual(oneLine("export class C { run() { return 1; } stop(list) { return list.map(run); } }\n"), ["callback c.js#C -> c.js#run"]);
  // The other way round, and by a call: the member behind starts on the line.
  assert.deepEqual(oneLine("export class C {\n  stop(list) {\n    return list.map(run);\n  } run() { return 1; }\n}\n"), ["callback c.js#C.stop -> c.js#run"]);
  assert.deepEqual(oneLine("export class C {\n  stop = (list) => {\n    return list.map(run);\n  }; run = () => 1;\n}\n"), [
    "callback c.js#C.stop -> c.js#run",
  ]);
  const calls = (text) => build(t, { "c.js": `export function run() { return 2; }\n${text}` }).edges.filter((edge) => edge.startsWith("call "));
  assert.deepEqual(calls("export class C {\n  stop(list) {\n    return run(list);\n  } run() { return 1; }\n}\n"), ["call c.js#C.stop -> c.js#run"]);
  // Whose the use is, of two members on one line.
  assert.deepEqual(calls("export class C {\n  stop() { return run(); } go() { return 1; }\n}\n"), ["call c.js#C.stop -> c.js#run"]);
  assert.deepEqual(calls("export class C {\n  go() { return 1; } stop() { return run(); }\n}\n"), ["call c.js#C.stop -> c.js#run"]);
  assert.deepEqual(oneLine("export class C {\n  go() { return 1; } stop(list) { return list.map(run); }\n}\n"), ["callback c.js#C.stop -> c.js#run"]);
  // A method's own function, declared on the method's first line.
  assert.deepEqual(oneLine("export class C {\n  stop(list) { const inner = () => 1;\n    return list.map(inner);\n  }\n}\n"), [
    "callback c.js#C.stop -> c.js#C.inner",
  ]);
  assert.deepEqual(oneLine("export class C {\n  stop(list) { const run = () => 1;\n    return list.map(run);\n  }\n}\n"), [
    "callback c.js#C.stop -> c.js#C.run",
  ]);
  assert.deepEqual(oneLine("export class C {\n  run() { return 1; }\n  stop(list) {\n    return list.map(run);\n  }\n}\n"), [
    "callback c.js#C.stop -> c.js#run",
  ]);
  assert.deepEqual(inMethod("return list.map(run);"), []);
  assert.deepEqual(inMethod("return list.map(this.run);"), ["callback c.js#C.stop -> c.js#C.run"]);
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
  // And what stands behind a ";" on its line, unless that is an import too.
  assert.equal(uses("from m import a; table = [a]").length, 1);
  assert.deepEqual(uses("from m import a; from m import b"), []);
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
  // More statements on the line.
  assert.deepEqual(calls("from m import a; x = 1", "a()"), ["m.py#a"]);
  assert.deepEqual(calls("from m import a, b as c; x = 1", "c()"), ["m.py#b"]);
  assert.deepEqual(calls("import os; import m"), ["m.py#a"]);
  assert.deepEqual(calls("import os; from m import a", "a()"), ["m.py#a"]);
  assert.deepEqual(calls("from os import (path); from m import a  # both", "a()"), ["m.py#a"]);
  assert.deepEqual(imported("import a; import b.c as d; from e import f\nx = 1\n"), ["a", "b.c", "e"]);
  assert.deepEqual(imported('import a; x = "; import b"; import c\n'), ["a", "c"]);
  assert.deepEqual(imported("import a; x = 'it\\'s; import b'; import c\n"), ["a", "c"]);
  assert.deepEqual(imported("import a; x = '''; import b\n; import c'''\n"), ["a"]);
  // A sentence that starts with the word gives nothing past its first word.
  assert.deepEqual(imported('"""\nimport tables, charts and maps\n"""\n'), ["tables"]);
});

test("a name an import gives on a continued line inside a function is the import's", (t) => {
  const text = lines("def f():", "    from m import a as x, \\", "        b as y", "    x()", "    y()");
  assert.deepEqual(callsOf(build(t, { "u.py": text, "m.py": "def a():\n    return 1\ndef b():\n    return 2\n" }), "u.py#f"), ["m.py#a", "m.py#b"]);
});

test("a bracket in a comment does not end an import list", (t) => {
  const calls = (...statement) => callsOf(build(t, { "u.py": lines(...statement, "def f():", "    b()"), "m.py": M }), "u.py#f");
  assert.deepEqual(calls("from m import (", "    a,  # first (old)", "    b,", ")"), ["m.py#b"]);
  assert.deepEqual(calls("from m import (", "    a,  # first", "    b,", ")"), ["m.py#b"]);
  assert.deepEqual(calls("from m import (  # the names :)", "    a, b)"), ["m.py#b"]);
  // A list that does not close, as in a text about one, ends no later one.
  assert.deepEqual(calls('"""', "from os import (path", '"""', "from m import (", "    a,  # first (old)", "    b,", ")"), ["m.py#b"]);
});

test("a brace in a comment does not end a JavaScript import list", (t) => {
  const module = { "m.js": "export function a() { return 1; }\nexport function b() { return 2; }\n" };
  const calls = (...list) =>
    build(t, { ...module, "u.js": lines("import {", ...list, "} from './m.js';", "export function u() {", "  return a() + b();", "}") }).edges.filter((edge) =>
      edge.startsWith("call "),
    );
  const both = ["call u.js#u -> m.js#a", "call u.js#u -> m.js#b"];
  assert.deepEqual(calls("  a, // the first", "  b,"), both);
  assert.deepEqual(calls("  a, // the first }", "  b,"), both);
  assert.deepEqual(calls("  a, // it's { /* one", "  b, // } */"), both);
  assert.deepEqual(calls("  a, /* }", "  } // */", "  b,"), both);
  // Names that start as the word does are items; the word itself starts a statement.
  const names = (...list) => imports(lines("import {", ...list, "} from './m.js';"));
  const imports = (text) =>
    extractSemanticSourceFacts(text, "javascript")
      .bindings.map((binding) => `${binding.local}<-${binding.imported}`)
      .sort();
  assert.deepEqual(names("  import$ as x,", "  y,"), ["x<-import$", "y<-y"]);
  assert.deepEqual(names("  import$,", "  importAll,", "  import_x,", "  y,"), ["import$<-import$", "importAll<-importAll", "import_x<-import_x", "y<-y"]);
  assert.deepEqual(names("  import as x,", "  import /* the } word */ as z,", "  import // it", "    as w,", "  y,"), [
    "w<-import",
    "x<-import",
    "y<-y",
    "z<-import",
  ]);
  assert.deepEqual(imports(lines("// import {", "//   a,", "// } from './l.js';", "import {", "  b,", "  c,", "} from './m.js';")), ["b<-b", "c<-c"]);
  // Comments in any number behind the word, and marks in a quoted name.
  assert.deepEqual(names(`  import ${"/* } */ ".repeat(12)}as x,`, "  y,"), ["x<-import", "y<-y"]);
  assert.deepEqual(names('  "/*" as x,', "  '//' as z, // it's", "  y,"), ['x<-"/*"', "y<-y", "z<-'//'"]);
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

test("what stands inside a parameter list or on the next line is read as no part of a member", () => {
  assert.deepEqual(symbols(lines("class C {", "  m(x, y = () => 1) {", "    return y;", "  }", "}"), "javascript"), ["C 1-5", "C.m 2-4"]);
  assert.deepEqual(
    symbols(lines("const api = {", "  m(a, cb: (x) => void) {", "    return cb;", "  },", "};")).filter((item) => item.startsWith("api.")),
    ["api.m 2-4"],
  );
  assert.deepEqual(symbols(lines("class C {", "  a: string", "  b = () => 2", "}")), ["C 1-4", "C.b 3-3"]);
  assert.deepEqual(symbols(lines("class C {", "  a: string;", "  b = () => 2;", "}")), ["C 1-4", "C.b 3-3"]);
  // Every way the next member can start, after every way the type can end. The
  // first member never takes the second's arrow. A limit, not the wanted
  // result: a computed, quoted or decorated member holding an arrow is not read
  // as one itself (null).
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

test("a type that holds a template in a template is read to its end", () => {
  const type = "`${Uppercase<`${A}`>}-x`";
  assert.deepEqual(symbols(lines(`export function f(x: string): ${type} {`, "  return g(x);", "}")), ["f 1-3"]);
  assert.deepEqual(symbols(lines(`export const f = (x: string): ${type} => g(x);`)), ["f 1-1"]);
  assert.deepEqual(symbols(lines("class C {", `  a: ${type}`, `  f: ${type} = () => 1;`, "}")), ["C 1-4", "C.f 3-3"]);
  assert.deepEqual(symbols(lines("export function f(x: string): `${A}-${B}` {", "  return g(x);", "}")), ["f 1-3"]);
});

test("a class field behind a no-break space holds its function", (t) => {
  const field = (blank) =>
    build(t, { "a.js": lines("function runImpl() {", "  return 1;", "}", "export class A {", `${blank}runx = runImpl;`, "}"), ...callF }).reasonOf("x.runx");
  assert.deepEqual(field("  "), ["unknown-receiver"]);
  assert.deepEqual(field("\u00a0 "), ["unknown-receiver"]);
});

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
      ["defined names", (work) => definedMemberNames(text, masked, "typescript", [], [], bodies, [], work)],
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
  const once = (size) => {
    // Each run its own text: what is kept from the one before must not help.
    const text = textOf(size, (turn += 1));
    if (Buffer.byteLength(text) >= 1024 * 1024) return null;
    const start = performance.now();
    run(text);
    return performance.now() - start;
  };
  // The least of three runs of each size, or null for one no build reads. Sizes
  // that are compared take turns, so that a busy moment falls on them all.
  const least = (...sizes) => {
    const took = sizes.map(() => Infinity);
    for (let done = 0; done < 3; done += 1)
      for (const [at, size] of sizes.entries()) {
        const time = once(size);
        if (time === null) return null;
        took[at] = Math.min(took[at], time);
      }
    return took;
  };
  const [base] = least(0);
  const smallest = least(first);
  assert.notEqual(smallest, null, `${name}: the first size is more than a build reads`);
  let [small] = smallest;
  let compared = 0;
  for (let size = first; compared < 2; size *= 2) {
    const both = small - base >= 100 ? least(size, size * 2) : least(size * 2);
    if (both === null) break;
    const large = both.at(-1);
    if (both.length === 2 && both[0] - base >= 100) {
      compared += 1;
      const [before, after] = [both[0] - base, large - base];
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

test("the time to read a Python import list that does not close grows no faster than the comment lines in it", (t) => {
  // Read in more than one way, each such line took ten times as long as the one
  // before: the step from one line to two shows it, and more would never end.
  const text = (count) => lines('"""', "from mylib import (Thing,", "    Other, ...", ...Array(count).fill("# note note"), '"""', "import os");
  assert.deepEqual(imported(text(1)), ["mylib", "os"]);
  // As many times over as one line takes 200 ms, the same for every size.
  let times = 1;
  const run = (read) => {
    for (let done = 0; done < times; done += 1) imported(read);
  };
  for (let took = 0; took < 200;) {
    times *= 2;
    const start = performance.now();
    run(text(1));
    took = performance.now() - start;
  }
  assertGrowsNoFaster(t, "comment lines", 1, (count, turn) => text(count) + "\n".repeat(turn), run);
  assert.deepEqual(imported(text(7)), ["mylib", "os"]);
});

test("the time to look for a path in a long string grows no faster than the string", (t) => {
  assertGrowsNoFaster(t, "a string", 1000, (size, turn) => `export const s = "${"x".repeat(size)}";\n${"\n".repeat(turn)}`, readsAs(t, "a.js"));
});

for (const [name, line] of [
  ["lists that do not close", () => "from m import (a"],
  ["lists that do not close, with comments (run, not compared: under 100 ms)", () => "from m import (a, # ("],
  ["lines that go on", () => "import a, \\"],
  [
    "comments in a list that closes (run, not compared: under 100 ms)",
    (index) => (index ? "  a, # one (two)" : "from m import (") + (index % 50 === 49 ? "\n)\nfrom m import (" : ""),
  ],
  ["several on a line", () => "from m import a; import b; from n import (c)"],
  ["lists that do not close, behind another statement (run, not compared: under 100 ms)", () => "pass; import (a"],
  ["lists that do not close, behind a form feed (run, not compared: under 100 ms)", () => "\f from m import (a"],
])
  test(`the time to read Python imports grows no faster than the file: ${name}`, (t) => {
    assertGrowsWithSize(t, name, line, 2000, (text) => {
      extractSourceDependencies(text, "python");
      extractSemanticSourceFacts(text, "python");
    });
  });

for (const [name, line] of [
  ["lists that do not close", () => "import {"],
  ["comments in them that do not close", () => "import { /***"],
  ["lists that do not close, behind another statement", () => "x; import {"],
  ["lists that do not close, in comments", () => "// import {"],
  ["lists that do not close, with comments", () => "x; import { a /* b */"],
  [
    "comments behind the word",
    (index) => (index ? "" : "import {\n  a,\n} from 'm';\n") + "import /* a */ /* b */ /* c */ /* d */ /* e */ /* f */ /* g */ /* h */ x",
  ],
  ["comments behind the word that do not close", (index) => (index ? "" : "import {\n") + "import /* a"],
])
  test(`the time to read JavaScript imports grows no faster than the file: ${name} (run, not compared: under 100 ms)`, (t) => {
    assertGrowsWithSize(t, name, line, 1000, (text) => extractSemanticSourceFacts(text, "typescript"));
  });

for (const [name, line] of [
  ["lists that do not close", () => "from m import (a"],
  ["lists that do not close, behind another statement", () => "pass; import (a"],
  ["modules under another name", (index) => `import m${index} as a${index}`],
])
  test(`the time to tell Python imports from uses grows no faster than the file: ${name}`, (t) => {
    assertGrowsWithSize(t, name, line, 1000, readsAs(t, "u.py"));
  });

for (const [name, use] of [
  ["called", "return inner();"],
  ["used as a value", "return [inner, inner, inner, inner];"],
])
  test(`the time to tell the methods' own functions of one name apart grows no faster than the methods: ${name}`, (t) => {
    const method = (index) => `${index ? "" : "const i = 1; export class C {\n"}  m${index}() { const inner = () => i; ${use} }`;
    assertGrowsWithSize(t, name, method, 100, readsAs(t, "a.js"), { end: "}\n" });
  });

test("the innermost scope at a place is looked up, and is the smallest that holds it when scopes only overlap", () => {
  let reads = 0;
  const scope = (start, end) => ({
    get start() {
      reads += 1;
      return start;
    },
    get end() {
      reads += 1;
      return end;
    },
  });
  // Functions side by side, each with one inside: a walk over all of them for
  // each place would read a square.
  const readsOf = (count) => {
    const scopes = Array.from({ length: count }, (_, index) => [scope(index * 10, index * 10 + 9), scope(index * 10 + 2, index * 10 + 6)]).flat();
    reads = 0;
    for (let index = 0; index < count; index += 1) {
      assert.equal(innermostScope(scopes, index * 10 + 4), scopes[index * 2 + 1]);
      assert.equal(innermostScope(scopes, index * 10 + 7), scopes[index * 2]);
      assert.equal(innermostScope(scopes, index * 10 + 9), null);
    }
    return reads;
  };
  assert.ok(readsOf(2000) <= 3 * readsOf(1000));
  // Ranges read from text can overlap without one holding the other: then, and
  // only then, every scope is asked, as before.
  const [left, right, wide] = [scope(0, 10), scope(5, 20), scope(0, 40)];
  const found = [3, 7, 15, 30].map((index) => innermostScope([left, right, wide], index));
  assert.deepEqual(
    found.map((item) => [left, right, wide].indexOf(item)),
    [0, 0, 1, 2],
  );
});

test("a class field typed by a template is read whatever stands in the file's templates", (t) => {
  const members = [
    "export class K {",
    "  fmt: Fmt | `none` = (x: string) => { return esc(x); };",
    "  tag: Fmt | `n-${string}` = function (x: string) { return esc(x); };",
    "  plain: Fmt = (x: string) => { return esc(x); };",
    "}",
  ];
  const head = ["type Fmt = any; const ok = 1, u = '';", "export function esc(x: string) { return x; }"];
  for (const template of [
    'x ${"s".replace(/{/g, "(")} y',
    'x ${"s".replace(/"/g, "")} y',
    "x ${/^https?:\\/\\//.test(u)} y",
    "x ${/`/.test(u)} y",
    "it's ${u /* } ` */} {",
  ]) {
    const noise = Array.from({ length: 40 }, (_, index) => `export const a${index} = ok ? esc("s") : \`${template}\`;`);
    for (const order of [
      [...head, ...noise, ...members],
      [...head, ...members, ...noise],
    ]) {
      const { edges } = build(t, { "a.ts": lines(...order, "export const all = [1].map(esc);") });
      assert.deepEqual(
        edges.filter((edge) => edge.includes("a.ts#K.") && edge.startsWith("call ")),
        ["fmt", "plain", "tag"].map((name) => `call a.ts#K.${name} -> a.ts#esc`),
        template,
      );
      // Uses as values are read too: the file's lexer ends where the file does.
      assert.ok(
        edges.some((edge) => edge.startsWith("callback ") && edge.endsWith("-> a.ts#esc")),
        template,
      );
    }
  }
});

for (const [name, line] of [
  ["a ternary in a template", (index) => `const s${index} = \`\${ok ? fmt(x) : ""} tail\`;`],
  ["a ternary in a template within one", (index) => `const n${index} = \`\${ok ? fmt(x) : \`\${a(b)}\`} it's\`;`],
  ["templates that do not close, in an object", (index) => `${index ? "" : "const o = {\n"}) \${ a \` @d async 'a' ];`],
  ["templates whose end is another's start", (index) => `const v${index} = ok ? f(x) : \`a \${ \`b`],
  ["templates that do not close, as types", (index) => `const f${index}: \`\${a`],
  ["class fields of string types, with comments", (index) => `${index ? "" : "class C {\n"}f${index}: 'a' | 'b' /* c */ // d`],
])
  test(`the time to read types beside strings, templates and comments grows no faster than the file: ${name} (run, not compared: under 100 ms)`, (t) => {
    assertGrowsWithSize(t, name, line, 1000, (text) => analyzeSourceFile(text, "typescript", "a.tsx", { maxSymbols: 1000 }));
  });

test("the time to read a class grows no faster than its fields whose types go on over the next one (under or near 100 ms, so not always compared)", (t) => {
  // Each was read on to the end of the class.
  for (const sign of [":", "?:"])
    assertGrowsWithSize(
      t,
      `fields with "${sign}"`,
      (index) => `${index ? "" : "class C {\n"}  f${index}${sign} Foo |`,
      1000,
      (text) => analyzeSourceFile(text, "typescript", "a.ts", { maxSymbols: 1000 }),
      { end: "}\n" },
    );
});

for (const [name, line, joined] of [
  ["tables with options (run, not compared: under 100 ms)", (index) => `CREATE TABLE t (x INT) COMMENT='u\\'s ${index}';`],
  ["a comment that never ends (run, not compared: under 100 ms)", () => "CREATE TABLE t (x INT) /* y"],
  ["comments behind brackets that never close (run, not compared: under 100 ms)", () => "-- CREATE TABLE t (x"],
  ["commented-out tables in open columns", () => "CREATE TABLE t (x -- CREATE TABLE q (y);"],
  ["bracket names that do not close, on one line (run, not compared: under 100 ms)", () => "CREATE TABLE t (x INT, [", " "],
  [
    "strings that hold a next statement's CREATE TABLE (run, not compared: under 100 ms)",
    (index) => `CREATE TABLE a${index} (x INT, # it's\n s TEXT DEFAULT ') ENGINE=x; CREATE TABLE b (y INT, z INT)', w INT);`,
  ],
  ["tables in comments, with nothing behind", () => "-- it's]); ]'\\ CREATE TABLE t ( )"],
  [
    "many PARTITIONED BY behind one table, read in eight ways",
    (index) => `${index ? "" : "CREATE TABLE t (x INT) PARTITIONED BY ("}# ) PARTITIONED BY (d '\\', $q$, --3 '`,
  ],
  [
    "signs that can be operators, on one line (run, not compared: under 100 ms)",
    (index) => `${index ? "" : "CREATE TABLE t ("}x INT DEFAULT 5 # 3, y INT DEFAULT $n$ # (1),`,
    " ",
  ],
])
  test(`the time to read tables grows no faster than the text: ${name}`, (t) => {
    assertGrowsWithSize(t, name, line, joined ? 500 : 1500, readsAs(t, "t.sql"), { join: joined ?? "\n" });
  });

test("the time to read tables grows no faster than the text: commented-out tables on one line before blank lines (run, not compared: under 100 ms)", (t) => {
  // From each of the comments the blank lines behind them all were passed over.
  const table = "NOT NULL)`CREATE TABLE t (x INT);--";
  assertGrowsNoFaster(
    t,
    "tables",
    250,
    (size, turn) => `CREATE TABLE t (x INT, ${table.repeat(size)}${"\n".repeat(size * table.length + turn)}`,
    readsAs(t, "t.sql"),
  );
});

test("the time to read tables grows no faster than the text: places of a template before a run of comments (run, not compared: under 100 ms)", (t) => {
  // Each of the places was looked back at over all of the comment lines.
  const places = (text) => Array.from({ length: 16 }, (_, index) => text(`$a${index}$`)).join("");
  assertGrowsNoFaster(
    t,
    "comment lines",
    94,
    (size, turn) =>
      `CREATE TABLE t (c INT CHECK (c${places((name) => `=${name}x`)}\n${"--,\n".repeat(size)}), y INT ${places((name) => `${name},`)} z INT);${"\n".repeat(turn)}`,
    readsAs(t, "t.sql"),
  );
});

for (const [name, commented] of [
  ["that do not close", (index) => `-- CREATE TABLE old${index} (q INT\n`],
  ["that end like a statement", (index) => `-- CREATE TABLE old${index} (q INT\n-- );\n`],
])
  test(`a table with 200 commented-out tables ${name} takes less than three times as long to read as without them (compared from 100 ms on)`, (t) => {
    // Each of them was read on to the end of the table around it, a fixed factor
    // that no comparison of sizes shows. Compared at the first size that takes 100 ms
    // without them.
    const read = readsAs(t, "t.sql");
    const run = (text) => {
      for (let done = 0; done < 4; done += 1) read(text);
    };
    const old = Array.from({ length: 200 }, (_, index) => commented(index)).join("");
    const textOf = (before, count, turn) => `CREATE TABLE t (\n${before}${"c INT,\n".repeat(count)}m TEXT DEFAULT 'a\\'', # b\nz INT);${"\n".repeat(turn)}`;
    let turn = 0;
    const least = (count, ...befores) => {
      const took = befores.map(() => Infinity);
      for (let done = 0; done < 3; done += 1)
        for (const [at, before] of befores.entries()) {
          const text = textOf(before, count, (turn += 1));
          const start = performance.now();
          run(text);
          took[at] = Math.min(took[at], performance.now() - start);
        }
      return took;
    };
    let count = 8000;
    while (least(count, "")[0] < 100 && textOf(old, count * 2, 0).length < 1000000) count *= 2;
    const [without, within] = least(count, "", old);
    // Under 100 ms on the largest text nothing is compared.
    if (without < 100) return t.diagnostic(`run, not compared: ${count} columns take ${without.toFixed(0)} ms without them`);
    assert.ok(within < 3 * without, `${count} columns: without them ${without.toFixed(0)} ms, with them ${within.toFixed(0)} ms`);
  });

// ---------- import 읽기 ----------

const facts = (language) => (text) => analyzeSourceFile(text, language, "a");
// Many readings in a run, so that sizes far below the largest take the 100 ms: near
// 1 MiB the time also grows with the memory that the text and its lists take.
const often = (read) => (text) => {
  for (let count = 0; count < 20; count += 1) read(text);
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
  ["JavaScript: many import lists before one bracket and blanks", (size) => `${units("import {a, ")(size / 2)}}${" ".repeat(size / 2)}x`, facts("javascript")],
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
  // A line that starts with "import" is no part of the list before it.
  assert.deepEqual(read("import {\nimport {\n a } from 'm'\n"), [["a", "a", "m"]]);
  // A quoted name can hold what ends or parts a list.
  assert.deepEqual(read("import {\n  a, '}' as b, '/* } */' as c,\n  'd, e' as f, 'g' as h\n} from 'm';\n"), [
    ["a", "a", "m"],
    ["b", "'}'", "m"],
    ["c", "'/* } */'", "m"],
    ["f", "'d, e'", "m"],
    ["h", "'g'", "m"],
  ]);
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
