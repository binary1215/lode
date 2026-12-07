// Code a person starts directly (G2): the signs that a read code file, or a
// manifest, declares the file to be a program of its own. Lode reads these
// signs from text and runs nothing. A sign is not a claim that the file is a
// 기능, nor that it is unused: the list it feeds is a report, and only a
// project rule ("실행 표시": true) turns such files into 기능.
//
// The signs are a table of data read by one mechanism (by 자리, where the
// shape is looked for), like the UI binding patterns. The entries are the
// concept for the languages read today, not a target set; a language added
// later brings its own entries. Only these exact shapes count; a near shape
// is not a sign.

import path from "node:path";

const compare = (left, right) => (left < right ? -1 : left > right ? 1 : 0);

export const STARTED_DIRECTLY_SIGNS = Object.freeze([
  Object.freeze({
    이름: "파이썬 실행 조건",
    언어: "python",
    자리: "줄 머리 코드",
    글자: "__main__",
    // Column 0, code; "__main__" inside a string; == only, __name__ first.
    모양: String.raw`^if[ \t]+__name__[ \t]*==[ \t]*(?<literal>["'])__main__\k<literal>[ \t]*:`,
    설명: '맨 위 수준(들여쓰기 없음)의 if __name__ == "__main__": (따옴표는 둘 다, == 둘레 공백은 있어도 없어도, 같은 줄의 호출과 뒤 주석 포함. 조건에 and 같은 것을 더한 것은 아니다)',
  }),
  Object.freeze({
    이름: "모듈 실행 비교",
    언어: "javascript",
    자리: "맨 위 코드",
    글자: "require.main",
    모양: String.raw`(?<![\w$.])require\.main[ \t]*===?[ \t]*module(?![\w$])`,
    설명: "맨 위 코드(어떤 함수 몸체 밖. 이름 없는 함수와 화살표 함수 안도 아니다)의 require.main === module 또는 require.main == module",
  }),
  Object.freeze({
    이름: "모듈 실행 비교",
    언어: "javascript",
    자리: "맨 위 코드",
    글자: "import.meta.main",
    모양: String.raw`(?<![\w$.!])(?<!![ \t]+)import\.meta\.main(?![\w$])`,
    설명: "맨 위 코드(어떤 함수 몸체 밖)의 import.meta.main (앞에 !가 붙은 것은 아니다)",
  }),
  Object.freeze({
    이름: "모듈 실행 비교",
    언어: "javascript",
    자리: "맨 위 비교",
    글자: "process.argv[1]",
    한쪽: String.raw`(?<![\w$.])process\.argv\[1\]`,
    다른쪽: String.raw`(?<![\w$.])import\.meta\.(?:url|filename)(?![\w$])|(?<![\w$.])__filename(?![\w$])`,
    설명: "맨 위 코드(어떤 함수 몸체 밖) 한 줄의 === 또는 == 비교 하나에서 한쪽이 process.argv[1]을, 다른 쪽이 모듈 자신의 자리(import.meta.url, import.meta.filename, __filename)를 적은 것 (둘레의 변환 호출 포함)",
  }),
  Object.freeze({
    이름: "패키지 실행 모듈",
    언어: "python",
    자리: "파일 이름",
    파일: "__main__.py",
    설명: "패키지를 실행할 때 도는 모듈 __main__.py",
  }),
  Object.freeze({
    이름: "인터프리터 줄",
    언어: "모든 코드",
    자리: "첫 줄",
    모양: "^#!",
    설명: "읽은 코드 파일의 첫 줄이 #!로 시작한다 (Lode는 파일 맨 앞의 BOM 하나를 떼고 읽는다)",
  }),
  Object.freeze({
    이름: "매니페스트 명령",
    언어: "모든 코드",
    자리: "매니페스트",
    파일: "package.json",
    항목: "scripts",
    설명: "package.json scripts 값을 공백과 &&, ||, ;, |로 나눈 낱말 하나가, 그 매니페스트 폴더 기준으로 읽은 코드 파일의 경로다 (따옴표 한 쌍으로 감싼 낱말은 따옴표를 떼고 본다. 폴더를 바꾸는 cd·pushd 낱말 뒤의 낱말은 읽지 않는다. 서브셸의 괄호는 낱말에서 떼고 본다). 명령이 그 파일을 적었다는 것만 읽는다",
  }),
]);

// Code in languages Lode does not read (G3): a fixed list of extensions, an
// illustration and not a claim of completeness. Documents, images and data
// are not code. Vue, Svelte and HTML files are read for UI wiring and are not here.
export const OTHER_LANGUAGE_CODE_EXTENSIONS = Object.freeze(
  [
    ".go",
    ".rs",
    ".java",
    ".kt",
    ".kts",
    ".scala",
    ".groovy",
    ".gradle",
    ".swift",
    ".m",
    ".mm",
    ".c",
    ".h",
    ".cc",
    ".cpp",
    ".cxx",
    ".hpp",
    ".hh",
    ".hxx",
    ".cs",
    ".fs",
    ".vb",
    ".rb",
    ".php",
    ".pl",
    ".pm",
    ".lua",
    ".r",
    ".dart",
    ".ex",
    ".exs",
    ".erl",
    ".hs",
    ".clj",
    ".jl",
    ".zig",
    ".nim",
    ".ml",
    ".mli",
    ".elm",
    ".sol",
    ".asm",
    ".s",
    ".f90",
    ".pas",
    ".vbs",
    ".tcl",
    ".awk",
    ".sh",
    ".bash",
    ".zsh",
    ".fish",
    ".ps1",
    ".psm1",
    ".bat",
    ".cmd",
  ].sort(compare),
);

export function otherLanguageCode(byExtension) {
  const known = new Set(OTHER_LANGUAGE_CODE_EXTENSIONS);
  return byExtension.filter((item) => known.has(item.extension)).map((item) => ({ extension: item.extension, count: item.count }));
}

const lineOfIndex = (text, index) => {
  let line = 1;
  for (let at = text.indexOf("\n"); at >= 0 && at < index; at = text.indexOf("\n", at + 1)) line += 1;
  return line;
};

// Whether an index of a JavaScript file (the code view: comments and string
// contents blanked) lies in a function body of any kind: a declared, named
// or anonymous function, a method, or an arrow function (block or expression
// body). Read from brackets only; a block of if, for, while, switch, catch,
// with, try, else, a class body or an object literal is not a function.
// "await" heads the loop of "for await (…) {".
const NOT_FUNCTION_HEADS = new Set(["if", "for", "while", "switch", "catch", "with", "await"]);
function insideFunction(view, index) {
  const openers = [];
  for (let at = 0; at < index; at += 1) {
    const char = view[at];
    if (char === "{" || char === "(" || char === "[") openers.push(at);
    else if ((char === "}" || char === ")" || char === "]") && openers.length) openers.pop();
  }
  // A brace that opens a function body: after "=>", or after the ")" of a
  // parameter list whose head is not a statement keyword.
  const functionBrace = (open) => {
    const before = view.slice(0, open).trimEnd();
    if (before.endsWith("=>")) return true;
    if (!before.endsWith(")")) return false;
    let depth = 0,
      at = before.length - 1;
    for (; at >= 0; at -= 1) {
      if (before[at] === ")") depth += 1;
      else if (before[at] === "(" && (depth -= 1) === 0) break;
    }
    const head = /([A-Za-z_$][\w$]*)\s*$/.exec(before.slice(0, Math.max(at, 0)))?.[1];
    return !NOT_FUNCTION_HEADS.has(head);
  };
  // An arrow at this level before the index, after the last separator: the
  // index is in that arrow's expression body.
  const arrowBefore = (from, to, separators) => {
    let depth = 0,
      arrow = false;
    for (let at = from; at < to; at += 1) {
      const char = view[at];
      if ("([{".includes(char)) depth += 1;
      else if (")]}".includes(char)) depth -= 1;
      else if (depth === 0 && separators.includes(char)) arrow = false;
      else if (depth === 0 && char === "=" && view[at + 1] === ">") arrow = true;
    }
    return arrow;
  };
  const levels = [-1, ...openers];
  for (let level = 0; level < levels.length; level += 1) {
    const open = levels[level];
    const end = level + 1 < levels.length ? levels[level + 1] : index;
    const statementLevel = open < 0 || view[open] === "{";
    if (arrowBefore(open + 1, end, statementLevel ? ";\n," : ",")) return true;
    if (open >= 0 && view[open] === "{" && functionBrace(open)) return true;
  }
  return false;
}

// The line of each key of the manifest's scripts object, found by reading
// the JSON text itself (a value equal to a key, or "scripts" written earlier
// in the file, does not move it).
function scriptKeyLines(text, member) {
  const lines = new Map();
  const stack = [];
  let line = 1;
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at];
    if (char === "\n") line += 1;
    else if (char === "{" || char === "[") stack.push({ object: char === "{", key: null, expectKey: char === "{" });
    else if (char === "}" || char === "]") stack.pop();
    else if (char === ",") {
      const top = stack.at(-1);
      if (top?.object) top.expectKey = true;
    } else if (char === ":") {
      const top = stack.at(-1);
      if (top) top.expectKey = false;
    } else if (char === '"') {
      let end = at + 1;
      while (end < text.length && text[end] !== '"') end += text[end] === "\\" ? 2 : 1;
      const top = stack.at(-1);
      if (top?.object && top.expectKey) {
        let name;
        try {
          name = JSON.parse(text.slice(at, end + 1));
        } catch {
          name = null;
        }
        top.key = name;
        if (stack.length === 2 && stack[0].key === member && name !== null && !lines.has(name)) lines.set(name, line);
      }
      at = end;
    }
  }
  return lines;
}

// One operand of a comparison on one line: from the operator outwards to the
// nearest boundary at the same bracket depth.
function operand(line, from, step) {
  let level = 0,
    index = from;
  const opening = step < 0 ? "([{" : ")]}",
    closing = step < 0 ? ")]}" : "([{";
  for (; index >= 0 && index < line.length; index += step) {
    const char = line[index];
    if (closing.includes(char)) level += 1;
    else if (opening.includes(char)) {
      if (level === 0) break;
      level -= 1;
    } else if (level === 0) {
      if (",;?:".includes(char)) break;
      const pair = step < 0 ? line.slice(index - 1, index + 1) : line.slice(index, index + 2);
      if (pair === "&&" || pair === "||") break;
      // An assignment (=) that is not part of a comparison operator.
      if (char === "=" && !"=!<>".includes(line[index - 1] || "") && line[index + 1] !== "=") break;
    }
  }
  return step < 0 ? line.slice(index + 1, from + 1) : line.slice(from, index);
}

// The comparison operators (=== and ==, never !== or !=) on one line of code.
function comparisons(line) {
  const found = [];
  const expression = /={2,3}/g;
  for (let match; (match = expression.exec(line));) {
    const before = line[match.index - 1] || "";
    if (before === "!" || before === "=" || before === "<" || before === ">" || line[match.index + match[0].length] === "=") continue;
    found.push({ start: match.index, end: match.index + match[0].length });
  }
  return found;
}

// Reads every sign of the table. code.analyses holds the read code files
// (tests left out); maskOf(analysis) and strictView(analysis) are the build's
// one code mask and its view with comments and string contents blanked;
// topLevel(relative, line) is true when no declaration encloses the line.
// Returns Map(path -> [{sign, path, line, script?}]).
export function readStartedDirectlySigns({ code, manifests, readText, maskOf, strictView, topLevel, signs = STARTED_DIRECTLY_SIGNS }) {
  const found = new Map();
  const add = (file, item) => {
    if (!found.has(file)) found.set(file, []);
    const list = found.get(file);
    if (!list.some((other) => other.sign === item.sign && other.path === item.path && other.line === item.line && other.script === item.script))
      list.push(item);
  };
  for (const [relative, analysis] of code.analyses) {
    const text = analysis.text;
    const language = analysis.language === "python" ? "python" : "javascript";
    let mask = null,
      view = null;
    for (const sign of signs) {
      if (sign.언어 !== "모든 코드" && sign.언어 !== language) continue;
      // A cheap first look: the shape's own letters must be in the text.
      if (sign.글자 && !text.includes(sign.글자)) continue;
      if (sign.자리 === "첫 줄") {
        if (new RegExp(sign.모양).test(text.slice(0, text.indexOf("\n") < 0 ? text.length : text.indexOf("\n"))))
          add(relative, { sign: sign.이름, path: relative, line: 1 });
      } else if (sign.자리 === "파일 이름") {
        if (path.posix.basename(relative) === sign.파일) add(relative, { sign: sign.이름, path: relative, line: 1 });
      } else if (sign.자리 === "줄 머리 코드") {
        const expression = new RegExp(sign.모양, "gmd");
        for (const match of text.matchAll(expression)) {
          mask ??= maskOf(analysis);
          if (!mask.trusted) break;
          const literal = match.indices.groups?.literal;
          // The match starts in code; its literal part is inside a string.
          if (mask[match.index] !== 1 || (literal && mask[literal[1]] !== 0)) continue;
          add(relative, { sign: sign.이름, path: relative, line: lineOfIndex(text, match.index) });
        }
      } else if (sign.자리 === "맨 위 코드" || sign.자리 === "맨 위 비교") {
        mask ??= maskOf(analysis);
        if (!mask.trusted) continue;
        view ??= strictView(analysis);
        if (sign.자리 === "맨 위 코드") {
          for (const match of view.matchAll(new RegExp(sign.모양, "g"))) {
            const line = lineOfIndex(view, match.index);
            if (topLevel(relative, line) && !insideFunction(view, match.index)) add(relative, { sign: sign.이름, path: relative, line });
          }
          continue;
        }
        const one = new RegExp(sign.한쪽),
          other = new RegExp(sign.다른쪽);
        if (!one.test(view)) continue;
        let start = 0;
        view.split("\n").forEach((line, index) => {
          const lineStart = start;
          start += line.length + 1;
          if (!one.test(line) || !other.test(line) || !topLevel(relative, index + 1)) return;
          for (const operator of comparisons(line)) {
            const left = operand(line, operator.start - 1, -1),
              right = operand(line, operator.end, 1);
            if (((one.test(left) && other.test(right)) || (other.test(left) && one.test(right))) && !insideFunction(view, lineStart + operator.start)) {
              add(relative, { sign: sign.이름, path: relative, line: index + 1 });
              break;
            }
          }
        });
      }
    }
  }
  // Manifest commands: the package.json files the bin rule reads.
  for (const sign of signs.filter((item) => item.자리 === "매니페스트")) {
    for (const manifest of manifests.filter((item) => path.posix.basename(item) === sign.파일)) {
      const text = readText(manifest);
      let document;
      try {
        document = JSON.parse(text || "null");
      } catch {
        continue;
      }
      const scripts = document?.[sign.항목];
      if (!scripts || typeof scripts !== "object" || Array.isArray(scripts)) continue;
      const base = path.posix.dirname(manifest);
      const keyLines = scriptKeyLines(text, sign.항목);
      for (const [name, value] of Object.entries(scripts)) {
        if (typeof value !== "string") continue;
        const line = keyLines.get(name) ?? 1;
        for (const raw of value.split(/&&|\|\||;|\||\s+/)) {
          // A subshell's parentheses are not part of the word: "(cd x" is cd.
          const bare = raw.replace(/^\(+/, "").replace(/\)+$/, "");
          const token = /^(["'])(.*)\1$/.exec(bare)?.[2] ?? bare;
          // After a word that changes the folder, the words are not read:
          // a path there is not relative to the manifest's folder.
          if (token === "cd" || token === "pushd") break;
          if (!token || /[=*?$`{}<>\\]/.test(token)) continue;
          const resolved = path.posix.normalize(path.posix.join(base === "." ? "" : base, token)).replace(/^\.\//, "");
          if (resolved.startsWith("../") || !code.analyses.has(resolved)) continue;
          add(resolved, { sign: sign.이름, path: manifest, line, script: name });
        }
      }
    }
  }
  for (const list of found.values())
    list.sort((a, b) => compare(a.path, b.path) || a.line - b.line || compare(a.sign, b.sign) || compare(a.script || "", b.script || ""));
  return found;
}

// The list of part A. reached is the closure the unreached list uses (closed
// under the references it follows); edges and constructors are that walk's.
// For each listed file: the walk from its file node that does not enter
// reached nodes, counting the same declarations the unreached list counts.
// The union is one walk from every listed file.
export function startedDirectlyList({ signs, reached, edges, constructors, declarations, taken = new Set(), takenRules = 0 }) {
  const walk = (starts) => {
    const seen = new Set(),
      stack = [...starts];
    while (stack.length) {
      const id = stack.pop();
      if (seen.has(id) || reached.has(id)) continue;
      seen.add(id);
      stack.push(...(edges.get(id) || []), ...(constructors.get(id) || []));
    }
    let count = 0;
    for (const id of seen) if (declarations.has(id)) count += 1;
    return count;
  };
  const files = [];
  let reachedWithSign = 0,
    takenByRule = 0;
  for (const [file, items] of signs) {
    if (taken.has(file)) {
      takenByRule += 1;
      continue;
    }
    if (reached.has(file)) {
      reachedWithSign += 1;
      continue;
    }
    files.push({ path: file, declarations: walk([file]), signs: items });
  }
  files.sort((a, b) => b.declarations - a.declarations || compare(a.path, b.path));
  return {
    signedFiles: signs.size,
    files,
    total: walk(files.map((item) => item.path)),
    reachedWithSign,
    ...(takenRules ? { takenByRule } : {}),
    signs: STARTED_DIRECTLY_SIGNS.map((sign) => ({ 이름: sign.이름, 언어: sign.언어, 설명: sign.설명 })),
  };
}
