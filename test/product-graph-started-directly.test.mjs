// Code that is started directly (G2): the 실행 표시 a file or a manifest
// carries, the list of such files no 기능 reaches, the opt-in rule that makes
// them 기능, 기능 merged from several files, and code in languages Lode does
// not read (G3). Every input is synthetic; the fixture under
// test/fixtures/product-graph/started-directly has an LF and a CRLF copy of
// the same tree. Counts below are counted by hand from the fixture's text.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fixture, pluginRoot } from "./helpers/session-work-linkage-fixture.mjs";
import { explorerDom, visibleText } from "./helpers/graph-explorer-dom-fixture.mjs";
import { buildProductGraph } from "../scripts/lib/world/product-graph.mjs";
import { queryProductGraph } from "../scripts/lib/world/product-graph-query.mjs";
import { buildGraphExplorerSnapshot } from "../scripts/lib/world/graph-explorer.mjs";
import { effectiveEntryRules, PRODUCT_GRAPH_CODE_EXTENSIONS } from "../scripts/lib/world/product-graph-extraction.mjs";
import { OTHER_LANGUAGE_CODE_EXTENSIONS, STARTED_DIRECTLY_SIGNS } from "../scripts/lib/world/product-graph-started.mjs";
import { verifyProductGraphRules } from "../scripts/lib/storage/product-graph-store.mjs";
import { productGraphWalk as walk } from "../scripts/graph-explorer/product-graph-walk.js";

const FIXTURE = path.join(pluginRoot, "test", "fixtures", "product-graph", "started-directly");
const RULES_HEAD = { schemaVersion: 1, kind: "LodeProductGraphEntryRules" };
const json = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const descendants = (element) => [element, ...element.children.flatMap(descendants)];
const BASE_RULES = json(path.join(FIXTURE, "rules.json")).rules;

function temporary(t) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(process.env.HEAD_AGENT_TEST_TMP || os.tmpdir(), "lode-started-directly-")));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  return base;
}

// A stand-alone build of a source tree with the given rules.
function build(t, sourceRoot, rules) {
  const base = temporary(t);
  fs.mkdirSync(path.join(base, "documents"));
  const rulesFile = path.join(base, "rules.json");
  fs.writeFileSync(rulesFile, JSON.stringify({ ...RULES_HEAD, rules }, null, 2));
  const out = path.join(base, "out");
  const result = buildProductGraph({ sourceRoot, documentsDirectory: path.join(base, "documents"), rulesFile, outputDirectory: out });
  return { result, out, check: json(path.join(out, "check.json")), graph: json(path.join(out, "graph.json")), rulesFile };
}

function tree(t, files) {
  const root = path.join(temporary(t), "source");
  for (const [relative, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, relative)), { recursive: true });
    fs.writeFileSync(path.join(root, relative), text);
  }
  return root;
}

const signsOf = (list) =>
  Object.fromEntries(
    list.files.map((file) => [file.path, file.signs.map((s) => `${s.sign} ${s.path}:${s.line}${s.script !== undefined ? ` "${s.script}"` : ""}`)]),
  );
const countsOf = (list) => Object.fromEntries(list.files.map((file) => [file.path, file.declarations]));

// Every sign of A1 found with its position, by hand from the fixture text.
const EXPECTED_SIGNS = {
  "tools/report.mjs": [
    '매니페스트 명령 package.json:5 "report"',
    '매니페스트 명령 package.json:6 "again"',
    "인터프리터 줄 tools/report.mjs:1",
    "모듈 실행 비교 tools/report.mjs:10",
  ],
  "pkg/__main__.py": ["패키지 실행 모듈 pkg/__main__.py:1"],
  "shapes/named.py": ["파이썬 실행 조건 shapes/named.py:9"],
  "tools/legacy.cjs": ['매니페스트 명령 package.json:8 "quoted"', "모듈 실행 비교 tools/legacy.cjs:7"],
  "tools/modern.mjs": ["모듈 실행 비교 tools/modern.mjs:5"],
  "tools/sync.py": ['매니페스트 명령 package.json:7 "sync"', "파이썬 실행 조건 tools/sync.py:9"],
  "tools/table.mjs": ["인터프리터 줄 tools/table.mjs:1"],
  "shapes/async_guard.py": ["파이썬 실행 조건 shapes/async_guard.py:8"],
  "shapes/catch.mjs": ["모듈 실행 비교 shapes/catch.mjs:4"],
  "shapes/try_guard.py": ["파이썬 실행 조건 shapes/try_guard.py:5"],
  "tools/filename.mjs": ["모듈 실행 비교 tools/filename.mjs:1"],
  "tools/only-manifest.mjs": ['매니페스트 명령 package.json:9 "solo"'],
  "tools/plain.cjs": ["모듈 실행 비교 tools/plain.cjs:4"],
  "tools/single.py": ["파이썬 실행 조건 tools/single.py:5"],
  "tools/url-first.mjs": ["모듈 실행 비교 tools/url-first.mjs:5"],
  "near/bom.mjs": ["인터프리터 줄 near/bom.mjs:1"],
  // The key's own line (18), not the earlier value "begin" on line 17.
  "tools/begin.mjs": ['매니페스트 명령 package.json:18 "begin"'],
};

// Declarations not reached today that a walk from each file reaches, by hand:
// report: main, render, lib/extra#shared; modern: start, shared; table: the
// top-level tidy() reaches tidy and polish (handle is cli:tab's 처리 코드);
// pkg/__main__: run, helper; named: entry, main; the rest their own one or
// two functions; near/bom.mjs calls nothing at its top level.
const EXPECTED_COUNTS = {
  "tools/report.mjs": 3,
  "pkg/__main__.py": 2,
  "shapes/named.py": 2,
  "tools/legacy.cjs": 2,
  "tools/modern.mjs": 2,
  "tools/sync.py": 2,
  "tools/table.mjs": 2,
  "shapes/async_guard.py": 1,
  "shapes/catch.mjs": 1,
  "shapes/try_guard.py": 1,
  "tools/filename.mjs": 1,
  "tools/only-manifest.mjs": 1,
  "tools/plain.cjs": 1,
  "tools/single.py": 1,
  "tools/url-first.mjs": 1,
  "near/bom.mjs": 0,
  "tools/begin.mjs": 1,
};
// Union: 3 + 2 + 1 (modern's shared is report's) + 7 × 1 + 2 + 2 + 2 + 2 + 1 + 1 (begin) = 23;
// all unreached declarations today: 32 (the nine not reached by any are
// lib/extra#lonely, near/: wrapper, check, main, cli, bomb, cbMain, and
// run.mjs#rootRun and svc/run.mjs#svcRun behind the "cd" script).
const EXPECTED_TOTAL = 23;
const EXPECTED_UNREACHED = 32;

for (const copy of ["lf", "crlf"]) {
  test(`acceptance 1–3 (${copy}): every sign is found where it is, near shapes are not, and the counts are the hand counts`, (t) => {
    const source = path.join(FIXTURE, copy);
    const sample = fs.readFileSync(path.join(source, "tools", "sync.py"), "utf8");
    assert.equal(sample.includes("\r\n"), copy === "crlf", "the fixture copy keeps its line endings");
    const { check, result } = build(t, source, BASE_RULES);
    const list = check.lists.startedDirectly;
    assert.deepEqual(signsOf(list), EXPECTED_SIGNS);
    // Not signs: near shapes in near/notes.py and near/notes.mjs, a file
    // named by convention (main.py, cli.js), #! after the first line, a shell
    // launcher (not read), a test file, manifest tokens that only contain a
    // path (--out=, a glob, $VAR/, --import=) or name a file outside the reading.
    // near/callback.cjs: comparisons inside anonymous and arrow callbacks.
    // run.mjs and svc/run.mjs: named only after "cd svc" in a script.
    for (const file of [
      "near/notes.py",
      "near/notes.mjs",
      "near/main.py",
      "near/cli.js",
      "near/late.py",
      "near/launch.sh",
      "near/callback.cjs",
      "run.mjs",
      "svc/run.mjs",
      "tests/check.test.mjs",
    ])
      assert(!(file in EXPECTED_SIGNS));
    assert.equal(list.signedFiles, 19, "17 listed and 2 already reached");
    // Acceptance 2: bin/kit.mjs is cli:kit's 처리 코드 (interpreter line and
    // the "self" script); tools/spawned.mjs is run by its path from kit.
    assert.equal(list.reachedWithSign, 2);
    assert(!list.files.some((file) => ["bin/kit.mjs", "tools/spawned.mjs"].includes(file.path)));
    assert.equal(list.takenByRule, undefined, "no 실행 표시 rule, no count of taken files");
    // Acceptance 3.
    assert.deepEqual(countsOf(list), EXPECTED_COUNTS);
    assert.equal(list.total, EXPECTED_TOTAL);
    assert.equal(check.lists.unreachedCode.declarations, EXPECTED_UNREACHED);
    assert(list.total <= check.lists.unreachedCode.declarations);
    assert.deepEqual(
      list.files.map((file) => file.path),
      [...list.files].sort((a, b) => b.declarations - a.declarations || (a.path < b.path ? -1 : 1)).map((file) => file.path),
      "most declarations first, then path",
    );
    // The sign table travels with the list (check output only).
    assert.deepEqual(
      list.signs.map((sign) => sign.이름),
      STARTED_DIRECTLY_SIGNS.map((sign) => sign.이름),
    );
    assert.match(result.text, /실행 표시가 있는데 어느 기능에서도 닿지 않는 파일: 17개 — 모두 시작으로 삼으면 지금 닿지 않는 선언 중 23개에 닿는다/);
    assert.match(result.text, /그중 실행 표시가 있는 파일 17개에서 닿는 선언: 23개/);
  });
}

test("acceptance 4: nothing about the signs enters graph.json; the LF and CRLF builds list the same", (t) => {
  const lf = build(t, path.join(FIXTURE, "lf"), BASE_RULES);
  const crlf = build(t, path.join(FIXTURE, "crlf"), BASE_RULES);
  const text = fs.readFileSync(path.join(lf.out, "graph.json"), "utf8");
  for (const word of ["startedDirectly", "multiFileFunctions", "otherLanguageCode", "실행 표시", "reachedWithSign"]) assert(!text.includes(word), word);
  assert.deepEqual(Object.keys(lf.graph.rules), ["기본과프로젝트", "패턴", "UI 연결 패턴", "화면 코드 표시", "화면 파일"]);
  assert.deepEqual(crlf.check.lists.startedDirectly, lf.check.lists.startedDirectly);
  // A second build of the same tree writes the same graph.json.
  const again = build(t, path.join(FIXTURE, "lf"), BASE_RULES);
  assert.equal(fs.readFileSync(path.join(again.out, "graph.json"), "utf8"), text);
});

test("acceptance 5: the build text, the gaps query and the viewer show the same list", async (t) => {
  const f = fixture(t, "Report files started directly");
  fs.cpSync(path.join(FIXTURE, "lf"), f.root, { recursive: true });
  const family = path.join(f.root, ".lode", "context", "product-graph");
  fs.mkdirSync(family, { recursive: true });
  fs.writeFileSync(path.join(family, "호출 방식 표.json"), JSON.stringify({ ...RULES_HEAD, rules: BASE_RULES }, null, 2));
  const built = buildProductGraph({ root: f.root });
  const check = json(path.join(family, "build", "check.json"));
  const entry = walk.gapLists(check, []).find((item) => item.key === "startedDirectly");
  assert(entry.items.length >= 17);
  const answer = queryProductGraph({ root: f.root, question: "gaps", list: "startedDirectly", limit: 200 });
  assert.equal(answer.status, "answered");
  const snap = await buildGraphExplorerSnapshot({ root: f.root, view: "gaps" });
  const ui = explorerDom(snap);
  ui.event("tab-gaps");
  const details = descendants(ui.ids.get("view-gaps")).find(
    (element) => element.tagName === "details" && /gap-list/.test(element.className || "") && element.children[0].textContent === entry.head[0],
  );
  assert(details, "the viewer has the list");
  details.open = true;
  ui.event(details, "toggle");
  const page = visibleText(details);
  for (const line of entry.head) {
    assert(built.text.includes(line), `build text: ${line}`);
    assert(answer.text.includes(line.trim()), `gaps: ${line}`);
    assert(page.includes(line.trim()), `viewer: ${line}`);
  }
  for (const item of entry.items) {
    assert(built.text.includes(item.text), `build text: ${item.text}`);
    assert(answer.text.includes(item.text), `gaps: ${item.text}`);
    assert(page.includes(item.text), `viewer: ${item.text}`);
  }
});

test("acceptance 6: a 실행 표시 rule makes one 기능 per taken file; reach grows by the predicted numbers; taken files leave the list", (t) => {
  const before = build(t, path.join(FIXTURE, "lf"), BASE_RULES);
  // The 실행 표시 rule stands before the pattern rule: tools/table.mjs#handle
  // is still cli:tab's 처리 코드, and the file itself gets its own 기능 (3e).
  const rule = { 종류: "cli", 판단: true, "실행 표시": true, 폴더: ["tools/"], 설명: "tools 아래" };
  const after = build(t, path.join(FIXTURE, "lf"), [rule, ...BASE_RULES]);
  const handlers = (graph, id) => graph.edges.filter((edge) => edge.from === id && edge.type === "기능→코드").map((edge) => edge.to);
  const taken = [
    "tools/begin.mjs",
    "tools/filename.mjs",
    "tools/legacy.cjs",
    "tools/modern.mjs",
    "tools/only-manifest.mjs",
    "tools/plain.cjs",
    "tools/report.mjs",
    "tools/single.py",
    "tools/spawned.mjs",
    "tools/sync.py",
    "tools/table.mjs",
    "tools/url-first.mjs",
  ];
  const functions = after.graph.nodes.filter((node) => node.type === "기능").map((node) => node.id);
  assert.deepEqual(functions, ["cli:kit", "cli:tab", ...taken.map((file) => `cli:${file}`)].sort());
  for (const file of taken) assert.deepEqual(handlers(after.graph, `cli:${file}`), [file]);
  assert.deepEqual(handlers(after.graph, "cli:tab"), ["tools/table.mjs#handle"]);
  // Reach grows by the union over the taken files: 1 + 3 + 2 + 1 + 1 + 1 + 1 + 2 + 1 + 1 + 2 = 16.
  assert.equal(before.check.lists.unreachedCode.declarations - after.check.lists.unreachedCode.declarations, 16);
  // Per file: what each new 기능 reaches among today's unreached declarations
  // is the number the list gave for that file.
  const unreachedBefore = new Set(before.check.lists.unreachedCode.files.flatMap((file) => file.declarations));
  const ix = walk.index(after.graph);
  for (const file of taken.filter((item) => item !== "tools/spawned.mjs")) {
    const reached = [...walk.reachOf(ix, [`cli:${file}`]).keys()].filter((id) => unreachedBefore.has(id));
    assert.equal(reached.length, EXPECTED_COUNTS[file], file);
  }
  const list = after.check.lists.startedDirectly;
  assert.deepEqual(list.files.map((file) => file.path).sort(), [
    "near/bom.mjs",
    "pkg/__main__.py",
    "shapes/async_guard.py",
    "shapes/catch.mjs",
    "shapes/named.py",
    "shapes/try_guard.py",
  ]);
  assert.equal(list.total, EXPECTED_TOTAL - 16);
  assert.equal(list.takenByRule, 12, "every file with a sign in tools/, the one run by path included");
  assert.equal(list.reachedWithSign, 1);
  assert.deepEqual(after.check.lists.ruleIssues, []);
  assert.deepEqual(after.graph.rules["실행 표시"], [{ 종류: "cli", 판단: true, 설명: "tools 아래", "실행 표시": true, 폴더: ["tools"], 출처: "프로젝트" }]);
  assert.match(after.result.text, /규칙이 기능으로 삼은 파일 12개/);
});

test("3a / 3b: taking a file does not depend on rule order; a second rule, a clashing id and folders without a sign", (t) => {
  const source = tree(t, {
    "a.mjs": "#!/usr/bin/env node\n// register: b.mjs\nexport function a() {\n  return 1;\n}\n",
    "b.mjs": "#!/usr/bin/env node\nfunction b() {\n  return 2;\n}\nb();\n",
    "c.mjs": "#!/usr/bin/env node\nfunction c() {\n  return 3;\n}\nc();\n",
    "lib/plain.mjs": "export function plain() {\n  return 4;\n}\n",
  });
  const started = { 종류: "cli", "실행 표시": true };
  // A pattern rule after the 실행 표시 rule: its 처리 코드 (the file a.mjs,
  // where the comment is at top level) is already taken when the 실행 표시
  // rule runs, so a.mjs gets no second 기능. Its id cli:b.mjs equals the id the
  // 실행 표시 rule would give b.mjs: that is a rule issue, never a merge.
  const pattern = { 종류: "cli", 파일: ["a.mjs"], 패턴: "// register: ([\\w.]+)", "처리 코드": "파일" };
  const second = { 종류: "tool", "실행 표시": true };
  const empty = { 종류: "cli", "실행 표시": true, 폴더: ["lib"] };
  const expectFirst = ({ graph, check }) => {
    const functions = graph.nodes.filter((node) => node.type === "기능").map((node) => node.id);
    // c.mjs: the first 실행 표시 rule takes it, the second gives nothing for it.
    // b.mjs: the first rule's id clashes (an issue, no merge), so the file is
    // still free and the second rule takes it under its own kind.
    assert.deepEqual(functions, ["cli:b.mjs", "cli:c.mjs", "tool:b.mjs"]);
    const handlers = (id) => graph.edges.filter((edge) => edge.from === id && edge.type === "기능→코드").map((edge) => edge.to);
    assert.deepEqual(handlers("cli:b.mjs"), ["a.mjs"], "the pattern rule's 기능 keeps its own 처리 코드 only");
    assert.deepEqual(handlers("cli:c.mjs"), ["c.mjs"]);
    assert.deepEqual(handlers("tool:b.mjs"), ["b.mjs"]);
    // Issues come in rule order; compared here as a set.
    assert.deepEqual(
      [...check.lists.ruleIssues].sort((a, b) => (a.path < b.path ? -1 : 1)),
      [
        { 종류: "cli", path: "b.mjs", reason: "같은 ID의 기능 cli:b.mjs이 다른 규칙에서 이미 나와 합치지 않음" },
        { 종류: "cli", path: "lib", reason: "실행 표시가 있는 파일이 없음" },
      ],
    );
    assert.deepEqual(check.lists.startedDirectly.files, []);
  };
  expectFirst(build(t, source, [started, pattern, second, empty]));
  // The pattern rule moved after or before the 실행 표시 rules: the same result.
  expectFirst(build(t, source, [pattern, empty, started, second]));
  expectFirst(build(t, source, [started, empty, second, pattern]));
  // Between two 실행 표시 rules the first one takes a file.
  const swapped = build(t, source, [pattern, second, started, empty]);
  assert.deepEqual(
    swapped.graph.nodes.filter((node) => node.type === "기능").map((node) => node.id),
    ["cli:b.mjs", "tool:b.mjs", "tool:c.mjs"],
  );
});

test("3c: 폴더 matches at a folder boundary; the rule form refuses what it does not take", (t) => {
  const source = tree(t, {
    "tools/a.mjs": "#!/usr/bin/env node\nexport function a() {}\n",
    "tools2/b.mjs": "#!/usr/bin/env node\nexport function b() {}\n",
  });
  const { graph } = build(t, source, [{ 종류: "cli", "실행 표시": true, 폴더: ["tools"] }]);
  assert.deepEqual(
    graph.nodes.filter((node) => node.type === "기능").map((node) => node.id),
    ["cli:tools/a.mjs"],
  );
  const refused = (rule) => {
    try {
      verifyProductGraphRules({ ...RULES_HEAD, rules: [rule] });
    } catch (error) {
      assert.equal(error.code, "PRODUCT_GRAPH_RULES_INVALID");
      return error.message;
    }
    assert.fail(`accepted: ${JSON.stringify(rule)}`);
  };
  const base = { 종류: "cli", "실행 표시": true };
  assert.match(refused({ ...base, 폴더: [] }), /폴더는 1~64개의 배열이다/);
  for (const folder of [".", "", "../x", "/abs", "C:/x", "a/../b", "a//b"])
    assert.match(refused({ ...base, 폴더: [folder] }), /폴더는 소스 루트 안의 상대 경로다/);
  for (const key of ["파일", "패턴", "처리 코드", "분기"])
    assert.match(refused({ ...base, [key]: key === "분기" ? true : key === "파일" ? ["a.mjs"] : "x" }), new RegExp(`실행 표시 규칙은 ${key}을 쓰지 않는다`));
  assert.match(refused({ ...base, 입구: ["a.mjs"] }), /실행 표시 규칙은 입구를 쓰지 않는다/);
  assert.match(refused({ ...base, "실행 표시": false }), /실행 표시는 true만/);
  assert.match(refused({ 종류: "hook", "실행 표시": true }), /종류는 cli 또는 tool/);
  assert.match(refused({ ...base, 모양: "x" }), /모르는 항목 모양/);
  // Accepted: a trailing slash, 처리, 설명, 판단.
  verifyProductGraphRules({ ...RULES_HEAD, rules: [{ ...base, 폴더: ["tools/"], 처리: "경계로 둔다", 설명: "x", 판단: true }] });
  // Without any 실행 표시 rule the effective rules carry none.
  assert.deepEqual(effectiveEntryRules(null).started, []);
});

test("acceptance 7: a 기능 whose pattern matches come from more than one file is listed; one file, table rows and 실행 표시 기능 are not", (t) => {
  const source = tree(t, {
    "x.mjs": "// command: go\nexport function x() {}\n",
    "y.mjs": "// command: go\nexport function y() {}\n",
    "z.mjs": "// command: once\nexport function z() {}\n// command: once\n",
    "rows-a.mjs": 'export const A = [{ name: "row", run: () => 1 }];\n',
    "rows-b.mjs": 'export const B = [{ name: "row", run: () => 2 }];\n',
    "tool.mjs": "#!/usr/bin/env node\nexport function t() {}\n",
  });
  const rules = [
    { 종류: "cli", 파일: ["x.mjs", "y.mjs", "z.mjs"], 패턴: "// command: (\\w+)" },
    { 종류: "tool", 파일: ["rows-a.mjs", "rows-b.mjs"], 패턴: 'name: "(\\w+)"', "처리 코드": "항목" },
    { 종류: "cli", "실행 표시": true },
  ];
  const { check, result } = build(t, source, rules);
  assert.deepEqual(check.lists.multiFileFunctions, [
    {
      id: "cli:go",
      positions: [
        { path: "x.mjs", line: 1 },
        { path: "y.mjs", line: 1 },
      ],
    },
  ]);
  assert.deepEqual(
    check.lists.multiRowFunctions.map((item) => item.id),
    ["tool:row"],
    "table rows keep their own list",
  );
  assert.match(result.text, /여러 파일의 패턴 일치에서 나온 기능: 1개/);
  assert.match(result.text, /cli:go — x\.mjs:1, y\.mjs:1/);
  // One file: not listed, and the list is not printed.
  const one = build(t, source, [{ 종류: "cli", 파일: ["z.mjs"], 패턴: "// command: (\\w+)" }]);
  assert.deepEqual(one.check.lists.multiFileFunctions, []);
  assert.doesNotMatch(one.result.text, /여러 파일의 패턴 일치에서 나온 기능/);
});

test("G3: code in languages Lode does not read is counted by a fixed list, apart from what Lode reads, ignoring case", (t) => {
  const read = new Set(
    [
      ...PRODUCT_GRAPH_CODE_EXTENSIONS,
      ".sql",
      ...effectiveEntryRules(null).uiPatterns.flatMap((entry) => entry["확장자"] || []),
      ...effectiveEntryRules(null).uiMarkers.flatMap((entry) => entry["확장자"] || []),
    ].map((item) => item.toLowerCase()),
  );
  for (const extension of OTHER_LANGUAGE_CODE_EXTENSIONS) {
    assert(!read.has(extension), `${extension} is read by Lode`);
    assert.equal(extension, extension.toLowerCase());
  }
  const source = tree(t, {
    "main.mjs": "export function m() {}\n",
    "tool/run.PS1": "Write-Output 1\n",
    "tool/build.sh": "echo 1\n",
    "svc/server.go": "package main\n",
    "svc/server_test.go": "package main\n",
    "docs/notes.md": "# notes\n",
    "data/rows.csv": "a,b\n",
  });
  const { check, graph, result } = build(t, source, []);
  assert.deepEqual(check.lists.notLookedAt.otherLanguageCode, [
    { extension: ".go", count: 2 },
    { extension: ".ps1", count: 1 },
    { extension: ".sh", count: 1 },
  ]);
  assert.equal(check.lists.notLookedAt.testCodeFiles, 0, "a test file in a language Lode does not read is counted here, not as test code");
  assert.equal(graph.notLookedAt.otherLanguageCode, undefined, "graph.json keeps its own notLookedAt");
  assert.match(
    result.text,
    /그중 Lode가 읽지 않는 언어의 코드 파일: 4개 \(\.go 2, \.ps1 1, \.sh 1\)\. 정해 둔 확장자 목록으로 센 수라, 목록에 없는 확장자의 코드는 세지 않는다\./,
  );
  assert.match(result.text, /Lode가 읽지 않는 언어의 코드 파일 4개\(정해 둔 확장자 목록으로 센 수\)는 이 닿음 계산에 들지 않는다/);
  // At zero the field is an empty list and the line still says how it counts.
  const none = build(t, tree(t, { "main.mjs": "export function m() {}\n" }), []);
  assert.deepEqual(none.check.lists.notLookedAt.otherLanguageCode, []);
  assert.match(none.result.text, /그중 Lode가 읽지 않는 언어의 코드 파일: 0개\. 정해 둔 확장자 목록으로 센 수라/);
  assert.doesNotMatch(none.result.text, /이 닿음 계산에 들지 않는다/);
});

test("2e: with no file carrying a sign, the list says so and the unreached header gains no line", (t) => {
  const { check, result } = build(t, tree(t, { "lib/a.mjs": "export function a() {\n  return 1;\n}\n" }), []);
  assert.deepEqual(check.lists.startedDirectly.files, []);
  assert.equal(check.lists.startedDirectly.signedFiles, 0);
  assert.match(result.text, /실행 표시가 있는데 어느 기능에서도 닿지 않는 파일: 0개 — 실행 표시가 있는 파일이 없다\./);
  assert.doesNotMatch(result.text, /그중 실행 표시가 있는 파일/);
  // Signs, all reached: 0 listed, the count of reached ones, no pointer line.
  const reached = build(
    t,
    tree(t, { "package.json": '{ "name": "k", "bin": { "k": "k.mjs" } }\n', "k.mjs": "#!/usr/bin/env node\nexport function k() {}\n" }),
    [],
  );
  assert.equal(reached.check.lists.startedDirectly.reachedWithSign, 1);
  assert.match(reached.result.text, /실행 표시가 있는데 어느 기능에서도 닿지 않는 파일: 0개 — 모두 시작으로 삼으면 지금 닿지 않는 선언 중 0개에 닿는다/);
  assert.match(reached.result.text, /실행 표시가 있지만 이미 기능에서 닿는 파일 1개\.\n/);
  assert.doesNotMatch(reached.result.text, /그중 실행 표시가 있는 파일/);
});

test("builds made before these lists still read: the lists are simply absent", () => {
  const older = path.join(pluginRoot, "test", "fixtures", "product-graph", "older-builds", "beta-126");
  const gaps = queryProductGraph({ buildDirectory: older, question: "gaps" });
  assert.equal(gaps.status, "answered");
  assert.doesNotMatch(gaps.text, /실행 표시|startedDirectly|multiFileFunctions/);
  const unreached = queryProductGraph({ buildDirectory: older, question: "gaps", list: "unreachedCode" });
  assert.equal(unreached.status, "answered");
  assert.doesNotMatch(unreached.text, /그중 실행 표시|읽지 않는 언어/);
});

test("a top-level for await block is not a function body; a subshell's cd stops the reading too", (t) => {
  const source = tree(t, {
    "loop.mjs": "function start() {\n  return 1;\n}\nfor await (const item of []) {\n  if (import.meta.main) start(item);\n}\n",
    "package.json": '{ "name": "k", "scripts": { "paren": "(cd svc && node run.mjs && echo done)" } }\n',
    "run.mjs": "export function rootRun() {\n  return 1;\n}\n",
    "svc/run.mjs": "export function svcRun() {\n  return 1;\n}\n",
  });
  const { check } = build(t, source, []);
  assert.deepEqual(signsOf(check.lists.startedDirectly), { "loop.mjs": ["모듈 실행 비교 loop.mjs:5"] });
});
