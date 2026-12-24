// Per-file facts the product graph reads for call precision (approved
// 2026-11-15), from the shared scan's masked text (comments and strings are
// spaces, offsets unchanged). Lexical only; nothing here is stored.
//  - scopes: each function's parameters and locals, for "a function held in a
//    parameter or local" (바) and for "v = new C(...)" receivers (마);
//  - values: module-level value bindings (const fail = failWith("X")), for 다;
//  - exports: re-exports and local export lists, for 라.
import { namesBeforeBrackets, pythonImportSpans } from "./source-analysis.mjs";

const isBlank = (character) => character === " " || character === "\t" || character === "\n" || character === "\r" || character === "\v" || character === "\f";
const IDENTIFIER = /[A-Za-z_$][\w$]*/y;

function bracketPartners(masked) {
  const partner = new Int32Array(masked.length).fill(-1);
  const stack = [];
  for (let index = 0; index < masked.length; index += 1) {
    const character = masked[index];
    if (character === "(" || character === "[" || character === "{") stack.push(index);
    else if ((character === ")" || character === "]" || character === "}") && stack.length) {
      const open = stack.pop();
      partner[open] = index;
      partner[index] = open;
    }
  }
  return partner;
}

// Bracket depth at every index (0 at module level).
function depthArray(masked) {
  const depth = new Int32Array(masked.length + 1);
  let current = 0;
  for (let index = 0; index < masked.length; index += 1) {
    depth[index] = current;
    const character = masked[index];
    if (character === "(" || character === "[" || character === "{") current += 1;
    else if (character === ")" || character === "]" || character === "}") current = Math.max(0, current - 1);
  }
  depth[masked.length] = current;
  return depth;
}

function splitTopLevel(text) {
  const parts = [];
  let depth = 0,
    start = 0;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if ("([{".includes(character)) depth += 1;
    else if (")]}".includes(character)) depth -= 1;
    else if (character === "," && depth === 0) {
      parts.push(text.slice(start, index));
      start = index + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

// Names bound by a destructuring pattern or one parameter.
function patternNames(part) {
  const text = part
    .trim()
    .replace(/^\.\.\./, "")
    .replace(/^\*{1,2}/, "")
    .replace(/^(?:public|private|protected|readonly|override)\s+/, "");
  if (text.startsWith("{") || text.startsWith("[")) {
    const inner = text.slice(1, text.lastIndexOf(text[0] === "{" ? "}" : "]"));
    return splitTopLevel(inner).flatMap((item) => {
      const value = item.includes(":") && text[0] === "{" ? item.slice(item.indexOf(":") + 1) : item;
      return patternNames(value.split("=")[0]);
    });
  }
  IDENTIFIER.lastIndex = 0;
  const name = IDENTIFIER.exec(text)?.[0];
  return name ? [name] : [];
}

const parameterNames = (text) => splitTopLevel(text).flatMap((part) => patternNames(part.split("=")[0]));

// Where the first item of a list ordered by at(item) stands that is not below value.
export function firstFrom(list, value, at) {
  let low = 0;
  let high = list.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (at(list[middle]) < value) low = middle + 1;
    else high = middle;
  }
  return low;
}

// The scopes of a file by position, made once: where the innermost one changes,
// in order ({ index, scope }), and the scope around each. null when two of them
// only overlap.
const scopeOrders = new WeakMap();
function scopeOrder(scopes) {
  const kept = scopeOrders.get(scopes);
  if (kept?.count === scopes.length) return kept.order;
  const changes = [];
  const around = new Map();
  const open = [];
  const closeUntil = (index) => {
    while (open.length && open.at(-1).end <= index) {
      const { end } = open.pop();
      changes.push({ index: end, scope: open.at(-1) ?? null });
    }
  };
  // Of two with one range the first is the inner one.
  const ordered = scopes
    .map((scope, at) => ({ scope, at }))
    .filter(({ scope }) => scope.start + 1 < scope.end)
    .sort((a, b) => a.scope.start - b.scope.start || b.scope.end - a.scope.end || b.at - a.at);
  let nested = true;
  for (const { scope } of ordered) {
    closeUntil(scope.start + 1);
    const outer = open.at(-1) ?? null;
    if (outer && outer.end < scope.end) nested = false;
    around.set(scope, outer);
    open.push(scope);
    changes.push({ index: scope.start + 1, scope });
  }
  closeUntil(Infinity);
  const order = nested ? { changes, around } : null;
  scopeOrders.set(scopes, { count: scopes.length, order });
  return order;
}

// The scopes whose range holds index, the smallest first: looked up where they
// nest, asked one by one where two of them only overlap.
function scopesAt(scopes, index) {
  const order = scopeOrder(scopes);
  if (!order) return scopes.filter((scope) => scope.start < index && index < scope.end).sort((a, b) => a.end - a.start - (b.end - b.start));
  const held = [];
  let scope = order.changes[firstFrom(order.changes, index + 1, (change) => change.index) - 1]?.scope ?? null;
  for (; scope; scope = order.around.get(scope)) held.push(scope);
  return held;
}

// Smallest scope whose range holds index, or null (module level).
export const innermostScope = (scopes, index) => scopesAt(scopes, index)[0] ?? null;

function addLocal(target, name, entry) {
  if (!target.locals.has(name)) target.locals.set(name, []);
  target.locals.get(name).push(entry);
}

// End of a module-level statement that starts at start: a ";" at depth 0, or
// a line end at depth 0 that is not continued by an operator on either side.
function statementEnd(masked, start, depth) {
  const base = depth[start];
  for (let index = start; index < masked.length; index += 1) {
    if (depth[index] < base) return index;
    if (depth[index] !== base) continue;
    const character = masked[index];
    if (character === ";") return index + 1;
    if (character === "\n") {
      let before = index - 1;
      while (before >= start && isBlank(masked[before])) before -= 1;
      let after = index + 1;
      while (after < masked.length && isBlank(masked[after])) after += 1;
      const continued = "=(,+-*/%?:|&{[<>!".includes(masked[before] || "") || ".?:+-*/%|&,=)]}>".includes(masked[after] || "");
      if (!continued) return index;
    }
  }
  return masked.length;
}

export function javascriptFacts(text, masked, sites) {
  const pairs = bracketPartners(masked);
  const depth = depthArray(masked);
  const scopes = [];
  const scopeWith = (start, end, parameters) => {
    if (end < 0) return;
    scopes.push({ start, end, params: new Set(parameterNames(parameters)), locals: new Map() });
  };
  const bodyAfter = (close) => {
    let after = close + 1;
    while (isBlank(masked[after] || "x")) after += 1;
    if (masked[after] === ":") while (after < masked.length && !"{};=".includes(masked[after])) after += 1;
    return masked[after] === "{" ? pairs[after] : -1;
  };
  for (const match of masked.matchAll(/\bfunction\b\s*\*?\s*(?:[A-Za-z_$][\w$]*)?\s*\(/g)) {
    const open = match.index + match[0].length - 1;
    const close = pairs[open];
    if (close >= 0) scopeWith(open, bodyAfter(close), masked.slice(open + 1, close));
  }
  for (const site of sites) {
    const open = masked.indexOf("(", site.nameIndex);
    if (open >= 0 && pairs[open] >= 0) scopeWith(open, site.close, masked.slice(open + 1, pairs[open]));
  }
  for (let arrow = masked.indexOf("=>"); arrow >= 0; arrow = masked.indexOf("=>", arrow + 2)) {
    let before = arrow - 1;
    while (before >= 0 && isBlank(masked[before])) before -= 1;
    let start, parameters;
    if (masked[before] === ")" && pairs[before] >= 0) {
      start = pairs[before];
      parameters = masked.slice(start + 1, before);
    } else if (/[\w$]/.test(masked[before] || "")) {
      start = before;
      while (start > 0 && /[\w$]/.test(masked[start - 1])) start -= 1;
      parameters = masked.slice(start, before + 1);
    } else continue;
    let body = arrow + 2;
    while (isBlank(masked[body] || "x")) body += 1;
    let end;
    if (masked[body] === "{") end = pairs[body];
    else {
      // An expression body runs to a "," or ";" at its depth or an unmatched closer.
      end = body;
      const base = depth[body];
      for (; end < masked.length; end += 1) {
        if (depth[end] < base) break;
        if (depth[end] === base && (masked[end] === "," || masked[end] === ";")) break;
      }
    }
    scopeWith(start, end, parameters);
  }
  const moduleScope = { start: -1, end: masked.length + 1, params: new Set(), locals: new Map() };
  const ownerOf = (index) => innermostScope(scopes, index) || moduleScope;
  // An initializer that loads a module (require(...), await import(...)) makes
  // an import binding of the shared scan, not a variable holding a function.
  const loadsModule = (rest) => /^\s*(?::[^=;]+)?=\s*(?:require\s*\(|await\s+import\s*\()/.test(rest);
  for (const match of masked.matchAll(/\b(const|let|var)\s+(?:([A-Za-z_$][\w$]*)|([{[]))/g)) {
    if (match[2]) {
      const rest = masked.slice(match.index + match[0].length, match.index + match[0].length + 200);
      const created = match[1] === "const" ? /^\s*(?::[^=;]+)?=\s*new\s+([A-Za-z_$][\w$]*)\s*[(<]/.exec(rest) : null;
      // A function expression bound to a name is a declaration of the shared
      // scan (kind binding), not a variable that holds some function.
      const declared = /^\s*(?::[^=;]+)?=\s*(?:async\b\s*)?(?:function\b|\([^)]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>)/.test(rest);
      addLocal(ownerOf(match.index), match[2], {
        kind: declared ? "function-binding" : loadsModule(rest) ? "import" : created ? "const-new" : match[1],
        className: created?.[1] ?? null,
        index: match.index,
      });
    } else {
      const open = match.index + match[0].length - 1;
      if (pairs[open] < 0) continue;
      const kind = loadsModule(masked.slice(pairs[open] + 1, pairs[open] + 200)) ? "import" : match[1];
      for (const name of patternNames(masked.slice(open, pairs[open] + 1))) addLocal(ownerOf(match.index), name, { kind, className: null, index: match.index });
    }
  }
  for (const match of masked.matchAll(/\bcatch\s*\(\s*([A-Za-z_$][\w$]*)/g))
    addLocal(ownerOf(match.index), match[1], { kind: "catch", className: null, index: match.index });
  // Module-level value bindings: "const name = <not a function, not a module>".
  const values = [];
  for (const match of masked.matchAll(/\b(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=;]+)?=(?!=|>)/g)) {
    if (depth[match.index] !== 0) continue;
    const initializer = masked.slice(match.index + match[0].length, match.index + match[0].length + 200);
    if (/^\s*(?:async\b\s*)?(?:function\b|\([^)]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>)/.test(initializer)) continue;
    if (/^\s*(?:require\s*\(|await\s+import\s*\()/.test(initializer)) continue;
    const valueAt = match.index + match[0].length;
    const endIndex = statementEnd(masked, match.index, depth);
    values.push({
      name: match[1],
      startIndex: match.index,
      endIndex,
      // A const that is a literal or an instance is never a function.
      data: /\bconst\s/.test(match[0]) && !mayHoldFunction(text, masked, valueAt, false) && !choosesOrReads(masked, pairs, valueAt, endIndex),
    });
  }
  // Exports: "export { a, b as c } from", "export * from", and a local list.
  const exports = [];
  const specifierAt = (index) => /^\s*["']([^"']+)["']/.exec(text.slice(index, index + 600))?.[1] ?? null;
  const listItems = (list) =>
    list
      .split(",")
      .map((item) => item.trim().split(/\s+as\s+/))
      .filter((parts) => parts[0])
      .map((parts) => ({ local: parts[0].replace(/^type\s+/, ""), exported: parts[1] || parts[0].replace(/^type\s+/, "") }));
  // The specifier is a string, blanked in the masked text: read it from the
  // original text right after "from".
  for (const match of masked.matchAll(/\bexport\s+(?:type\s*)?\{([^}]*)\}(\s*from\b)?/g)) {
    if (match[2]) {
      const specifier = specifierAt(match.index + match[0].length);
      if (specifier) for (const item of listItems(match[1])) exports.push({ kind: "re-export", imported: item.local, exported: item.exported, specifier });
    } else for (const item of listItems(match[1])) exports.push({ kind: "local", local: item.local, exported: item.exported });
  }
  for (const match of masked.matchAll(/\bexport\s*\*\s*from\b/g)) {
    const specifier = specifierAt(match.index + match[0].length);
    if (specifier) exports.push({ kind: "star", specifier });
  }
  // The default export by name: "export default function run", "export
  // default class Store", "export default run;". An anonymous default class
  // is itself the declaration "default".
  for (const match of masked.matchAll(/\bexport\s+default\s+(?:async\s+)?(?:function\s*\*?\s*|class\s+)?([A-Za-z_$][\w$]*)/g))
    if (!["function", "class", "async", "extends"].includes(match[1])) exports.push({ kind: "local", local: match[1], exported: "default" });
  // "new C(...)" sites: a construction is a reference to C (its constructor).
  const constructions = [];
  for (const match of masked.matchAll(/\bnew\s+([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)?)\s*[(<]/g))
    constructions.push({ callee: match[1], index: match.index + match[0].indexOf(match[1], 3) });
  return { scopes, moduleScope, values, exports, constructions };
}

const NOT_CALLABLE_WORDS = new Set(["true", "false", "null", "undefined", "NaN", "Infinity", "typeof", "void", "delete"]);
const TYPE_WORDS = new Set(["string", "number", "boolean", "bigint", "symbol", "object", "any", "unknown", "never"]);

// Whether the value that starts after index (after ":" or "=") can be a
// function held by name: anything but a literal or an instance. A string, a
// template and a regular expression are blank in the masked text, so what
// stands before the first code character is looked up in the text.
function mayHoldFunction(text, masked, index, typed) {
  let start = index;
  while (start < masked.length && isBlank(masked[start])) start += 1;
  if (start === masked.length) return false;
  if (/\S/.test(text.slice(index, start).replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, " "))) return false;
  if (masked[start] === "(") return true;
  IDENTIFIER.lastIndex = start;
  const word = IDENTIFIER.exec(masked)?.[0];
  if (!word || NOT_CALLABLE_WORDS.has(word) || (typed && TYPE_WORDS.has(word))) return false;
  return word !== "new" || /^new\s+(?:Proxy|Function)\b/.test(masked.slice(start, start + 40));
}

// Whether a value that starts like a literal can still be something else: a
// choice ("!flag ? a : b", "null ?? a") or a member of the literal
// ("{ run }.run", "new Map(x).get(y)"). Brackets are passed over whole.
function choosesOrReads(masked, partners, index, end) {
  let closed = false;
  for (; index < end; index += 1) {
    const character = masked[index];
    if (isBlank(character)) continue;
    if (character === "?" || (character === "|" && masked[index + 1] === "|") || (character === "&" && masked[index + 1] === "&")) return true;
    if (closed && (character === "." || character === "[" || character === "(")) return true;
    closed = partners[index] > index;
    if (closed) index = partners[index];
  }
  return false;
}

// Names of the standard methods of strings, arrays, maps, sets, promises,
// regular expressions, dates, numbers and functions. A property of such a name
// often holds plain data ("{ slice }", "row.values = cells"), so it defines the
// name as a callable member only when its value is the name of something the
// product declares. A fixed list: the same on every Node version.
const STANDARD_METHODS = new Set(
  (
    "at concat copyWithin entries every fill filter find findIndex findLast findLastIndex flat flatMap forEach includes indexOf join keys lastIndexOf map pop push " +
    "reduce reduceRight reverse shift slice some sort splice toReversed toSorted toSpliced unshift values with toLocaleString toString valueOf " +
    "charAt charCodeAt codePointAt endsWith isWellFormed localeCompare match matchAll normalize padEnd padStart repeat replace replaceAll search split startsWith " +
    "substr substring toLocaleLowerCase toLocaleUpperCase toLowerCase toUpperCase toWellFormed trim trimEnd trimStart " +
    "add clear delete get has set size difference intersection isDisjointFrom isSubsetOf isSupersetOf symmetricDifference union deref " +
    "then catch finally exec test compile apply bind call hasOwnProperty isPrototypeOf propertyIsEnumerable " +
    "next return throw toFixed toExponential toPrecision toISOString toJSON toDateString toTimeString toUTCString getTime getDate getDay getFullYear getHours " +
    "getMilliseconds getMinutes getMonth getSeconds getTimezoneOffset setDate setFullYear setHours setMilliseconds setMinutes setMonth setSeconds setTime"
  ).split(" "),
);

// The name a value is, when it is only a name or a member path ("runImpl",
// "handlers.run", "runImpl.bind(this)"): the path before its last part, and that part.
const VALUE_PATH = /\s*((?:[A-Za-z_$][\w$]*\s*\.\s*)*?)([A-Za-z_$][\w$]*)\s*(?:\.\s*bind\s*\(|(?=[,;)}\]])|$|(?=\n))/y;

const LITERAL_KEY = /\s*([A-Za-z_$][\w$]*)\s*([:,}])/y;
const QUOTED_KEY = /\s*(["'])([A-Za-z_$][\w$]*)\1\s*:/y;
const CLASS_FIELD =
  /(?:(?:static|readonly|public|private|protected|override|declare|accessor)\s+)*(#?[A-Za-z_$][\w$]*)\s*(?:[?!]\s*)?(?::[^=;{}()\n]+)?=(?![=>])/y;

// Adds the names of members that hold a function by name: a key of an object
// literal ("{ run: runImpl }", "{ 'run': pick(a) }", "{ run }"), a class field
// ("run = runImpl;") and an assignment to a property ("x.run = runImpl",
// "x['run'] = runImpl"). A destructuring pattern, a parameter and an import or
// export list define no member. A standard method's name goes to held with the
// name of its value instead (see STANDARD_METHODS).
function addHeldMemberNames(text, masked, language, classOpens, addName, held) {
  const typed = language === "typescript";
  // valueAt: where the value starts; null when the key is the value ("{ run }").
  const add = (name, valueAt) => {
    if (valueAt !== null && !mayHoldFunction(text, masked, valueAt, typed)) return;
    if (!STANDARD_METHODS.has(name)) return addName(name);
    VALUE_PATH.lastIndex = valueAt ?? 0;
    const [, path, value] = valueAt === null ? ["", "", name] : VALUE_PATH.exec(masked) || [];
    if (value) held.push({ name, value, member: Boolean(path) });
  };
  const partners = bracketPartners(masked);
  const next = (index) => {
    while (index < masked.length && isBlank(masked[index])) index += 1;
    return index;
  };
  const listOrPattern = (open) => {
    if (partners[open] < 0 || /\b(?:const|let|var|import|export|type)\s*$/.test(masked.slice(Math.max(0, open - 12), open))) return true;
    const after = next(partners[open] + 1);
    return (masked[after] === "=" && masked[after + 1] !== "=" && masked[after + 1] !== ">") || /^(?:from|of)\b/.test(masked.slice(after, after + 5));
  };
  const parameterList = (open) => {
    if (partners[open] < 0) return false;
    const after = next(partners[open] + 1);
    return masked[after] === "{" || (masked[after] === "=" && masked[after + 1] === ">") || (typed && masked[after] === ":");
  };
  // One entry per open bracket: "pattern" (its keys define nothing), "class",
  // "literal" (any other "{", a block included) or null.
  const stack = [];
  // Where a class field was last looked for: once per run of blanks.
  let fieldAt = -1;
  for (let index = 0; index < masked.length; index += 1) {
    const character = masked[index];
    const outer = stack[stack.length - 1] ?? null;
    if (character === "{") stack.push(outer === "pattern" || listOrPattern(index) ? "pattern" : classOpens.has(index) ? "class" : "literal");
    else if (character === "[") stack.push(outer === "pattern" ? "pattern" : null);
    else if (character === "(") stack.push(parameterList(index) ? "pattern" : null);
    else if (character === ")" || character === "]" || character === "}") stack.pop();
    const inside = stack[stack.length - 1] ?? null;
    if (inside === "class" && index >= fieldAt && (character === "{" || character === "}" || character === ";" || character === "\n")) {
      // Any white space, a no-break space too.
      for (fieldAt = index + 1; fieldAt < masked.length && /\s/.test(masked[fieldAt]);) fieldAt += 1;
      CLASS_FIELD.lastIndex = fieldAt;
      const field = CLASS_FIELD.exec(masked);
      if (field) add(field[1], CLASS_FIELD.lastIndex);
    }
    if (inside !== "literal" || (character !== "{" && character !== ",")) continue;
    LITERAL_KEY.lastIndex = index + 1;
    const key = LITERAL_KEY.exec(masked);
    if (key) {
      add(key[1], key[2] === ":" ? LITERAL_KEY.lastIndex : null);
      continue;
    }
    QUOTED_KEY.lastIndex = index + 1;
    const quoted = QUOTED_KEY.exec(text);
    if (quoted) add(quoted[2], QUOTED_KEY.lastIndex);
  }
  for (const match of masked.matchAll(/\.\s*(#?[A-Za-z_$][\w$]*)\s*(?:\|\||&&|\?\?)?=(?![=>])/g)) add(match[1], match.index + match[0].length);
  for (const match of text.matchAll(/\[\s*(["'])([A-Za-z_$][\w$]*)\1\s*\]\s*=(?![=>])/g))
    if (masked[match.index] === "[") add(match[2], match.index + match[0].length);
}

// Every name the scanned code can define as a callable member, whether or not
// it is a declaration: a deliberately wide net, so that a method name outside
// it cannot be product code. Names built at run time are not seen.
export function definedMemberNames(text, masked, language, sites = [], signatures = [], classOpens = [], held = [], work = null) {
  const names = new Set();
  const add = (name) => {
    if (!name) return;
    names.add(name);
    names.add(name.replace(/^#/, ""));
  };
  if (language === "python") {
    for (const match of masked.matchAll(/\bdef\s+([A-Za-z_]\w*)/g)) add(match[1]);
    // An assignment (a class attribute, self.x = ..., a lambda) can hold a callable.
    for (const match of masked.matchAll(/(?<!\w)([A-Za-z_]\w*)\s*(?::[^=\n]+)?=(?!=)/g)) add(match[1]);
    for (const match of text.matchAll(/setattr\s*\([^,]+,\s*["']([A-Za-z_]\w*)["']/g)) add(match[1]);
    return names;
  }
  for (const site of sites) add(site.name);
  for (const site of signatures) add(site.name);
  addHeldMemberNames(text, masked, language, new Set(classOpens), add, held);
  // Members of any object literal ("key: (...) =>", "key: function").
  // (Each pattern starts at a word start: an identifier never starts inside one.)
  for (const match of masked.matchAll(/(?<![\w$])([A-Za-z_$][\w$]*)\s*:\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>)/g)) add(match[1]);
  // Fields and assignments holding a function ("name = () =>", "x.y = function",
  // "X.prototype.y = (...)").
  for (const match of masked.matchAll(/(?<![\w$#])(#?[A-Za-z_$][\w$]*)\s*(?::[^=;{}()]+)?=\s*(?:async\s*)?(?:function\b|\(|[A-Za-z_$][\w$]*\s*=>)/g))
    add(match[1]);
  // Interface and type members ("run(): void", "run?: () => void").
  for (const { name } of namesBeforeBrackets(masked, true, work)) add(name);
  // Quoted and computed names ("'run'() {", "['run']: function", "\"run\": () =>").
  for (const match of text.matchAll(/["'`]([A-Za-z_$][\w$]*)["'`]\s*\]?\s*(?:\(|:\s*(?:async\s*)?(?:function\b|\(|[A-Za-z_$][\w$]*\s*=>))/g)) add(match[1]);
  // Object.defineProperty(x, "name", ...) and Reflect.defineProperty.
  for (const match of text.matchAll(/defineProperty\s*\([^,]+,\s*["'`]([A-Za-z_$][\w$]*)["'`]/g)) add(match[1]);
  return names;
}

export function pythonFacts(text, masked, symbols, starts) {
  const pairs = bracketPartners(masked);
  const lineEnd = (line) => (line < starts.length ? starts[line] - 1 : masked.length);
  const scopes = [];
  for (const match of masked.matchAll(/^[ \t]*(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/gm)) {
    const open = match.index + match[0].length - 1;
    const close = pairs[open];
    if (close < 0) continue;
    let low = 0,
      high = starts.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >>> 1;
      if (starts[middle] <= match.index) low = middle;
      else high = middle - 1;
    }
    const line = low + 1;
    const symbol = symbols.find((item) => item.kind === "function" && item.line === line && item.name === match[1]);
    if (!symbol) continue;
    scopes.push({
      start: open,
      end: lineEnd(symbol.endLine ?? symbol.line),
      params: new Set(parameterNames(masked.slice(open + 1, close))),
      locals: new Map(),
    });
  }
  const moduleScope = { start: -1, end: masked.length + 1, params: new Set(), locals: new Map() };
  const ownerOf = (index) => innermostScope(scopes, index) || moduleScope;
  for (const match of masked.matchAll(/^([ \t]*)([A-Za-z_]\w*)\s*(?::[^=\n]+)?=(?!=)/gm)) {
    const at = match.index + match[1].length;
    // The callee may be dotted ("v = mod.Store()"): the product graph resolves
    // it only through a binding that names a module.
    const created = /^\s*([A-Za-z_]\w*(?:\s*\.\s*[A-Za-z_]\w*)*)\s*\(/.exec(masked.slice(match.index + match[0].length, match.index + match[0].length + 200));
    addLocal(ownerOf(at), match[2], { kind: created ? "call-assign" : "assign", className: created?.[1].replace(/\s+/g, "") ?? null, index: at });
  }
  // An import statement's alias ("import pkg.mod as pm", "from pkg import
  // mod as m", also inside a function) names the import, not a local of
  // unknown type; "with … as" and "except … as" stay locals.
  const importSpans = pythonImportSpans(masked);
  // Asked for in order; the spans do not overlap.
  let span = 0;
  let spanEnd = 0;
  const inImport = (index) => {
    for (; span < importSpans.length && importSpans[span][0] <= index; span += 1) spanEnd = importSpans[span][1];
    return index < spanEnd;
  };
  for (const match of masked.matchAll(/\b(?:for|as)\s+([A-Za-z_]\w*)\b/g))
    if (!(match[0].startsWith("as") && inImport(match.index)))
      addLocal(ownerOf(match.index), match[1], { kind: "assign", className: null, index: match.index });
  const values = [];
  for (const match of masked.matchAll(/^([A-Za-z_]\w*)\s*(?::[^=\n]+)?=(?!=)/gm)) {
    if (symbols.some((symbol) => symbol.qualifiedName === match[1])) continue;
    // To the next line that starts at column 0 outside brackets.
    let end = match.index;
    let depth = 0;
    for (; end < masked.length; end += 1) {
      const character = masked[end];
      if ("([{".includes(character)) depth += 1;
      else if (")]}".includes(character)) depth = Math.max(0, depth - 1);
      else if (character === "\n" && depth === 0 && end + 1 < masked.length && !isBlank(masked[end + 1])) break;
    }
    values.push({ name: match[1], startIndex: match.index, endIndex: end });
  }
  return { scopes, moduleScope, values, exports: [], constructions: [] };
}

// A name bound at index: a parameter or local of an enclosing function. Returns
// the entries of the innermost function that binds it, or null. A function
// expression bound there is a declaration, so the name is not a held function.
export function bindingAt(facts, index, name) {
  for (const scope of scopesAt(facts.scopes, index)) {
    if (scope.params.has(name)) return { scope, entries: [{ kind: "parameter" }] };
    if (scope.locals.has(name)) {
      const entries = scope.locals.get(name);
      return entries.some((entry) => entry.kind === "function-binding" || entry.kind === "import") ? null : { scope, entries };
    }
  }
  return null;
}
