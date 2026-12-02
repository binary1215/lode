// Resolved calls counted per rule (part E), and two call shapes the resolver
// read wrongly: an import made inside one function applied to the rest of the
// file, and a bare name inside a method resolved to a member of its class or
// object literal. Every input is synthetic and written here.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { buildProductGraph } from "../scripts/lib/world/product-graph.mjs";
import { extractProductGraphCode, RESOLVED_RULES } from "../scripts/lib/world/product-graph-extraction.mjs";

const RULES = { schemaVersion: 1, kind: "LodeProductGraphEntryRules", rules: [] };

function build(t, files) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(process.env.HEAD_AGENT_TEST_TMP || os.tmpdir(), "lode-resolved-rules-")));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  for (const [relative, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(base, "source", relative)), { recursive: true });
    fs.writeFileSync(path.join(base, "source", relative), text);
  }
  fs.mkdirSync(path.join(base, "documents"));
  fs.writeFileSync(path.join(base, "rules.json"), JSON.stringify(RULES));
  const out = path.join(base, "out");
  const result = buildProductGraph({
    sourceRoot: path.join(base, "source"),
    documentsDirectory: path.join(base, "documents"),
    rulesFile: path.join(base, "rules.json"),
    outputDirectory: out,
  });
  const graph = JSON.parse(fs.readFileSync(path.join(out, "graph.json"), "utf8"));
  const check = JSON.parse(fs.readFileSync(path.join(out, "check.json"), "utf8"));
  const calls = check.lists.unresolvedReferences;
  const byRule = Object.fromEntries(calls.resolvedByRule.filter((item) => item.count).map((item) => [item.rule, item.count]));
  const edges = graph.edges.filter((edge) => edge.type === "call").map((edge) => `${edge.from} -> ${edge.to}`);
  const reasonOf = (callee) => calls.byReason.filter((reason) => reason.callees.some((item) => item.callee === callee)).map((reason) => reason.reason);
  return { result, graph, check, calls, byRule, edges, reasonOf, sourceRoot: path.join(base, "source") };
}

const lines = (...items) => `${items.join("\n")}\n`;

// One small product per rule; the comment says which calls resolve and how.
const CASES = {
  "dynamic-import": {
    files: {
      "a.mjs": lines("export function f() {", '  return import("./b.mjs").then((m) => m.g);', "}"),
      "b.mjs": lines("export function g() {", "  return 1;", "}"),
    },
    // import("./b.mjs") naming g: one call, one edge f -> b#g.
    expected: { "dynamic-import": 1 },
  },
  "own-class-member": {
    files: { "a.mjs": lines("export class A {", "  a() {", "    return this.b();", "  }", "  b() {", "    return 1;", "  }", "}") },
    expected: { "own-class-member": 1 },
  },
  "enclosing-scope": {
    files: { "a.mjs": lines("export function f() {", "  function g() {", "    return 1;", "  }", "  return g();", "}") },
    expected: { "enclosing-scope": 1 },
  },
  "cls-call": {
    files: { "a.py": lines("class A:", "    @classmethod", "    def make(cls):", "        return cls()") },
    expected: { "cls-call": 1 },
  },
  "file-declaration": {
    files: { "a.mjs": lines("function g() {", "  return 1;", "}", "export function f() {", "  return g();", "}") },
    expected: { "file-declaration": 1 },
  },
  "file-value": {
    files: { "a.mjs": lines("const fail = Object.create(null);", "export function f() {", "  return fail();", "}") },
    expected: { "file-value": 1 },
  },
  "imported-declaration": {
    files: {
      "a.mjs": lines('import { g } from "./b.mjs";', "export function f() {", "  return g();", "}"),
      "b.mjs": lines("export function g() {", "  return 1;", "}"),
    },
    expected: { "imported-declaration": 1 },
  },
  "imported-value": {
    files: {
      "a.mjs": lines('import { g } from "./b.mjs";', "export function f() {", "  return g();", "}"),
      "b.mjs": lines("export const g = Object.create(null);"),
    },
    expected: { "imported-value": 1 },
  },
  "attribute-member": {
    files: {
      "a.py": lines("class B:", "    def m(self):", "        return 1", "", "", "class A:", "    b: B", "", "    def go(self):", "        return self.b.m()"),
    },
    expected: { "attribute-member": 1 },
  },
  "local-instance-member": {
    files: { "a.mjs": lines("class C {", "  m() {", "    return 1;", "  }", "}", "export function f() {", "  const v = new C();", "  return v.m();", "}") },
    // new C() is a call fact too: it resolves to the class in the same file.
    expected: { "local-instance-member": 1, "file-declaration": 1 },
  },
  "module-walk-declaration": {
    files: {
      "pkg/__init__.py": "",
      "pkg/mod.py": lines("def f():", "    return 1"),
      "a.py": lines("from pkg import mod", "", "", "def go():", "    return mod.f()"),
    },
    expected: { "module-walk-declaration": 1 },
  },
  "module-walk-value": {
    files: {
      "pkg/__init__.py": "",
      "pkg/mod.py": lines("f = dict()"),
      "a.py": lines("from pkg import mod", "", "", "def go():", "    return mod.f()"),
    },
    expected: { "module-walk-value": 1 },
  },
  "module-walk-class-member": {
    files: {
      "pkg/__init__.py": "",
      "pkg/mod.py": lines("class C:", "    @staticmethod", "    def s():", "        return 1"),
      "a.py": lines("from pkg import mod", "", "", "def go():", "    return mod.C.s()"),
    },
    expected: { "module-walk-class-member": 1 },
  },
  "module-walk-object-member": {
    files: {
      "pkg/__init__.py": "",
      "pkg/mod.py": lines("def outer():", "    def inner():", "        return 1", "    return inner"),
      "a.py": lines("from pkg import mod", "", "", "def go():", "    return mod.outer.inner()"),
    },
    expected: { "module-walk-object-member": 1 },
  },
  "namespace-declaration": {
    files: {
      "a.mjs": lines('import * as ns from "./b.mjs";', "export function f() {", "  return ns.g();", "}"),
      "b.mjs": lines("export function g() {", "  return 1;", "}"),
    },
    expected: { "namespace-declaration": 1 },
  },
  "namespace-value": {
    files: {
      "a.mjs": lines('import * as ns from "./b.mjs";', "export function f() {", "  return ns.g();", "}"),
      "b.mjs": lines("export const g = Object.create(null);"),
    },
    expected: { "namespace-value": 1 },
  },
  "imported-class-member": {
    files: {
      "a.mjs": lines('import { C } from "./b.mjs";', "export function f() {", "  return C.s();", "}"),
      "b.mjs": lines("export class C {", "  static s() {", "    return 1;", "  }", "}"),
    },
    expected: { "imported-class-member": 1 },
  },
  "imported-object-member": {
    files: {
      "a.mjs": lines('import { api } from "./b.mjs";', "export function f() {", "  return api.run();", "}"),
      "b.mjs": lines("export const api = {", "  run() {", "    return 1;", "  },", "};"),
    },
    expected: { "imported-object-member": 1 },
  },
  "file-class-member": {
    files: { "a.mjs": lines("class C {", "  static s() {", "    return 1;", "  }", "}", "export function f() {", "  return C.s();", "}") },
    expected: { "file-class-member": 1 },
  },
  "file-object-member": {
    files: { "a.mjs": lines("const api = {", "  run() {", "    return 1;", "  },", "};", "export function f() {", "  return api.run();", "}") },
    expected: { "file-object-member": 1 },
  },
  "module-instance-member": {
    files: { "a.mjs": lines("class C {", "  m() {", "    return 1;", "  }", "}", "const v = new C();", "export function f() {", "  return v.m();", "}") },
    // new C() at module level is a call fact resolving to the class.
    expected: { "module-instance-member": 1, "file-declaration": 1 },
  },
};

test("E1: the list has the 21 rules in a fixed order, and every rule has a case", () => {
  assert.equal(RESOLVED_RULES.length, 21);
  assert.deepEqual(Object.keys(CASES).sort(), RESOLVED_RULES.map((rule) => rule.key).sort());
});

for (const [rule, { files, expected }] of Object.entries(CASES))
  test(`E1: a call resolved by ${rule} is counted under it, and the counts add up to the resolved calls`, (t) => {
    const { calls, byRule, sourceRoot } = build(t, files);
    assert.deepEqual(byRule, expected);
    // The extraction itself counts under the 21 keys only: never an untagged call.
    const raw = extractProductGraphCode({ sourceRoot }).resolvedByRule;
    assert.deepEqual(
      raw.map((item) => item.rule),
      RESOLVED_RULES.map((item) => item.key),
    );
    assert.deepEqual(
      calls.resolvedByRule.map((item) => item.rule),
      RESOLVED_RULES.map((item) => item.key),
      "every rule is present, zeros included, in the fixed order",
    );
    assert.equal(
      calls.resolvedByRule.reduce((sum, item) => sum + item.count, 0),
      calls.resolved,
    );
  });

test("E1: the per-rule counts stay out of graph.json and are printed with the resolved total", (t) => {
  const { graph, result, calls } = build(t, CASES["dynamic-import"].files);
  assert.equal(graph.referenceSummary.resolvedByRule, undefined);
  assert(!JSON.stringify(graph).includes("resolvedByRule"));
  assert(!JSON.stringify(graph).includes("enclosing-scope"), "no rule key in graph.json");
  assert.match(result.text, /하나로 풀린 호출: 1개 \(전체 \d+개 중\)\. 푼 규칙별 — 호출 하나는 규칙 하나에 센다/);
  assert.match(result.text, /경로를 글자로 적은 동적 import의 이름: 1개/);
  assert.match(result.text, /모듈 수준에서 한 번 만든 인스턴스의 메서드: 0개/, "zeros are printed, as the reasons list does");
  assert.equal(calls.resolved, 1);
});

test("shape 2: a bare name in a method is never a member of its class or object literal", (t) => {
  const tools = { "tools.mjs": lines("export function run() {", "  return 1;", "}") };
  const { edges, reasonOf } = build(t, {
    ...tools,
    "job.mjs": lines(
      'import { run } from "./tools.mjs";',
      "export class Job {",
      "  run() {",
      "    return 3;",
      "  }",
      "  go() {",
      "    return run();",
      "  }",
      "}",
    ),
    "api.mjs": lines(
      'import { run } from "./tools.mjs";',
      "export const api = {",
      "  run() {",
      "    return 3;",
      "  },",
      "  go() {",
      "    return run();",
      "  },",
      "};",
    ),
    "lonely.mjs": lines("export class Lonely {", "  start() {", "    return 1;", "  }", "  go() {", "    const x = start();", "    return x;", "  }", "}"),
    "nest.mjs": lines(
      "export function f() {",
      "  function helper() {",
      "    return 1;",
      "  }",
      "  function g() {",
      "    return h();",
      "  }",
      "  function h() {",
      "    return g();",
      "  }",
      "  class K {",
      "    go() {",
      "      return helper();",
      "    }",
      "  }",
      "  return [g(), K];",
      "}",
    ),
  });
  // The imported function, not the same-named member (was Job.go -> Job.run, api.go -> api.run).
  assert(edges.includes("job.mjs#Job.go -> tools.mjs#run"));
  assert(!edges.includes("job.mjs#Job.go -> job.mjs#Job.run"));
  assert(edges.includes("api.mjs#api.go -> tools.mjs#run"));
  assert(!edges.includes("api.mjs#api.go -> api.mjs#api.run"));
  // With no import, an existing reason (start is declared, as a member).
  assert(!edges.some((edge) => edge.startsWith("lonely.mjs#Lonely.go ->")));
  assert.deepEqual(reasonOf("start"), ["declared-elsewhere"]);
  // Class levels are skipped, not stopped at: a method of a class declared in
  // a function sees the function's declarations; siblings and itself resolve.
  assert(edges.includes("nest.mjs#f.K.go -> nest.mjs#f.helper"));
  assert(edges.includes("nest.mjs#f.g -> nest.mjs#f.h"));
  assert(edges.includes("nest.mjs#f.h -> nest.mjs#f.g"));
  assert(edges.includes("nest.mjs#f -> nest.mjs#f.g"));
});

test("shape 2 in Python: a method's bare name is the import; a class body's own call is as before", (t) => {
  const { edges, reasonOf } = build(t, {
    "app/__init__.py": "",
    "app/tools.py": lines("def run():", "    return 1"),
    "app/job.py": lines(
      "from app.tools import run",
      "",
      "",
      "class Job:",
      "    def run(self):",
      "        return 3",
      "",
      "    def go(self):",
      "        return run()",
    ),
    "app/lonely.py": lines("class Lonely:", "    def start(self):", "        return 1", "", "    def go(self):", "        x = start()", "        return x"),
    "app/body.py": lines("class Table:", "    def helper():", "        return 1", "", "    value = helper()"),
    "app/inner.py": lines(
      "def outer():",
      "    def helper():",
      "        return 1",
      "",
      "    class K:",
      "        def go(self):",
      "            return helper()",
      "",
      "    return K",
    ),
  });
  assert(edges.includes("app/job.py#Job.go -> app/tools.py#run"));
  assert(!edges.includes("app/job.py#Job.go -> app/job.py#Job.run"));
  assert(!edges.some((edge) => edge.startsWith("app/lonely.py#Lonely.go ->")));
  // A call written directly in a class body has no caller in the shared
  // scan, so it never reached the class's names; it stays as it was on main
  // (declared-elsewhere), neither resolved nor resolved to something else.
  assert(!edges.some((edge) => edge.endsWith("-> app/body.py#Table.helper")));
  assert.deepEqual(reasonOf("helper"), ["declared-elsewhere"]);
  assert(edges.includes("app/inner.py#outer.K.go -> app/inner.py#outer.helper"));
});

test("shape 1: a Python import inside a function is seen only there and in the functions inside it", (t) => {
  const { edges, reasonOf } = build(t, {
    "app/__init__.py": "",
    "app/one.py": lines("def helper():", "    return 1"),
    "app/two.py": lines("def helper():", "    return 2"),
    "app/local.py": lines(
      "def first():",
      "    from app.one import helper",
      "",
      "    def inner():",
      "        return helper()",
      "",
      "    return helper(), inner",
      "",
      "",
      "def second():",
      "    x = helper()",
      "    return x",
    ),
    "app/each.py": lines(
      "def a():",
      "    from app.one import helper",
      "    return helper()",
      "",
      "",
      "def b():",
      "    from app.two import helper",
      "    return helper()",
    ),
    "app/both.py": lines(
      "from app.one import helper",
      "",
      "",
      "def a():",
      "    from app.two import helper",
      "    return helper()",
      "",
      "",
      "def b():",
      "    return helper()",
    ),
    "app/fallback.py": lines(
      "try:",
      "    from app.one import helper",
      "except ImportError:",
      "    from app.two import helper",
      "",
      "",
      "def c():",
      "    x = helper()",
      "    return x",
    ),
    "app/branch.py": lines(
      "def d(fast):",
      "    if fast:",
      "        from app.one import helper",
      "    else:",
      "        from app.two import helper",
      "    x = helper()",
      "    return x",
    ),
  });
  // Was: local.py#second -> one.py#helper.
  assert(edges.includes("app/local.py#first -> app/one.py#helper"));
  assert(edges.includes("app/local.py#first.inner -> app/one.py#helper"), "a function inside the importing one sees it");
  assert(!edges.some((edge) => edge.startsWith("app/local.py#second ->")));
  // Two functions, two imports of one name: each its own.
  assert(edges.includes("app/each.py#a -> app/one.py#helper"));
  assert(edges.includes("app/each.py#b -> app/two.py#helper"));
  assert(!edges.includes("app/each.py#a -> app/two.py#helper") && !edges.includes("app/each.py#b -> app/one.py#helper"));
  // Module level and again inside a function: inside, the inner one; elsewhere, the outer one.
  assert(edges.includes("app/both.py#a -> app/two.py#helper"));
  assert(edges.includes("app/both.py#b -> app/one.py#helper"));
  // Several imports of one name in one scope (a fallback at module level, an
  // if/else in one function): as on main, the one the scan lists last. A
  // stated limit, not a decision about which one runs.
  assert(edges.includes("app/fallback.py#c -> app/two.py#helper"));
  assert(!edges.includes("app/fallback.py#c -> app/one.py#helper"));
  assert(edges.includes("app/branch.py#d -> app/two.py#helper"));
  assert(!edges.includes("app/branch.py#d -> app/one.py#helper"));
  // second's call ends under an existing reason; no call is counted ambiguous.
  assert.deepEqual(reasonOf("helper"), ["declared-elsewhere"]);
});

test("shape 1 in JavaScript: a require inside a function is seen only there", (t) => {
  const { edges } = build(t, {
    "tools.cjs": lines("function run() {", "  return 1;", "}", "module.exports = { run };"),
    "req.cjs": lines(
      "function first() {",
      '  const { run } = require("./tools.cjs");',
      "  return run();",
      "}",
      "function second() {",
      "  const x = run();",
      "  return x;",
      "}",
      "function third() {",
      '  const tools = require("./tools.cjs");',
      "  return tools.run();",
      "}",
      "module.exports = { first, second, third };",
    ),
  });
  assert(edges.includes("req.cjs#first -> tools.cjs#run"));
  assert(edges.includes("req.cjs#third -> tools.cjs#run"));
  // Was: req.cjs#second -> tools.cjs#run.
  assert(!edges.some((edge) => edge.startsWith("req.cjs#second ->")));
});

test("graph version 4: against a version-3 baseline the changed reach is the reader's, never 닿는 코드가 바뀜 or 다시 볼 것", (t) => {
  const files = {
    "package.json": '{ "name": "k", "bin": { "k": "cli.mjs" } }\n',
    "tools.mjs": lines("export function run() {", "  return 1;", "}"),
    "job.mjs": lines(
      'import { run } from "./tools.mjs";',
      "export class Job {",
      "  run() {",
      "    return 3;",
      "  }",
      "  go() {",
      "    return run();",
      "  }",
      "}",
    ),
    "cli.mjs": lines('import { Job } from "./job.mjs";', "const job = new Job();", "job.go();"),
  };
  const first = build(t, files);
  const out = path.join(path.dirname(first.sourceRoot), "out");
  // The baseline as version 3 wrote it: Job.go -> Job.run, not the import.
  const file = path.join(out, "baseline.json");
  const baseline = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(baseline.reader.graphVersion, 4);
  baseline.reader.graphVersion = 3;
  const id = (part) => (typeof part === "number" ? baseline.nodes[part][0] : part);
  const edge = baseline.edges.find((item) => item[0] === "call" && id(item[1]) === "job.mjs#Job.go" && id(item[2]) === "tools.mjs#run");
  assert(edge);
  edge[2] = "job.mjs#Job.run";
  for (const node of baseline.nodes) if (node[1] === "기능") node[6] = "0".repeat(64);
  fs.writeFileSync(file, JSON.stringify(baseline));
  const base = path.dirname(out);
  const second = buildProductGraph({
    sourceRoot: path.join(base, "source"),
    documentsDirectory: path.join(base, "documents"),
    rulesFile: path.join(base, "rules.json"),
    outputDirectory: out,
  });
  assert.equal(second.changes.moved.reader, true);
  assert.equal(second.changes.counts.reachChanged, 0);
  assert.equal(second.changes.counts.reviewAgain, 0);
  assert.deepEqual(second.changes.readerChanged.reach, ["cli:k"]);
});
