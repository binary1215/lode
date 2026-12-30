// Code-origin nodes of the product graph (bundle 1): 코드 from the existing
// regex-based source analysis, 기능 from the entry-rule table (the original's
// 호출 방식 표). Same input, same output: the walk is sorted, nothing reads the
// clock, and no absolute path enters the result.
import fs from "node:fs";
import path from "node:path";
import { analyzeSourceFile, classifySourcePath, pythonImportSpans, pythonLists, signatureSites } from "./source-analysis.mjs";
import { REPOSITORY_SCAN_EXCLUDED_DIRECTORIES } from "./repository-scan.mjs";
import { BUILT_IN_UI_MARKERS, BUILT_IN_UI_PATTERNS } from "./product-graph-ui-patterns.mjs";
import { codeMask, codeMaskKind } from "./source-code-mask.mjs";
import { bracketPairs, dynamicImports, findRow, lineStarts, rowNames, statementCallChain } from "./product-graph-table-rows.mjs";
import { effectiveGlobals } from "./product-graph-builtins.mjs";
import { bindingAt, definedMemberNames, firstFrom, innermostScope, javascriptFacts, pythonFacts } from "./product-graph-scopes.mjs";
import { failCode as fail } from "../core/errors.mjs";
import { readStartedDirectlySigns, startedDirectlyList } from "./product-graph-started.mjs";

const compare = (left, right) => (left < right ? -1 : left > right ? 1 : 0);
// Size (4.1, 4.2), all judgement: the files a build would read, a safety stop
// on the entries the walk visits, and what makes a folder data-like.
export const SOURCE_LIMITS = Object.freeze({ filesToRead: 50_000, entriesVisited: 2_000_000, dataFolderFiles: 2_000, dataFolderShare: 0.1 });
// Tests run the size rules on small trees with smaller numbers; a build always
// uses SOURCE_LIMITS.
let activeLimits = SOURCE_LIMITS;
export function withSourceLimits(limits, run) {
  const previous = activeLimits;
  activeLimits = Object.freeze({ ...SOURCE_LIMITS, ...limits });
  try {
    return run();
  } finally {
    activeLimits = previous;
  }
}
const MAX_READ_BYTES = 1024 * 1024;
const CODE_LANGUAGES = Object.freeze({
  ".js": "javascript",
  ".mjs": "javascript",
  ".cjs": "javascript",
  ".jsx": "javascript",
  ".ts": "typescript",
  ".tsx": "typescript",
  ".mts": "typescript",
  ".py": "python",
});
// The extensions read as code: what the G3 list of other languages must not hold.
export const PRODUCT_GRAPH_CODE_EXTENSIONS = Object.freeze(Object.keys(CODE_LANGUAGES));
// Hidden directories that can hold entry configuration; other dot-directories
// (.git, caches, Lode's own store) are not product code.
const KEPT_HIDDEN_DIRECTORIES = new Set([".claude", ".codex", ".claude-plugin", ".codex-plugin"]);
const EXCLUDED = new Set([...REPOSITORY_SCAN_EXCLUDED_DIRECTORIES, ".lode", ".head"]);

// Built-in entry rules. Each is a judgement (판단) and states its handling as
// the original's B-2 does. A project rule of the same 종류 without 파일/패턴
// replaces the handling; one with 파일/패턴 adds a pattern source.
export const BUILT_IN_ENTRY_RULES = Object.freeze([
  Object.freeze({
    종류: "hook",
    처리: "따라간다",
    판단: true,
    설명: "Claude Code·Codex 플러그인/프로젝트의 hook 설정 JSON(hooks/*.json, .claude/settings*.json, .codex/hooks.json, 플러그인 매니페스트가 가리키는 파일)의 이벤트 하나가 기능 하나다. ID hook:<이벤트 이름>.",
  }),
  Object.freeze({
    종류: "command",
    처리: "따라간다",
    판단: true,
    설명: "slash command 파일(commands/*.md, .claude/commands/**/*.md)과 유저가 부를 수 있는 skill(skills/<이름>/SKILL.md, user-invocable: false가 아닌 것) 하나가 기능 하나다. ID command:<이름>.",
  }),
  Object.freeze({
    종류: "tool",
    처리: "따라간다",
    판단: true,
    설명: "MCP tool은 정해진 모양이 없어 프로젝트 규칙(파일 + 패턴)으로만 찾는다. ID tool:<이름>.",
  }),
  Object.freeze({
    종류: "cli",
    처리: "따라간다",
    판단: true,
    설명: "package.json bin, pyproject.toml [project.scripts]·[project.gui-scripts], 그리고 하위 명령 표는 프로젝트 규칙(파일 + 패턴)으로 찾는다. ID cli:<이름>.",
  }),
  Object.freeze({
    종류: "프론트",
    처리: "따라간다",
    판단: true,
    설명: "UI가 유저의 신호를 코드에 잇는 곳 하나가 기능 하나다. 툴킷마다 잇는 모양은 UI 연결 패턴 표의 항목(데이터)이고, 같은 방식 하나가 모든 항목을 읽는다. ID fe/<경로>/<구성요소>@<이벤트>:<대상>.",
  }),
]);

// Every file under the source root the build may look at, in path order:
// source.제외, hidden folders (but the entry configuration ones), the scan's
// excluded folders and symbolic links left out. The walk stops when it has
// visited SOURCE_LIMITS.entriesVisited entries, so a runaway tree still ends.
function walkSource(sourceRoot, excludes, skipped = new Map()) {
  const files = [];
  const skip = (reason) => skipped.set(reason, (skipped.get(reason) || 0) + 1);
  const excluded = (relative) => excludes.some((prefix) => relative === prefix || relative.startsWith(prefix + "/"));
  let visited = 0;
  const visit = (relative) => {
    const absolute = relative ? path.join(sourceRoot, ...relative.split("/")) : sourceRoot;
    let entries;
    try {
      entries = fs.readdirSync(absolute, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries.sort((a, b) => compare(a.name, b.name))) {
      visited += 1;
      if (visited > activeLimits.entriesVisited) tooManyEntries(files);
      const child = relative ? `${relative}/${entry.name}` : entry.name;
      if (excluded(child)) {
        skip("호출 방식 표의 source.제외");
        continue;
      }
      if (entry.isSymbolicLink()) {
        skip("심볼릭 링크");
        continue;
      }
      if (entry.isDirectory()) {
        if (EXCLUDED.has(entry.name) || (entry.name.startsWith(".") && !KEPT_HIDDEN_DIRECTORIES.has(entry.name))) {
          skip(`읽지 않는 폴더 ${entry.name}/`);
          continue;
        }
        visit(child);
      } else if (entry.isFile()) files.push(child);
    }
  };
  visit("");
  return files;
}

const ROOT_FILES = "(소스 루트의 파일)";
const topFolder = (relative) => (relative.includes("/") ? `${relative.slice(0, relative.indexOf("/"))}/` : ROOT_FILES);

function tooManyEntries(files) {
  const byTop = new Map();
  for (const relative of files) byTop.set(topFolder(relative), (byTop.get(topFolder(relative)) || 0) + 1);
  const rows = [...byTop.entries()].sort((a, b) => b[1] - a[1] || compare(a[0], b[0])).slice(0, 10);
  fail(
    "PRODUCT_GRAPH_SOURCE_TOO_LARGE",
    `소스 루트 아래 항목이 너무 많아 ${activeLimits.entriesVisited}개를 지나고 멈췄다(안전 한도, 판단). 멈출 때까지 지난 맨 위 폴더(파일 수): ${rows.map(([name, count]) => `${name} ${count}`).join(", ")}. 읽지 않을 큰 폴더는 호출 방식 표의 source.제외에 적으면 빠진다.`,
  );
}

// Entry configuration files the built-in rules read (hook, command, cli).
const ENTRY_CONFIGURATION = [
  /(?:^|\/)hooks\/[^/]+\.json$/,
  /(?:^|\/)\.claude\/settings(?:\.local)?\.json$/,
  /(?:^|\/)\.codex\/hooks\.json$/,
  /(?:^|\/)\.(?:claude|codex)-plugin\/plugin\.json$/,
  /(?:^|\/)commands\/[^/]+\.md$/,
  /(?:^|\/)\.claude\/commands\/.+\.md$/,
  /(?:^|\/)skills\/[^/]+\/SKILL\.md$/,
  /(?:^|\/)package\.json$/,
  /(?:^|\/)pyproject\.toml$/,
];
const isEntryConfiguration = (relative) => ENTRY_CONFIGURATION.some((pattern) => pattern.test(relative));

// Which walked files the build reads (4.1–4.3): code files, UI-binding
// candidates (by the patterns' and file signs' extensions), entry
// configuration, .sql and files a project rule names; tests are not read.
// A data-like folder (4.2) holds at least activeLimits.dataFolderFiles files
// of which under activeLimits.dataFolderShare are read or are code (a test
// file with a code extension counts as code here, never as data); looked for
// top-down from the root's children, the outermost one taken, descending only
// into a folder that holds that many files; never one a project rule names or
// contains (파일, 화면 파일, an 입구 file), or one source.포함 keeps. Entry
// configuration a built-in rule finds by its name protects nothing: in a
// data-like folder it is a file Lode would have read, counted apart. Whether
// data-like folders are left out is decided by leavesDataFoldersOut alone.
// 4.3a (replacing D1): data-like folders are always left out, whatever the
// files to read; source.포함 brings one back. When the rest still passes the
// limit the build fails (4.6).
function leavesDataFoldersOut({ dataLike }) {
  return dataLike.length > 0;
}

// 4.3b: what a data-like folder holds, by kind, from file extensions alone
// (nothing is opened). The lists are judgement and shown in the limits text.
export const FILE_KINDS = Object.freeze({
  documents: Object.freeze([".md", ".txt", ".html", ".htm", ".pdf", ".rst"]),
  data: Object.freeze([".json", ".jsonl", ".csv", ".tsv", ".yaml", ".yml", ".xml", ".log"]),
  images: Object.freeze([".png", ".jpg", ".jpeg", ".bmp", ".tif", ".tiff", ".gif", ".webp", ".svg"]),
  code: Object.freeze(Object.keys(CODE_LANGUAGES)),
});
const KIND_OF_EXTENSION = new Map(Object.entries(FILE_KINDS).flatMap(([kind, extensions]) => extensions.map((extension) => [extension, kind])));

function selectSource(files, { named, uiExtensions, included }) {
  const namedSet = new Set(named);
  const reads = (relative) => {
    const extension = path.posix.extname(relative).toLowerCase();
    if (namedSet.has(relative)) return true;
    if (classifySourcePath(relative, extension) === "test") return false;
    return Boolean(CODE_LANGUAGES[extension]) || uiExtensions.has(extension) || extension === ".sql" || isEntryConfiguration(relative);
  };
  const stats = new Map();
  const children = new Map();
  const keptDirs = new Set();
  const keepAncestors = (relative) => {
    for (let dir = path.posix.dirname(relative); dir !== "."; dir = path.posix.dirname(dir)) keptDirs.add(dir);
  };
  for (const item of named) {
    keepAncestors(item);
    keptDirs.add(item);
  }
  let toRead = 0;
  const readFlags = new Uint8Array(files.length);
  files.forEach((relative, position) => {
    const read = reads(relative);
    const code = read && Boolean(CODE_LANGUAGES[path.posix.extname(relative).toLowerCase()]);
    if (read) {
      toRead += 1;
      readFlags[position] = 1;
    }
    const extension = path.posix.extname(relative).toLowerCase();
    const config = read && isEntryConfiguration(relative);
    const testCode = !read && Boolean(CODE_LANGUAGES[extension]) && classifySourcePath(relative, extension) === "test";
    for (let dir = path.posix.dirname(relative); dir !== "."; dir = path.posix.dirname(dir)) {
      let row = stats.get(dir);
      if (!row) {
        row = { path: dir, files: 0, toRead: 0, code: 0, config: 0, testCode: 0, kinds: { documents: 0, data: 0, images: 0, code: 0, other: 0 } };
        stats.set(dir, row);
        const parent = path.posix.dirname(dir);
        const key = parent === "." ? "" : parent;
        if (!children.has(key)) children.set(key, []);
        children.get(key).push(dir);
      }
      row.files += 1;
      if (read) row.toRead += 1;
      if (code) row.code += 1;
      if (config) row.config += 1;
      if (testCode) row.testCode += 1;
      row.kinds[KIND_OF_EXTENSION.get(extension) || "other"] += 1;
    }
  });
  // source.포함: a folder at or under a prefix is kept (and reported as kept
  // when data-like); one holding a prefix is looked into.
  const includedAt = (dir) => included.some((prefix) => dir === prefix || dir.startsWith(prefix + "/"));
  const holdsIncluded = (dir) => included.some((prefix) => prefix.startsWith(dir + "/"));
  const dataLike = [];
  const keptByInclude = [];
  const visit = (dir) => {
    for (const child of (children.get(dir) || []).sort(compare)) {
      const row = stats.get(child);
      if (row.files < activeLimits.dataFolderFiles) continue;
      const numbers = row.toRead + row.testCode < row.files * activeLimits.dataFolderShare;
      const { testCode, ...counts } = row;
      const entry = { ...counts, kinds: { ...row.kinds }, share: Math.round(((row.toRead + testCode) / row.files) * 1000) / 1000 };
      if (numbers && !keptDirs.has(child) && includedAt(child)) keptByInclude.push(entry);
      else if (numbers && !keptDirs.has(child) && !holdsIncluded(child)) dataLike.push(entry);
      else visit(child);
    }
  };
  visit("");
  const leaving = leavesDataFoldersOut({ dataLike, toRead });
  const leftOutRead = leaving ? dataLike.reduce((sum, row) => sum + row.toRead, 0) : 0;
  if (toRead - leftOutRead > activeLimits.filesToRead) {
    const byTop = new Map();
    files.forEach((relative, position) => {
      const key = topFolder(relative);
      if (!byTop.has(key)) byTop.set(key, { path: key, files: 0, toRead: 0 });
      byTop.get(key).files += 1;
      byTop.get(key).toRead += readFlags[position];
    });
    const rows = [...byTop.values()].sort((a, b) => b.toRead - a.toRead || b.files - a.files || compare(a.path, b.path)).slice(0, 10);
    fail(
      "PRODUCT_GRAPH_SOURCE_TOO_LARGE",
      `읽을 파일이 ${toRead - leftOutRead}개로 한도 ${activeLimits.filesToRead}개(판단)를 넘는다${dataLike.length ? ` (데이터 폴더 ${dataLike.length}개와 그 안의 읽을 파일 ${leftOutRead}개를 빼고도)` : ""}. 맨 위 폴더(파일 / 읽을 파일): ${rows.map((row) => `${row.path} ${row.files} / ${row.toRead}`).join(", ")}. 읽지 않을 폴더는 호출 방식 표의 source.제외에 적으면 빠진다.`,
    );
  }
  if (!leaving) return { files, toRead, leftOut: [], included: keptByInclude };
  const out = (relative) => dataLike.some((row) => relative.startsWith(row.path + "/"));
  return { files: files.filter((relative) => !out(relative)), toRead: toRead - leftOutRead, leftOut: dataLike, included: keptByInclude };
}

// One code mask per code file per build (B3 of review round 1): every reader
// of the product graph layer asks for it here, and the count says how many
// were made. A view is the file with what is not code blanked: "code" keeps
// every code character (an untrusted mask keeps the raw text), "strict" also
// blanks the "${" that opens a template expression.
let maskCount = 0;
function maskOfAnalysis(analysis) {
  if (!analysis.sharedMask) {
    analysis.sharedMask = codeMask(analysis.text, analysis.language === "python" ? "python" : "javascript");
    maskCount += 1;
  }
  return analysis.sharedMask;
}
function viewOfAnalysis(analysis, mode) {
  analysis.sharedViews ??= {};
  if (analysis.sharedViews[mode] === undefined) {
    const mask = maskOfAnalysis(analysis);
    const text = analysis.text;
    const out = new Array(text.length);
    for (let index = 0; index < text.length; index += 1) {
      const keep = text[index] === "\n" || (mode === "strict" ? mask[index] === 1 : !mask.trusted || mask[index]);
      out[index] = keep ? text[index] : " ";
    }
    analysis.sharedViews[mode] = out.join("");
  }
  return analysis.sharedViews[mode];
}

// Every file the build reads as text, by path: its text as read. The build
// hashes these (inputs.sourceFiles) so a later reader can tell whether the
// source moved since. Set only while extractProductGraphCode runs.
let readLog = null;

function readText(sourceRoot, relative) {
  const file = path.join(sourceRoot, ...relative.split("/"));
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.size > MAX_READ_BYTES) return null;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(fs.readFileSync(file)).replace(/^﻿/, "");
    if (readLog) readLog.set(relative, text);
    return text;
  } catch {
    return null;
  }
}

// The files a build would read as code now: the same walk and the same
// classification as the build. Used to tell a new code file from an unread one.
export function productGraphCodeFiles(sourceRoot, excludes = []) {
  return walkSource(
    path.resolve(sourceRoot),
    excludes.map((item) => item.replace(/\/$/, "")),
  ).filter((relative) => {
    const extension = path.posix.extname(relative).toLowerCase();
    return CODE_LANGUAGES[extension] && classifySourcePath(relative, extension) !== "test";
  });
}

// A 코드 ID carries no line number. A declaration whose qualified name repeats
// in its file (whatever its kind) gets ~<n>, its order among those
// declarations in source order (1-based), so two on one line differ too. That
// does not move when lines change elsewhere; it changes only when a
// same-named declaration is added, removed or moved before it, or when a
// second one appears (the first then gains ~1).
// A module-level value binding that is called (다): a 코드 node of its own kind.
const VALUE_KIND = "값";
const MAX_EXPORT_STEPS = 32;

const symbolId = (file, symbol) => symbol.id ?? `${file}#${symbol.qualifiedName}`;

function assignSymbolIds(relative, symbols) {
  const total = new Map();
  for (const symbol of symbols) total.set(symbol.qualifiedName, (total.get(symbol.qualifiedName) || 0) + 1);
  const seen = new Map();
  for (const symbol of symbols) {
    const ordinal = (seen.get(symbol.qualifiedName) || 0) + 1;
    seen.set(symbol.qualifiedName, ordinal);
    symbol.id = `${relative}#${symbol.qualifiedName}${total.get(symbol.qualifiedName) > 1 ? `~${ordinal}` : ""}`;
  }
}

const LANGUAGE_KEYWORDS = new Set(["async", "await", "elif", "except", "import", "in", "is", "not", "or", "and", "super", "yield"]);

// Why an unresolved call stayed unresolved. Only what the scan determined;
// every unresolved call is counted under exactly one reason. The "group" says
// which of the limits block's numbers it falls in: calls that cannot be
// product code (built-in, a keyword) or go to a module outside the product,
// and calls that can be product code.
export const UNRESOLVED_REASONS = Object.freeze([
  Object.freeze({
    key: "ambiguous",
    group: "product",
    label: "같은 이름의 선언이 여럿이라 하나로 정하지 못함",
    settle: "어느 선언인지 정해 줄 import 경로나 타입 정보",
  }),
  Object.freeze({
    key: "keyword",
    group: "keyword",
    label: "호출처럼 보이지만 언어 키워드임 (import(, async (, super( 같은 것)",
    settle: "정할 것이 없다. 호출이 아니다",
  }),
  Object.freeze({
    key: "builtin-namespace",
    group: "built-in",
    label: "언어·런타임 내장 네임스페이스의 멤버 (JSON.parse, Math.max 같은 것). 파일이 그 이름을 선언·들여오거나 묶지 않음",
    settle: "정할 것이 없다. 제품 코드가 아니다. 내장 이름 표에 없는 전역이면 프로젝트 규칙의 내장 이름에 더한다",
  }),
  Object.freeze({
    key: "builtin-global",
    group: "built-in",
    label: "언어·런타임 내장 함수나 생성자 (String(, setTimeout(, len( 같은 것). 파일이 그 이름을 선언·들여오거나 묶지 않음",
    settle: "정할 것이 없다. 제품 코드가 아니다. 내장 이름 표에 없는 전역이면 프로젝트 규칙의 내장 이름에 더한다",
  }),
  Object.freeze({
    key: "member-nowhere",
    group: "built-in",
    label: "제품 어디에도 그 이름의 함수·멤버가 없는 메서드 호출. 내장 메서드이거나 제품 밖 객체의 메서드라 제품 코드일 수 없음",
    settle: "정할 것이 없다. 제품 코드라면 그 함수가 있는 파일이 스캔 범위(확장자, source.제외)에 드는지 확인",
  }),
  Object.freeze({
    key: "external-import",
    group: "external",
    label: "제품 밖 모듈(상대 경로가 아닌 import)에서 들여온 이름",
    settle: "그 패키지 코드를 스캔 범위에 넣거나, 제품 밖 경계로 둔다는 판단",
  }),
  Object.freeze({
    key: "no-declaration",
    group: "product",
    label: "스캔한 코드 어디에도 그 이름의 선언이 없음",
    settle: "제품 코드라면 그 파일이 스캔 범위(확장자, source.제외)에 드는지 확인. 표에 없는 전역 이름이면 프로젝트 규칙의 내장 이름에 더한다",
  }),
  Object.freeze({
    key: "declared-elsewhere",
    group: "product",
    label: "이 파일에는 그 이름의 함수·클래스 선언이 없고 다른 파일에만 있으며, 잇는 import도 없음",
    settle: "전역 이름이나 star import까지 읽는 해석기 (타입 정보)",
  }),
  Object.freeze({
    key: "unknown-receiver",
    group: "product",
    label: "받는 쪽(객체)의 타입을 모르는 호출. 그 메서드 이름은 제품에 있음",
    settle: "타입 정보(구문 트리와 타입 검사기)",
  }),
  Object.freeze({
    key: "inherited",
    group: "product",
    label:
      "상속받은 멤버일 수 있음: 클래스에 그 이름의 메서드가 없고, 클래스가 다른 클래스를 상속하거나 그 이름을 본문 없는 선언(abstract, 시그니처)으로만 가짐 (super.x( 포함)",
    settle: "상속을 따라가는 해석기",
  }),
  Object.freeze({
    key: "local-function",
    group: "product",
    label: "매개변수나 지역 변수에 담긴 함수",
    settle: "데이터 흐름 분석 (어떤 함수가 그 변수에 들어오는지)",
  }),
  Object.freeze({
    key: "dynamic-import",
    group: "product",
    label: "동적 import: 경로가 글자 그대로가 아니거나, 같은 식에서 꺼내는 이름이 없음",
    settle: "경로를 글자로 쓰고 같은 식에서 이름을 꺼내기(.then((m) => m.이름) 또는 const { 이름 } = await import(...)), 또는 프로젝트 규칙",
  }),
  Object.freeze({
    key: "module-not-read",
    group: "product",
    label: "들여온 모듈이 읽은 파일에 없음 (Python: 상대 import, 또는 모듈 이름을 따라가다 읽은 파일이 아닌 모듈에 닿음)",
    settle: "제품 코드라면 그 파일이 스캔 범위(확장자, source.제외)에 드는지 확인",
  }),
  Object.freeze({
    key: "rest",
    group: "product",
    label: "그 밖: 스캔이 이유를 정하지 못함 (들여온 모듈을 찾지 못함, 모듈에 그 이름이 없음, 한 줄에 같은 이름이 메서드와 함수로 함께 쓰임)",
    settle: "구문 트리 기반의 더 정밀한 해석기",
  }),
]);

// The rule that resolved a call (G1, part E): one entry per place in
// resolveCall and resolveDynamicImport that yields a target, set where the
// call is resolved. Every resolved call counts under exactly one rule; a
// dynamic import naming several members is one call with several edges.
export const RESOLVED_RULES = Object.freeze(
  [
    ["dynamic-import", "경로를 글자로 적은 동적 import의 이름"],
    ["own-class-member", "자기 클래스의 멤버 (this.x, self.x)"],
    ["enclosing-scope", "감싼 함수 안에 선언된 이름"],
    ["cls-call", "classmethod 안의 cls(…)"],
    ["file-declaration", "같은 파일 맨 위 수준의 선언"],
    ["file-value", "같은 파일의, 불리는 값 바인딩"],
    ["imported-declaration", "들여온 이름의 선언 (다시 내보내기를 따라감)"],
    ["imported-value", "들여온 이름의 값 바인딩"],
    ["attribute-member", "속성에 담긴 클래스의 메서드 (self.attr.m, this.attr.m)"],
    ["local-instance-member", "같은 함수에서 한 번 만든 인스턴스의 메서드"],
    ["module-walk-declaration", "Python 모듈 이름을 따라간 선언 (mod.f, pkg.mod.f)"],
    ["module-walk-value", "Python 모듈 이름을 따라간 값 바인딩"],
    ["module-walk-class-member", "Python 모듈 이름을 따라간 클래스의 멤버 (mod.C.m)"],
    ["module-walk-object-member", "Python 모듈 이름을 따라간 객체의 멤버"],
    ["namespace-declaration", "네임스페이스 import의 선언 (ns.f)"],
    ["namespace-value", "네임스페이스 import의 값 바인딩"],
    ["imported-class-member", "들여온 클래스의 정적 멤버 (C.m)"],
    ["imported-object-member", "들여온 객체 리터럴의 멤버 (obj.m)"],
    ["file-class-member", "같은 파일 클래스의 정적 멤버"],
    ["file-object-member", "같은 파일 객체 리터럴의 멤버"],
    ["module-instance-member", "모듈 수준에서 한 번 만든 인스턴스의 메서드"],
  ].map(([key, label]) => Object.freeze({ key, label })),
);
const PRODUCT_REASONS = new Set(UNRESOLVED_REASONS.filter((reason) => reason.group === "product").map((reason) => reason.key));
const MAX_LOST_SHOWN = 5;

function resolveModule(fromFile, specifier, language, fileSet) {
  const tries = [];
  if (language === "python") {
    const dots = /^\.+/.exec(specifier)?.[0].length || 0;
    const rest = specifier.slice(dots).split(".").filter(Boolean).join("/");
    const bases = dots ? [path.posix.join(path.posix.dirname(fromFile), ...Array(dots - 1).fill(".."))] : ["", "src"];
    for (const base of bases) {
      const joined = path.posix.normalize(path.posix.join(base || ".", rest));
      tries.push(`${joined}.py`, `${joined}/__init__.py`);
    }
  } else {
    if (!specifier.startsWith(".")) return null;
    const joined = path.posix.normalize(path.posix.join(path.posix.dirname(fromFile), specifier));
    tries.push(
      joined,
      ...[".mjs", ".js", ".ts", ".tsx", ".jsx", ".cjs", ".mts"].map((ext) => joined + ext),
      ...["index.mjs", "index.js", "index.ts"].map((name) => `${joined}/${name}`),
    );
  }
  return tries.find((candidate) => fileSet.has(candidate.replace(/^\.\//, ""))) || null;
}

// A specifier that names a module of the product: relative in JavaScript;
// in Python, one that resolves to a scanned file (an absolute name that does
// not is taken as outside the product).
// Python: the module "name" of the module a specifier names ("pkg" + "mod",
// "." + "mod", ".sub" + "mod").
function joinSpecifier(specifier, name) {
  return specifier.endsWith(".") ? `${specifier}${name}` : `${specifier}.${name}`;
}

function isExternalSpecifier(relative, specifier, language, fileSet) {
  if (language === "python") return !specifier.startsWith(".") && !resolveModule(relative, specifier, language, fileSet);
  return !specifier.startsWith(".");
}

// Builds the 코드 layer: one node per file and per declaration, a 값 node per
// module-level value binding that is called, and call references that resolve
// to exactly one of them.
function buildCodeLayer(sourceRoot, files, excludes, projectGlobals = null) {
  const globals = effectiveGlobals(projectGlobals);
  const codeFiles = files.filter((relative) => {
    const extension = path.posix.extname(relative).toLowerCase();
    return CODE_LANGUAGES[extension] && classifySourcePath(relative, extension) !== "test";
  });
  const fileSet = new Set(codeFiles);
  const analyses = new Map();
  // Files with declarations whose parameter list did not close: those keep the
  // old range reading, and the count is stated in the limits block (0.3.4).
  const rangeFallbackFiles = [];
  for (const relative of codeFiles) {
    const text = readText(sourceRoot, relative);
    if (text === null) continue;
    const language = CODE_LANGUAGES[path.posix.extname(relative).toLowerCase()];
    const { maskedText, classBodies, bracketPartners, rangeFallbacks, methodSites, symbolRanges, ...analysis } = analyzeSourceFile(
      text,
      language,
      path.posix.basename(relative),
      {
        maxSymbols: 10_000,
        withCallIndexes: true,
        withMaskedText: true,
      },
    );
    assignSymbolIds(relative, analysis.symbols);
    const starts = lineStarts(text);
    if (rangeFallbacks) rangeFallbackFiles.push({ file: relative, count: rangeFallbacks });
    const sites = methodSites;
    const signatures =
      language === "python"
        ? []
        : signatureSites(
            maskedText,
            classBodies.map((body) => body.open),
            bracketPartners,
          );
    const facts = language === "python" ? pythonFacts(text, maskedText, analysis.symbols, starts) : javascriptFacts(text, maskedText, sites);
    // Names a class has only as a signature without a body (abstract, overloads).
    const bodyOwner = new Map(classBodies.map((body) => [body.open, body.qualifiedName]));
    const abstractMembers = new Map();
    for (const site of signatures) {
      const owner = bodyOwner.get(site.owner);
      if (!owner) continue;
      if (!abstractMembers.has(owner)) abstractMembers.set(owner, new Set());
      abstractMembers.get(owner).add(site.name);
    }
    // "new C(...)" is a reference to C (and so to its constructor): read here
    // as a call of the product graph, not a call fact of the shared scan.
    const lineAtIndex = (index) => {
      let low = 0,
        high = starts.length - 1;
      while (low < high) {
        const middle = (low + high + 1) >>> 1;
        if (starts[middle] <= index) low = middle;
        else high = middle - 1;
      }
      return low + 1;
    };
    const constructions = facts.constructions.map((item) => ({
      callee: item.callee,
      line: lineAtIndex(item.index),
      index: item.index,
      callerQualifiedName: null,
      callerIdentityAmbiguous: false,
      construction: true,
    }));
    const calls = [...analysis.semanticFacts.calls, ...constructions].sort((left, right) => left.line - right.line);
    // Members of a standard method's name that hold something by name.
    const heldNames = [];
    analyses.set(relative, {
      text,
      language,
      lineCount: text.split("\n").length,
      starts,
      facts,
      abstractMembers,
      definedNames: definedMemberNames(
        text,
        maskedText,
        language,
        sites,
        signatures,
        classBodies.map((body) => body.open),
        heldNames,
      ),
      heldNames,
      rangeOf: new Map(analysis.symbols.map((symbol, index) => [symbol, symbolRanges[index]])),
      ...analysis,
      semanticFacts: { ...analysis.semanticFacts, calls },
    });
  }
  const nodes = [];
  const declarations = new Map();
  const names = new Set();
  const lineOfIndex = (starts, index) => {
    let low = 0,
      high = starts.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >>> 1;
      if (starts[middle] <= index) low = middle;
      else high = middle - 1;
    }
    return low + 1;
  };
  // Value candidates (다): a module-level binding that is not a declaration,
  // unique by name in its file. Only those that are called become nodes.
  const valuesOf = new Map();
  for (const [relative, analysis] of analyses) {
    nodes.push({ id: relative, type: "코드", kind: "file", file: relative, lines: [1, analysis.lineCount] });
    const byName = new Map();
    for (const symbol of analysis.symbols) {
      nodes.push({ id: symbol.id, type: "코드", kind: symbol.kind, file: relative, lines: [symbol.line, symbol.endLine ?? symbol.line] });
      if (!byName.has(symbol.qualifiedName)) byName.set(symbol.qualifiedName, []);
      byName.get(symbol.qualifiedName).push(symbol);
      names.add(symbol.name);
    }
    declarations.set(relative, byName);
    const counts = new Map();
    for (const value of analysis.facts.values) counts.set(value.name, (counts.get(value.name) || 0) + 1);
    const values = new Map();
    for (const value of analysis.facts.values)
      if (counts.get(value.name) === 1 && !byName.has(value.name))
        values.set(value.name, {
          id: `${relative}#${value.name}`,
          name: value.name,
          qualifiedName: value.name,
          kind: VALUE_KIND,
          line: lineOfIndex(analysis.starts, value.startIndex),
          endLine: lineOfIndex(analysis.starts, Math.max(value.startIndex, value.endIndex - 1)),
          file: relative,
          ...(value.data ? { data: true } : {}),
        });
    valuesOf.set(relative, values);
  }
  // A method name that exists in the product: a declaration's name or a value
  // binding's name. A method call whose name is neither cannot be product code.
  // Every spelling that can define a callable member name counts too (class
  // fields, class expressions, object literals anywhere, signatures, quoted
  // names, assignments of functions), whether or not it became a declaration.
  const memberNames = new Set(names);
  // What a member held by name can be: a declaration or a value that is not data.
  const holdable = new Set(names);
  for (const values of valuesOf.values())
    for (const [name, value] of values) {
      memberNames.add(name);
      if (!value.data) holdable.add(name);
    }
  for (const [relative, analysis] of analyses) {
    for (const name of analysis.definedNames) memberNames.add(name);
    if (!analysis.heldNames.length) continue;
    // A member of a standard method's name counts when what it holds is
    // declared in this file, imported from a name the product declares, or a
    // member ("handlers.run") whose name the product declares; a const that
    // is a literal ("const cells = [1, 2]") is data, not such a declaration.
    const here = new Set(analysis.symbols.map((symbol) => symbol.name));
    for (const [name, value] of valuesOf.get(relative)) if (!value.data) here.add(name);
    const imported = new Map(analysis.semanticFacts.bindings.map((binding) => [binding.local, binding.imported]));
    for (const { name, value, member } of analysis.heldNames)
      if (member ? holdable.has(value) : here.has(value) || holdable.has(imported.get(value))) memberNames.add(name);
  }
  const found = (relative, qualifiedName) => declarations.get(relative)?.get(qualifiedName) || [];
  const unique = (relative, qualifiedName) => {
    const list = found(relative, qualifiedName);
    return list.length === 1 ? list[0] : null;
  };
  const bindingsOf = new Map(
    [...analyses].map(([relative, analysis]) => [relative, new Map(analysis.semanticFacts.bindings.map((binding) => [binding.local, binding]))]),
  );
  // Names a file declares, imports or binds anywhere: a global of the same
  // name there is not taken as the built-in.
  for (const [relative, analysis] of analyses) {
    const bound = new Set([...declarations.get(relative).keys()].map((name) => name.split(".")[0]));
    for (const symbol of analysis.symbols) bound.add(symbol.name);
    for (const local of bindingsOf.get(relative).keys()) bound.add(local);
    for (const value of analysis.facts.values) bound.add(value.name);
    for (const scope of [...analysis.facts.scopes, analysis.facts.moduleScope]) {
      for (const name of scope.params) bound.add(name);
      for (const name of scope.locals.keys()) bound.add(name);
    }
    analysis.boundNames = bound;
  }
  // Does a module have this name: a declaration, a value binding, or an object
  // literal binding whose members are declarations (<name>.<member>)?
  const declaresName = (module, name) =>
    declarations.get(module)?.has(name) ||
    valuesOf.get(module)?.has(name) ||
    analyses.get(module)?.symbols.some((symbol) => symbol.scopePath === name && !declarations.get(module).has(name));
  // Follows re-exports (라) to the module that has the name: export { a as b }
  // from, export * from, a local export list naming an import, and (Python) an
  // imported name of a package module. Bounded and cycle-safe.
  const follow = (module, name, seen = new Set()) => {
    const key = `${module}\0${name}`;
    if (seen.has(key) || seen.size >= MAX_EXPORT_STEPS) return null;
    seen.add(key);
    if (declaresName(module, name)) return { module, name };
    const analysis = analyses.get(module);
    if (!analysis) return null;
    const viaBinding = (local) => {
      const binding = bindingsOf.get(module)?.get(local);
      if (!binding || binding.namespace || isExternalSpecifier(module, binding.specifier, analysis.language, fileSet)) return null;
      const next = resolveModule(module, binding.specifier, analysis.language, fileSet);
      return next ? follow(next, binding.imported === "default" ? local : binding.imported, seen) : null;
    };
    if (analysis.language === "python") return viaBinding(name);
    for (const item of analysis.facts.exports) {
      if (item.kind === "re-export" && item.exported === name) {
        const next = item.specifier.startsWith(".") ? resolveModule(module, item.specifier, analysis.language, fileSet) : null;
        if (!next) return null;
        // "default" is the module's default export; a module that does not say
        // which name that is may still declare the requested name.
        return item.imported === "default" ? follow(next, "default", new Set(seen)) || follow(next, name, seen) : follow(next, item.imported, seen);
      }
      if (item.kind === "local" && item.exported === name) return declaresName(module, item.local) ? { module, name: item.local } : viaBinding(item.local);
    }
    const hits = new Map();
    for (const item of analysis.facts.exports)
      if (item.kind === "star" && item.specifier.startsWith(".")) {
        const next = resolveModule(module, item.specifier, analysis.language, fileSet);
        const hit = next && follow(next, name, new Set(seen));
        if (hit) hits.set(`${hit.module}\0${hit.name}`, hit);
      }
    return hits.size === 1 ? [...hits.values()][0] : null;
  };
  // Python (2.1–2.3): a binding that names a module — a namespace import, or
  // "from pkg import mod [as x]" when the package itself has no declaration,
  // value or re-export of mod (one there wins, as in Python) and pkg.mod is a
  // read file — and the modules a dotted name walks from it, one segment at a
  // time while each step is a read file. null when the head names no module;
  // { reason } when the walk starts outside the read files; else the module
  // reached and the segments left (missing: a step was not a read file).
  // binding: the import of the head the caller sees (a call passes the one
  // visible at its line, or null for none); by default the file's.
  const throughModules = (relative, segments, binding = bindingsOf.get(relative)?.get(segments[0])) => {
    if (analyses.get(relative)?.language !== "python" || segments.length < 2) return null;
    if (!binding) return null;
    const find = (specifier) => resolveModule(relative, specifier, "python", fileSet);
    let specifier;
    if (binding.namespace) {
      // "import pkg.mod" binds pkg: a longer name walks from the package.
      const top = binding.specifier.split(".")[0];
      specifier = segments.length > 2 && binding.local === top && top !== binding.specifier ? top : binding.specifier;
    } else {
      const owner = find(binding.specifier);
      if (owner && follow(owner, binding.imported)) return null;
      specifier = joinSpecifier(binding.specifier, binding.imported);
      // Neither a name of the package nor a read module: a submodule that is
      // not among the read files (S1). An absolute package not read is outside.
      if (!find(specifier)) return owner || binding.specifier.startsWith(".") ? { reason: "module-not-read" } : null;
    }
    let index = 1,
      missing = false;
    while (index < segments.length - 1) {
      const owner = find(specifier);
      if (owner && follow(owner, segments[index])) break;
      const next = joinSpecifier(specifier, segments[index]);
      if (!find(next)) {
        missing = true;
        break;
      }
      specifier = next;
      index += 1;
    }
    const module = find(specifier);
    if (!module) return { reason: binding.specifier.startsWith(".") ? "module-not-read" : "external-import" };
    return { module, rest: segments.slice(index), missing };
  };
  // 2b: which product class an attribute of a class holds, read only from
  // that class's own code: (a) every assignment constructs the same class,
  // (b) a declared type on the attribute, (c) an assignment from a parameter
  // of the same method with a declared type. None / null / undefined say
  // nothing; Optional[T], T | None, T | null | undefined and a quoted "T" mean
  // T. All evidence must name one class: { class } or { unknown } or { none }
  // when the class never assigns or declares the attribute.
  const NOTHING = new Set(["None", "null", "undefined"]);
  const typeName = (text) => {
    let type = text
      .trim()
      .replace(/^(["'])(.*)\1$/, "$2")
      .trim();
    const optional = /^(?:typing\.)?Optional\[(.*)\]$/.exec(type);
    if (optional) type = optional[1].trim();
    const parts = type
      .split("|")
      .map((part) =>
        part
          .trim()
          .replace(/^(["'])(.*)\1$/, "$2")
          .trim(),
      )
      .filter((part) => part && !NOTHING.has(part));
    if (parts.length !== 1) return null;
    const name = parts[0].replace(/<[^<>]*>$/, "").trim();
    return /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/.test(name) ? name : null;
  };
  // A product class this file can name: declared here, imported, or through a
  // namespace or (Python) a binding that names a module.
  const classIn = (relative, name) => {
    if (!name) return null;
    const analysis = analyses.get(relative);
    const asClass = (place) => (place && unique(place.module, place.name)?.kind === "class" ? { module: place.module, name: place.name } : null);
    if (name.includes(".")) {
      const segments = name.split(".");
      if (analysis.language === "python") {
        const walk = throughModules(relative, segments);
        return walk?.module && walk.rest.length === 1 ? asClass(follow(walk.module, walk.rest[0])) : null;
      }
      const binding = bindingsOf.get(relative)?.get(segments[0]);
      if (segments.length !== 2 || !binding?.namespace || isExternalSpecifier(relative, binding.specifier, analysis.language, fileSet)) return null;
      const module = resolveModule(relative, binding.specifier, analysis.language, fileSet);
      return module ? asClass(follow(module, segments[1])) : null;
    }
    const local = unique(relative, name);
    if (local) return local.kind === "class" ? { module: relative, name: local.qualifiedName } : null;
    const binding = bindingsOf.get(relative)?.get(name);
    if (!binding || binding.namespace || isExternalSpecifier(relative, binding.specifier, analysis.language, fileSet)) return null;
    const module = resolveModule(relative, binding.specifier, analysis.language, fileSet);
    return module ? asClass(binding.imported === "default" ? follow(module, name) || follow(module, "default") : follow(module, binding.imported)) : null;
  };
  // The declared types of a function's parameters, from its signature.
  const parameterTypes = (signature) => {
    const open = signature.indexOf("(");
    const close = signature.lastIndexOf(")");
    const types = new Map();
    if (open < 0 || close < open) return types;
    let depth = 0,
      start = open + 1;
    const parts = [];
    for (let index = open + 1; index <= close; index += 1) {
      const character = signature[index];
      if ("([{<".includes(character)) depth += 1;
      else if (")]}>".includes(character) && index < close) depth -= 1;
      if ((character === "," && depth === 0) || index === close) {
        parts.push(signature.slice(start, index));
        start = index + 1;
      }
    }
    for (const part of parts) {
      const match = /^\s*(?:(?:public|private|protected|readonly|override)\s+)*\*{0,2}([A-Za-z_$][\w$]*)\s*\??\s*:\s*([^=]+?)\s*(?:=.*)?$/.exec(part);
      if (match) types.set(match[1], { type: match[2], property: /^\s*(?:public|private|protected|readonly)\b/.test(part) });
    }
    return types;
  };
  // Per file, once: the innermost class and function holding each line.
  const innermostByLine = (analysis) => {
    if (analysis.prepared.innermost) return analysis.prepared.innermost;
    const size = (analysis.prepared.textLines ??= analysis.text.split(/\r?\n/)).length + 2;
    const fill = (kind) => {
      const holder = new Array(size).fill(null);
      const symbols = analysis.symbols
        .filter((symbol) => symbol.kind === kind)
        .sort((a, b) => (b.endLine ?? b.line) - b.line - ((a.endLine ?? a.line) - a.line));
      for (const symbol of symbols) for (let line = symbol.line; line <= Math.min(symbol.endLine ?? symbol.line, size - 1); line += 1) holder[line] = symbol;
      return holder;
    };
    analysis.prepared.innermost = { class: fill("class"), function: fill("function") };
    return analysis.prepared.innermost;
  };
  // Where a value assigned at index ends: a construction is the whole
  // expression only when nothing but whitespace or ";" follows the closing
  // bracket of its argument list (read on the masked text, across lines).
  const closing = (masked, open) => {
    let depth = 0;
    for (let index = open; index < masked.length; index += 1) {
      const character = masked[index];
      if (character === "(" || character === "[" || character === "{") depth += 1;
      else if (character === ")" || character === "]" || character === "}") {
        depth -= 1;
        if (depth === 0) return index;
      }
    }
    return -1;
  };
  const restIsEmpty = (masked, index) => {
    const end = masked.indexOf("\n", index);
    return /^[\s;]*$/.test(masked.slice(index, end < 0 ? masked.length : end));
  };
  // A place where self.attr / this.attr is an assignment target, found
  // loosely: before an assignment operator (after an optional annotation
  // outside brackets), after "as" or "for", or one of several targets: left
  // of an "=" on its line outside brackets, or inside a bracket group that is
  // itself a target list — not a call's arguments or a subscript, and closed
  // right before an "=" (R3-1; read on the masked text across lines).
  const OPERATOR = /^\s*(?::\s*[^=\n]+?)?\s*(?:\*\*|\/\/|>>|<<|\|\||&&|\?\?|[-+*/%&|^@])?=(?![=>])/;
  const PLAIN_OPERATOR = /^\s*(?:\*\*|\/\/|>>|<<|\|\||&&|\?\?|[-+*/%&|^@])?=(?![=>])/;
  const isTarget = (line, start, end, enclosing, masked) => {
    const after = line.slice(end);
    if ((enclosing.length ? PLAIN_OPERATOR : OPERATOR).test(after)) return true;
    if (/(?:\bas|\bfor)\s+$/.test(line.slice(0, start))) return true;
    if (!/^\s*[,\]})]/.test(after)) return false;
    if (!enclosing.length) return /(?<![=!<>])=(?![=>])/.test(after);
    for (let level = enclosing.length - 1; level >= 0; level -= 1) {
      const open = enclosing[level];
      if (/[\w$)\]]\s*$/.test(masked.slice(Math.max(0, open - 200), open))) return false;
      const close = closing(masked, open);
      if (close < 0) return false;
      if (/^\s*=(?![=>])/.test(masked.slice(close + 1, close + 80))) return true;
    }
    return false;
  };
  // A function's parameter types: from its signature, or, when the signature
  // does not close its parameter list (the scan cuts signatures at 500
  // characters), from the file from the declaration's line to the matching
  // bracket (R2-5). Nothing is guessed when that bracket is not found.
  const parametersOf = (analysis, symbol) => {
    const signature = symbol.signature || "";
    const open = signature.indexOf("(");
    if (open >= 0 && closing(signature, open) >= 0) return parameterTypes(signature);
    const masked = viewOfAnalysis(analysis, "code");
    const start = masked.indexOf("(", analysis.starts[symbol.line - 1] ?? 0);
    const close = start >= 0 ? closing(masked, start) : -1;
    return close > start ? parameterTypes(analysis.text.slice(start, close + 1)) : new Map();
  };
  const classEvidence = new Map();
  // One pass over a class: for every attribute, the classes its evidence
  // names, whether any of it is unknown, and the counts of assignment targets
  // found loosely and read strictly (R2-2: they must agree).
  const evidenceOf = (relative, owner) => {
    const key = `${relative}\0${owner}`;
    if (classEvidence.has(key)) return classEvidence.get(key);
    const analysis = analyses.get(relative);
    const python = analysis.language === "python";
    const attrs = new Map();
    const entry = (attr) => {
      if (!attrs.has(attr)) attrs.set(attr, { classes: new Set(), unknown: false, any: false, targets: 0, read: 0 });
      return attrs.get(attr);
    };
    const note = (attr, cls) => {
      const item = entry(attr);
      item.any = true;
      if (!cls) item.unknown = true;
      else item.classes.add(`${cls.module}\0${cls.name}`);
    };
    classEvidence.set(key, attrs);
    const classSymbol = analysis.symbols.find((symbol) => symbol.kind === "class" && symbol.qualifiedName === owner);
    if (!classSymbol) return attrs;
    const innermost = innermostByLine(analysis);
    const textLines = analysis.prepared.textLines;
    const maskedLines = analysis.prepared.maskedLines;
    const masked = viewOfAnalysis(analysis, "code");
    const starts = analysis.starts;
    const self = python ? "self" : "this";
    // The value assigned from index on (masked): nothing said, a construction
    // that is the whole expression, a typed parameter of the method, or unknown.
    const value = (attr, index, line) => {
      const rest = masked.slice(index).replace(/^[ \t]*/, "");
      const at = masked.length - rest.length;
      const word = /^([A-Za-z_$][\w$]*)/.exec(rest)?.[1];
      if (word && NOTHING.has(word) && restIsEmpty(masked, at + word.length)) return;
      const construction = python ? /^([A-Za-z_][\w.]*)\s*\(/.exec(rest) : /^new\s+([A-Za-z_$][\w$.]*)\s*(?:<[^()\n]*>)?\s*\(/.exec(rest);
      if (construction) {
        const close = closing(masked, at + construction[0].length - 1);
        return note(attr, close >= 0 && restIsEmpty(masked, close + 1) ? classIn(relative, construction[1]) : null);
      }
      const method = innermost.function[line];
      const parameter =
        word && restIsEmpty(masked, at + word.length) && method && method.qualifiedName.startsWith(`${owner}.`)
          ? parametersOf(analysis, method).get(word)
          : null;
      note(attr, parameter ? classIn(relative, typeName(parameter.type)) : null);
    };
    const first = classSymbol.line,
      last = classSymbol.endLine ?? classSymbol.line;
    // JavaScript/TypeScript: the class body's own statements (brace depth 1).
    const bodyDepth = new Map();
    if (!python) {
      let depth = 0;
      for (let line = first; line <= last; line += 1) {
        bodyDepth.set(line, depth);
        for (const character of maskedLines[line - 1] || "") {
          if (character === "{") depth += 1;
          else if (character === "}") depth -= 1;
        }
      }
    }
    const bodyIndent = python ? /^(\s*)\S/.exec(textLines.slice(first).find((text, index) => (maskedLines[first + index] || "").trim()) || "")?.[1] : null;
    const targetPattern = new RegExp(`(?<![\\w$.])${self}\\s*\\.\\s*(#?[A-Za-z_$][\\w$]*)(?![\\w$])`, "g");
    const strict = new RegExp(`^\\s*${self}\\.(#?[A-Za-z_$][\\w$]*)\\s*(?::\\s*([^=]+?))?\\s*(?:(=)(?![=>])|$)`);
    const fieldPattern = python
      ? /^\s*([A-Za-z_]\w*)\s*(?::\s*([^=]+?))?\s*(?:(=)(?!=)|$)/
      : /^\s*(?:(?:public|private|protected|readonly|declare|override|accessor)\s+)*(#?[A-Za-z_$][\w$]*)\s*[?!]?\s*(?::\s*([^=;]+?))?\s*(?:(=)(?![=>])|;?\s*$)/;
    // The brackets open at a position of the class, read forward once (R3-1).
    const stack = [];
    let cursor = starts[first - 1] ?? 0;
    const enclosingAt = (index) => {
      for (; cursor < index; cursor += 1) {
        const character = masked[cursor];
        if (character === "(" || character === "[" || character === "{") stack.push(cursor);
        else if (character === ")" || character === "]" || character === "}") stack.pop();
      }
      return stack;
    };
    for (let line = first; line <= last; line += 1) {
      const maskedLine = maskedLines[line - 1] || "";
      if (!maskedLine.trim() || innermost.class[line]?.qualifiedName !== owner) continue;
      const text = textLines[line - 1] || "";
      for (const match of maskedLine.matchAll(targetPattern))
        if (isTarget(maskedLine, match.index, match.index + match[0].length, enclosingAt(starts[line - 1] + match.index), masked)) entry(match[1]).targets += 1;
      const assignment = maskedLine.trimStart().startsWith(`${self}.`) ? strict.exec(maskedLine) : null;
      if (assignment && (assignment[2] !== undefined || assignment[3])) {
        const attr = assignment[1];
        // The annotation from the text itself (a quoted Python type is a string).
        if (assignment[2] !== undefined) note(attr, classIn(relative, typeName(strict.exec(text)?.[2] ?? assignment[2])));
        if (assignment[3]) {
          entry(attr).read += 1;
          value(attr, starts[line - 1] + assignment.index + assignment[0].length, line);
        }
        continue;
      }
      // The class body: Python at the body's indentation outside a method;
      // JavaScript/TypeScript fields at depth 1 (not static).
      const inBody = python
        ? bodyIndent !== undefined && /^(\s*)/.exec(text)[1] === bodyIndent && !innermost.function[line]?.qualifiedName.startsWith(`${owner}.`)
        : bodyDepth.get(line) === 1;
      if (!inBody || /^\s*static\b/.test(maskedLine)) continue;
      const field = fieldPattern.exec(maskedLine);
      if (!field || (field[2] === undefined && !field[3])) continue;
      if (field[2] !== undefined) note(field[1], classIn(relative, typeName(fieldPattern.exec(text)?.[2] ?? field[2])));
      if (field[3]) value(field[1], starts[line - 1] + field.index + field[0].length, line);
    }
    // TypeScript: constructor parameter properties (constructor(private attr: T)).
    if (!python) {
      const constructor = analysis.symbols.find((symbol) => symbol.kind === "function" && symbol.qualifiedName === `${owner}.constructor`);
      for (const [name, parameter] of constructor ? parametersOf(analysis, constructor) : [])
        if (parameter.property) note(name, classIn(relative, typeName(parameter.type)));
    }
    return attrs;
  };
  const attributeOf = (relative, owner, attr) => {
    const item = evidenceOf(relative, owner).get(attr);
    if (!item || (!item.any && !item.targets)) return { none: true };
    if (item.unknown || item.targets !== item.read || item.classes.size !== 1) return { unknown: true };
    const [only] = item.classes;
    return { class: { module: only.split("\0")[0], name: only.split("\0")[1] } };
  };
  const context = { analyses, found, unique, fileSet, names, memberNames, globals, follow, bindingsOf, valuesOf, throughModules, attributeOf };
  const references = new Map();
  const unresolvedByReason = new Map(UNRESOLVED_REASONS.map((reason) => [reason.key, new Map()]));
  // Unresolved calls that could be product code (3.1): per calling node a
  // count per reason and the first callees, and every one for the names they
  // end in (3.4).
  const lostIn = new Map();
  const lostCalls = [];
  // Two kinds, kept apart: calls by name (every product reason but
  // unknown-receiver; the first callees kept) and method calls on a receiver
  // of unknown type (every member name with its count and first line).
  const memberName = (callee) => callee.slice(callee.lastIndexOf(".") + 1).replace(/^#/, "");
  const lose = (from, reason, callee, file, line) => {
    if (!PRODUCT_REASONS.has(reason)) return;
    if (!lostIn.has(from)) lostIn.set(from, { count: 0, byReason: {}, callees: [], members: new Map() });
    const entry = lostIn.get(from);
    if (reason === "unknown-receiver") {
      const name = memberName(callee);
      if (!entry.members.has(name)) entry.members.set(name, { name, count: 0, line });
      entry.members.get(name).count += 1;
    } else {
      entry.count += 1;
      entry.byReason[reason] = (entry.byReason[reason] || 0) + 1;
      if (entry.callees.length < MAX_LOST_SHOWN) entry.callees.push({ callee, line });
    }
    lostCalls.push({ callee, path: file, line, reason });
  };
  let resolvedCount = 0,
    allCount = 0;
  // Resolved calls by the rule that resolved them (part E); check output only.
  const resolvedByRule = new Map(RESOLVED_RULES.map((rule) => [rule.key, 0]));
  const resolvedUnder = (rule) => resolvedByRule.set(rule, (resolvedByRule.get(rule) ?? 0) + 1);
  const addReference = (from, to, kind, file, line) => {
    const key = `${from}\0${to}\0${kind}`;
    if (!references.has(key)) references.set(key, { type: kind, from, to, source: { path: file, line }, count: 0 });
    references.get(key).count += 1;
    // Every line it occurs on (2.9); written out only where a 분기 rule needs it.
    (references.get(key).allLines ??= new Set()).add(line);
  };
  // Two passes: the first finds which value bindings are called (they become
  // nodes and callers); the second records references and reasons.
  const calledValues = new Set();
  for (const pass of ["values", "references"]) {
    for (const [relative, analysis] of analyses) {
      // The imports a call sees, by its line (part E: a function-local
      // import is local to that function and the functions inside it).
      const bindingsAt = visibleBindings(analysis);
      const callers = analysis.symbols.filter((symbol) => symbol.kind === "function" || symbol.kind === "binding");
      if (pass === "references") for (const value of valuesOf.get(relative).values()) if (calledValues.has(value.id)) callers.push(value);
      const callerLines = callers.map((symbol) => ({ start: symbol.line - 1, end: (symbol.endLine ?? symbol.line) + 1, symbol }));
      // Once per file: the line view and dynamic imports, kept for both passes.
      if (!analysis.prepared) {
        const lineMask = maskOfAnalysis(analysis);
        const view = viewOfAnalysis(analysis, "code");
        analysis.prepared = {
          trusted: lineMask.trusted,
          maskedLines: view.split("\n"),
          dynamic: analysis.language !== "python" ? dynamicImports(analysis.text, lineMask) : [],
          receivers: new Map(),
        };
      }
      const { maskedLines, receivers } = analysis.prepared;
      // Dynamic imports on each line, in order, for the "import" pseudo-calls.
      const dynamicByLine = new Map();
      for (const item of analysis.prepared.dynamic) {
        if (!dynamicByLine.has(item.line)) dynamicByLine.set(item.line, []);
        dynamicByLine.get(item.line).push(item);
      }
      // The call scan keeps only a name for "expr).map(": look at the call's own
      // line to see whether every use of that name there follows a ".".
      const receiverOf = (line, callee) => {
        const key = `${line}\0${callee}`;
        if (receivers.has(key)) return receivers.get(key);
        const text = maskedLines[line - 1] || "";
        const name = callee.replace(/[$]/g, "\\$");
        const methods = [...text.matchAll(new RegExp(`\\.\\s*${name}\\s*\\(`, "g"))].length;
        const plain = [...text.matchAll(new RegExp(`(?<![\\w$.]\\s*)(?<![\\w$.])${name}\\s*\\(`, "g"))].length;
        const receiver = !methods && !plain ? "unknown" : methods && !plain ? "method" : methods ? "mixed" : "plain";
        receivers.set(key, receiver);
        return receiver;
      };
      // Python: the scan keeps the last two segments of a dotted callee
      // ("pkg.mod.f(" is "mod.f"). Read on the call's line: when an
      // occurrence of "a.b(" there follows an expression ("x.a.b(", "f().a.b(",
      // a line starting ".a.b("), a is a member of something else (member);
      // else the whole name when every occurrence has the same leading names.
      const chainOf = (line, callee) => {
        const key = `${line}\0${callee}\0chain`;
        if (receivers.has(key)) return receivers.get(key);
        const [first, second] = callee.split(".");
        const text = maskedLines[line - 1] || "";
        const pattern = new RegExp(`(?<![\\w])((?:[A-Za-z_]\\w*\\s*\\.\\s*)*)${first}\\s*\\.\\s*${second}\\s*\\(`, "g");
        const prefixes = new Set();
        let member = false;
        for (const match of text.matchAll(pattern)) {
          if (/[.)\]]\s*$/.test(text.slice(0, match.index))) member = true;
          else prefixes.add(match[1].replace(/\s+/g, ""));
        }
        const prefix = !member && prefixes.size === 1 ? [...prefixes][0] : "";
        const chain = member ? { member: true } : prefix ? { chain: [...prefix.split(".").filter(Boolean), first, second] } : null;
        receivers.set(key, chain);
        return chain;
      };
      // JavaScript/TypeScript (2b.4): "this.a.b(" — the scan keeps "a.b". Read
      // on the call's line: every occurrence of "a.b(" there must follow
      // "this." (itself not after an expression), else nothing is said.
      const thisChainOf = (line, callee) => {
        const key = `${line}\0${callee}\0this`;
        if (receivers.has(key)) return receivers.get(key);
        const [first, second] = callee
          .replace(/^#/, "")
          .split(".")
          .map((part) => part.replace(/[$]/g, "\\$"));
        const text = maskedLines[line - 1] || "";
        const pattern = new RegExp(`(?<![\\w$#])(#?)${first}\\s*\\.\\s*${second}\\s*\\(`, "g");
        const heads = new Set();
        let other = false;
        for (const match of text.matchAll(pattern)) {
          const before = text.slice(0, match.index);
          const receiver = /(?<![\w$])(?<![.)\]]\s*)this\s*\.\s*$/.exec(before);
          if (receiver) heads.add(match[1]);
          else other = true;
        }
        const chain =
          !other && heads.size === 1 ? { chain: ["this", `${[...heads][0]}${callee.replace(/^#/, "").split(".")[0]}`, callee.split(".")[1]] } : null;
        receivers.set(key, chain);
        return chain;
      };
      for (const call of analysis.semanticFacts.calls) {
        // Only a plain name can be a value binding: the first pass skips the rest.
        if (pass === "values" && (call.callee.includes(".") || call.callee === "import")) continue;
        if (pass === "references") allCount += 1;
        // The innermost function, binding or called value whose lines hold the
        // call: exact even when its name repeats in the file.
        const caller = neighbourAt(analysis, innermostScope(callerLines, call.line)?.symbol ?? null, call.index);
        if (call.callee === "import" && analysis.language !== "python") {
          const item = dynamicByLine.get(call.line)?.shift();
          if (item) {
            if (pass === "values") continue;
            const outcome = resolveDynamicImport(relative, item, context);
            if (outcome.targets) {
              resolvedCount += 1;
              resolvedUnder("dynamic-import");
              for (const target of outcome.targets) addReference(caller?.id || relative, target.id, "call", relative, call.line);
            } else {
              const bucket = unresolvedByReason.get(outcome.reason);
              bucket.set("import", (bucket.get("import") || 0) + 1);
              lose(caller?.id || relative, outcome.reason, "import", relative, call.line);
            }
            continue;
          }
        }
        const outcome = resolveCall(
          relative,
          analysis,
          {
            ...call,
            callerQualifiedName: caller?.qualifiedName ?? call.callerQualifiedName,
            receiver: call.callee.includes(".") ? null : receiverOf(call.line, call.callee),
            ...(analysis.language === "python" && /^[A-Za-z_]\w*\.[A-Za-z_]\w*$/.test(call.callee) ? chainOf(call.line, call.callee) : {}),
            ...(analysis.language !== "python" && /^#?[A-Za-z_$][\w$]*\.[A-Za-z_$][\w$]*$/.test(call.callee) ? thisChainOf(call.line, call.callee) : {}),
          },
          bindingsAt(call.line),
          context,
        );
        if (pass === "values") {
          if (outcome.target?.kind === VALUE_KIND) calledValues.add(outcome.target.id);
          continue;
        }
        if (outcome.target) {
          resolvedCount += 1;
          resolvedUnder(outcome.rule ?? "(규칙 없음)");
          if (outcome.target.kind === VALUE_KIND) calledValues.add(outcome.target.id);
          addReference(caller?.id || relative, outcome.target.id, "call", relative, call.line);
        } else {
          const bucket = unresolvedByReason.get(outcome.reason);
          bucket.set(call.callee, (bucket.get(call.callee) || 0) + 1);
          lose(caller?.id || relative, outcome.reason, call.callee, relative, call.line);
        }
      }
    }
  }
  for (const values of valuesOf.values())
    for (const value of values.values())
      if (calledValues.has(value.id)) nodes.push({ id: value.id, type: "코드", kind: VALUE_KIND, file: value.file, lines: [value.line, value.endLine] });
  // The optional node field (3.1, 3.4): the unresolved calls made in a node
  // (the two kinds apart), and, counted exactly from all unresolved calls,
  // those that may be the declaration: bare calls of its name when it is
  // callable by that name (not a member of a class or object literal; names
  // of the built-in table and calls of a parameter or local left out), and
  // calls of its name on a receiver of unknown type when it is a member of a
  // class or object literal, with how many such members share the name. A
  // possibility only. Not part of any hash.
  const memberIds = new Set();
  for (const analysis of analyses.values()) {
    const kinds = new Map();
    for (const symbol of analysis.symbols) if (!kinds.has(symbol.qualifiedName)) kinds.set(symbol.qualifiedName, symbol.kind);
    // A class member, or a member of an object literal (whose binding is not a declaration).
    for (const symbol of analysis.symbols)
      if (symbol.scopePath && (!kinds.has(symbol.scopePath) || kinds.get(symbol.scopePath) === "class")) memberIds.add(symbol.id);
  }
  const lastName = (id) =>
    id
      .slice(id.indexOf("#") + 1)
      .split(".")
      .pop()
      .replace(/~\d+$/, "");
  const bareByName = new Map();
  const memberByName = new Map();
  const add = (map, key, item) => {
    if (!map.has(key)) map.set(key, []);
    map.get(key).push({ callee: item.callee, path: item.path, line: item.line });
  };
  for (const item of lostCalls) {
    if (item.callee === "import" || item.reason === "local-function") continue;
    if (item.reason === "unknown-receiver") add(memberByName, memberName(item.callee), item);
    else if (!item.callee.includes(".")) add(bareByName, item.callee, item);
  }
  const membersByName = new Map();
  for (const node of nodes) if (memberIds.has(node.id)) membersByName.set(lastName(node.id), (membersByName.get(lastName(node.id)) || 0) + 1);
  const part = (places, extra = {}) => (places?.length ? { count: places.length, places: places.slice(0, MAX_LOST_SHOWN), ...extra } : null);
  for (const node of nodes) {
    const lost = lostIn.get(node.id);
    const made = lost && {
      count: lost.count,
      byReason: lost.byReason,
      callees: lost.callees,
      members: [...lost.members.values()].sort((a, b) => b.count - a.count || compare(a.name, b.name)),
    };
    const name = node.id === node.file ? null : lastName(node.id);
    const member = name !== null && memberIds.has(node.id);
    const table = globals[CODE_LANGUAGES[path.posix.extname(node.file).toLowerCase()] === "python" ? "python" : "javascript"];
    const bare = part(name !== null && !member && !table.functions.has(name) && !table.namespaces.has(name) ? bareByName.get(name) : null);
    const receiver = part(member ? memberByName.get(name) : null, { sameName: membersByName.get(name) || 1 });
    if (!made && !bare && !receiver) continue;
    node.unresolvedCalls = {
      ...(made ? { made } : {}),
      ...(bare || receiver
        ? { mayBeThis: { count: (bare?.count || 0) + (receiver?.count || 0), ...(bare ? { bare } : {}), ...(receiver ? { member: receiver } : {}) } }
        : {}),
    };
  }
  const byReason = UNRESOLVED_REASONS.map((reason) => {
    const bucket = unresolvedByReason.get(reason.key);
    return {
      reason: reason.key,
      group: reason.group,
      label: reason.label,
      settle: reason.settle,
      count: [...bucket.values()].reduce((sum, count) => sum + count, 0),
      callees: [...bucket.entries()].map(([callee, count]) => ({ callee, count })).sort((a, b) => b.count - a.count || compare(a.callee, b.callee)),
    };
  });
  // Resolution helpers for table rows (T1): the same rules as for calls; a
  // value binding counts only when it is a node.
  const nodeValue = (module, name) => {
    const value = valuesOf.get(module)?.get(name);
    return value && calledValues.has(value.id) ? value : null;
  };
  const resolveName = (relative, name) => {
    const local = unique(relative, name) || nodeValue(relative, name);
    if (local) return local;
    const binding = bindingsOf.get(relative)?.get(name);
    if (!binding || binding.namespace) return null;
    const language = analyses.get(relative)?.language;
    if (isExternalSpecifier(relative, binding.specifier, language, fileSet)) return null;
    const module = resolveModule(relative, binding.specifier, language, fileSet);
    const place = module && (binding.imported === "default" ? follow(module, name) || follow(module, "default") : follow(module, binding.imported));
    return place ? unique(place.module, place.name) || nodeValue(place.module, place.name) : null;
  };
  const resolveMember = (relative, head, member) => {
    const binding = bindingsOf.get(relative)?.get(head);
    if (!binding) return unique(relative, `${head}.${member}`);
    // Python: "x.f" where x names a module (2.2), like a namespace import.
    const walk = binding.namespace ? null : throughModules(relative, [head, member]);
    if (walk) {
      const place = walk.module && walk.rest.length === 1 && follow(walk.module, member);
      return place ? unique(place.module, place.name) || nodeValue(place.module, place.name) : null;
    }
    const language = analyses.get(relative)?.language;
    if (isExternalSpecifier(relative, binding.specifier, language, fileSet)) return null;
    const module = resolveModule(relative, binding.specifier, language, fileSet);
    if (!module) return null;
    const place = binding.namespace ? follow(module, member) : follow(module, binding.imported === "default" ? head : binding.imported);
    if (!place) return null;
    return binding.namespace ? unique(place.module, place.name) || nodeValue(place.module, place.name) : unique(place.module, `${place.name}.${member}`);
  };
  return {
    analyses,
    rangeFallbackFiles,
    nodes,
    found,
    unique,
    resolveName,
    resolveMember,
    resolveDynamic: (relative, item) => resolveDynamicImport(relative, item, context),
    references,
    // Not in referenceSummary (graph.json): the per-rule counts live in check.json.
    resolvedByRule: [...resolvedByRule].map(([rule, count]) => ({ rule, count })),
    referenceSummary: {
      allCalls: allCount,
      resolvedCalls: resolvedCount,
      unresolvedCalls: allCount - resolvedCount,
      unresolvedByReason: byReason,
      // Build-wide count of each member name called on a receiver of unknown
      // type (3.2, 3.3): answers order those names by rarity.
      unresolvedMethodNames: Object.fromEntries(
        [
          ...lostCalls.reduce(
            (counts, item) =>
              item.reason === "unknown-receiver" ? counts.set(memberName(item.callee), (counts.get(memberName(item.callee)) || 0) + 1) : counts,
            new Map(),
          ),
        ].sort(([a], [b]) => compare(a, b)),
      ),
    },
    excludes,
  };
}

// Where each import statement (Python) and each require binding (JavaScript)
// of a file stands: "local\0specifier" -> the scopes holding such a statement,
// once each: the innermost function or class whose lines hold it, null at module
// level (an import under a module-level if or try is module level). Read from
// the code with comments and strings blanked; nothing is read when the file's
// code mask is not trusted.
function importStatementScopes(analysis) {
  const sites = new Map();
  const mask = maskOfAnalysis(analysis);
  if (!mask.trusted) return sites;
  const text = analysis.text;
  const starts = analysis.prepared?.starts ?? lineStarts(text);
  const scopeAt = (line) => {
    let best = null;
    for (const symbol of analysis.symbols) {
      if (symbol.kind !== "function" && symbol.kind !== "class") continue;
      const end = symbol.endLine ?? symbol.line;
      if (symbol.line <= line && line <= end && (!best || end - symbol.line < (best.endLine ?? best.line) - best.line)) best = symbol;
    }
    return best ? { line: best.line, endLine: best.endLine ?? best.line } : null;
  };
  const add = (local, specifier, index) => {
    if (!local || !specifier) return;
    const key = `${local}\0${specifier}`;
    if (!sites.has(key)) sites.set(key, []);
    const scope = scopeAt(lineOfStarts(starts, index));
    if (!sites.get(key).some((held) => held?.line === scope?.line && held?.endLine === scope?.endLine)) sites.get(key).push(scope);
  };
  if (analysis.language === "python") {
    const view = viewOfAnalysis(analysis, "code");
    const listEnd = pythonLists(view);
    for (const match of view.matchAll(/^[ \t]*(?:from[ \t]+([.\w]+)[ \t]+import\b|import\b)/gm)) {
      let at = match.index + match[0].length;
      let body = "";
      while (at < view.length && (view[at] === " " || view[at] === "\t")) at += 1;
      const close = listEnd(at);
      if (close > at) body = view.slice(at + 1, close - 1);
      else {
        if (view[at] === "(") at += 1;
        // To the end of the line, joining lines continued with a backslash.
        for (let end = view.indexOf("\n", at); ; end = view.indexOf("\n", at)) {
          const line = view.slice(at, end < 0 ? view.length : end).replace(/\r$/, "");
          if (!line.endsWith("\\") || end < 0) {
            body += line;
            break;
          }
          body += `${line.slice(0, -1)} `;
          at = end + 1;
        }
      }
      body = body.split(";")[0];
      for (const item of body.split(",")) {
        const parts = item.trim().split(/\s+as\s+/);
        const name = parts[0]?.trim();
        if (!name || name === "*") continue;
        if (match[1]) add((parts[1] || name).trim(), match[1], match.index);
        else add((parts[1] || name.split(".")[0]).trim(), name, match.index);
      }
    }
    return sites;
  }
  const required = /\b(?:const|let|var)\s+(\{[^}]*\}|[A-Za-z_$][\w$]*)\s*=\s*require\s*\(\s*(["'])([^"'\n]+)\2\s*\)/g;
  for (const match of text.matchAll(required)) {
    if (mask[match.index] !== 1) continue;
    const target = match[1];
    const names = target.startsWith("{")
      ? target
          .slice(1, -1)
          .split(",")
          .map((item) => item.trim())
          .filter((item) => item && !item.startsWith("..."))
          .map((item) => (item.includes(":") ? item.split(":")[1] : item).split("=")[0].trim())
      : [target];
    for (const name of names) add(name, match[3], match.index);
  }
  return sites;
}

// The imports a call at a line sees: for each name, the bindings whose
// statements stand in the innermost scope holding the line (module level when
// none does). A binding whose statement was not found reads as module level,
// as before. Several imports of one name in that same scope (a fallback in
// try/except, if/else): the one the shared scan lists last, as before. That
// is a stated limit: which of them a call really sees is not decided.
function visibleBindings(analysis) {
  if (!analysis.bindingScopes) {
    const sites = importStatementScopes(analysis);
    const byLocal = new Map();
    // In the scan's order, so the last entry of a scope is the file-wide
    // binding (the last one listed) whenever every import stands there.
    for (const binding of analysis.semanticFacts.bindings) {
      if (!byLocal.has(binding.local)) byLocal.set(binding.local, []);
      for (const scope of sites.get(`${binding.local}\0${binding.specifier}`) || [null]) byLocal.get(binding.local).push({ binding, scope });
    }
    analysis.bindingScopes = byLocal;
  }
  const byLocal = analysis.bindingScopes;
  return (line) => ({
    get(name) {
      const entries = byLocal.get(name);
      if (!entries) return undefined;
      let best = null;
      for (const entry of entries)
        if (entry.scope && entry.scope.line <= line && line <= entry.scope.endLine)
          if (!best || entry.scope.endLine - entry.scope.line < best.endLine - best.line) best = entry.scope;
      const seen = entries.filter((entry) =>
        best ? entry.scope === best || (entry.scope && entry.scope.line === best.line && entry.scope.endLine === best.endLine) : entry.scope === null,
      );
      return seen.at(-1)?.binding;
    },
  });
}

// A dynamic import with a literal relative path and a member named in the
// same expression resolves to that export; anything else says why not.
function resolveDynamicImport(relative, item, { unique, fileSet, follow }) {
  if (item.specifier === null || !item.members.length) return { reason: "dynamic-import" };
  if (!item.specifier.startsWith(".")) return { reason: "external-import" };
  const module = resolveModule(relative, item.specifier, "javascript", fileSet);
  if (!module) return { reason: "rest" };
  const targets = item.members.map((member) => {
    const place = follow(module, member);
    return place ? unique(place.module, place.name) : null;
  });
  return targets.every(Boolean) ? { targets } : { reason: "rest" };
}

// The kind of each qualified name of a file (the first declaration of it),
// made once. An object literal's name has none.
function kindsByName(analysis) {
  return (analysis.kindByName ??= analysis.symbols.reduce(
    (kinds, symbol) => (kinds.has(symbol.qualifiedName) ? kinds : kinds.set(symbol.qualifiedName, symbol.kind)),
    new Map(),
  ));
}

// At a class or object literal level the scan also names what a method
// declares inside itself (const visit = () => {…} in run() is A.visit): such a
// name is seen only from inside that same member, so it counts when one member
// holds both the use, at index, and the declaration. A member of its own is
// never a bare name inside another member. By position, not by line: members
// can share one. Gives those of targets, all that owner declares by one name;
// two at most, as two are not told apart. Both the members and the targets are
// put in order once, so that many uses of many of one name are each looked up.
function declaredInSameMember(analysis, owner, targets, index) {
  if (!targets.length) return targets;
  // The members of each owner that stand in no other of its members, in order:
  // what one inside holds, the outer one holds too.
  if (!analysis.outerMembers) {
    analysis.outerMembers = new Map();
    const members = analysis.symbols
      .filter((symbol) => symbol.kind === "function" || symbol.kind === "binding")
      .map((symbol) => [symbol.scopePath, ...analysis.rangeOf.get(symbol)]);
    for (const [scope, start, end] of members.sort((a, b) => a[1] - b[1] || b[2] - a[2])) {
      if (!analysis.outerMembers.has(scope)) analysis.outerMembers.set(scope, []);
      const outer = analysis.outerMembers.get(scope);
      if (!outer.length || end > outer.at(-1)[1]) outer.push([start, end]);
    }
    analysis.placesOf = new Map();
  }
  if (!analysis.placesOf.has(targets))
    analysis.placesOf.set(
      targets,
      targets.map((target) => [target, ...analysis.rangeOf.get(target)]).sort((a, b) => a[1] - b[1]),
    );
  const outer = analysis.outerMembers.get(owner) ?? [];
  const places = analysis.placesOf.get(targets);
  const own = new Set();
  for (let at = firstFrom(outer, index + 1, ([, end]) => end); at < outer.length && outer[at][0] <= index; at += 1) {
    const [start, end] = outer[at];
    for (let place = firstFrom(places, start, ([, from]) => from); place < places.length && places[place][1] < end && own.size < 2; place += 1) {
      const [target, from, to] = places[place];
      if (to <= end && (start < from || to < end)) own.add(target);
    }
  }
  return [...own];
}

function enclosingClass(analysis, qualifiedName) {
  if (!qualifiedName) return null;
  const parts = qualifiedName.split(".");
  for (let length = parts.length; length > 0; length -= 1) {
    const candidate = parts.slice(0, length).join(".");
    if (analysis.symbols.some((symbol) => symbol.qualifiedName === candidate && symbol.kind === "class")) return candidate;
  }
  return null;
}

// Whether a class declares a base class: "class C extends B", "class C(Base):".
function classExtends(analysis, qualifiedName) {
  const symbol = analysis.symbols.find((item) => item.kind === "class" && item.qualifiedName === qualifiedName);
  if (!symbol) return false;
  if (analysis.language === "python") return /^class\s+\w+\s*\(\s*(?!object\s*\))[^)\s]/.test(symbol.signature || "");
  return /\bextends\b/.test(symbol.signature || "");
}

// Resolves one call to exactly one declaration or called value, or says why it did not.
function resolveCall(relative, analysis, call, bindings, context) {
  const { found, unique, fileSet, names, memberNames, globals, follow, analyses, valuesOf, throughModules, attributeOf } = context;
  const callee = call.callee;
  const language = analysis.language;
  const table = globals[language === "python" ? "python" : "javascript"];
  const pick = (file, qualifiedName, filter = null) => {
    const all = found(file, qualifiedName);
    const list = filter ? all.filter(filter) : all;
    return list.length === 1 ? { target: list[0] } : list.length > 1 ? { reason: "ambiguous" } : null;
  };
  const valueAt = (file, name) => {
    const value = valuesOf.get(file)?.get(name);
    return value ? { target: value } : null;
  };
  // A method name that exists nowhere in the product cannot be product code.
  const unknownMember = (member) => ({ reason: memberNames.has(member.replace(/^#/, "")) || memberNames.has(member) ? "unknown-receiver" : "member-nowhere" });
  // A member of a class (JavaScript: C.x needs a static method; v.x where v = new C() any method).
  const classMember = (module, className, member, needsStatic) => {
    const outcome = pick(
      module,
      `${className}.${member}`,
      needsStatic && language !== "python" ? (symbol) => /(^|\s)static\s/.test(symbol.signature || "") : null,
    );
    if (outcome) return outcome;
    if (classExtends(analyses.get(module), className) || analyses.get(module)?.abstractMembers?.get(className)?.has(member)) return { reason: "inherited" };
    return unknownMember(member);
  };
  // The rule that resolved the call (part E), set where a target is returned.
  const as = (outcome, rule) => (outcome?.target ? { ...outcome, rule } : outcome);
  // The scope chain of the caller, innermost first, for a plain name. Only a
  // function's own declarations are names inside it: the members of a class
  // or an object literal are not bare names in its methods (JavaScript never;
  // Python only for code written directly in the class body). Those levels
  // are skipped, not stopped at: a method of a class declared inside a
  // function still sees that function's declarations.
  const scope = call.callerQualifiedName ? call.callerQualifiedName.split(".") : [];
  const kinds = kindsByName(analysis);
  const nested = (name) => {
    for (let length = scope.length; length >= 1; length -= 1) {
      const prefix = scope.slice(0, length).join(".");
      const outcome = pick(relative, `${prefix}.${name}`);
      if (!outcome) continue;
      // A function scope: a function declaration, or a function bound to a
      // name (kind binding: const f = () => {…}). An object literal's name has
      // no declaration of its own; a class has kind class.
      const kind = kinds.get(prefix);
      if (kind === "function" || kind === "binding" || (language === "python" && kind === "class" && length === scope.length)) return outcome;
      // Two members can each declare one of that name.
      const own = declaredInSameMember(analysis, prefix, found(relative, `${prefix}.${name}`), call.index);
      if (own.length) return own.length === 1 ? { target: own[0] } : outcome;
    }
    return null;
  };
  // Where an imported name lives (through re-exports), or a reason.
  const imported = (binding, local) => {
    if (isExternalSpecifier(relative, binding.specifier, language, fileSet)) return { reason: "external-import" };
    const module = resolveModule(relative, binding.specifier, language, fileSet);
    // A default import: the declaration of the local's name (as before), else
    // the module's default export.
    const place = module && (binding.imported === "default" ? follow(module, local) || follow(module, "default") : follow(module, binding.imported));
    return place ? { place } : { reason: !module && language === "python" ? "module-not-read" : "rest" };
  };
  // Python: the names left after walking modules (2.2, 2.3) resolve by the
  // two-part rules: a name of the module, or a member of one of its classes
  // or object literals. Anything longer stays unresolved.
  const inModule = (walk) => {
    if (walk.reason) return { reason: walk.reason };
    const [name, member, ...more] = walk.rest;
    const place = !more.length && follow(walk.module, name);
    if (!place) return { reason: walk.missing ? "module-not-read" : "rest" };
    if (member === undefined)
      return as(pick(place.module, place.name), "module-walk-declaration") || as(valueAt(place.module, place.name), "module-walk-value") || { reason: "rest" };
    if (unique(place.module, place.name)?.kind === "class") return as(classMember(place.module, place.name, member, true), "module-walk-class-member");
    return as(pick(place.module, `${place.name}.${member}`), "module-walk-object-member") || unknownMember(member);
  };
  const self = language === "python" ? "self." : "this.";
  if (callee.startsWith(self)) {
    const member = callee.slice(self.length);
    const owner = enclosingClass(analysis, call.callerQualifiedName);
    if (owner) return as(classMember(relative, owner, member, false), "own-class-member");
    return unknownMember(member);
  }
  if (!callee.includes(".")) {
    if (LANGUAGE_KEYWORDS.has(callee)) return { reason: "keyword" };
    // A method called on an expression the scan dropped ("a().map(").
    if (call.receiver === "method") return unknownMember(callee);
    const inner = nested(callee);
    if (inner) return as(inner, "enclosing-scope");
    // Python "cls(...)" in a classmethod constructs the enclosing class.
    if (language === "python" && callee === "cls") {
      const owner = enclosingClass(analysis, call.callerQualifiedName);
      const method = analysis.symbols.find((symbol) => symbol.qualifiedName === call.callerQualifiedName && symbol.kind === "function");
      if (owner && /\(\s*cls\b/.test(method?.signature || "")) {
        const outcome = pick(relative, owner);
        if (outcome) return as(outcome, "cls-call");
      }
    }
    // A parameter or local of an enclosing function holds the function (바).
    if (call.index !== undefined && bindingAt(analysis.facts, call.index, callee)) return { reason: "local-function" };
    const top = as(pick(relative, callee), "file-declaration") || as(valueAt(relative, callee), "file-value");
    if (top) return top;
    const binding = bindings.get(callee);
    if (binding && !binding.namespace) {
      const outcome = imported(binding, callee);
      if (!outcome.place) return outcome;
      return (
        as(pick(outcome.place.module, outcome.place.name), "imported-declaration") ||
        as(valueAt(outcome.place.module, outcome.place.name), "imported-value") || { reason: "rest" }
      );
    }
    if (binding?.namespace) return { reason: isExternalSpecifier(relative, binding.specifier, language, fileSet) ? "external-import" : "rest" };
    if (table.functions.has(callee) && !analysis.boundNames.has(callee)) return { reason: "builtin-global" };
    if (call.receiver !== "plain") return { reason: "rest" };
    return { reason: names.has(callee) ? "declared-elsewhere" : "no-declaration" };
  }
  const [head, member] = callee.split(".");
  if (head === "super") return { reason: "inherited" };
  // 2b: self.attr.method() / this.attr.method() in a method of a class: the
  // method of the class the attribute holds, when the class's own code says
  // which one; else a method call on a receiver of unknown type (inherited
  // when the class has a base and never assigns the attribute).
  if (call.chain?.length === 3 && call.chain[0] === (language === "python" ? "self" : "this")) {
    const owner = enclosingClass(analysis, call.callerQualifiedName);
    if (owner || language === "python") {
      const held = owner ? attributeOf(relative, owner, call.chain[1]) : { unknown: true };
      if (held.class) return as(classMember(held.class.module, held.class.name, member, false), "attribute-member");
      // A name the product defines nowhere cannot be product code, whatever the class extends (R2-4).
      const defined = memberNames.has(member.replace(/^#/, "")) || memberNames.has(member);
      if (held.none && defined && classExtends(analysis, owner)) return { reason: "inherited" };
      return unknownMember(member);
    }
  }
  // A parameter or local of an enclosing function: only "const v = new C(...)"
  // (Python: v = C(...) assigned once in that function) says what v is.
  const local = call.index !== undefined ? bindingAt(analysis.facts, call.index, head) : null;
  const created = (entries) => {
    if (!entries || entries.length !== 1) return null;
    const entry = entries[0];
    return entry.kind === "const-new" || entry.kind === "call-assign" ? entry.className : null;
  };
  const classNamed = (name) => {
    // Python: "mod.Store" through a binding that names a module (2.2).
    if (name.includes(".")) {
      const walk = throughModules(relative, name.split("."), bindings.get(name.split(".")[0]) ?? null);
      if (!walk?.module || walk.rest.length !== 1) return null;
      const place = follow(walk.module, walk.rest[0]);
      return place && unique(place.module, place.name)?.kind === "class" ? place : null;
    }
    // A class this file can name: nested or module level here, or imported.
    const here = nested(name) || pick(relative, name);
    if (here?.target?.kind === "class") return { module: relative, name: here.target.qualifiedName };
    const binding = bindings.get(name);
    if (binding && !binding.namespace) {
      const outcome = imported(binding, name);
      if (outcome.place && unique(outcome.place.module, outcome.place.name)?.kind === "class") return outcome.place;
    }
    return null;
  };
  if (local) {
    const className = created(local.entries);
    const owner = className && classNamed(className);
    return owner ? as(classMember(owner.module, owner.name, member, false), "local-instance-member") : unknownMember(member);
  }
  // Python: a dotted name whose head names a module walks modules (2.1–2.3);
  // a head held by a parameter or local is not the import.
  // Python: "x.a.b(" where a follows an expression: a member call on a
  // receiver of unknown type, never the import named a (M5).
  if (language === "python" && call.member) return unknownMember(member);
  const chain = call.chain || [head, member];
  // The import of the head this call sees (a function-local import is seen
  // only inside its function).
  const headBinding = bindings.get(chain[0]);
  if (language === "python" && chain.length > 2) {
    // A longer name either walks modules from its head or stays unresolved:
    // it never falls back to the binding of its second-to-last segment.
    const shadowed = call.index !== undefined && bindingAt(analysis.facts, call.index, chain[0]);
    const walk = shadowed ? null : throughModules(relative, chain, headBinding ?? null);
    return walk ? inModule(walk) : unknownMember(member);
  }
  if (language === "python" && !headBinding?.namespace) {
    const walk = throughModules(relative, chain, headBinding ?? null);
    if (walk) return inModule(walk);
  }
  const binding = bindings.get(head);
  if (binding?.namespace) {
    // A namespace import: the member is a name of that module (through re-exports).
    if (isExternalSpecifier(relative, binding.specifier, language, fileSet)) return { reason: "external-import" };
    const module = resolveModule(relative, binding.specifier, language, fileSet);
    const place = module && follow(module, member);
    return (
      (place && (as(pick(place.module, place.name), "namespace-declaration") || as(valueAt(place.module, place.name), "namespace-value"))) || {
        reason: !module && language === "python" ? "module-not-read" : "rest",
      }
    );
  }
  if (binding) {
    const outcome = imported(binding, head);
    if (!outcome.place) return outcome;
    const { module, name } = outcome.place;
    if (unique(module, name)?.kind === "class") return as(classMember(module, name, member, true), "imported-class-member");
    return as(pick(module, `${name}.${member}`), "imported-object-member") || unknownMember(member);
  }
  // Module level of this file: a class, an object literal binding, or a const
  // created once by new C(...).
  const headClass = pick(relative, head);
  if (headClass?.target?.kind === "class") return as(classMember(relative, head, member, true), "file-class-member");
  const literal = pick(relative, `${head}.${member}`);
  if (literal) return as(literal, "file-object-member");
  const moduleCreated = created(analysis.facts.moduleScope.locals.get(head));
  if (moduleCreated) {
    const owner = classNamed(moduleCreated);
    if (owner) return as(classMember(owner.module, owner.name, member, false), "module-instance-member");
  }
  if (table.namespaces.has(head) && !analysis.boundNames.has(head)) return { reason: "builtin-namespace" };
  return unknownMember(member);
}

// Innermost declaration whose line range holds one line, else the file.
function enclosingCode(code, relative, line) {
  const analysis = code.analyses.get(relative);
  if (!analysis) return null;
  let best = null;
  for (const symbol of analysis.symbols) {
    const end = symbol.endLine ?? symbol.line;
    if (symbol.line <= line && line <= end && (!best || end - symbol.line < (best.endLine ?? best.line) - best.line)) best = symbol;
  }
  return best ? symbolId(relative, best) : relative;
}

function frontmatter(text) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  const fields = {};
  if (match)
    for (const line of match[1].split(/\r?\n/)) {
      const field = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
      if (field) fields[field[1]] = field[2].replace(/^["']|["']$/g, "").trim();
    }
  return fields;
}

function lineOf(text, index) {
  let line = 1;
  for (let position = text.indexOf("\n"); position >= 0 && position < index; position = text.indexOf("\n", position + 1)) line += 1;
  return line;
}

// Reads an expression from `start` to its end: a top-level comma, an
// unmatched closing bracket, or the end of the line for an unbracketed
// assignment. Strings and nested brackets are skipped.
function readExpression(text, start) {
  let depth = 0,
    quote = null;
  for (let index = start; index < text.length; index += 1) {
    const character = text[index];
    if (quote) {
      if (character === "\\") index += 1;
      else if (character === quote) quote = null;
      continue;
    }
    if (character === '"' || character === "'" || character === "`") quote = character;
    else if ("([{".includes(character)) depth += 1;
    else if (")]}".includes(character)) {
      if (depth === 0) return text.slice(start, index);
      depth -= 1;
    } else if (depth === 0 && (character === "," || character === ";" || character === "\n")) return text.slice(start, index);
  }
  return text.slice(start);
}

const NO_NAME_EMITTERS = new Set(["self", "this", "cls"]);
// The emitting object's name: an element id it is looked up by with a
// literal, else the last name of a plain dotted name. A call or an indexed
// expression without a literal id ("$(id)", "list[i]") names no element, and
// self/this/cls alone have none.
function emitterName(emitter) {
  if (!emitter) return null;
  const id = /(?:getElementById|\$)\(\s*["'`]#?([\w-]+)["'`]\s*\)$|querySelector\(\s*["'`]#([\w-]+)["'`]\s*\)$/.exec(emitter);
  if (id) return id[1] || id[2];
  const plain = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/.test(emitter);
  if (!plain) return null;
  const last = emitter.split(".").at(-1);
  return NO_NAME_EMITTERS.has(last) || NO_NAME_EMITTERS.has(emitter) ? null : last;
}

function tagId(text, index) {
  const open = text.lastIndexOf("<", index),
    close = text.indexOf(">", index);
  if (open < 0) return null;
  const tag = text.slice(open, close < 0 ? text.length : close);
  return /\sid\s*=\s*["'{]\s*["']?([\w-]+)/.exec(tag)?.[1] || null;
}

function assignedName(text, index) {
  const start = text.lastIndexOf("\n", index) + 1;
  return /^\s*(?:(?:self|this)\.)?([A-Za-z_$][\w$]*)\s*=[^=]/.exec(text.slice(start, index))?.[1] || null;
}

// A target that names its handler: a name, self./this. member, a bound
// method, or a plain call of one name. Inline functions name none.
function handlerNameOf(target) {
  const text = target.trim().replace(/;$/, "").trim();
  if (/^(?:lambda\b|function\b|async\b|\(|[A-Za-z_$][\w$]*\s*=>)/.test(text)) return null;
  return (
    /^(?:(?:this|self|cls)\.)?([A-Za-z_$][\w$]*)$/.exec(text)?.[1] ||
    /^(?:this\.)?([A-Za-z_$][\w$]*)\.bind\(\s*this\s*\)$/.exec(text)?.[1] ||
    /^(?:(?:this|self)\.)?([A-Za-z_$][\w$]*)\s*\([^()]*\)$/.exec(text)?.[1] ||
    null
  );
}

function transformEvent(event, transforms = []) {
  let value = event;
  for (const step of transforms) {
    if (step === "소문자") value = value.toLowerCase();
    else if (step === "첫 글자 소문자") value = value.charAt(0).toLowerCase() + value.slice(1);
    else if (step?.떼기) value = value.replace(new RegExp(step.떼기, "g"), "");
  }
  return value;
}

// Effective rules: built-ins with project overrides, plus project pattern
// rules (tool, cli) and the UI binding pattern table (built-in entries, then
// project entries; a project entry with the same 이름 replaces a built-in).
export function effectiveEntryRules(projectRules) {
  const rules = BUILT_IN_ENTRY_RULES.map((rule) => ({ ...rule, 출처: "기본" }));
  const patterns = [];
  const ui = new Map(BUILT_IN_UI_PATTERNS.map((entry) => [entry.이름, { ...entry, 출처: "기본" }]));
  // Files that carry a started-directly sign, one 기능 per file (G2 part B).
  // Without 처리 the kind's handling applies, decided when the 기능 is made.
  const started = [];
  for (const rule of projectRules?.rules || []) {
    if (rule["실행 표시"] === true) {
      started.push({
        종류: rule["종류"],
        ...(rule["처리"] ? { 처리: rule["처리"] } : {}),
        판단: true,
        설명: rule["설명"] || "",
        "실행 표시": true,
        ...(rule["폴더"] ? { 폴더: rule["폴더"].map((item) => item.replace(/\/$/, "")) } : {}),
        출처: "프로젝트",
      });
      continue;
    }
    if (rule["종류"] === "프론트" && (rule["모양"] !== undefined || rule["메서드"] !== undefined)) {
      const { 종류, ...entry } = rule;
      ui.set(rule["이름"], { 판단: true, ...entry, 출처: "프로젝트" });
      continue;
    }
    if (rule["패턴"] !== undefined) {
      patterns.push({
        종류: rule["종류"],
        처리: rule["처리"] || rules.find((item) => item.종류 === rule["종류"]).처리,
        판단: true,
        설명: rule["설명"] || "",
        파일: [...rule["파일"]],
        패턴: rule["패턴"],
        "처리 코드": rule["처리 코드"] || "줄을 감싼 코드",
        ...(rule["분기"] ? { 분기: true } : {}),
        ...(rule["입구"] ? { 입구: [...rule["입구"]] } : {}),
        출처: "프로젝트",
      });
      continue;
    }
    const base = rules.find((item) => item.종류 === rule["종류"]);
    if (rule["처리"]) base.처리 = rule["처리"];
    if (rule["설명"]) base.설명 = rule["설명"];
    // A kind-only rule's 입구 applies to every 기능 of that kind.
    if (rule["입구"]) base.입구 = [...new Set([...(base.입구 || []), ...rule["입구"]])];
    base.출처 = "기본 + 프로젝트";
  }
  const markers = [...BUILT_IN_UI_MARKERS, ...(projectRules?.["화면 코드 표시"] || []).map((entry) => ({ ...entry, 출처: "프로젝트" }))];
  return { rules, patterns, started, uiPatterns: [...ui.values()], uiMarkers: markers, uiFiles: [...(projectRules?.["화면 파일"] || [])] };
}

// One mechanism for every UI binding pattern: reads each table entry against
// the files it names. Returns wiring found, per file, for the gap list.
function extractUiBindings({ root, files, code, uiPatterns, addFunction }) {
  const notTaken = [];
  const callbacks = [];
  const wired = new Set();
  // A file's text: the scan's copy for an analysed file, else read now.
  const textOf = (relative) => code.analyses.get(relative)?.text ?? readText(root, relative);
  // Code only: comments and string contents blanked by the lexer mask, so a
  // file sign or a wiring written in a comment or a string does not count.
  // An analysed file reuses the scan's mask and view; any other file's are
  // made for that file and dropped when it is done (4.8).
  const sharedAnalysis = (relative, text) => {
    const analysis = code.analyses.get(relative);
    const kind = codeMaskKind(path.posix.extname(relative).toLowerCase());
    return analysis && kind === (analysis.language === "python" ? "python" : "javascript") && analysis.text === text ? analysis : null;
  };
  // A file whose mask is not trusted (the lexer ended inside a string,
  // template or comment) falls back to the line-local check for 코드만 and
  // to its raw text for file signs; it is named in the limits block.
  const untrustedMask = new Set();
  const viewOf = (relative, text, own) => {
    const analysis = sharedAnalysis(relative, text);
    const mask = own.mask ?? (own.mask = analysis ? maskOfAnalysis(analysis) : codeMask(text, codeMaskKind(path.posix.extname(relative).toLowerCase())));
    if (!mask.trusted) {
      untrustedMask.add(relative);
      return text;
    }
    if (own.view === undefined) {
      if (analysis) own.view = viewOfAnalysis(analysis, "code");
      else {
        let view = "";
        for (let index = 0; index < text.length; index += 1) view += mask[index] || text[index] === "\n" ? text[index] : " ";
        own.view = view;
      }
    }
    return own.view;
  };
  const unnamed = new Map();
  const nextUnnamed = (key) => {
    const value = (unnamed.get(key) || 0) + 1;
    unnamed.set(key, value);
    return `요소#${value}`;
  };
  const componentAt = (relative, line) => {
    const analysis = code.analyses.get(relative);
    const stem = path.posix.basename(relative).replace(/\.[^.]+$/, "");
    if (!analysis) return { name: stem, qualified: null };
    // A member of an object literal (<binding>.<member>, no declaration of that
    // binding) is not a component: the 프론트 ID stays what it was before members
    // were declarations. A class method never is either (its class comes first).
    const declared = new Set(analysis.symbols.map((symbol) => symbol.qualifiedName));
    const holding = analysis.symbols.filter(
      (symbol) => symbol.line <= line && line <= (symbol.endLine ?? symbol.line) && !(symbol.scopePath && !declared.has(symbol.scopePath)),
    );
    const innermost = (kinds) =>
      holding.filter((symbol) => kinds.includes(symbol.kind)).sort((a, b) => (a.endLine ?? a.line) - a.line - ((b.endLine ?? b.line) - b.line))[0] || null;
    const owner = innermost(["class"]) || innermost(["function", "binding"]);
    return owner ? { name: owner.qualifiedName, qualified: owner.qualifiedName, isClass: owner.kind === "class" } : { name: stem, qualified: null };
  };
  const resolve = (relative, component, name, target) => {
    if (name) {
      if (component.qualified) {
        const member = code.unique(relative, `${component.qualified}.${name}`);
        if (member) return member.id;
      }
      return code.unique(relative, name)?.id || null;
    }
    const called = [...new Set([...target.matchAll(/(?:\b(?:self|this)\.)?\b([A-Za-z_$][\w$]*)\s*\(/g)].map((item) => item[1]))];
    const resolved = [
      ...new Set(
        called
          .map((callee) => (component.qualified && code.unique(relative, `${component.qualified}.${callee}`)?.id) || code.unique(relative, callee)?.id)
          .filter(Boolean),
      ),
    ];
    return resolved.length === 1 ? resolved[0] : null;
  };
  // Patterns compiled once. Files are read one at a time and their text,
  // mask and view are dropped when the file is done; the effects of each
  // match are applied afterwards pattern by pattern, in the order of before.
  const compiled = uiPatterns.map((entry) => ({
    extensions: new Set(entry["확장자"].map((item) => item.toLowerCase())),
    marker: entry["파일 표시"] ? new RegExp(entry["파일 표시"], "m") : null,
    method: entry["메서드"] !== undefined ? new RegExp(entry["메서드"]) : null,
    shape: entry["메서드"] === undefined ? new RegExp(entry["모양"], "gmd") : null,
  }));
  const deferred = uiPatterns.map(() => []);
  // A string cut from a file's text can keep the whole text alive: kept values are copies.
  const fresh = (value) => (typeof value === "string" ? JSON.parse(JSON.stringify(value)) : value);
  for (const relative of files) {
    const extension = path.posix.extname(relative).toLowerCase();
    if (!compiled.some((item) => item.extensions.has(extension))) continue;
    const text = textOf(relative);
    if (text === null) continue;
    const own = {};
    const masked = () => viewOf(relative, text, own);
    const inCode = (start) => {
      const mask = own.mask ?? (masked(), own.mask);
      if (mask.trusted) return Boolean(mask[start]);
      untrustedMask.add(relative);
      return startsInCodeOnLine(text, start, relative.endsWith(".py"));
    };
    for (const [index, entry] of uiPatterns.entries()) {
      if (!compiled[index].extensions.has(extension)) continue;
      // Records only: a closure here would keep the file's text alive.
      const later = (kind, value) => deferred[index].push([kind, value]);
      const blank = masked();
      if (compiled[index].marker && !compiled[index].marker.test(blank)) continue;
      const stem = relative.replace(/\.[^./]+$/, "");
      if (entry["메서드"] !== undefined) {
        const analysis = code.analyses.get(relative);
        if (!analysis) continue;
        const expression = compiled[index].method;
        for (const symbol of analysis.symbols) {
          const owner = symbol.kind === "function" && analysis.symbols.find((item) => item.kind === "class" && item.qualifiedName === symbol.scopePath);
          const match = owner && expression.exec(symbol.name);
          if (!match) continue;
          const event = transformEvent(match.groups?.event ?? symbol.name, entry["이벤트 바꾸기"]);
          later("wired", relative);
          later("function", {
            id: `fe/${stem}/${owner.qualifiedName}@${fresh(event)}:${symbol.name}`,
            kind: "프론트",
            position: { path: relative, line: symbol.line },
            handler: symbolId(relative, symbol),
            rule: entry,
          });
        }
        continue;
      }
      const expression = compiled[index].shape;
      const user = new Set(entry["유저 조작"] || []),
        notUser = new Set(entry["유저 조작 아님"] || []),
        selfRun = new Set(entry["스스로 도는"] || []),
        known = entry["그 밖의 이벤트"] ? new Set(entry["그 밖의 이벤트"]) : null;
      for (const match of text.matchAll(expression)) {
        const start = match.index || 0;
        if (entry["코드만"] && !inCode(start)) continue;
        const groups = match.groups || {};
        const rawEvent = groups.event ?? entry["이벤트 고정"];
        if (!rawEvent) continue;
        const event = transformEvent(rawEvent, entry["이벤트 바꾸기"]);
        const targetStart = match.indices?.groups?.target?.[0] ?? start + match[0].length;
        const target = (entry["대상 읽기"] === "식" ? readExpression(text, targetStart) : (groups.target ?? "")).trim();
        const line = lineOf(text, start);
        const component = componentAt(relative, line);
        const name = handlerNameOf(target);
        const handler = resolve(relative, component, name, target);
        const role = selfRun.has(event) ? "effect" : (user.has("*") && !notUser.has(event)) || user.has(event) ? "user" : "other";
        // An entry that lists its other known events treats any other name as
        // not a wiring at all ("state.online = true" is not an event).
        // Nor does it make the file one a rule read.
        if (role === "other" && known && !known.has(event)) continue;
        later("wired", relative);
        if (role === "other") {
          later("notTaken", {
            path: relative,
            line,
            pattern: entry.이름,
            component: component.name,
            emitter: fresh(groups.emitter || null),
            event: fresh(event),
            target: fresh(target.replace(/\s+/g, " ").slice(0, 120)),
          });
          if (handler) later("callback", { from: enclosingCode(code, relative, line) || relative, to: handler, file: relative, line });
          continue;
        }
        let shown = name;
        if (!shown)
          for (const source of entry["요소 이름"] || []) {
            shown =
              source === "보내는 쪽"
                ? emitterName(groups.emitter)
                : source === "같은 태그 id"
                  ? tagId(text, targetStart)
                  : source === "줄 앞 대입"
                    ? assignedName(text, start)
                    : null;
            if (shown) break;
          }
        shown ||= nextUnnamed(`${relative}\0${component.name}`);
        later("function", {
          id: `fe/${stem}/${component.name}@${role === "effect" ? "effect" : fresh(event)}:${fresh(shown)}`,
          kind: "프론트",
          position: { path: relative, line },
          handler,
          handlerReason: name ? `${fresh(name)}의 정의를 찾지 못함` : "대상이 이름이 아닌 식이고, 그 안에서 처리 코드를 하나로 정하지 못함",
          rule: entry,
        });
      }
    }
  }
  const apply = {
    wired: (value) => wired.add(value),
    function: addFunction,
    notTaken: (value) => notTaken.push(value),
    callback: (value) => callbacks.push(value),
  };
  for (const list of deferred) for (const [kind, value] of list) apply[kind](value);
  // For the later stage (UI files no pattern read): fresh per call, nothing kept.
  return { notTaken, callbacks, wired, textOf, masked: (relative, text) => viewOf(relative, text, {}), untrustedMask: [...untrustedMask].sort() };
}

// Finds 기능 (entry points) and links each to the code that receives it.
export function extractProductGraphCode({ sourceRoot, projectRules = null }) {
  const previous = readLog;
  const previousCount = maskCount;
  readLog = new Map();
  maskCount = 0;
  try {
    const result = extractWithReadLog({ sourceRoot, projectRules });
    return { ...result, readFiles: readLog, codeMasks: { computed: maskCount, codeFiles: result.codeFiles } };
  } finally {
    readLog = previous;
    maskCount = previousCount;
  }
}

function extractWithReadLog({ sourceRoot, projectRules }) {
  const root = path.resolve(sourceRoot);
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) fail("PRODUCT_GRAPH_SOURCE_ROOT_MISSING");
  const excludes = (projectRules?.source?.["제외"] || []).map((item) => item.replace(/\/$/, ""));
  const included = (projectRules?.source?.["포함"] || []).map((item) => item.replace(/\/$/, ""));
  const skipped = new Map();
  const { rules, patterns, started, uiPatterns, uiMarkers, uiFiles } = effectiveEntryRules(projectRules);
  const selection = selectSource(walkSource(root, excludes, skipped), {
    named: [...patterns.flatMap((rule) => rule.파일 || []), ...uiFiles, ...rules.flatMap((rule) => (rule.입구 || []).map((id) => id.split("#")[0]))],
    uiExtensions: new Set([...uiPatterns, ...uiMarkers].flatMap((entry) => entry["확장자"] || []).map((item) => item.toLowerCase())),
    included,
  });
  const files = selection.files;
  const code = buildCodeLayer(root, files, excludes, projectRules?.["내장 이름"] ?? null);
  const handling = Object.fromEntries(rules.map((rule) => [rule.종류, rule.처리]));
  const functions = new Map();
  const outOfScope = [];
  const unresolvedHandlers = [];
  const ruleIssues = [];
  const extraCodeNodes = new Map();
  // 입구: (기능, 코드 ID, rule) as rules ask for them; checked once every 기능 is known.
  const entryRequests = [];
  const entryFiles = files.filter((relative) => classifySourcePath(relative, path.posix.extname(relative).toLowerCase()) !== "test");

  const addFunction = ({ id, kind, oneLine, position, handler, handlerReason, rule }) => {
    const ruleHandling = rule?.처리 || handling[kind];
    if (ruleHandling === "범위 밖") {
      outOfScope.push({ id, kind, position });
      return;
    }
    if (!functions.has(id))
      functions.set(id, { id, type: "기능", kind, oneLine: oneLine || "", handling: ruleHandling, positions: [], handlers: [], handlerAt: {}, entries: [] });
    const entry = functions.get(id);
    if (!entry.positions.some((item) => item.path === position.path && item.line === position.line)) entry.positions.push(position);
    if (ruleHandling === "경계로 둔다") return;
    for (const code of rule?.입구 || []) entryRequests.push({ id, code, rule });
    if (handler) {
      if (!entry.handlers.includes(handler)) {
        entry.handlers.push(handler);
        // The wiring site this handler came from, for the 기능→코드 edge.
        entry.handlerAt[handler] = position;
      }
    } else unresolvedHandlers.push({ id, position, reason: handlerReason || "처리 코드를 찾지 못함" });
  };
  const fileNode = (relative, kind = "file") => {
    if (code.analyses.has(relative)) return relative;
    if (!extraCodeNodes.has(relative)) {
      const text = readText(root, relative);
      extraCodeNodes.set(relative, { id: relative, type: "코드", kind, file: relative, lines: [1, text === null ? 1 : text.split("\n").length] });
    }
    return relative;
  };
  const fileSet = new Set(files);

  // hook: Claude Code / Codex hook configuration JSON.
  const manifestHooks = new Set();
  for (const manifest of entryFiles.filter((relative) => /(?:^|\/)\.(?:claude|codex)-plugin\/plugin\.json$/.test(relative))) {
    try {
      const value = JSON.parse(readText(root, manifest) || "null")?.hooks;
      const pluginRoot = path.posix.dirname(path.posix.dirname(manifest));
      for (const item of typeof value === "string" ? [value] : Array.isArray(value) ? value : [])
        if (typeof item === "string") manifestHooks.add(path.posix.normalize(path.posix.join(pluginRoot === "." ? "" : pluginRoot, item)).replace(/^\.\//, ""));
    } catch {}
  }
  const hookFiles = entryFiles.filter(
    (relative) =>
      /(?:^|\/)hooks\/[^/]+\.json$/.test(relative) ||
      /(?:^|\/)\.claude\/settings(?:\.local)?\.json$/.test(relative) ||
      /(?:^|\/)\.codex\/hooks\.json$/.test(relative) ||
      manifestHooks.has(relative),
  );
  for (const relative of hookFiles) {
    const text = readText(root, relative);
    let document;
    try {
      document = JSON.parse(text || "null");
    } catch {
      continue;
    }
    if (!document?.hooks || typeof document.hooks !== "object" || Array.isArray(document.hooks)) continue;
    // Script paths in a hook command are relative to the plugin or project
    // root: the folder above hooks/ for a plugin's hooks/*.json, the folder
    // above .claude/ or .codex/ for a project's settings. Both are two levels up.
    const base = path.posix.dirname(path.posix.dirname(relative));
    for (const [event, groups] of Object.entries(document.hooks).sort(([a], [b]) => compare(a, b))) {
      if (!/^[A-Z][A-Za-z]+$/.test(event) || !Array.isArray(groups)) continue;
      const index = text.indexOf(`"${event}"`);
      const position = { path: relative, line: index >= 0 ? lineOf(text, index) : 1 };
      const commands = groups
        .flatMap((group) => (Array.isArray(group?.hooks) ? group.hooks : []))
        .map((hook) => hook?.command)
        .filter((value) => typeof value === "string");
      const handlers = [],
        missingScripts = [];
      for (const command of commands) {
        const script = /(?:\$\{[A-Z_]+\}\/|\$[A-Z_]+\/)?((?:[\w.-]+\/)*[\w.-]+\.(?:mjs|cjs|js|ts|py|sh|ps1))/.exec(command)?.[1];
        const resolved = script ? path.posix.normalize(path.posix.join(base === "." ? "" : base, script)).replace(/^\.\//, "") : null;
        if (resolved && fileSet.has(resolved)) handlers.push(fileNode(resolved));
        else if (resolved) missingScripts.push(resolved);
      }
      const mcpTools = groups
        .flatMap((group) => (Array.isArray(group?.hooks) ? group.hooks : []))
        .filter((hook) => hook?.type === "mcp_tool" && typeof hook.tool === "string")
        .map((hook) => hook.tool);
      const reason = mcpTools.length
        ? `mcp_tool hook은 파일이 아니라 MCP tool ${[...new Set(mcpTools)].sort().join(", ")}을 부른다`
        : missingScripts.length
          ? `hook 명령이 가리키는 스크립트 파일이 없음: ${[...new Set(missingScripts)].sort().join(", ")}`
          : "hook 명령에 스크립트 파일이 적혀 있지 않음";
      if (!handlers.length) addFunction({ id: `hook:${event}`, kind: "hook", position, handlerReason: reason });
      for (const handler of handlers) addFunction({ id: `hook:${event}`, kind: "hook", position, handler });
    }
  }

  // command: slash command files and user-invocable skills.
  for (const relative of entryFiles) {
    let name = null;
    if (/(?:^|\/)commands\/[^/]+\.md$/.test(relative) || /(?:^|\/)\.claude\/commands\/.+\.md$/.test(relative)) name = path.posix.basename(relative, ".md");
    else if (/(?:^|\/)skills\/[^/]+\/SKILL\.md$/.test(relative)) {
      const fields = frontmatter(readText(root, relative) || "");
      if (fields["user-invocable"] === "false") continue;
      name = fields.name || path.posix.basename(path.posix.dirname(relative));
    }
    if (name) addFunction({ id: `command:${name}`, kind: "command", position: { path: relative, line: 1 }, handler: fileNode(relative) });
  }

  // cli: package.json bin and pyproject.toml scripts.
  for (const relative of entryFiles.filter((item) => path.posix.basename(item) === "package.json")) {
    let document;
    try {
      document = JSON.parse(readText(root, relative) || "null");
    } catch {
      continue;
    }
    const base = path.posix.dirname(relative);
    const bin = typeof document?.bin === "string" ? { [String(document.name || "").replace(/^@[^/]+\//, "")]: document.bin } : document?.bin;
    if (!bin || typeof bin !== "object") continue;
    const text = readText(root, relative);
    for (const [name, target] of Object.entries(bin).sort(([a], [b]) => compare(a, b))) {
      if (!name || typeof target !== "string") continue;
      const resolved = path.posix.normalize(path.posix.join(base === "." ? "" : base, target)).replace(/^\.\//, "");
      const index = text.indexOf(`"${name}"`);
      addFunction({
        id: `cli:${name}`,
        kind: "cli",
        position: { path: relative, line: index >= 0 ? lineOf(text, index) : 1 },
        handler: fileSet.has(resolved) ? fileNode(resolved) : null,
        handlerReason: "bin이 가리키는 파일이 없음",
      });
    }
  }
  for (const relative of entryFiles.filter((item) => path.posix.basename(item) === "pyproject.toml")) {
    const text = readText(root, relative) || "";
    const base = path.posix.dirname(relative);
    let inScripts = false;
    text.split(/\r?\n/).forEach((line, index) => {
      const header = /^\s*\[([^\]]+)\]\s*$/.exec(line);
      if (header) {
        inScripts = ["project.scripts", "project.gui-scripts"].includes(header[1].trim());
        return;
      }
      const entry = inScripts && /^\s*["']?([\w.-]+)["']?\s*=\s*["']([\w.]+)(?::([\w.]+))?["']/.exec(line);
      if (!entry) return;
      const module = entry[2].split(".").join("/");
      const candidates = [`${module}.py`, `${module}/__init__.py`, `src/${module}.py`, `src/${module}/__init__.py`].map((item) =>
        path.posix.normalize(path.posix.join(base === "." ? "" : base, item)),
      );
      const file = candidates.find((item) => code.analyses.has(item));
      const handler = file ? (entry[3] ? code.unique(file, entry[3])?.id || null : file) : null;
      addFunction({
        id: `cli:${entry[1]}`,
        kind: "cli",
        position: { path: relative, line: index + 1 },
        handler,
        handlerReason: file ? `${entry[3]} 함수를 찾지 못함` : `${entry[2]} 모듈 파일을 찾지 못함`,
      });
    });
  }

  // tool / cli by project pattern rules.
  const rowsOf = new Map();
  // The files each 기능 id's pattern matches came from (table rows apart):
  // an id matched in more than one file is listed (G2 part C).
  const patternFilesOf = new Map();
  const branchMatches = [];
  const partlyResolved = [];
  for (const rule of patterns) {
    for (const relative of rule.파일) {
      if (!fileSet.has(relative)) {
        ruleIssues.push({ 종류: rule.종류, path: relative, reason: "규칙이 가리키는 파일이 없음" });
        continue;
      }
      const text = readText(root, relative) || "";
      const expression = new RegExp(rule.패턴, "gm");
      for (const match of text.matchAll(expression)) {
        const name = match.slice(1).find((value) => typeof value === "string" && value);
        if (!name) continue;
        const line = lineOf(text, match.index || 0);
        const id = `${rule.종류}:${name}`;
        const position = { path: relative, line };
        if (rule["처리 코드"] === "항목") {
          const row = readTableRow(code, relative, text, match.index || 0);
          if (!rowsOf.has(id)) rowsOf.set(id, new Map());
          rowsOf.get(id).set(`${relative}:${row.start}`, position);
          if (row.targets.length) for (const handler of row.targets) addFunction({ id, kind: rule.종류, position, handler, rule });
          else addFunction({ id, kind: rule.종류, position, handlerReason: row.reason, rule });
          if (row.partial) partlyResolved.push({ id, position, reason: `일부만 풀림: ${row.partial}` });
          continue;
        }
        if (!patternFilesOf.has(id)) patternFilesOf.set(id, []);
        patternFilesOf.get(id).push(position);
        const handler = rule["처리 코드"] === "파일" ? fileNode(relative) : enclosingCode(code, relative, line) || fileNode(relative);
        // 분기 (2.9): the 기능 of this rule that share one function differ by a branch.
        if (rule.분기 && rule["처리 코드"] === "줄을 감싼 코드" && handler !== relative)
          branchMatches.push({ rule, id, handler, relative, index: match.index || 0, line });
        addFunction({ id, kind: rule.종류, position, handler, rule });
      }
    }
  }

  const branches = branchRanges(code, branchMatches);
  for (const item of branches.ranges) {
    const entry = functions.get(item.id);
    if (entry) (entry.handlerRanges ??= {})[item.handler] = item.ranges;
  }
  // 프론트: every UI binding pattern of the table, by one mechanism.
  const ui = extractUiBindings({ root, files: entryFiles, code, uiPatterns, addFunction });
  for (const callback of ui.callbacks) {
    const key = `${callback.from}\0${callback.to}\0callback`;
    if (!code.references.has(key))
      code.references.set(key, { type: "callback", from: callback.from, to: callback.to, source: { path: callback.file, line: callback.line }, count: 0 });
    code.references.get(key).count += 1;
    (code.references.get(key).allLines ??= new Set()).add(callback.line);
  }
  // 실행 표시 (G2): the signs that a read code file or a manifest declares the
  // file to be started directly, read once from text. Part B rules take the
  // files with a sign after every other rule has run, so "already some 기능's
  // 처리 코드" does not depend on where a rule stands in the table.
  const startedSigns = readStartedDirectlySigns({
    code,
    manifests: entryFiles,
    readText: (relative) => readText(root, relative),
    maskOf: maskOfAnalysis,
    strictView: (analysis) => viewOfAnalysis(analysis, "strict"),
    topLevel: (relative, line) => enclosingCode(code, relative, line) === relative,
  });
  const takenByStarted = new Set();
  const handledNow = new Set([...functions.values()].flatMap((entry) => entry.handlers));
  for (const rule of started) {
    const inFolders = (file) => !rule.폴더 || rule.폴더.some((folder) => file.startsWith(`${folder}/`));
    const candidates = [...startedSigns.keys()].filter(inFolders).sort(compare);
    if (!candidates.length) {
      ruleIssues.push({ 종류: rule.종류, path: rule.폴더 ? rule.폴더.join(", ") : "(소스 루트 전체)", reason: "실행 표시가 있는 파일이 없음" });
      continue;
    }
    for (const file of candidates) {
      // A file some 기능 already has as 처리 코드 (another rule, or an
      // earlier 실행 표시 rule) gets no second 기능.
      if (handledNow.has(file)) continue;
      const id = `${rule.종류}:${file}`;
      if (functions.has(id)) {
        ruleIssues.push({ 종류: rule.종류, path: file, reason: `같은 ID의 기능 ${id}이 다른 규칙에서 이미 나와 합치지 않음` });
        continue;
      }
      const signs = startedSigns.get(file);
      const own = signs.find((item) => item.path === file) || signs[0];
      addFunction({ id, kind: rule.종류, position: { path: own.path, line: own.line }, handler: fileNode(file), rule });
      handledNow.add(file);
      takenByStarted.add(file);
    }
  }
  // framework-invoked: a file run by its path, and a bare import.
  const runByPath = pathReferences(code);
  for (const site of runByPath.sites) {
    const key = `${site.from}\0${site.to}\0framework-invoked`;
    if (!code.references.has(key))
      code.references.set(key, { type: "framework-invoked", from: site.from, to: site.to, source: { path: site.path, line: site.line }, count: 0 });
    code.references.get(key).count += 1;
    (code.references.get(key).allLines ??= new Set()).add(site.line);
  }
  // callback: a function or class used as a value (2.3).
  const values = valueUses(code);
  for (const site of values.sites) {
    const key = `${site.from}\0${site.to}\0callback`;
    if (!code.references.has(key))
      code.references.set(key, { type: "callback", from: site.from, to: site.to, source: { path: site.path, line: site.line }, count: 0 });
    code.references.get(key).count += 1;
    (code.references.get(key).allLines ??= new Set()).add(site.line);
  }
  // Connections written by hand (2.4): judged references and boundaries.
  const handWritten = handWrittenConnections({
    code,
    rules: projectRules?.["손으로 적는 연결"] || [],
    codeIds: new Set([...code.nodes, ...extraCodeNodes.values()].map((node) => node.id)),
  });
  for (const site of handWritten.sites) {
    const key = `${site.from}\0${site.to}\0${site.type}`;
    // A reference the scan already has stays the scan's (not judgement).
    if (!code.references.has(key))
      code.references.set(key, {
        type: site.type,
        from: site.from,
        to: site.to,
        source: { path: site.path, line: site.line },
        count: 0,
        judgement: true,
        ...(site.설명 ? { 설명: site.설명 } : {}),
      });
    code.references.get(key).count += 1;
    (code.references.get(key).allLines ??= new Set()).add(site.line);
  }
  ruleIssues.push(...handWritten.issues);
  // 데이터, 외부 연결, DB (2.8).
  const outside = outsideLayer({
    code,
    root,
    files: entryFiles,
    rules: projectRules?.["바깥"] || [],
    codeIds: new Set([...code.nodes, ...extraCodeNodes.values()].map((node) => node.id)),
  });
  for (const item of outside.references) {
    const key = `${item.from}\0${item.to}\0${item.type}`;
    if (!code.references.has(key))
      code.references.set(key, {
        type: item.type,
        from: item.from,
        to: item.to,
        source: { path: item.path, line: item.line },
        count: 0,
        ...(item.judgement ? { judgement: true } : {}),
      });
    code.references.get(key).count += 1;
    (code.references.get(key).allLines ??= new Set()).add(item.line);
  }
  ruleIssues.push(...outside.issues);
  // Files that look like UI code but no pattern read: a gap, not zero 기능.
  const uiWithoutRule = [];
  const namedUiFiles = new Set(uiFiles);
  for (const relative of entryFiles) {
    if (ui.wired.has(relative)) continue;
    const extension = path.posix.extname(relative).toLowerCase();
    let sign = namedUiFiles.has(relative) ? "호출 방식 표의 화면 파일" : null;
    // Read and blanked once for this file, then dropped (4.8).
    let text, view;
    if (!sign)
      for (const marker of uiMarkers) {
        if (!marker["확장자"].map((item) => item.toLowerCase()).includes(extension)) continue;
        if (text === undefined) text = ui.textOf(relative);
        if (text !== null && view === undefined) view = ui.masked(relative, text);
        if (text !== null && new RegExp(marker["표시"], "m").test(view)) {
          sign = marker["이름"];
          break;
        }
      }
    if (sign) uiWithoutRule.push({ path: relative, sign });
  }

  const codeNodes = [...code.nodes, ...extraCodeNodes.values()].sort((a, b) => compare(a.id, b.id));
  // 입구 of kind-only rules: every 기능 of that kind that is followed.
  for (const rule of rules)
    for (const code of rule.입구 || [])
      for (const entry of functions.values()) if (entry.kind === rule.종류 && entry.handling === "따라간다") entryRequests.push({ id: entry.id, code, rule });
  const codeIdSet = new Set(codeNodes.map((node) => node.id));
  const entryIssues = new Map();
  for (const request of entryRequests) {
    const entry = functions.get(request.id);
    if (!codeIdSet.has(request.code)) {
      const key = `${request.rule.종류}\0${request.code}`;
      if (!entryIssues.has(key))
        entryIssues.set(
          key,
          withRenamed({ 종류: request.rule.종류, path: request.code, 입구: request.code, reason: "규칙이 가리키는 코드가 없음" }, request.code, codeIdSet),
        );
      continue;
    }
    // Code that is already this 기능's 처리 코드 keeps that role.
    if (!entry.handlers.includes(request.code) && !entry.entries.includes(request.code)) entry.entries.push(request.code);
  }
  ruleIssues.push(...[...entryIssues.values()].sort((a, b) => compare(a.종류, b.종류) || compare(a.path, b.path)));
  const functionNodes = [...functions.values()]
    .map((entry) => ({
      ...entry,
      positions: entry.positions.sort((a, b) => compare(a.path, b.path) || a.line - b.line),
      handlers: entry.handlers.sort(),
      entries: entry.entries.filter((code) => !entry.handlers.includes(code)).sort(),
      ...(entry.handlerRanges ? { handlerRanges: entry.handlerRanges } : {}),
    }))
    .sort((a, b) => compare(a.id, b.id));
  assertUniqueIds([...codeNodes, ...functionNodes]);
  const reach = reachClosure(code, functionNodes);
  const declarations = new Set();
  for (const analysis of code.analyses.values()) for (const symbol of analysis.symbols) declarations.add(symbol.id);
  return {
    rules: {
      기본과프로젝트: rules,
      패턴: patterns,
      "UI 연결 패턴": uiPatterns,
      "화면 코드 표시": uiMarkers,
      "화면 파일": uiFiles,
      // Only a table that has such a rule shows it (G2 part B).
      ...(started.length ? { "실행 표시": started } : {}),
    },
    codeNodes,
    functionNodes,
    references: [...code.references.values()].sort((a, b) => compare(a.from, b.from) || compare(a.to, b.to) || compare(a.type, b.type)),
    referenceSummary: code.referenceSummary,
    resolvedByRule: code.resolvedByRule,
    // 기능 found in more than one table row: kept with every row's handlers
    // and listed, so a pattern that also matches a mention shows up.
    multiRowFunctions: [...rowsOf.entries()]
      .filter(([, rows]) => rows.size > 1)
      .map(([id, rows]) => ({ id, positions: [...rows.values()].sort((a, b) => compare(a.path, b.path) || a.line - b.line) }))
      .sort((a, b) => compare(a.id, b.id)),
    // 기능 whose pattern matches (table rows apart, from any rule) came from
    // more than one file: one id, every match's 처리 코드 (G2 part C).
    multiFileFunctions: [...patternFilesOf.entries()]
      .filter(([, positions]) => new Set(positions.map((item) => item.path)).size > 1)
      .map(([id, positions]) => ({ id, positions: positions.sort((a, b) => compare(a.path, b.path) || a.line - b.line) }))
      .sort((a, b) => compare(a.id, b.id)),
    tableRowRules: patterns.filter((rule) => rule["처리 코드"] === "항목").length,
    partlyResolvedRows: partlyResolved.sort((a, b) => compare(a.id, b.id) || compare(a.position.path, b.position.path) || a.position.line - b.position.line),
    unresolvedHandlers: unresolvedHandlers.sort(
      (a, b) => compare(a.id, b.id) || compare(a.position.path, b.position.path) || a.position.line - b.position.line,
    ),
    untrustedMaskFiles: ui.untrustedMask,
    rangeFallbackFiles: code.rangeFallbackFiles,
    runByPath: { sites: runByPath.sites, ambiguous: runByPath.ambiguous },
    // 분기 (2.9): the handlers whose references record every line, and the
    // matches whose branch block could not be delimited.
    branchHandlers: [...new Set(branches.ranges.map((item) => item.handler))].sort(),
    branchUndelimited: branches.undelimited,
    valueUses: { sites: values.sites.length, plain: values.plain, members: values.members },
    outsideNodes: outside.nodes,
    outside: { lists: outside.lists, counts: outside.counts },
    notTakenBindings: ui.notTaken.sort((a, b) => compare(a.path, b.path) || a.line - b.line || compare(a.pattern, b.pattern)),
    uiWithoutRule: uiWithoutRule.sort((a, b) => compare(a.path, b.path)),
    outOfScope: outOfScope.sort((a, b) => compare(a.id, b.id)),
    ruleIssues,
    notLookedAt: notLookedAt(files, code, skipped),
    unreachedCode: unreachedCode(code, functionNodes, extraCodeNodes, reach),
    // Files with a 실행 표시 that no 기능 reaches (G2 part A): a report, kept
    // out of graph.json and every hash.
    startedDirectly: startedDirectlyList({
      signs: startedSigns,
      reached: reach.visited,
      edges: reach.edges,
      constructors: reach.constructors,
      declarations,
      taken: takenByStarted,
      takenRules: started.length,
    }),
    scannedFiles: files.length,
    // Size (4.3a, 4.4): files to read, the data-like folders left out, those
    // source.포함 kept, and the limits.
    sourceSize: {
      filesToRead: selection.toRead,
      limits: activeLimits,
      leftOut: selection.leftOut,
      included: selection.included,
    },
    codeFiles: code.analyses.size,
    excludes: [...excludes].sort(),
  };
}

// The two shapes of framework-invoked this reading sees (2.2). A string or
// template literal in code (by the code mask: inside a literal, not a
// comment) whose text ends with a path that names exactly one scanned code
// file: the full relative path, or a suffix of it that starts at a "/", and
// that is handed to a call that runs or loads it (runSite; narrowed from
// "any literal" after a sample of Lode's own source found half of those were
// mentions: lists, existence checks, reads and writes). Two candidate files
// give no reference and one count. Import and export specifiers (and
// require) are not read here, and a file never refers to itself. And a
// JavaScript or TypeScript import "<relative path>" with no bindings. Each
// gives a reference from the enclosing declaration (or the file) to that
// file's node; every site is kept for the check list.
// The extensions of CODE_LANGUAGES. Looked for from the start of a run of path
// characters only: from each of them, a long string takes the square of its length.
const RUN_PATH = /(?<![\w@.\-/])[\w@.\-/]*\.(?:js|mjs|cjs|jsx|ts|tsx|mts|py)$/;
const SPECIFIER_BEFORE = /(?:\bfrom|\bimport|\bimport\s*\(|\brequire\s*\(|\bexport\s*\*)\s*$/;
const BARE_IMPORT_BEFORE = /(?:^|[;{}\n])\s*import\s*$/;

function literalSpans(text, mask, python) {
  const spans = [];
  for (let index = 0; index < text.length; index += 1) {
    if (mask[index] !== 0 || text[index] === "\n") continue;
    let end = index;
    while (end < text.length && mask[end] === 0 && text[end] !== "\n") end += 1;
    // A literal may run over lines (template, triple quote): continue through
    // newlines that are inside it (a newline is code only between runs).
    while (end < text.length && text[end] === "\n" && mask[end] === 0) {
      end += 1;
      while (end < text.length && mask[end] === 0 && text[end] !== "\n") end += 1;
    }
    const first = text[index];
    const comment = python ? first === "#" : first === "/" && (text[index + 1] === "/" || text[index + 1] === "*");
    const regex = !python && first === "/" && !comment;
    if (!comment && !regex && ['"', "'", "`", "}"].includes(first)) {
      let body = text.slice(index, end);
      const triple = python && (body.startsWith('"""') || body.startsWith("'''"));
      body = body.slice(triple ? 3 : 1);
      if (triple && (body.endsWith('"""') || body.endsWith("'''"))) body = body.slice(0, -3);
      else if (body.endsWith(first === "}" ? "`" : first)) body = body.slice(0, -1);
      spans.push({ start: index, body });
    }
    index = end;
  }
  return spans;
}

// The 1-based line of an index, from a file's line starts.
function lineOfStarts(starts, index) {
  let low = 0,
    high = starts.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >>> 1;
    if (starts[middle] <= index) low = middle;
    else high = middle - 1;
  }
  return low + 1;
}

// What runs or loads a file given its path (2.2, narrowed after the sample):
// a dynamic import, a process start, a worker, or any call that also hands
// over the language's own executable. Calls that only build a path (join,
// resolve, URL) are looked through, as are arrays and objects.
const RUN_CALLEES = Object.freeze({
  javascript: new Set(["import", "spawn", "spawnSync", "fork", "exec", "execSync", "execFile", "execFileSync", "Worker"]),
  python: new Set(["run", "Popen", "call", "check_call", "check_output", "system", "execv", "execvp", "execl", "execlp", "run_path", "run_module"]),
});
const PATH_BUILDERS = new Set(["join", "resolve", "normalize", "URL", "pathToFileURL", "fileURLToPath", "Path", "abspath", "realpath", "str", "fspath"]);
const OWN_EXECUTABLE = { javascript: /\bprocess\.execPath\b/, python: /\bsys\.executable\b/ };
const MAX_RUN_DEPTH = 6;

// Whether the literal at start sits in the arguments of a call that runs or
// loads a file. view is the file with comments and string contents blanked.
function runSite(view, start, python) {
  const language = python ? "python" : "javascript";
  let position = start - 1;
  for (let level = 0; level < MAX_RUN_DEPTH; level += 1) {
    // The nearest unmatched opening bracket before position, in this statement.
    let depth = 0;
    let open = -1;
    for (; position >= 0; position -= 1) {
      const character = view[position];
      if (character === ")" || character === "]" || character === "}") depth += 1;
      else if (character === "(" || character === "[" || character === "{") {
        if (depth === 0) {
          open = position;
          break;
        }
        depth -= 1;
      } else if (character === ";" && depth === 0) return false;
    }
    if (open < 0) return false;
    if (view[open] !== "(") {
      position = open - 1;
      continue;
    }
    const callee = /([A-Za-z_$][\w$]*)\s*$/.exec(view.slice(Math.max(0, open - 80), open))?.[1] || "";
    if (RUN_CALLEES[language].has(callee)) return true;
    // The call's own argument text, to its closing bracket.
    let close = open + 1;
    for (let inner = 0; close < view.length; close += 1) {
      const character = view[close];
      if (character === "(" || character === "[" || character === "{") inner += 1;
      else if (character === ")" || character === "]" || character === "}") {
        if (inner === 0) break;
        inner -= 1;
      }
    }
    if (OWN_EXECUTABLE[language].test(view.slice(open, close))) return true;
    if (!PATH_BUILDERS.has(callee)) return false;
    position = open - 1;
  }
  return false;
}

// A literal with whitespace is a command line (S3): its path counts only
// as the program itself or as the script after a language's own runner
// (node, python and the like, flags skipped). Otherwise it gives nothing.
const RUNNERS = new Set(["node", "nodejs", "deno", "bun", "tsx", "ts-node", "python", "python3", "py", "pypy", "pypy3"]);
function commandPath(body) {
  if (!/\s/.test(body.trim())) return body;
  const tokens = body.trim().split(/\s+/);
  const program = tokens[0].replace(/^["']|["']$/g, "");
  if (RUN_PATH.test(program)) return program;
  const runner = program
    .split(/[\\/]/)
    .pop()
    .replace(/\.exe$/i, "")
    .toLowerCase();
  if (!RUNNERS.has(runner)) return "";
  const script = tokens.slice(1).find((token) => !token.startsWith("-"));
  return script ? script.replace(/^["']|["']$/g, "") : "";
}

function pathReferences(code) {
  const files = [...code.analyses.keys()].sort();
  const sites = [];
  let ambiguous = 0;
  const bySuffix = (wanted) => files.filter((file) => file === wanted || file.endsWith(`/${wanted}`));
  for (const [relative, analysis] of code.analyses) {
    const python = analysis.language === "python";
    const mask = maskOfAnalysis(analysis);
    if (!mask.trusted) continue;
    const view = viewOfAnalysis(analysis, "code");
    // For brackets: the "${" that opens a template expression is blanked too,
    // since its closing "}" is.
    let brackets = "";
    for (let index = 0; index < analysis.text.length; index += 1) brackets += mask[index] === 1 || analysis.text[index] === "\n" ? analysis.text[index] : " ";
    for (const span of literalSpans(analysis.text, mask, python)) {
      const before = view.slice(Math.max(0, span.start - 80), span.start);
      const line = () => lineOfStarts(analysis.starts, span.start);
      if (!python && BARE_IMPORT_BEFORE.test(before)) {
        // import "<relative path>" with no bindings.
        const target = span.body.startsWith(".") ? resolveModule(relative, span.body, "javascript", new Set(files)) : null;
        if (target && target !== relative)
          sites.push({
            from: enclosingCode(code, relative, line()),
            to: target,
            path: relative,
            line: line(),
            shape: "bare-import",
            literal: span.body.slice(0, 160),
          });
        continue;
      }
      if (!python && SPECIFIER_BEFORE.test(before)) continue;
      const match = RUN_PATH.exec(commandPath(span.body));
      if (!match) continue;
      const wanted = match[0].replace(/^(?:\.{1,2}\/)+/, "").replace(/^\/+/, "");
      if (!wanted || !/\w/.test(wanted)) continue;
      // Only where the literal is handed to something that runs or loads it.
      if (!runSite(brackets, span.start, python)) continue;
      const candidates = bySuffix(wanted);
      if (candidates.length > 1) {
        ambiguous += 1;
        continue;
      }
      if (candidates.length !== 1 || candidates[0] === relative) continue;
      sites.push({
        from: enclosingCode(code, relative, line()),
        to: candidates[0],
        path: relative,
        line: line(),
        shape: "path",
        literal: span.body.slice(0, 160),
      });
    }
  }
  sites.sort((a, b) => compare(a.path, b.path) || a.line - b.line || compare(a.to, b.to));
  return { sites, ambiguous };
}

// A function or class used as a value (2.3): an identifier in code that is not
// called, declared, imported, exported in a list, a property key or the member
// after a dot, and that resolves to one function or class declaration by the
// rules calls use (nested scope, same file, import binding, re-export chain).
// A member used as a value resolves only where a call would: this.x / self.x
// in a class, C.x on a product class (JavaScript: a static member), name.x on
// a module-level object literal or a namespace import. A shorthand property
// ({ run, stop }) is a value use of each name. A name bound to a parameter or
// local is not resolved, and nothing is resolved because its name is unique.
const VALUE_KINDS = new Set(["function", "binding", "class"]);
const IDENTIFIER = /[A-Za-z_$][\w$]*/g;
const NOT_VALUE_BEFORE =
  /(?:\b(?:function|class|const|let|var|new|import|export|from|as|def|extends|implements|typeof|instanceof|delete|void|interface|type|enum|namespace|lambda|global|nonlocal|async|await)\s+|\.\s*|<\s*|@\s*|\*\s*)$/;
const TYPE_BEFORE = /(?::|\bsatisfies)\s*$/;
// Statements whose names are not uses, as pythonImportSpans for Python: import
// lines, export lists.
const NAME_STATEMENTS = [
  /\bimport\b[^;]*?\bfrom\b|\bimport\s*\{[^}]*\}|\bimport\s+[\w$]+\s*,?/g,
  /\bexport\s*\{[^}]*\}/g,
  // const { a, b } = require(...) / await import(...): an import by another spelling.
  // Written as a string: the repository's code lexer (scripts/codemods/js-scan.mjs)
  // does not read this one as a regex literal.
  new RegExp("\\b(?:const|let|var)\\s*\\{[^}]*\\}\\s*=\\s*(?:await\\s+)?(?:require|import)\\s*\\(", "g"),
];

// The innermost declaration of every line of a file, made once: larger
// declarations are painted first, so the smallest holding a line wins (ties
// keep the first in source order, as the scan lists them).
function innermostByLine(analysis) {
  if (!analysis.lineOwner) {
    const owner = new Array(analysis.starts.length + 2).fill(null);
    const order = analysis.symbols
      .map((symbol, position) => ({ symbol, position, size: (symbol.endLine ?? symbol.line) - symbol.line }))
      .sort((a, b) => b.size - a.size || b.position - a.position);
    for (const { symbol } of order)
      for (let line = symbol.line; line <= (symbol.endLine ?? symbol.line) && line < owner.length; line += 1) owner[line] = symbol;
    analysis.lineOwner = owner;
  }
  return (line) => analysis.lineOwner[line] ?? null;
}

// The function or binding whose text holds index, where symbol is what holds its
// line: itself, or of the ones beside it in the same scope the one that shares
// the line and holds the text ("run() {...} stop() {...}").
function neighbourAt(analysis, symbol, index) {
  const range = analysis.rangeOf.get(symbol);
  if (!range || index === undefined || (range[0] <= index && index < range[1])) return symbol;
  if (!analysis.textOwner) {
    analysis.textOwner = new Int32Array(analysis.text.length);
    const size = ({ 1: [start, end] }) => end - start;
    [...analysis.rangeOf]
      .map(([item, range], at) => [at, range, item])
      .filter(([, , item]) => item.kind === "function" || item.kind === "binding")
      .sort((a, b) => size(b) - size(a))
      .forEach(([at, [start, end]]) => analysis.textOwner.fill(at + 1, start, end));
  }
  const owner = analysis.symbols[analysis.textOwner[index] - 1];
  return owner?.scopePath === symbol.scopePath ? owner : symbol;
}

function valueUses(code) {
  const sites = [];
  let plain = 0,
    members = 0;
  for (const [relative, analysis] of code.analyses) {
    const python = analysis.language === "python";
    const typed = analysis.language === "typescript";
    // Code only: comments, string contents and the "${" that opens a template
    // expression blanked. A file whose mask is not trusted is not read.
    const mask = maskOfAnalysis(analysis);
    if (!mask.trusted) continue;
    const view = viewOfAnalysis(analysis, "strict");
    const skip = python ? pythonImportSpans(view) : [];
    for (const pattern of python ? [] : NAME_STATEMENTS) for (const match of view.matchAll(pattern)) skip.push([match.index, match.index + match[0].length]);
    // Identifiers come in index order: one pointer over the sorted spans.
    skip.sort((a, b) => a[0] - b[0]);
    let skipAt = 0;
    const skipped = (index) => {
      while (skipAt < skip.length && skip[skipAt][1] <= index) skipAt += 1;
      for (let at = skipAt; at < skip.length && skip[at][0] <= index; at += 1) if (index < skip[at][1]) return true;
      return false;
    };
    const byLine = innermostByLine(analysis);
    const symbolAt = (index) => neighbourAt(analysis, byLine(lineOfStarts(analysis.starts, index)), index);
    const accept = (target) => target && VALUE_KINDS.has(target.kind);
    const add = (index, target, kind) => {
      const line = lineOfStarts(analysis.starts, index);
      const from = symbolAt(index);
      const fromId = from ? symbolId(relative, from) : relative;
      if (fromId === target.id) return;
      sites.push({ from: fromId, to: target.id, path: relative, line });
      if (kind === "member") members += 1;
      else plain += 1;
    };
    // The innermost declaration's scope chain, for a nested name. A class
    // member is not visible by its bare name.
    // Neither is a member of an object literal, whose name has no declaration
    // of its own. Of both, only what the same member declares inside itself is.
    const kinds = kindsByName(analysis);
    const nested = (name, index) => {
      const scope = symbolAt(index)?.qualifiedName?.split(".") || [];
      for (let length = scope.length; length >= 1; length -= 1) {
        const owner = scope.slice(0, length).join(".");
        const kind = kinds.get(owner);
        const target = code.unique(relative, `${owner}.${name}`);
        if (target && kind && kind !== "class") return target;
        const own = declaredInSameMember(analysis, owner, code.found(relative, `${owner}.${name}`), index);
        if (own.length === 1) return own[0];
      }
      return null;
    };
    const isStatic = (target) => python || /(^|\s)static\s/.test(target.signature || "");
    for (const match of view.matchAll(IDENTIFIER)) {
      const index = match.index;
      const name = match[0];
      if (index > 0 && /[\w$]/.test(view[index - 1])) continue;
      const before = view.slice(Math.max(0, index - 40), index);
      const after = view.slice(index + name.length, index + name.length + 4);
      const rest = view.slice(index + name.length);
      if (skipped(index)) continue;
      // this.x / self.x / head.x used as a value.
      const member = /^\s*\.\s*([A-Za-z_$][\w$]*)/.exec(rest);
      if (member) {
        const tail = rest.slice(member[0].length);
        if (/^\s*(?:\(|\?\.\s*\(|`|=(?![=>])|\.)/.test(tail) || NOT_VALUE_BEFORE.test(before) || (typed && TYPE_BEFORE.test(before))) continue;
        let target = null;
        if (name === (python ? "self" : "this")) {
          const owner = enclosingClass(analysis, symbolAt(index)?.qualifiedName);
          target = owner ? code.unique(relative, `${owner}.${member[1]}`) : null;
        } else if (!bindingAt(analysis.facts, index, name)) {
          const head = code.unique(relative, name) || code.resolveName(relative, name);
          if (head?.kind === "class") {
            const found = code.unique(head.id.slice(0, head.id.indexOf("#")), `${head.qualifiedName}.${member[1]}`);
            target = found && isStatic(found) ? found : null;
          } else if (!head) target = code.resolveMember(relative, name, member[1]);
        }
        if (accept(target)) add(index, target, "member");
        continue;
      }
      if (/^\s*(?:\(|\?\.\s*\(|`|=(?![=>])|=>|:)/.test(rest) || /^\s*<[\w$,\s]*>\s*\(/.test(after + rest.slice(4, 60))) continue;
      if (NOT_VALUE_BEFORE.test(before) || (typed && TYPE_BEFORE.test(before))) continue;
      // A parameter or local holds whatever it is given: not resolved.
      if (bindingAt(analysis.facts, index, name)) continue;
      const target = nested(name, index) || code.resolveName(relative, name);
      if (accept(target)) add(index, target, "plain");
    }
  }
  sites.sort((a, b) => compare(a.path, b.path) || a.line - b.line || compare(a.to, b.to));
  return { sites, plain, members };
}

// Rules of 손으로 적는 연결 (2.4). Every code line of 파일 holding 글 (by
// the code mask, where it is trusted) gives, from its enclosing declaration
// (or the file), a judged framework-invoked reference to each 대상, or a 경계
// (boundary) edge: reach does not cross it. 글 on no line, a missing 파일 and
// a 대상 that is not a 코드 node are rule issues ("규칙이 낡음"), never
// skipped silently and never a build failure.
// Whether a line holds code (S1 of review round 1): any character that is
// code and not blank. A line wholly comment, or wholly inside a multi-line
// string, holds none.
function lineHoldsCode(analysis, line) {
  const mask = maskOfAnalysis(analysis);
  const start = analysis.starts[line - 1];
  const end = line < analysis.starts.length ? analysis.starts[line] : analysis.text.length;
  for (let index = start; index < end; index += 1) if (mask[index] && !/\s/.test(analysis.text[index])) return true;
  return false;
}

function handWrittenConnections({ code, rules, codeIds }) {
  const sites = [];
  const issues = [];
  const stale = (rule, index, detail, id = null) => {
    const issue = { 종류: `손으로 적는 연결[${index}] ${rule["종류"]}`, path: rule["파일"], reason: `규칙이 낡음 — ${detail}`, rule: index };
    issues.push(id === null ? issue : withRenamed(issue, id, codeIds));
  };
  rules.forEach((rule, index) => {
    const analysis = code.analyses.get(rule["파일"]);
    if (!analysis) {
      stale(rule, index, "파일이 스캔한 코드에 없음");
      return;
    }
    const missing = rule["대상"].filter((id) => !codeIds.has(id));
    for (const id of missing) stale(rule, index, `대상 ${id}이 코드 노드가 아님`, id);
    const targets = rule["대상"].filter((id) => codeIds.has(id));
    const mask = maskOfAnalysis(analysis);
    const lines = new Set();
    for (let at = analysis.text.indexOf(rule["글"]); at >= 0; at = analysis.text.indexOf(rule["글"], at + 1))
      if (!mask.trusted || lineHoldsCode(analysis, lineOfStarts(analysis.starts, at))) lines.add(lineOfStarts(analysis.starts, at));
    if (!lines.size) {
      stale(rule, index, `글 "${rule["글"].slice(0, 80)}"이 코드 줄에 없음`);
      return;
    }
    for (const line of [...lines].sort((a, b) => a - b))
      for (const to of targets)
        sites.push({
          type: rule["종류"] === "경계" ? "경계" : "framework-invoked",
          from: enclosingCode(code, rule["파일"], line),
          to,
          path: rule["파일"],
          line,
          ...(rule["설명"] ? { 설명: rule["설명"] } : {}),
        });
  });
  return { sites, issues };
}

// ---------- the lines of a branch (2.9) ----------

// The lines of the statement that holds a match: in brace languages to the
// matching close bracket (by the code mask), or to the end of the statement
// when it has no block; a `case x:` runs to the next case at its depth; in
// Python to the end of the indented block. Null when it cannot be delimited.
function branchBlock(analysis, index) {
  const text = analysis.text;
  const line = lineOfStarts(analysis.starts, index);
  const lines = text.split("\n");
  if (analysis.language === "python") {
    const indent = (value) => /^[ \t]*/.exec(value)[0].length;
    const own = indent(lines[line - 1]);
    if (!/:\s*(?:#.*)?$/.test(lines[line - 1])) return null;
    let end = line;
    for (let next = line + 1; next <= lines.length; next += 1) {
      const value = lines[next - 1];
      if (!value.trim()) continue;
      if (indent(value) <= own) break;
      end = next;
    }
    return end > line ? [line, end] : null;
  }
  const mask = maskOfAnalysis(analysis);
  if (!mask.trusted) return null;
  const code = (position) => mask[position] === 1;
  // A case label: to the line before the next case or default at its depth.
  const lineText = lines[line - 1].trim();
  if (/^case\b|^default\s*:/.test(lineText)) {
    let depth = 0;
    let end = line;
    for (let next = line + 1; next <= lines.length; next += 1) {
      const value = lines[next - 1];
      const start = analysis.starts[next - 1];
      for (let offset = 0; offset < value.length; offset += 1) {
        if (!code(start + offset)) continue;
        if (value[offset] === "{") depth += 1;
        else if (value[offset] === "}") depth -= 1;
      }
      if (depth < 0) break;
      if (depth === 0 && /^\s*(?:case\b|default\s*:)/.test(value)) break;
      end = next;
    }
    return [line, end];
  }
  // The statement starts on the match's line (an if, a case, a call).
  let parens = 0;
  for (let position = analysis.starts[line - 1]; position < text.length; position += 1) {
    if (!code(position)) continue;
    const character = text[position];
    if (character === "(" || character === "[") parens += 1;
    else if (character === ")" || character === "]") parens -= 1;
    else if (character === "{" && parens === 0) {
      let depth = 0;
      for (let close = position; close < text.length; close += 1) {
        if (!code(close)) continue;
        if (text[close] === "{") depth += 1;
        else if (text[close] === "}" && --depth === 0) return [line, lineOfStarts(analysis.starts, close)];
      }
      return null;
    } else if (character === ";" && parens === 0) return [line, lineOfStarts(analysis.starts, position)];
    if (parens < 0) return null;
  }
  return null;
}

// Per 기능 of a 분기 rule and its shared handler: the function's lines minus
// the branch blocks of the other 기능 the same rule found there. A match whose
// block cannot be delimited falls back to the whole function and is listed.
function branchRanges(code, matches) {
  const groups = new Map();
  for (const match of matches) {
    const key = `${match.rule.패턴}\u0000${match.handler}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(match);
  }
  const ranges = [],
    undelimited = [];
  for (const group of groups.values()) {
    const { handler, relative } = group[0];
    const analysis = code.analyses.get(relative);
    const symbol = analysis?.symbols.find((item) => symbolId(relative, item) === handler);
    if (!symbol) continue;
    const whole = [symbol.line, symbol.endLine ?? symbol.line];
    const blocks = new Map();
    for (const match of group) {
      const block = branchBlock(analysis, match.index);
      if (!block) undelimited.push({ id: match.id, handler, position: { path: relative, line: match.line }, reason: "분기를 정하지 못함" });
      if (!blocks.has(match.id)) blocks.set(match.id, []);
      blocks.get(match.id).push(block);
    }
    for (const [id, own] of blocks) {
      if (own.some((block) => !block)) {
        ranges.push({ id, handler, ranges: [whole] });
        continue;
      }
      // The function's lines minus every other 기능's (delimited) blocks.
      const removed = [...blocks].filter(([other]) => other !== id).flatMap(([, list]) => list.filter(Boolean));
      const kept = [];
      let start = whole[0];
      for (const [from, to] of removed.sort((a, b) => a[0] - b[0])) {
        if (from > start) kept.push([start, Math.min(from - 1, whole[1])]);
        start = Math.max(start, to + 1);
      }
      if (start <= whole[1]) kept.push([start, whole[1]]);
      ranges.push({ id, handler, ranges: kept });
    }
  }
  ranges.sort((a, b) => compare(a.id, b.id) || compare(a.handler, b.handler));
  return { ranges, undelimited: undelimited.sort((a, b) => compare(a.id, b.id)) };
}

// ---------- 데이터, 외부 연결, DB (2.8) ----------

// The modules whose calls reach outside the code. Data: a project's 바깥
// rules name more (each 모듈 a rule names is read too).
export const OUTSIDE_MODULES = Object.freeze({
  javascript: Object.freeze(["fs", "fs/promises", "net", "http", "https", "dgram", "tls", "child_process", "readline"]),
  python: Object.freeze(["builtins", "os", "shutil", "pathlib", "subprocess", "socket", "sqlite3", "urllib", "http.client"]),
});
// Whether an api reads or writes a 데이터 target, by its last name. An api in
// neither list is listed ("읽기·쓰기를 정하지 못함"), never guessed.
const READ_APIS = new Set([
  "readFile",
  "readFileSync",
  "createReadStream",
  "readdir",
  "readdirSync",
  "stat",
  "statSync",
  "lstat",
  "lstatSync",
  "existsSync",
  "access",
  "accessSync",
  "readlink",
  "readlinkSync",
  "realpath",
  "realpathSync",
  "opendir",
  "opendirSync",
  "read_text",
  "read_bytes",
  "listdir",
  "exists",
  "isfile",
  "isdir",
  "scandir",
  "walk",
  "glob",
  "iterdir",
]);
const WRITE_APIS = new Set([
  "writeFile",
  "writeFileSync",
  "appendFile",
  "appendFileSync",
  "createWriteStream",
  "mkdir",
  "mkdirSync",
  "rm",
  "rmSync",
  "rmdir",
  "rmdirSync",
  "unlink",
  "unlinkSync",
  "rename",
  "renameSync",
  "copyFile",
  "copyFileSync",
  "cp",
  "cpSync",
  "truncate",
  "truncateSync",
  "symlink",
  "symlinkSync",
  "chmod",
  "chmodSync",
  "utimes",
  "utimesSync",
  "mkdtemp",
  "mkdtempSync",
  "write_text",
  "write_bytes",
  "remove",
  "replace",
  "makedirs",
  "rmtree",
  "copy",
  "copy2",
  "copyfile",
  "copytree",
  "move",
  "touch",
]);
const ENV_PATTERNS = Object.freeze({
  javascript: [/\bprocess\.env\.([A-Za-z_][A-Za-z0-9_]*)/g, /\bprocess\.env\[\s*["'`]([A-Za-z_][A-Za-z0-9_]*)["'`]\s*\]/g],
  python: [/\bos\.environ\[\s*["']([A-Za-z_]\w*)["']\s*\]/g, /\bos\.environ\.get\(\s*["']([A-Za-z_]\w*)["']/g, /\bos\.getenv\(\s*["']([A-Za-z_]\w*)["']/g],
});
const SQL_CREATE = /\bCREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["`[]?([A-Za-z_]\w*)["`\]]?\s*\(/gi;
// What can stand after a table's columns: the end, its options
// (") ENGINE=InnoDB", ") WITHOUT ROWID", ") PARTITION BY ...") or the next
// statement. In a code string the text after ")" can be prose ("CREATE TABLE t
// (id) engine fails"), so there an option counts only behind columns with a type
// ("id INT"), except "=" and a whole SELECT; a table followed by none of these
// needs SQL_TABLE_END behind it. A .sql file holds statements, so there anything
// may follow.
const SQL_AFTER_ANY = [
  "(?:WITHOUT|STRICT)\\b|GO\\s*(?:\\n|$)",
  "(?:DEFAULT\\s+)?(?:CHARSET|CHARACTER\\s+SET|COLLATE)\\s*=|[A-Z_]+\\s*=",
  '(?:AS\\s*(?:\\(\\s*)?)?SELECT\\s+(?:[*\\d\'"]|\\w+\\(|[^;]{1,500}?\\sFROM\\s+[\\w"`[(])|AS\\s*(?:\\(\\s*)?WITH\\s+\\w+\\s+AS\\b',
];
const SQL_AFTER_TYPED = [
  ...SQL_AFTER_ANY,
  "(?:TABLESPACE|TEXTIMAGE_ON|TBLPROPERTIES)\\b|(?:WITH|INHERITS)\\s*\\(|USING\\s+\\w+\\s*(?:;|$|\\()",
  '(?:PARTITION|PARTITIONED|CLUSTER|CLUSTERED)\\s+BY\\b|ON\\s+COMMIT\\b|ON\\s+[["]|STORED\\s+AS\\b|ROW\\s+FORMAT\\b',
  "(?:DEFAULT\\s+)?(?:CHARSET|CHARACTER\\s+SET|COLLATE)\\b|COMMENT\\s*['\"$]",
  "(?:ENGINE|AUTO_INCREMENT|ROW_FORMAT|KEY_BLOCK_SIZE)\\s+\\w+|AS\\s*\\(",
  "(?:CREATE|ALTER|DROP)\\s+(?:TABLE|UNIQUE|INDEX|VIEW|TRIGGER|TEMP|TEMPORARY)\\b|INSERT\\s+INTO\\b",
];
const [SQL_AFTER_NAMES, SQL_AFTER_COLUMNS] = [SQL_AFTER_ANY, SQL_AFTER_TYPED].map((list) => new RegExp(`(?:;|$|${list.join("|")})`, "iy"));
// A column with a type, from behind the bracket or comma before it, or a constraint.
const SQL_TYPED =
  '\\s*["`[]?\\w+["`\\]]?\\s+(?:U?(?:TINY|SMALL|MEDIUM|BIG)?INT(?:EGER|\\d+)?|(?:SMALL|BIG)?SERIAL|N?(?:VAR)?CHAR2?|CHARACTER|(?:TINY|MEDIUM|LONG|N)?TEXT|STRING|(?:TINY|MEDIUM|LONG)?BLOB|CLOB|' +
  "BOOL(?:EAN)?|BIT|REAL|FLOAT\\d*|DOUBLE|DECIMAL|NUMERIC|NUMBER|MONEY|DATE(?:TIME\\d*)?|TIME(?:STAMP(?:TZ)?)?|YEAR|UUID|JSONB?|BYTEA|(?:VAR)?BINARY|ENUM|XML)\\b";
const SQL_TYPED_FIRST = new RegExp(SQL_TYPED, "iy");
const SQL_TYPED_COLUMN = new RegExp(`,${SQL_TYPED}|\\b(?:PRIMARY\\s+KEY|NOT\\s+NULL)\\b`, "gi");
// The end of some statement's bracket: without one behind it, "CREATE TABLE a
// (see above) fails" is prose.
const SQL_TABLE_END = /\)\s*(?:;|$|WITHOUT\b|STRICT\b)/gi;
// What stands before the bracket behind a table's own one that holds columns too
// (Hive, Spark); comments can stand between the two words and before the bracket.
const SQL_PARTITIONED = /\bPARTITIONED(?=\s|\/\*|--|#)/gi;
const SQL_BY = /BY(?!\w)/iy;
// A statement on a table or a view, also one that SQL_CREATE leaves out ("CREATE
// EXTERNAL TABLE", "CREATE TABLE db.a"): what stands behind it is no option of the
// table before. Short comments can stand between its words.
const SQL_BETWEEN = "(?:\\s|/\\*[^*]{0,200}\\*/)+";
const SQL_OTHER_STATEMENT = new RegExp(`\\b(?:CREATE${SQL_BETWEEN}(?:\\w+${SQL_BETWEEN}){0,4}(?:TABLE|VIEW)|(?:ALTER|REPAIR)${SQL_BETWEEN}TABLE)\\b`, "gi");
// A statement that starts behind another one's end.
const SQL_NEXT_CREATE = /;\s*CREATE\s+TABLE\b/i;

// The CREATE TABLEs with an end of a statement's bracket somewhere behind them,
// each looked for behind the end of the one before, with the index of that
// bracket: the reading without strings, comments or options. What it finds is
// always a table.
function endedTables(text) {
  const ends = [...text.matchAll(SQL_TABLE_END)];
  const found = [];
  let end = 0;
  let from = 0;
  for (const match of text.matchAll(SQL_CREATE)) {
    if (match.index < from) continue;
    while (end < ends.length && ends[end].index < match.index + match[0].length) end += 1;
    if (end === ends.length) break;
    found.push([match.index, ends[end].index]);
    from = ends[end].index + ends[end][0].length;
  }
  return found;
}

// What stands in square brackets where a name can, at most 128 characters (what
// SQL Server takes, so that one that does not close is given up): not a list of
// strings or an index ("ARRAY ['a']", "INT [3]").
const SQL_BRACKETS = /\[(?!\s*['"\d\]])[^\]\n]{1,128}\]/y;
// What stands before a value, and before one in brackets too.
const SQL_BEFORE_VALUE = /(?:\b(?:DEFAULT|COMMENT|LIKE)|[=|<>~])\s*$/i;
const SQL_BEFORE_ANY_VALUE = /(?:\b(?:DEFAULT|COMMENT|LIKE)|[=|<>~(,[])\s*$/i;
// Whether a quote at index stands where a value starts: behind a blank or a sign that
// ends no name, bracket or string, with the letters of its kind (N'', E'', _utf8'')
// between.
const startsValue = (text, index) => /(?:^|[^\w$.)\]'"`\\])(?:[NEXB]|U&|_\w+)?$/i.test(text.slice(Math.max(0, index - 12), index));
// Whether what stands from index on can stand right behind a value.
const goesOnBehindValue = (text, index) =>
  /^(?:[^\w$.([{'"`\\@]|(?:NOT|NULL|COLLATE|COMMENT|CHECK|PRIMARY|UNIQUE|REFERENCES|CONSTRAINT|GENERATED|ON|AS|AND|OR|IS|IN|LIKE|BETWEEN)\b|$)/i.test(
    text.slice(index, index + 12),
  );
// What goes on with a column and is no option of a table.
const SQL_GOES_ON_COLUMN = /(?:DEFAULT|NOT|NULL|CHECK|REFERENCES|PRIMARY|UNIQUE|CONSTRAINT)\b|\W/iy;
// The $$ and $tag$ marks of SQL text: at(index) gives the one that starts there
// or "", next(mark, from) the index of the same one from there on, or -1. A mark
// that a DELIMITER line names ends statements and is none.
function dollarMarks(text) {
  const marks = new Map();
  const places = new Map();
  const delimiters = new Set([...text.matchAll(/^[ \t]*DELIMITER[ \t]+(\S+)/gim)].map((match) => match[1]));
  for (const { 1: mark, index } of text.matchAll(/(?=(\$(?:[A-Za-z_]\w*)?\$))/g)) {
    if (delimiters.has(mark)) continue;
    marks.set(index, mark);
    if (!places.has(mark)) places.set(mark, []);
    places.get(mark).push(index);
  }
  return {
    // Whether a $tag$ stands there twice.
    tagged: [...places].some(([mark, indexes]) => mark.length > 2 && indexes.length > 1),
    at: (index) => marks.get(index) ?? "",
    next(mark, from) {
      const indexes = places.get(mark);
      let low = 0;
      let high = indexes.length;
      while (low < high) {
        const middle = (low + high) >>> 1;
        if (indexes[middle] < from) low = middle + 1;
        else high = middle;
      }
      return indexes[low] ?? -1;
    },
  };
}

// The end of each comment that holds another one, where a "/*" in a comment is one
// more to close: a Map from the "/*" to its last "*/", or null when there is none.
function nestedEnds(text) {
  const ends = new Map();
  const open = [];
  let last = -1;
  for (const { 0: sign, index } of text.matchAll(/\/\*|\*\//g)) {
    if (sign === "/*") open.push(index);
    else if (open.length) {
      const first = open.pop();
      if (last > first) ends.set(first, index);
      last = index;
    }
  }
  return ends.size ? ends : null;
}

// A list of whole numbers that takes four bytes for each: a text can have a mark at
// every character.
function numberList() {
  let list = new Int32Array(64);
  let count = 0;
  return {
    add(number) {
      if (count === list.length) {
        const longer = new Int32Array(2 * count);
        longer.set(list);
        list = longer;
      }
      list[count] = number;
      count += 1;
    },
    all: () => list.slice(0, count),
  };
}

// The next place of a mark in the text from an index on, or the end of the text;
// with unescaped, a place behind an odd count of backslashes is none. Reading goes
// back for the next table, so each mark's places are listed once.
function placeFinder(text) {
  const lists = [new Map(), new Map()];
  let pairs;
  const isEscaped = (index) => {
    const end = index;
    while (text[index - 1] === "\\") index -= 1;
    return (end - index) % 2 === 1;
  };
  return (mark, index, unescaped = false) => {
    const known = mark.length === 2 && mark[1] === "'" ? (pairs ??= pairsBefore(text)) : lists[Number(unescaped)];
    if (known !== pairs && !known.has(mark)) {
      const places = numberList();
      for (let at = text.indexOf(mark); at >= 0; at = text.indexOf(mark, at + 1)) if (!unescaped || !isEscaped(at)) places.add(at);
      known.set(mark, { places: places.all(), near: 0 });
    }
    const list = known.get(mark);
    if (!list) return text.length;
    list.near = placeFrom(list.places, index, list.near);
    return list.places[list.near] ?? text.length;
  };
}
// The number of the first of the places (ascending) from an index on, looked for at
// near first: most often it is that one or the one behind.
function placeFrom(places, index, near) {
  for (const last = near + 2; near < last && near <= places.length; near += 1)
    if (!(places[near] < index)) {
      if (near === 0 || places[near - 1] < index) return near;
      break;
    }
  return firstFrom(places, index, (place) => place);
}
// The places of each character with a "'" behind it, any of which can end a "q'",
// listed at once.
function pairsBefore(text) {
  const pairs = new Map();
  for (let at = text.indexOf("'", 1); at >= 0; at = text.indexOf("'", at + 1)) {
    const pair = text.slice(at - 1, at + 1);
    if (!pairs.has(pair)) pairs.set(pair, { places: [], near: 0 });
    pairs.get(pair).places.push(at - 1);
  }
  return pairs;
}
const isQuote = (character) => character === "'" || character === '"' || character === "`";

// The places where a string, a quoted name, a comment, a bracket or a statement's
// end can stand, and those of the statements on tables.
function markPlaces(text, statements) {
  const places = numberList();
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (character === "-" || character === "/" ? text[index + 1] === (character === "-" ? "-" : "*") : SQL_MARKS.has(character)) places.add(index);
    else if (SQL_STATEMENT_LETTERS.has(character) && statements.has(index)) places.add(index);
  }
  return places.all();
}
const SQL_MARKS = new Set("'\"`$[]();#");
// What a statement on a table starts with, as SQL_OTHER_STATEMENT finds them.
const SQL_STATEMENT_LETTERS = new Set("CcAaRr");
// Whether the "'" at index is the one of a "q'[", with what can end it behind it.
const opensOracle = (text, index) =>
  text[index] === "'" && /(?:^|[^\w$])n?q$/i.test(text.slice(Math.max(0, index - 3), index)) && /[^\s\w']/.test(text[index + 1] ?? "");
const oracleEnd = (text, index) => `${{ "[": "]", "(": ")", "{": "}", "<": ">" }[text[index + 1]] ?? text[index + 1]}'`;

// What a reading keeps of each mark, and of the end of the text: one set for all
// the readings of a text, so that what a file takes does not grow with their count.
const readingLists = (count) => {
  const list = () => new Int32Array(count + 1);
  return { next: list(), kinds: new Int8Array(count + 1), ahead: list(), ends: list(), odds: list(), lows: list(), codeBehind: new Map() };
};

// Reads SQL text as one dialect does. escapes: a backslash in a string escapes
// the next character; hash: "#" starts a comment (both MySQL), where others have
// it as an operator ("DEFAULT 5 # 3"); places: $name$ is a place of a template,
// not one end of a string, wherever it can be; nested: a "/*" in a comment is one
// more to close; lone: a lone CR ends a line. starts holds the index of every CREATE TABLE,
// statements (ascending) those that begin a line or stand behind a ";",
// marks what markPlaces, nextPlace what placeFinder gives, kept what readingLists
// gives: the reader writes over it, so only the last one made can be asked for
// columns, options and code, and for columns no more once it was for options.
function sqlReader(text, starts, statements, dollars, marks, nextPlace, kept, { escapes = false, hash = false, places = false, nested = null, lone = false }) {
  const lineEnd = (index) => (lone ? Math.min(nextPlace("\n", index), nextPlace("\r", index)) : nextPlace("\n", index));
  const blockEnd = (index) => nested?.get(index - 2) ?? nextPlace("*/", index);
  // Whether the "#" at index starts a comment: not the end of a column's name
  // ("serial# INT") or a "#>" or "#{".
  const isHash = (index) =>
    text[index] === "#" && !/[>{]/.test(text[index + 1] ?? "") && !/[,(\n.]\s*[\w$]+$/.test(text.slice(Math.max(0, index - 100), index));
  // The last index of the comment that starts at index, or -1 when none does.
  const comment = (index) => {
    if (text.startsWith("--", index)) return lineEnd(index);
    if (text.startsWith("/*", index)) return blockEnd(index + 2) + 1;
    return hash && isHash(index) ? lineEnd(index) : -1;
  };
  // The strings that hold a next statement's CREATE TABLE, each with its two ends;
  // for holds sorted, with the last end up to each.
  const holding = [];
  let isSorted = false;
  const hold = (first, last) => {
    if (!isSorted) holding.push([first, last]);
    return last;
  };
  // How often a string ended right before a word ("'it\'s"), or with
  // the quote of a "q'[": a sign that its end is not one.
  let odd = 0;
  const limitAt = (index, to) => Math.min(statements[firstFrom(statements, index + 1, (place) => place)] ?? to, to);
  const isBehindValue = (last) => goesOnBehindValue(text, last + 1);
  // Whether the quotes at first and last stand as the two ends of a value do, or of
  // a part of one between doubled quotes ("'it''s'").
  const isWholeValue = (first, last) => {
    const quote = text[first];
    const opens = text[first - 1] === quote ? !/[\s(,=]/.test(text[first - 2]) : startsValue(text, first);
    return opens && (text[last + 1] === quote ? !/[\s(,=]/.test(text[last - 1]) : isBehindValue(last));
  };
  // The last index of the string or quoted name that starts at index; -1 when it
  // is stray: it does not end before the next statement's CREATE TABLE, and does
  // not stand as a value does either.
  const string = (index, to) => {
    const end = nextPlace(text[index], index + 1, escapes);
    if (end >= limitAt(index, to)) return end < to && isWholeValue(index, end) ? hold(index, end) : -1;
    const behind = text[end + 1] ?? "";
    if (/[\\(`]/.test(behind) || (/\w/.test(behind) && !isBehindValue(end)) || opensOracle(text, end)) odd += 1;
    return end;
  };
  // Whether the text from index to end is whole by itself: no string or comment in
  // it goes on behind the end, and its brackets are its own.
  const readsAlone = (index, end) => {
    let depth = 0;
    for (; index < end && depth >= 0; index += 1) {
      if (isQuote(text[index])) {
        const quote = text[index];
        for (index += 1; index < end && text[index] !== quote; index += 1) if (escapes && text[index] === "\\") index += 1;
        if (index >= end) depth = -1;
      } else if (text[index] === "(") depth += 1;
      else if (text[index] === ")") depth -= 1;
      else index = Math.max(index, comment(index));
    }
    return depth === 0 && index <= end;
  };
  // The last index of the string or quoted name that starts at index, -1 when it
  // is stray, null when none starts there. Some dialects know more than quotes:
  // $$it's$$, $tag$it's$tag$, [user's id] and q'[it's]'. Where such a one does not
  // end, its first character means nothing. [ ] holds a list of values too: so
  // read where what stands between is whole SQL by itself.
  const quoted = (index, to) => {
    const character = text[index];
    if (character === "$") {
      const tag = /[\w$]/.test(text[index - 1] ?? "") ? "" : dollars.at(index);
      const end = tag ? dollars.next(tag, index + tag.length) : -1;
      if (end < 0 || end >= to) return null;
      const last = end + tag.length - 1;
      const from = index + tag.length;
      // What stands right behind a place of a template goes on with the statement.
      const isText = /[^\s,);:+|*%=<>.]/.test(text[from]);
      const isValue = (before) => isBehindValue(last) && before.test(text.slice(Math.max(0, index - 40), index));
      if (end >= limitAt(index, to)) {
        // Nor does one stand right behind the end of a bracket, string or statement.
        if (!(isText || /[)'";]/.test(text[end - 1])) || !isValue(isText ? SQL_BEFORE_ANY_VALUE : SQL_BEFORE_VALUE)) return null;
        return hold(index, last);
      }
      if (tag.length === 2 || !places) return last;
      // A short value that holds no comma or an odd quote is a string among the
      // places too ("DEFAULT $q$x)$q$, y TEXT DEFAULT $q$it's, z$q$").
      const value = end - from <= 200 && isText && isValue(SQL_BEFORE_VALUE) ? text.slice(from, end) : ",";
      return !value.includes(",") || value.split("'").length % 2 === 0 ? last : null;
    }
    if (character === "[") {
      if (nextPlace("]", index) > index + 129) return null;
      SQL_BRACKETS.lastIndex = index;
      if (/[\w\])[]/.test(text[index - 1] ?? "") || !SQL_BRACKETS.test(text)) return null;
      const end = SQL_BRACKETS.lastIndex - 1;
      return readsAlone(index + 1, end) ? null : end;
    }
    if (opensOracle(text, index)) {
      const end = nextPlace(oracleEnd(text, index), index + 2);
      if (end < limitAt(index, to)) return end + 1;
      if (end < to && isBehindValue(end + 1)) return hold(index, end + 1);
    }
    return isQuote(character) ? string(index, to) : null;
  };
  const isStart = (index) => (text[index] === "C" || text[index] === "c") && starts.has(index);
  // The first code character from index on, behind a table's columns: blanks and
  // comments are passed over, each comment and what follows it once.
  const { codeBehind, next, kinds, ahead, ends, odds, lows } = kept;
  codeBehind.clear();
  const code = (index) => {
    const passed = [];
    let found = text.length;
    for (; index < text.length; index += 1) {
      if (codeBehind.has(index)) {
        found = codeBehind.get(index);
        break;
      }
      if (/\s/.test(text[index])) continue;
      const end = comment(index);
      if (end < 0) {
        found = index;
        break;
      }
      // Many comments can end at one place.
      passed.push(index, end + 1);
      index = end;
    }
    for (const at of passed) codeBehind.set(at, found);
    return found;
  };
  // Reading on from a mark is the same from wherever it was reached, and two
  // tables read across the same text soon meet at one. So what a mark is, and what
  // lies ahead of it, is kept, by the number of the mark: marks.length stands for
  // the end of the text, and 0 for what is not read yet.
  const count = marks.length;
  for (const list of [next, kinds, ends, odds]) list.fill(0);
  let forOptions = false;
  // next: the mark that follows. A stray quote and a CREATE TABLE end the reading.
  // kinds: 1 where a string or comment starts, 2 where an odd string does, 0 where
  // none does, or -1 where the reading ends.
  const follow = (mark) => {
    if (next[mark]) return next[mark];
    const at = marks[mark];
    odd = 0;
    const string = isStart(at) ? -1 : quoted(at, text.length);
    const end = string ?? ("();".includes(text[at]) ? -1 : comment(at));
    kinds[mark] = string === -1 ? -1 : end < 0 ? 0 : 1 + odd;
    return (next[mark] = string === -1 ? count : end < 0 ? mark + 1 : placeFrom(marks, end + 1, mark + 1));
  };
  const markAt = (index) => firstFrom(marks, index, (place) => place);
  // For columns, ends: the ")" of a bracket opened before the mark, plus 1, or -1
  // when it does not close; odds: up to there the count of odd strings. ahead holds
  // the marks that are read for it, passed is their count.
  const closeFrom = (first) => {
    let passed = 0;
    for (let mark = first, depth = 0; depth >= 0 && mark < count; mark = follow(mark)) {
      if (ends[mark] < 0) break;
      if (ends[mark]) mark = ends[mark] - 1;
      else ahead[passed++] = mark;
      if (kinds[mark]) continue;
      if (text[marks[mark]] === "(") depth += 1;
      else if (text[marks[mark]] === ")") depth -= 1;
    }
    ends[count] = -1;
    while (passed > 0) {
      const mark = ahead[--passed];
      const then = next[mark];
      const character = kinds[mark] ? "" : text[marks[mark]];
      if (character === ")") ends[mark] = mark + 1;
      else if (character === "(" && ends[then] > 0) {
        const behind = next[ends[then] - 1];
        ends[mark] = ends[behind];
        odds[mark] = odds[then] + odds[behind];
      } else {
        ends[mark] = character === "(" ? -1 : ends[then];
        odds[mark] = Number(kinds[mark] === 2) + odds[then];
      }
    }
    return ends[first];
  };
  // For options, ends: the first ";", CREATE TABLE or stray quote from the mark on,
  // plus 1; up to there odds, the count of odd strings, and lows, how many brackets
  // close that did not open there (as a number below 0).
  const stopFrom = (first) => {
    if (!forOptions) for (const list of [ends, odds, lows]) list.fill(0);
    forOptions = true;
    let passed = 0;
    ends[count] = count + 1;
    for (let mark = first; !ends[mark];) {
      const then = follow(mark);
      if (kinds[mark] < 0 || text[marks[mark]] === ";") ends[mark] = mark + 1;
      else {
        ahead[passed++] = mark;
        mark = then;
      }
    }
    while (passed > 0) {
      const mark = ahead[--passed];
      const then = next[mark];
      const character = kinds[mark] ? "" : text[marks[mark]];
      ends[mark] = ends[then];
      odds[mark] = Number(kinds[mark] === 2) + odds[then];
      lows[mark] = Math.min(0, lows[then] + (character === "(" ? 1 : character === ")" ? -1 : 0));
    }
    return ends[first] - 1;
  };
  return {
    code,
    // Whether a string read for columns or options holds the CREATE TABLE at index;
    // to be asked for only when all of those are read.
    holds(index) {
      if (!isSorted) {
        holding.sort((left, right) => left[0] - right[0]);
        for (let at = 1; at < holding.length; at += 1) holding[at][1] = Math.max(holding[at][1], holding[at - 1][1]);
      }
      isSorted = true;
      return holding[firstFrom(holding, index, ([first]) => first) - 1]?.[1] > index;
    },
    // The columns behind the "(" at open, or null when it does not close: close,
    // the index of its ")"; odd, the count of their odd strings.
    columns(open) {
      const first = markAt(open + 1);
      const last = closeFrom(first);
      return last < 0 ? null : { close: marks[last - 1], odd: odds[first] };
    },
    // The parts between the commas of the columns from open to close, without
    // comments: { from, text }, from just behind the comma before. No comma in
    // brackets, a string or a comment parts any. null when a quote is stray.
    // Square brackets count (lists) when each that opens closes.
    parts(open, close, lists = true) {
      const parts = [{ from: open + 1, text: "" }];
      // From here on the text is still to add to the last part.
      let start = open + 1;
      let depth = 0;
      let square = 0;
      for (let index = open + 1; index < close; index += 1) {
        const character = text[index];
        const string = quoted(index, close);
        if (string === -1) return null;
        const end = string ?? comment(index);
        if (end >= 0) {
          if (string === null) {
            parts.at(-1).text += text.slice(start, index) + (text[end] === "\n" ? "\n" : " ");
            start = end + 1;
          }
          index = end;
        } else if (character === "," && depth === 0 && square === 0) {
          parts.at(-1).text += text.slice(start, index);
          parts.push({ from: index + 1, text: "" });
          start = index + 1;
        } else {
          if (character === "(") depth += 1;
          else if (character === ")") depth -= 1;
          if (character === "[" && lists) square += 1;
          else if (character === "]" && square) square -= 1;
        }
      }
      if (start < close) parts.at(-1).text += text.slice(start, close);
      return square ? this.parts(open, close, false) : parts;
    },
    // A table's options, from index to the ";" or the next CREATE TABLE. sound:
    // no bracket closes there that did not open there, no quote is stray, and
    // what follows the ";" can start a statement; odd: the count of their odd
    // strings.
    options(index) {
      const first = markAt(index);
      const last = stopFrom(first);
      const at = marks[last] ?? text.length;
      const isEnd = text[at] === ";";
      const goesOn = isEnd && /[,)'"`\\]/.test(text[code(at + 1)] ?? "");
      return { sound: !lows[first] && !goesOn && (isEnd || last === count || isStart(at)), odd: odds[first] };
    },
  };
}

// The places where a name can be a column of the table that opens at open, in any
// dialect. Where two of them read a mark in two ways the reading goes on both ways,
// so what is a comment, a string or a value in brackets in all of them is all that
// is left out. Two ways that meet go on as one, whatever was read before, but for
// $$: a text has strings of it or none.
// - A backslash before a quote ends a string or does not; so does what ends a
//   "q'[".
// - "#", $$ and $name$ start a comment or string or mean nothing; so does "--"
//   with no blank behind it, "/*!" and "/*M!" (MySQL and MariaDB run that text).
// - A "/*" in a comment is one more to close or is not; a lone CR ends a line or
//   does not; a "[" starts a name or a list.
// nameIn(from, to) is given each span of code at the level of the columns, up to the
// index to, and nameIn(from, to, true) each at that of a PARTITIONED BY's bracket in
// the options. heads holds where such brackets start, and is given each place behind a
// comment there that a name can follow; others holds where statements start that are
// not read ("CREATE EXTERNAL TABLE"): behind one no such bracket is this table's. The
// reading goes on to the end of the options, or with isInside only up to there. A
// CREATE TABLE (matches) before ownTo belongs to this table, unless isEnded has it:
// where a dialect ends this table before it, its columns are this one's too. Another
// one ends the reading where it is in no string or comment.
// Each mark is read each way by itself, so a way through the text can be a mix that no
// one dialect reads.
// budget.steps are the steps that are left for the file: each bracket that is code in
// one way and none in another adds to the depths a mark can have. Gives { close, taken }:
// the first ")" that closes the columns, or -1, and up to where every dialect has the
// CREATE TABLEs in a string or comment of this table; or null, out of steps.
function walkColumns(text, { open, to, plainTo, ownTo, isInside, matches, isEnded, nameIn, heads, others }, marks, dollars, nextPlace, budget) {
  const BEHIND = -1;
  // At the columns of a PARTITIONED BY; each bracket in it is one less.
  const PARTITION = -2;
  // Behind the start of a statement that is not read (others), where no bracket is
  // this table's.
  const NEXT = -Infinity;
  // From where on the names before a mark are known; before ~mark, those of a
  // PARTITIONED BY.
  const named = new Map();
  const lastOwn = matches[firstFrom(matches, ownTo, (match) => match.index) - 1].index;
  // The first ")" that closes the columns; the end of the last string or comment
  // in the options; the first place where the next table can start.
  let [close, reached, limit] = [Infinity, 0, Infinity];
  // The states at each mark that is still to read: the depth, or BEHIND the
  // columns or in a PARTITION behind them, the count of open square brackets, and
  // what $$ is (0 while not known, 1 a string, 2 nothing). order holds those marks, the next one last.
  const waiting = new Map();
  const order = [];
  const goOn = (from, near, depth, square, dollar) => {
    const mark = placeFrom(marks, from, near);
    const at = marks[mark] ?? text.length;
    const isPartition = depth === PARTITION;
    const key = isPartition ? ~mark : mark;
    const last = isPartition && !isInside ? text.length : to;
    if ((depth === 1 || isPartition) && !square && from <= last && from < (named.get(key) ?? Infinity)) {
      nameIn(from, Math.min(at, last, (named.get(key) ?? Infinity) - 1), isPartition);
      named.set(key, from);
    }
    if (mark >= marks.length || (at >= limit && (depth < 0 ? depth >= BEHIND || depth === NEXT : at >= to)) || (at >= to && isInside)) return;
    if (!waiting.has(mark)) {
      waiting.set(mark, []);
      let place = order.length;
      while (place > 0 && order[place - 1] < mark) place -= 1;
      budget.steps -= (order.length - place) >> 4;
      order.splice(place, 0, mark);
    }
    const states = waiting.get(mark);
    budget.steps -= states.length >> 3;
    if (!states.some((state) => state[0] === depth && state[1] === square && state[2] === dollar)) states.push([depth, square, dollar]);
  };
  // Whether a string from first to last can be one: one that takes the next table
  // in, and that a word touches, is the text between two others, but for one of the
  // columns that starts as a value does and ends where the plain pattern still reads
  // this table.
  const isWhole = (first, last, isColumns) => {
    if (last >= text.length) return false;
    const starts = startsValue(text, first);
    if (
      (isColumns && starts && last < plainTo) ||
      ((starts || /['"`neqxb]/i.test(text[first - 1])) && (isQuote(text[last + 1]) || goesOnBehindValue(text, last + 1)))
    )
      return true;
    return (matches[firstFrom(matches, Math.max(first, ownTo), (match) => match.index)]?.index ?? Infinity) > last;
  };
  // Where the text can go on behind the string, comment or sign at a mark.
  const waysFrom = (at, isColumns) => {
    const character = text[at];
    const ways = [];
    const line = () => {
      const last = nextPlace("\n", at);
      const lone = nextPlace("\r", at);
      if (lone < last - 1) ways.push(lone + 1);
      ways.push(last + 1);
    };
    const string = (last) => {
      if (isWhole(at, last, isColumns)) ways.push(last + 1);
    };
    if (isQuote(character)) {
      const last = nextPlace(character, at + 1);
      const unescaped = nextPlace(character, at + 1, true);
      string(last);
      if (unescaped !== last) string(unescaped);
      if (opensOracle(text, at)) string(nextPlace(oracleEnd(text, at), at + 2) + 1);
    } else if (character === "-") {
      line();
      if (/[^\0-\x20]/.test(text[at + 2] ?? "")) ways.push(at + 2);
    } else if (character === "#") {
      line();
      ways.push(at + 1);
    } else if (character === "/") {
      const first = nextPlace("*/", at + 2);
      ways.push(first + 2);
      if (/^M?!/.test(text.slice(at + 2, at + 4))) ways.push(at + 3);
      let last = first;
      let inner = nextPlace("/*", at + 2);
      for (let depth = 1; inner < last && last < text.length && budget.steps > 0;) {
        for (; inner < last; depth += 1, budget.steps -= 1) inner = nextPlace("/*", inner + 2);
        for (; last < inner && last < text.length && depth > 1; depth -= 1) last = nextPlace("*/", last + 2);
      }
      if (last !== first) ways.push(last + 2);
    } else if (character === "[") {
      const end = nextPlace("]", at);
      SQL_BRACKETS.lastIndex = at;
      // Without a sign in it a name is read as a list is.
      if (end <= at + 129 && !/[\w\])[]/.test(text[at - 1]) && /['"`()#$/-]|\bTABLE\b|\bVIEW\b/i.test(text.slice(at, end)) && SQL_BRACKETS.test(text))
        ways.push(end + 1);
      if (end >= to) ways.push(at + 1);
    } else ways.push(at + 1);
    // The last way first: two can lead to one mark, and a name can stand first behind each.
    return ways.sort((left, right) => right - left);
  };
  // Whether what stands at index in a PARTITIONED BY is the first behind its bracket
  // or a comma.
  const isHead = (index) => {
    while (!heads.has(index) && /\s/.test(text[index - 1])) index -= 1;
    return heads.has(index) || text[index - 1] === ",";
  };
  goOn(open + 1, 0, 1, 0, 0);
  while (order.length) {
    const mark = order.pop();
    const at = marks[mark];
    const character = text[at];
    const states = waiting.get(mark);
    waiting.delete(mark);
    named.delete(mark);
    named.delete(~mark);
    if ((budget.steps -= states.length) < 0) return null;
    const isColumns = states.some(([depth]) => depth > 0);
    const tag = character === "$" && !/[\w$]/.test(text[at - 1] ?? "") ? dollars.at(at) : "";
    const tagEnd = tag ? dollars.next(tag, at + tag.length) : -1;
    const tagged = tagEnd >= 0 && isWhole(at, tagEnd + tag.length - 1, isColumns) ? tagEnd + tag.length : 0;
    const isStatement = /\w/.test(character);
    const ways = isStatement || "()]".includes(character) ? [] : waysFrom(at, isColumns);
    if ("-#/".includes(character) && states.some(([depth]) => depth === PARTITION) && isHead(at))
      for (const from of ways) if (/[\n\r/]/.test(text[from - 1] ?? "")) heads.add(from);
    for (const [depth, square, dollar] of states) {
      const step = (from, state = depth, squares = square, dollarIs = dollar) => goOn(from, mark + 1, state, squares, dollarIs);
      if (isStatement && others.has(at)) step(at + 1, depth === BEHIND ? NEXT : depth);
      else if (isStatement) {
        if (at < ownTo && !isEnded(at)) step(at + 1, Math.max(depth, 0));
        else if (at < ownTo && depth < 0) step(at + 1);
        else if (at >= ownTo) limit = Math.min(limit, at);
      } else if (character === "(") step(at + 1, depth >= 0 ? depth + 1 : depth < BEHIND ? depth - 1 : heads.has(at + 1) ? PARTITION : depth);
      else if (character === ")" && depth < 0) step(at + 1, Math.min(BEHIND, depth + 1), depth < PARTITION ? square : 0);
      else if (character === ")") {
        if (depth === 1) close = Math.min(close, at);
        step(at + 1, depth > 1 ? depth - 1 : BEHIND, depth > 1 ? square : 0);
      } else if (character === "]") step(at + 1, depth, Math.max(0, square - 1));
      else if (character === ";" && depth < 0 && at > lastOwn) limit = Math.min(limit, at);
      else {
        if (depth < 0 && !"[;".includes(character)) reached = Math.max(reached, tagged, ...ways.map((from) => Math.min(from, text.length)));
        if (tagged && !(tag === "$$" && dollar === 2)) step(tagged, depth, square, tag === "$$" ? 1 : dollar);
        for (const from of ways) if (!(tag === "$$" && dollar === 1 && tagged)) step(from, depth, square, tag === "$$" && tagged ? 2 : dollar);
        if (character === "[" && nextPlace("]", at) < to) step(at + 1, depth, depth === BEHIND || depth === NEXT ? 0 : square + 1);
      }
    }
  }
  return { close: close < Infinity ? close : -1, taken: Math.min(limit, Math.max(reached, close < Infinity ? close : 0)) };
}
// A name as the plain pattern reads it, from behind a comma on.
const SQL_NAME_BEHIND = /(\s*)["`[]?[A-Za-z_]/y;
// What stands in a PARTITIONED BY and is no column: "days(ts)" (Spark).
const SQL_FUNCTION = /\s*\w+\s*\(/y;

// Every CREATE TABLE with its columns: { table, columns, index }, columns the
// texts between their commas. They end at the bracket that closes them, so a
// table's options never run on into the next statement. SQL dialects differ in
// what a backslash in a string and a "#" mean, and two $name$ are a string or two
// places of a template, so the text is read each way, and the reading wins whose
// options are sound and known, then sound; of two alike, the one that fits the
// whole text better. A string that holds a next statement's CREATE TABLE is one where
// it stands as a value does. A name right behind a comma that stands where a column can in
// another dialect (walkColumns) is a column too, and so is one in a PARTITIONED BY
// among the options, its first name too.
// When no reading is sound, those are the columns; when no dialect closes them
// either (a quote none understands), they run on to the first ")" that ends a
// statement, unless that is the next table's, and are parted at every comma. A CREATE TABLE inside a table's own columns, or in a string or
// comment of its options by every reading, is none, unless endedTables finds it;
// then its columns end there. A code string comes as it is written, so its "\n" is
// the line end that closes a "--" comment and its "\\" is one backslash. A quote that
// stands there with a backslash everywhere is the one the code string has at its ends:
// it is a quote without one.
function createdTables(source, { statements = false } = {}) {
  const tables = [];
  const bare = ["'", '"'].filter((quote) => new RegExp(`(?:^|[^\\\\])(?:\\\\\\\\)*${quote}`).test(source));
  const text = statements
    ? source
    : source.replace(SQL_ESCAPES, (escape, kind, signs, character, index) => {
        if (!signs) return { n: "\n ", r: "\r ", t: "  " }[character] ?? escape;
        const read = kind + signs.replace(/\\(.)/g, (pair, sign) => (bare.includes(sign) ? pair : sign));
        // What takes the place of the backslashes stands outside a value or name, and
        // not behind an escaped quote: what touches that shows what it is.
        return kind || read.includes("\\") || /[\s(,=.]|^$/.test(source.slice(Math.max(0, index - 1), index))
          ? read.padStart(escape.length)
          : read.padEnd(escape.length);
      });
  const matches = [...text.matchAll(SQL_CREATE)];
  if (!matches.length) return tables;
  const starts = new Set(matches.map((match) => match.index));
  // In the text as written too: what is found there stays.
  const plain = new Map(endedTables(source));
  const ended = text === source ? plain : new Map([...endedTables(text), ...plain]);
  const beginsStatement = (index) => {
    while (index > 0 && " \t\r".includes(text[index - 1])) index -= 1;
    return index === 0 || text[index - 1] === "\n" || text[index - 1] === ";";
  };
  const indexes = matches.map((match) => match.index);
  const begins = indexes.filter(beginsStatement);
  const behindEnd = indexes.filter((index) => /;\s*$/.test(text.slice(Math.max(0, index - 20), index)));
  const tableEnds = Array.from(text.matchAll(SQL_TABLE_END), (match) => match.index);
  const lastEnd = tableEnds.at(-1) ?? -1;
  const dollars = dollarMarks(text);
  const partitioned = Array.from(text.matchAll(SQL_PARTITIONED), (match) => match.index + match[0].length);
  // Where the bracket of a PARTITIONED BY starts in a reading, right behind its "(".
  const heads = new Set();
  const readings = [{}];
  if (text.includes("\\")) readings.push({ escapes: true });
  if (text.includes("#")) readings.push(...readings.map((reading) => ({ ...reading, hash: true })));
  const nested = nestedEnds(text);
  if (nested) readings.push(...readings.map((reading) => ({ ...reading, nested })));
  if (/\r(?!\n)/.test(text) && /--|#/.test(text)) readings.push(...readings.map((reading) => ({ ...reading, lone: true })));
  if (dollars.tagged) readings.push(...readings.map((reading) => ({ ...reading, places: true })));
  const others = new Set(Array.from(text.matchAll(SQL_OTHER_STATEMENT), (match) => match.index).filter((index) => !starts.has(index)));
  const marks = markPlaces(text, new Set([...starts, ...others]));
  const nextPlace = placeFinder(text);
  // Whether the columns from open to close have one with a type.
  let typed;
  const isTyped = (open, close) => {
    typed ??= Array.from(text.matchAll(SQL_TYPED_COLUMN), (match) => match.index);
    SQL_TYPED_FIRST.lastIndex = open + 1;
    return SQL_TYPED_FIRST.test(text) || typed[firstFrom(typed, open + 1, (place) => place)] < close;
  };
  // Where each reading ends each table's columns, and how well that fits: the
  // lower the rank the better. misfit adds the ranks of a reading up.
  const opens = matches.map((match) => match.index + match[0].length - 1);
  const endsOf = matches.map(() => []);
  const misfit = [];
  let kept = readingLists(marks.length);
  const readers = readings.map((reading, index) => {
    const reader = sqlReader(text, starts, begins, dollars, marks, nextPlace, kept, reading);
    misfit[index] = 0;
    for (const at of partitioned) {
      const by = reader.code(at);
      SQL_BY.lastIndex = by;
      const bracket = SQL_BY.test(text) ? reader.code(by + 2) : text.length;
      if (text[bracket] === "(") heads.add(bracket + 1);
    }
    const columns = opens.map((open) => reader.columns(open));
    for (const [at, open] of opens.entries()) {
      if (!columns[at]) {
        misfit[index] += 9;
        continue;
      }
      const { close, odd } = columns[at];
      const { sound, odd: oddBehind } = reader.options(close + 1);
      const after = reader.code(close + 1);
      const options = statements || isTyped(open, close) ? SQL_AFTER_COLUMNS : SQL_AFTER_NAMES;
      options.lastIndex = after;
      const known = options.test(text);
      SQL_GOES_ON_COLUMN.lastIndex = after;
      const goesOn = after === text.length || SQL_GOES_ON_COLUMN.test(text);
      // Behind a table's bracket no statement goes on with a quote or a comma.
      const rank = (sound ? 0 : 4) + 2 * (odd + oddBehind) + (known ? 0 : goesOn ? 2 : 1);
      misfit[index] += rank;
      endsOf[at].push({ index, close, sound, known, rank });
    }
    return reader;
  });
  kept = null;
  // Up to where the text belongs to the table before.
  let taken = 0;
  const budget = { steps: 4 * marks.length + 2_000_000 };
  // The names of each table that a dialect can have as its columns.
  const namesOf = [];
  // Adds the names that stand in the text from start to end to names, a Map from
  // the place of each to the place behind the comma before it.
  const addNames = (names, open, start, end, isPartition) => {
    let from = start;
    const isFirst = () => from <= open + 1 || (isPartition && heads.has(from));
    while (!isFirst() && /\s/.test(text[from - 1])) from -= 1;
    if (!isFirst() && text[from - 1] !== ",") from = nextPlace(",", start) + 1;
    for (; from <= end; from = nextPlace(",", from) + 1) {
      SQL_FUNCTION.lastIndex = from;
      if (isPartition && SQL_FUNCTION.test(text)) continue;
      SQL_NAME_BEHIND.lastIndex = from;
      const blanks = SQL_NAME_BEHIND.exec(text)?.[1].length ?? -1;
      if (blanks >= 0 && from + blanks >= start && from + blanks <= end) names.set(from + blanks, from);
    }
  };
  for (const [at, match] of matches.entries()) {
    if (match.index < taken && !ended.has(match.index)) continue;
    const open = opens[at];
    // A reading that takes a next statement in, where another ends before it, is
    // none, but for one that has it in a string.
    const first = Math.min(...endsOf[at].filter((end) => end.sound).map((end) => end.close));
    const next = behindEnd[firstFrom(behindEnd, Math.max(first, match.index) + 1, (place) => place)];
    // One in the text of the table before is there for its plain end only: what a
    // reading has behind that end is the other table's.
    const last = match.index < taken ? ended.get(match.index) : (next ?? Infinity);
    const own = endsOf[at].filter((end) => end.close <= last || (last === next && readers[end.index].holds(next)));
    // The plain end of the columns, unless it is the next statement's.
    const endFrom = (from) => {
      const end = ended.get(match.index) ?? -1;
      return end > from && !SQL_NEXT_CREATE.test(text.slice(from, end)) ? end : -1;
    };
    // Of two readings alike the one with comments in comments, which the "*/" left over
    // asks for, then the one with "#" comments, then the one with strings.
    const [best] = own.sort(
      (left, right) =>
        left.rank - right.rank ||
        Boolean(readings[right.index].nested) - Boolean(readings[left.index].nested) ||
        Boolean(readings[right.index].hash) - Boolean(readings[left.index].hash) ||
        Boolean(readings[left.index].places) - Boolean(readings[right.index].places) ||
        misfit[left.index] - misfit[right.index] ||
        left.close - right.close,
    );
    if (best && !best.known && !statements && lastEnd < open) continue;
    // The plain pattern reads on to the first ")" that ends a statement.
    const plainTo = tableEnds[firstFrom(tableEnds, open, (place) => place)] ?? text.length;
    const isInside = match.index < taken;
    const names = new Map();
    const partitions = new Map();
    const nameIn = (start, end, isPartition) => addNames(isPartition ? partitions : names, open, start, end, isPartition);
    const isEnded = (index) => ended.has(index);
    let to = plainTo;
    const walk = (ownTo, last = to) =>
      walkColumns(text, { open, to: last, plainTo, ownTo, isInside, matches, isEnded, nameIn, heads, others }, marks, dollars, nextPlace, budget);
    // Without a sound reading a mix of them can end the columns.
    const mixed = best?.sound ? null : walk(Math.max(taken, open), isInside ? to : text.length);
    let close = best?.close ?? -1;
    if (mixed?.close >= 0) close = mixed.close;
    else if (!best?.sound) close = Math.max(close, endFrom(best ? close : open));
    if (close < 0) {
      if (lastEnd < open) continue;
      const rest = text.slice(open, matches[at + 1]?.index);
      const end = /\)\s*(?:;|$|WITHOUT\b|STRICT\b)/i.exec(rest)?.index ?? rest.lastIndexOf(")");
      close = open + (end < 0 ? rest.length : end);
    }
    // A string of a table can hold such a ")" too.
    if (best?.sound) to = Math.max(to, close);
    const parts = best?.sound && readers[best.index].parts(open, close);
    // None of the readings is certain: what a sound one that ends the columns
    // there too has as a name with something behind it is a column as well.
    for (const other of parts ? own : []) {
      if (other === best || !other.sound || other.close !== close) continue;
      const nameIn = ({ text }) => SQL_COLUMN.exec(text)?.[1];
      const known = new Set(parts.map(nameIn));
      for (const part of readers[other.index].parts(open, close) ?? []) if (!known.has(nameIn(part)) && SQL_COLUMN_WITH_TYPE.test(part.text)) parts.push(part);
    }
    const isMixed = mixed?.close >= 0;
    const columns = parts
      ? parts.sort((left, right) => left.from - right.from).map((part) => part.text)
      : isMixed
        ? []
        : text.slice(open + 1, close).split(",");
    tables.push({ table: match[1], columns, index: match.index });
    // What a table in the text of another one goes on with is not known to be its.
    const before = taken;
    taken = Math.max(taken, close);
    if (!isMixed) for (const known of [names, partitions]) known.clear();
    const read = isMixed ? mixed : walk(taken);
    taken = isInside ? before : Math.max(taken, read?.taken ?? 0);
    // Without a sound reading, or out of steps, every name is one, up to the next
    // statement's CREATE TABLE.
    if (!read || (!parts && !isMixed)) nameIn(open + 1, Math.min(to, behindEnd[firstFrom(behindEnd, open, (place) => place)] ?? to));
    namesOf.push({ names, partitions, close, plainTo });
  }
  // What stands behind the columns and the start of another table is read from that
  // one's bracket.
  const nameOf = (from) => SQL_COLUMN.exec(text.slice(from, nextPlace(",", from)))?.[1];
  const namedBy = tables.map(({ columns }, index) => [
    ...columns.map((column) => SQL_COLUMN.exec(column)?.[1]),
    ...[...namesOf[index].names.values()].map(nameOf),
  ]);
  for (const [index, { columns }] of tables.entries()) {
    const known = new Set(columns.map((column) => SQL_COLUMN.exec(column)?.[1]));
    const { names, partitions, close, plainTo } = namesOf[index];
    // A name of its behind the start of another table, up to where the plain pattern
    // reads this one, is that one's where it has it, and stays this one's where none has.
    const others = new Set();
    let next = index + 1;
    const own = [...names]
      .sort((left, right) => left[0] - right[0])
      .filter(([at, from]) => {
        if (at <= Math.max(close, tables[index + 1]?.index ?? Infinity)) return true;
        if (at > plainTo) return false;
        for (; tables[next]?.index < at; next += 1) for (const column of namedBy[next]) others.add(column);
        return !others.has(nameOf(from));
      });
    for (const [, from] of [...new Map([...own, ...partitions])].sort((left, right) => left[0] - right[0])) {
      const column = text.slice(from, nextPlace(",", from));
      if (!known.has(SQL_COLUMN.exec(column)?.[1])) columns.push(column);
    }
  }
  return tables;
}
// The escapes of a code string: backslashes and quotes, with the letters of a value's
// kind before them (N'', q'[]'), or one other character.
const SQL_ESCAPES = /((?:(?<=^|\W|\\[nrt])(?:N?Q|[NEXB]|U&|_\w{1,12}))?)((?:\\[\\'"])+)|\\(.)/gis;
// The name a column's text starts with.
const SQL_COLUMN = /^\s*["`[]?([A-Za-z_]\w*)/;
// A name with a type behind it: on its line, or on the next where the column ends
// or goes on behind that.
const SQL_COLUMN_WITH_TYPE = new RegExp(
  '^\\s*["`[]?[A-Za-z_][^\\s,]*(?:[^\\S\\n]+(?:["`[$]|[A-Za-z_][\\w$.]*(?:[\\s,([]|$))|' +
    '\\s+["`[]?[A-Za-z_$][^\\s,(]*\\s*(?:$|[(,]|(?:DEFAULT|NOT|NULL|CHECK|REFERENCES|PRIMARY|UNIQUE|CONSTRAINT|COLLATE|GENERATED)\\b))',
  "i",
);
const SQL_VERB = /\b(SELECT|INSERT\s+INTO|UPDATE|DELETE\s+FROM|REPLACE\s+INTO)\b/i;
// The positions that make a SQL site: a verb followed by an identifier,
// and that identifier followed the way SQL goes on (the end, punctuation, or
// a SQL keyword, after at most one alias word), so "delete from the list of
// users" is not one.
const SQL_IDENTIFIER = '["`[]?([A-Za-z_][\\w$]*)["`\\]]?';
const SQL_GOES_ON =
  "(?=\\s*(?:$|[,;()])|\\s+(?:AS\\s+)?(?:[A-Za-z_]\\w*\\s*(?:$|[,;()])|(?:[A-Za-z_]\\w*\\s+)?(?:WHERE|JOIN|INNER|LEFT|RIGHT|OUTER|CROSS|ON|SET|VALUES|SELECT|ORDER|GROUP|LIMIT|OFFSET|HAVING|UNION|RETURNING|USING|DEFAULT)\\b))";
const SQL_WRITE_POSITIONS = [
  new RegExp(`\\b(?:INSERT|REPLACE)\\s+INTO\\s+${SQL_IDENTIFIER}${SQL_GOES_ON}`, "gi"),
  new RegExp(`\\bUPDATE\\s+${SQL_IDENTIFIER}\\s+SET\\b`, "gi"),
  new RegExp(`\\bDELETE\\s+FROM\\s+${SQL_IDENTIFIER}${SQL_GOES_ON}`, "gi"),
];
const SQL_READ_POSITION = new RegExp(`(?<!\\bDELETE\\s+)\\b(?:FROM|JOIN)\\s+${SQL_IDENTIFIER}${SQL_GOES_ON}`, "gi");
const SQL_NOT_COLUMN = /^(?:PRIMARY|FOREIGN|UNIQUE|CHECK|CONSTRAINT|KEY|INDEX)\b/i;

const moduleOf = (specifier, language) => {
  const name = String(specifier).replace(/^node:/, "");
  return name;
};
const inTable = (module, table) => table.some((entry) => module === entry || module.startsWith(`${entry}.`) || module.startsWith(`${entry}/`));

// Every outside fact: environment reads, calls on names from an outside
// module, tables made by CREATE TABLE, and SQL naming a known table. Facts
// become edges only where the project names the other side (바깥 rules),
// except environment reads and tables, which name themselves.
function outsideFacts({ code, root, files, rules }) {
  const named = (rules || []).flatMap((rule) => (rule["닿는 곳"] || []).map((place) => String(place["모듈"]).replace(/^node:/, "")));
  const tables = {
    javascript: [...OUTSIDE_MODULES.javascript, ...named],
    python: [...OUTSIDE_MODULES.python, ...named],
  };
  const env = [],
    calls = [],
    created = [],
    sqlUses = [];
  // CREATE TABLE in .sql files (read as text only).
  for (const relative of files.filter((item) => item.toLowerCase().endsWith(".sql"))) {
    const text = readText(root, relative);
    if (text === null) continue;
    const starts = lineStarts(text);
    for (const { table, columns, index } of createdTables(text, { statements: true }))
      created.push({ table, columns, path: relative, line: lineOfStarts(starts, index), from: null });
  }
  for (const [relative, analysis] of code.analyses) {
    const python = analysis.language === "python";
    const language = python ? "python" : "javascript";
    const mask = maskOfAnalysis(analysis);
    const inCode = (index) => !mask.trusted || Boolean(mask[index]);
    const line = (index) => lineOfStarts(analysis.starts, index);
    for (const pattern of ENV_PATTERNS[language])
      for (const match of analysis.text.matchAll(pattern)) {
        if (!inCode(match.index)) continue;
        // An assignment to it or a delete of it writes it (S2).
        const after = analysis.text.slice(match.index + match[0].length, match.index + match[0].length + 4);
        const before = analysis.text.slice(Math.max(0, match.index - 8), match.index);
        const write = /^\s*=(?!=)/.test(after) || /\bdelete\s+$/.test(before) || (language === "python" && /\bdel\s+$/.test(before));
        env.push({ name: match[1], path: relative, line: line(match.index), from: enclosingCode(code, relative, line(match.index)), write });
      }
    // const { HOME, PORT: port = 1 } = process.env: a read of each name.
    if (language === "javascript")
      for (const match of analysis.text.matchAll(/\b(?:const|let|var)\s*\{([^{}]*)\}\s*=\s*process\.env\b/g)) {
        if (!inCode(match.index)) continue;
        for (const part of match[1].split(",")) {
          const name = /^\s*([A-Za-z_][A-Za-z0-9_]*)/.exec(part)?.[1];
          if (name && !part.trim().startsWith("..."))
            env.push({ name, path: relative, line: line(match.index), from: enclosingCode(code, relative, line(match.index)), write: false });
        }
      }
    // Calls on names bound to an outside module.
    const bindings = new Map(analysis.semanticFacts.bindings.map((binding) => [binding.local, binding]));
    const rawLines = analysis.text.split("\n");
    for (const call of analysis.semanticFacts.calls) {
      if (call.construction) continue;
      let module = null,
        api = null;
      const [head, ...rest] = call.callee.split(".");
      const binding = bindings.get(head);
      if (binding && inTable(moduleOf(binding.specifier, language), tables[language])) {
        module = moduleOf(binding.specifier, language);
        api = rest.length ? rest.join(".") : binding.namespace ? head : binding.imported === "default" ? head : binding.imported;
      } else if (rest.length && !binding) {
        // fs.promises.readFile( keeps only "promises.readFile": its head is
        // read from the line.
        const before = new RegExp(
          `\\b([A-Za-z_$][\\w$]*)\\s*\\.\\s*${head.replace(/[$]/g, "\\$")}\\s*\\.\\s*${rest.join("\\s*\\.\\s*").replace(/[$]/g, "\\$")}\\s*\\(`,
        ).exec(rawLines[call.line - 1] || "");
        const outer = before && bindings.get(before[1]);
        if (outer && inTable(moduleOf(outer.specifier, language), tables[language])) {
          module = moduleOf(outer.specifier, language);
          api = call.callee;
        }
      } else if (python && !binding && !rest.length && call.callee === "open" && !analysis.boundNames?.has("open")) {
        module = "builtins";
        api = "open";
      }
      if (!module) continue;
      // An environment read is a 데이터 read already, not an outside call.
      if (module === "os" && ["getenv", "environ.get"].includes(api)) continue;
      calls.push({ module, api, path: relative, line: call.line, from: enclosingCode(code, relative, call.line) });
    }
    // Tables made in code strings, and SQL naming tables.
    for (const span of literalSpans(analysis.text, mask, python)) {
      for (const { table, columns } of createdTables(span.body))
        created.push({ table, columns, path: relative, line: line(span.start), from: enclosingCode(code, relative, line(span.start)) });
      const verb = SQL_VERB.exec(span.body);
      if (verb)
        sqlUses.push({
          verb: verb[1].toUpperCase().split(/\s+/)[0],
          body: span.body,
          path: relative,
          line: line(span.start),
          from: enclosingCode(code, relative, line(span.start)),
        });
    }
  }
  return { env, calls, created, sqlUses };
}

// Nodes and edges from the facts and the project's 바깥 rules.
function outsideLayer({ code, root, files, rules, codeIds }) {
  const facts = outsideFacts({ code, root, files, rules });
  const nodes = new Map();
  const references = [];
  const issues = [];
  const node = (id, value) => {
    if (!nodes.has(id)) nodes.set(id, { id, ...value });
    return nodes.get(id);
  };
  const ref = (type, from, to, at, judgement = false) =>
    references.push({ type, from, to, path: at.path, line: at.line, ...(judgement ? { judgement: true } : {}) });
  // Environment: a 데이터 node per name, read from the enclosing declaration.
  for (const item of facts.env) {
    node(`data:env:${item.name}`, { type: "데이터", kind: "env", name: item.name });
    ref(item.write ? "write" : "read", item.from, `data:env:${item.name}`, item);
  }
  // DB: tables and columns (포함), and SQL that names a known table.
  const known = new Map();
  for (const item of facts.created) {
    const table = item.table;
    const id = `db:${table}`;
    if (!known.has(table.toLowerCase())) known.set(table.toLowerCase(), id);
    node(id, { type: "DB", kind: "table", name: table, at: { path: item.path, line: item.line } });
    for (const part of item.columns) {
      const column = SQL_COLUMN.exec(part)?.[1];
      if (!column || SQL_NOT_COLUMN.test(part.trim())) continue;
      node(`${id}.${column}`, { type: "DB", kind: "column", name: column, table, at: { path: item.path, line: item.line } });
      ref("포함", id, `${id}.${column}`, item);
    }
  }
  // SQL (B2 of review round 1): a table counts only in its verb's own
  // position, decided per table: FROM <t> / JOIN <t> reads; INSERT INTO <t>,
  // REPLACE INTO <t>, UPDATE <t> … SET, DELETE FROM <t> write. Every string a
  // verb word made a candidate is listed with what was read from it.
  // A string is a SQL site only where a verb stands in its own position
  // followed by an identifier (round 2): FROM / JOIN <id> read; INSERT INTO,
  // REPLACE INTO, UPDATE <id> … SET, DELETE FROM <id> write. Each identifier
  // is a known table (an edge) or a table no CREATE TABLE gave (표를 모름).
  const sqlSites = [];
  for (const item of facts.sqlUses) {
    const found = new Map();
    const note = (name, access) => {
      const key = `${name.toLowerCase()}\u0000${access}`;
      if (!found.has(key)) found.set(key, { name, access, table: known.get(name.toLowerCase()) || null });
    };
    for (const pattern of SQL_WRITE_POSITIONS) for (const match of item.body.matchAll(pattern)) note(match[1], "write");
    for (const match of item.body.matchAll(SQL_READ_POSITION)) note(match[1], "read");
    if (!found.size) continue;
    const entries = [...found.values()].sort((a, b) => compare(a.access, b.access) || compare(a.name, b.name));
    for (const entry of entries) if (entry.table) ref(entry.access, item.from, entry.table, item);
    sqlSites.push({
      path: item.path,
      line: item.line,
      from: item.from,
      reads: entries.filter((entry) => entry.access === "read" && entry.table).map((entry) => entry.table),
      writes: entries.filter((entry) => entry.access === "write" && entry.table).map((entry) => entry.table),
      unknownTables: entries.filter((entry) => !entry.table).map(({ name, access }) => ({ name, access })),
      text: item.body.replace(/\s+/g, " ").trim().slice(0, 120),
    });
  }
  // Outside calls: an edge only where a 바깥 rule names the other side.
  const claims = (place, fact) =>
    String(place["모듈"]).replace(/^node:/, "") === fact.module &&
    (!place["파일"] || place["파일"].includes(fact.path)) &&
    (!place["줄"] || (place["줄"][0] <= fact.line && fact.line <= place["줄"][1])) &&
    (!place["선언"] || place["선언"].includes(fact.from));
  const narrow = (place) => Boolean(place["줄"] || place["선언"]);
  const unnamed = new Map();
  const unknownAccess = [];
  for (const fact of facts.calls) {
    const holders = [];
    (rules || []).forEach((rule, index) => {
      const place = (rule["닿는 곳"] || []).find((item) => claims(item, fact));
      if (place) holders.push({ rule, index, narrow: narrow(place) });
    });
    let holder = holders[0] || null;
    if (holders.length > 1) {
      const narrowed = holders.filter((item) => item.narrow);
      if (narrowed.length === 1) holder = narrowed[0];
      else {
        issues.push({
          종류: `바깥[${holders.map((item) => item.index).join(", ")}]`,
          path: `${fact.path}:${fact.line}`,
          reason: `규칙이 겹침 — ${fact.module}.${fact.api}를 바깥 규칙 둘 이상이 이름 붙였다(줄이나 선언으로 좁힌 것이 하나가 아니다)`,
        });
        continue;
      }
    }
    if (!holder) {
      const key = `${fact.module}\u0000${fact.path}`;
      if (!unnamed.has(key)) unnamed.set(key, { module: fact.module, path: fact.path, count: 0, apis: new Set() });
      unnamed.get(key).count += 1;
      unnamed.get(key).apis.add(fact.api);
      continue;
    }
    const rule = holder.rule;
    if (rule["종류"] === "외부 연결") {
      node(`ext:${rule["이름"]}`, { type: "외부 연결", kind: "named", name: rule["이름"], judgement: true });
      ref("코드→외부 연결", fact.from, `ext:${rule["이름"]}`, fact, true);
      continue;
    }
    node(`data:${rule["이름"]}`, { type: "데이터", kind: "named", name: rule["이름"], judgement: true });
    const last = fact.api.split(".").pop();
    if (READ_APIS.has(last)) ref("read", fact.from, `data:${rule["이름"]}`, fact, true);
    else if (WRITE_APIS.has(last)) ref("write", fact.from, `data:${rule["이름"]}`, fact, true);
    else unknownAccess.push({ ...fact, data: `data:${rule["이름"]}` });
  }
  // A 바깥 rule whose files are not scanned code is a rule issue.
  (rules || []).forEach((rule, index) => {
    for (const place of rule["닿는 곳"] || [])
      for (const file of place["파일"] || [])
        if (!code.analyses.has(file)) issues.push({ 종류: `바깥[${index}]`, path: file, reason: "규칙이 낡음 — 파일이 스캔한 코드에 없음", rule: index });
    for (const place of rule["닿는 곳"] || [])
      for (const id of place["선언"] || [])
        if (!codeIds.has(id))
          issues.push(withRenamed({ 종류: `바깥[${index}]`, path: id, reason: "규칙이 낡음 — 선언이 코드 노드가 아님", rule: index }, id, codeIds));
  });
  const unnamedList = [...unnamed.values()]
    .map((item) => ({ module: item.module, path: item.path, count: item.count, apis: [...item.apis].sort() }))
    .sort((a, b) => compare(a.module, b.module) || compare(a.path, b.path));
  return {
    nodes: [...nodes.values()].sort((a, b) => compare(a.id, b.id)),
    references,
    issues,
    lists: {
      unnamedOutsideCalls: unnamedList,
      unnamedOutsideCount: unnamedList.reduce((sum, item) => sum + item.count, 0),
      sqlSites: sqlSites.sort((a, b) => compare(a.path, b.path) || a.line - b.line),
      undecidedAccess: unknownAccess.sort((a, b) => compare(a.path, b.path) || a.line - b.line),
    },
    counts: {
      env: facts.env.length,
      envNames: new Set(facts.env.map((item) => item.name)).size,
      calls: facts.calls.length,
      tables: [...nodes.values()].filter((item) => item.type === "DB" && item.kind === "table").length,
    },
  };
}

// Files under the source root that were not read as code, kept apart from
// code that was read and left unresolved.
function notLookedAt(files, code, skipped) {
  const byExtension = new Map();
  let testCode = 0,
    unreadable = 0;
  for (const relative of files) {
    const extension = path.posix.extname(relative).toLowerCase() || "(확장자 없음)";
    if (code.analyses.has(relative)) continue;
    if (CODE_LANGUAGES[extension]) {
      if (classifySourcePath(relative, extension) === "test") testCode += 1;
      else unreadable += 1;
      continue;
    }
    byExtension.set(extension, (byExtension.get(extension) || 0) + 1);
  }
  return {
    files: [...byExtension.values()].reduce((sum, count) => sum + count, 0),
    byExtension: [...byExtension.entries()]
      .map(([extension, count]) => ({ extension, count }))
      .sort((a, b) => b.count - a.count || compare(a.extension, b.extension)),
    testCodeFiles: testCode,
    unreadableCodeFiles: unreadable,
    skipped: [...skipped.entries()].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count || compare(a.reason, b.reason)),
  };
}

// The original asks for the code no 기능's 처리 코드 reaches by following
// reference. Start from every 기능's resolved handler and follow resolved
// call and callback references. A file-level handler (a script, a command
// file) reaches the file and the calls made at its top level; a declaration in
// that file is reached only through a resolved reference. Reaching a class
// reaches its constructor (__init__ / constructor). "Not reached" means no
// resolved path was found, not that the code is dead.
function unreachedCode(code, functionNodes, extraCodeNodes, reach = reachClosure(code, functionNodes)) {
  const { visited } = reach;
  const files = [];
  for (const [relative, analysis] of code.analyses) {
    const unreached = analysis.symbols.filter((symbol) => !visited.has(symbol.id)).map((symbol) => symbol.id);
    const anyReached = visited.has(relative) || analysis.symbols.some((symbol) => visited.has(symbol.id));
    if (!unreached.length && anyReached) continue;
    files.push({ path: relative, nothingReached: !anyReached, declarations: unreached });
  }
  files.sort((a, b) => b.declarations.length - a.declarations.length || compare(a.path, b.path));
  return {
    declarations: files.reduce((sum, file) => sum + file.declarations.length, 0),
    filesNothingReached: files.filter((file) => file.nothingReached).length,
    filesPartlyReached: files.filter((file) => !file.nothingReached).length,
    files,
    startedFrom: functionNodes.reduce((sum, entry) => sum + entry.handlers.length + entry.entries.length, 0),
    extraCodeNodes: extraCodeNodes.size,
  };
}

// The reach closure itself, with the edges it follows: closed under them, so
// a walk that does not enter it finds exactly what it does not reach (G2).
function reachClosure(code, functionNodes) {
  const edges = new Map();
  // A boundary (경계) is not followed, nor any reference across it.
  const crossing = new Set(
    [...code.references.values()].filter((reference) => reference.type === "경계").map((reference) => `${reference.from}\0${reference.to}`),
  );
  for (const reference of code.references.values()) {
    if (reference.type === "경계" || crossing.has(`${reference.from}\0${reference.to}`)) continue;
    if (!edges.has(reference.from)) edges.set(reference.from, []);
    edges.get(reference.from).push(reference.to);
  }
  const constructors = new Map();
  for (const [relative, analysis] of code.analyses)
    for (const symbol of analysis.symbols)
      if (symbol.kind === "function" && ["__init__", "constructor"].includes(symbol.name)) {
        const owner = analysis.symbols.find((item) => item.kind === "class" && item.qualifiedName === symbol.scopePath);
        if (owner) constructors.set(owner.id, [...(constructors.get(owner.id) || []), symbol.id]);
      }
  const visited = new Set();
  // Reach starts from both roles: 처리 코드 and 입구. (A walk from 입구 that
  // stops at another 기능's 처리 코드 reaches nothing that 기능's own walk
  // does not, so the union is the same closure.)
  const queue = functionNodes.flatMap((entry) => [...entry.handlers, ...entry.entries]);
  while (queue.length) {
    const id = queue.pop();
    if (visited.has(id)) continue;
    visited.add(id);
    queue.push(...(edges.get(id) || []), ...(constructors.get(id) || []));
  }
  return { visited, edges, constructors };
}

// Two nodes never share an ID: a clash is a defect in ID construction, so the
// build stops with a reason instead of keeping both.
// A 코드 ID a rule or document names that is not a 코드 node: the
// declarations in the same file with the same last name segment (without an
// occurrence suffix "~N"). Source analysis 0.3.4 reads bodies it used to miss,
// so a nested function gains its container's prefix ("file#inner" becomes
// "file#outer.inner"). Lode never resolves the old ID silently: the issue
// names the candidates for the user to edit.
export function renamedCodeCandidates(id, codeIds) {
  const hash = String(id).indexOf("#");
  if (hash < 0) return [];
  const file = id.slice(0, hash);
  const last = (name) => name.slice(name.lastIndexOf(".") + 1).replace(/~\d+$/, "");
  const wanted = last(id.slice(hash + 1));
  const found = [];
  for (const other of codeIds) if (other !== id && other.startsWith(`${file}#`) && last(other.slice(file.length + 1)) === wanted) found.push(other);
  return found.sort(compare);
}

// The words an issue line adds for those candidates, or "".
export function renamedCodeNote(candidates) {
  if (!candidates.length) return "";
  // Lode cannot tell a renamed declaration from a mistyped ID that shares
  // its last segment, so even one candidate is a possibility.
  return `같은 이름의 선언: ${candidates.map((item) => `\`${item}\``).join(", ")} — 이름이 바뀌었을 수 있음`;
}

const withRenamed = (issue, id, codeIds) => {
  const candidates = renamedCodeCandidates(id, codeIds);
  if (!candidates.length) return issue;
  return { ...issue, reason: `${issue.reason} — ${renamedCodeNote(candidates)}`, renamed: candidates };
};

export function assertUniqueIds(nodes) {
  const seen = new Set(),
    clashes = [];
  for (const node of nodes) {
    if (seen.has(node.id)) clashes.push(node.id);
    seen.add(node.id);
  }
  if (clashes.length) fail("PRODUCT_GRAPH_DUPLICATE_NODE_ID", `같은 ID를 가진 노드가 둘 이상이다: ${[...new Set(clashes)].sort().slice(0, 20).join(", ")}`);
}

// The pre-lexer check, used only for a file whose lexer mask is not trusted:
// a match is code when no line comment starts before it on its line and it is
// not inside a string opened earlier on that line.
function startsInCodeOnLine(text, index, python) {
  const prefix = text.slice(text.lastIndexOf("\n", index - 1) + 1, index);
  let quote = null;
  for (let position = 0; position < prefix.length; position += 1) {
    const character = prefix[position];
    if (quote) {
      if (character === "\\") position += 1;
      else if (character === quote) quote = null;
    } else if (character === '"' || character === "'" || (!python && character === "`")) quote = character;
    else if (python ? character === "#" : character === "/" && prefix[position + 1] === "/") return false;
  }
  return quote === null;
}

// T1: the code a table row names. The row is found with the code mask
// (findRow); it is read like a function body: names that resolve to one
// declaration (a function named as a value, calls in inline functions),
// "namespace.member" through an import, and members of literal dynamic
// imports. A Python decorator row's handler is the definition it decorates.
function readTableRow(code, relative, text, index) {
  const analysis = code.analyses.get(relative);
  const python = relative.endsWith(".py");
  // Per file, once: the code mask, its bracket pairs, line starts and the
  // dynamic imports. A file read for several rows reuses them.
  code.rowFiles ??= new Map();
  if (!code.rowFiles.has(relative)) {
    const shared = analysis && analysis.text === text ? maskOfAnalysis(analysis) : codeMask(text, python ? "python" : "javascript");
    const mask = shared.trusted ? shared : Object.assign(new Uint8Array(shared.length).fill(1), { trusted: false });
    const starts = lineStarts(text);
    code.rowFiles.set(relative, { mask, pairs: bracketPairs(text, mask), starts, dynamic: python ? [] : dynamicImports(text, mask, starts) });
  }
  const { mask, pairs, dynamic } = code.rowFiles.get(relative);
  const row = findRow(text, mask, index, python, pairs);
  const targets = new Map();
  if (row.kind === "decorator") {
    // The decorated definition: the first line after the decorator lines that
    // is neither blank nor another decorator, if the scan has a declaration there.
    const lines = text.slice(row.end + 1).split("\n");
    let offset = 1;
    while (offset <= lines.length && /^\s*(?:@|$)/.test(lines[offset - 1])) offset += 1;
    const line = lineOf(text, index) + offset;
    const decorated = analysis?.symbols.find((symbol) => (symbol.kind === "function" || symbol.kind === "class") && symbol.line === line);
    if (decorated) targets.set(decorated.id, decorated);
    return {
      ...row,
      targets: [...targets.keys()].sort(),
      reason: decorated ? null : "데코레이터가 꾸미는 정의를 스캔이 선언으로 갖고 있지 않음",
      partial: null,
    };
  }
  // In a statement row the registering call itself is not a handler; its
  // arguments are read as before. Element rows are read whole.
  const skip = row.kind === "statement" ? statementCallChain(text, mask, pairs, row.start, row.end, index) : [];
  const { names, members } = rowNames(text, mask, row.start, row.end, skip);
  for (const name of names) {
    const target = code.resolveName(relative, name);
    if (target && target.kind !== "file") targets.set(target.id, target);
  }
  for (const [head, member] of members) {
    const target = code.resolveMember(relative, head, member);
    if (target) targets.set(target.id, target);
  }
  let dynamicReason = null;
  for (const item of dynamic.filter((entry) => entry.index >= row.start && entry.index < row.end)) {
    const outcome = code.resolveDynamic(relative, item);
    if (outcome.targets) for (const target of outcome.targets) targets.set(target.id, target);
    else
      dynamicReason =
        outcome.reason === "dynamic-import"
          ? "항목의 동적 import가 경로를 글자로 쓰지 않았거나 같은 식에서 이름을 꺼내지 않음"
          : outcome.reason === "external-import"
            ? "항목의 동적 import가 제품 밖 모듈을 가리킴"
            : "항목의 동적 import가 가리키는 모듈에서 그 이름의 함수·클래스 선언을 찾지 못함 (상수일 수 있음)";
  }
  return {
    ...row,
    targets: [...targets.keys()].sort(),
    reason: targets.size ? null : dynamicReason || "항목 안에 하나의 선언으로 풀리는 이름이 없음",
    // Some of the row resolved, but a dynamic import in it did not.
    partial: targets.size && dynamicReason ? dynamicReason : null,
  };
}
