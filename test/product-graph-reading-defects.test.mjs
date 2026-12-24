// Defects in how the product graph reads code, each with the smallest input
// that showed it and, next to it, the nearest spelling that was read right all
// along. Every input is synthetic and written here.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { buildProductGraph } from "../scripts/lib/world/product-graph.mjs";
import { definedMemberNames } from "../scripts/lib/world/product-graph-scopes.mjs";
import { analyzeSourceFile, maskSourceText, signatureSites } from "../scripts/lib/world/source-analysis.mjs";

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

// Time by size, for what no step count can bound. run takes the text of n lines.
// Relative only: four times the lines in under twelve times the time, both in
// this process and less what one line takes; the lines are raised until they
// take 100 ms. It fails when each of three rounds says so. It does not show a
// square hidden under a larger linear part, nor one still under 100 ms at 64
// times the first number of lines.
function assertGrowsWithSize(name, line, count, run) {
  let texts = 0;
  const spent = (size) => {
    // Each run its own text: what is kept from the one before must not help.
    const text = Array.from({ length: size }, (_, index) => line(index)).join("\n") + "\n".repeat((texts += 1));
    const start = performance.now();
    run(text);
    return performance.now() - start;
  };
  const rounds = [];
  while (rounds.length < 3) {
    spent(1);
    const one = spent(1);
    let size = count;
    let small = spent(size) - one;
    while (small < 100 && size < count * 64) small = spent((size *= 2)) - one;
    if (small < 100) return;
    const large = spent(size * 4) - one;
    if (large < 12 * small) return;
    rounds.push(`${size} lines ${small.toFixed(0)} ms, ${size * 4} lines ${large.toFixed(0)} ms`);
  }
  assert.fail(`${name}: ${rounds.join("; ")}`);
}

test("the time to look for a path in a long string grows no faster than the string", (t) => {
  assertGrowsWithSize(
    "a string",
    () => "x".repeat(100),
    100,
    (text) => build(t, { "a.js": `export const s = "${text.replaceAll("\n", "")}";\n` }),
  );
});
