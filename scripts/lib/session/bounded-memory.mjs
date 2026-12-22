import fs from "node:fs";
import path from "node:path";
import { atomicCreateArtifact, atomicWriteArtifact } from "../core/fs-atomic.mjs";
import { fail } from "../core/errors.mjs";
import { withProjectMutation } from "../storage/project-mutation-lock.mjs";
import { resolveProjectStorage } from "../storage/project-storage-format.mjs";
import { safeSessionPath } from "./session-paths.mjs";
import { sessionStatePath } from "./session-routing.mjs";

// Bounded memory: two small text files a person may edit by hand, one for the
// Project and one for the selected Session. Lode adds and removes single lines
// and never drops, shortens, repairs or reorders anything else in them.
//
//   <!-- lode-memory 1 next=4 -->
//   - [m1] 2026-12-22 · <text> · basis: <where this comes from>
//
// Limits count Unicode code points of the stored item lines.
export const MEMORY_LIMITS = Object.freeze({
  session: Object.freeze({ items: 12, characters: 2500, itemCharacters: 300 }),
  project: Object.freeze({ items: 8, characters: 1200, itemCharacters: 250 }),
});
export const MEMORY_FILE_NAME = "memory.md";
export const MEMORY_FILE_MAX_BYTES = 64 * 1024;
export const MEMORY_AGE_NOTICE_DAYS = 45;
export const MEMORY_SCOPE_VARIABLE = "LODE_AGENT_MEMORY";

const BASIS = " · basis: ";
const DAY_MS = 24 * 60 * 60 * 1000;
const WRITE_ATTEMPTS = 5;
const READ_ATTEMPTS = 5;
const pause = new Int32Array(new SharedArrayBuffer(4));
const length = (line) => [...line].length;
const headerLine = (next) => `<!-- lode-memory 1 next=${next} -->`;
const itemLine = ({ id, date, text, basis }) => `- [${id}] ${date} · ${text}${BASIS}${basis}`;

// all (default) | session | none. Anything else means session: a misspelt value
// must not switch the wider layer on.
export function enabledMemoryScopes(environment = process.env) {
  const value = environment[MEMORY_SCOPE_VARIABLE];
  if (value === undefined || value === "" || value === "all") return ["project", "session"];
  return value === "none" ? [] : ["session"];
}

function requireScope(scope, environment) {
  if (!Object.hasOwn(MEMORY_LIMITS, scope)) fail("The memory scope must be session or project.", "MEMORY_SCOPE_INVALID");
  if (!enabledMemoryScopes(environment).includes(scope))
    fail(`The ${scope} memory layer is switched off by ${MEMORY_SCOPE_VARIABLE}. Nothing was read or written.`, "MEMORY_SCOPE_DISABLED");
}

function locate(root, scope) {
  const storage = resolveProjectStorage(root);
  if (!storage) fail("Lode Agent Core is not initialized.", "NOT_INITIALIZED");
  const folder = scope === "project" ? path.join(storage.projectRoot, storage.directory) : path.dirname(sessionStatePath(storage.projectRoot, storage));
  const file = path.join(folder, MEMORY_FILE_NAME);
  return { storage, scope, file, relative: path.relative(storage.projectRoot, file).replaceAll("\\", "/") };
}

const unusable = (why) => ({ status: "unusable", unusable: why });

function readBytes(place) {
  // The folders above the file must not be links; the file itself is judged below.
  safeSessionPath(place.storage.projectRoot, path.relative(place.storage.projectRoot, path.dirname(place.file)));
  const stat = fs.lstatSync(place.file, { throwIfNoEntry: false });
  if (!stat) return { status: "absent" };
  // A file Lode is just creating has a second name for a moment; read() looks again.
  if (stat.isFile() && stat.nlink !== 1) throw Object.assign(new Error("The memory file has a second name."), { code: "EMLINK" });
  if (!stat.isFile()) return unusable({ reasonCode: "MEMORY_FILE_NOT_REGULAR", reason: "it is a link or not a regular file" });
  const descriptor = fs.openSync(place.file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    // One byte more than allowed, so a file that grows meanwhile is still noticed.
    const buffer = Buffer.alloc(MEMORY_FILE_MAX_BYTES + 1);
    let size = 0;
    for (let count; size < buffer.length && (count = fs.readSync(descriptor, buffer, size, buffer.length - size, null));) size += count;
    if (size > MEMORY_FILE_MAX_BYTES) return unusable({ reasonCode: "MEMORY_FILE_TOO_LARGE", reason: "it is larger than 64 KiB" });
    return { status: "read", bytes: buffer.subarray(0, size) };
  } finally {
    fs.closeSync(descriptor);
  }
}

function read(place) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      const found = readBytes(place);
      if (found.status !== "read") return found;
      let text;
      try {
        text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(found.bytes);
      } catch {
        return unusable({ reasonCode: "MEMORY_FILE_NOT_UTF8", reason: "it is not UTF-8 text" });
      }
      return { ...found, text };
    } catch (error) {
      if (error.code === "SESSION_PATH_ESCAPE") return unusable({ reasonCode: "MEMORY_FILE_NOT_REGULAR", reason: "a folder above it is a link" });
      // Windows can deny a read for a moment while another process replaces the file.
      if (["EPERM", "EACCES", "EBUSY", "EMLINK"].includes(error.code) && attempt < READ_ATTEMPTS) {
        Atomics.wait(pause, 0, 0, 10);
        continue;
      }
      if (error.code === "ENOENT") return { status: "absent" };
      if (error.code === "EMLINK") return unusable({ reasonCode: "MEMORY_FILE_NOT_REGULAR", reason: "it is a link or not a regular file" });
      return unusable({ reasonCode: "MEMORY_FILE_UNREADABLE", reason: `it could not be read (${error.code ?? "unknown error"})` });
    }
  }
}

function parseItem(line) {
  const match = /^- \[m([1-9]\d{0,8})\] (\d{4}-\d{2}-\d{2}) · (.+)$/u.exec(line);
  if (!match) return null;
  const split = match[3].lastIndexOf(BASIS);
  if (split < 0) return null;
  const text = match[3].slice(0, split).trim(),
    basis = match[3].slice(split + BASIS.length).trim();
  const time = Date.parse(`${match[2]}T00:00:00Z`);
  if (!text || !basis || !Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== match[2]) return null;
  return { id: `m${match[1]}`, date: match[2], text, basis };
}

// Segments keep their own line ending, so joining them gives the file back.
function parse(content, limits) {
  const mark = content.startsWith("\uFEFF") ? "\uFEFF" : "";
  const segments = (content.slice(mark.length).match(/[^\n]*\n|[^\n]+$/g) ?? []).map((raw) => ({ raw, line: raw.replace(/\r?\n$/, "") }));
  let header = null,
    version = null,
    highest = 0,
    ignoredLines = 0,
    characters = 0,
    outside = 0,
    delivered = 0;
  const items = [];
  for (const segment of segments) {
    const heading = /^<!-- lode-memory (\d+)(?= )/.exec(segment.line);
    if (heading) {
      const next = /^<!-- lode-memory 1 next=([1-9]\d{0,8}) -->\s*$/.exec(segment.line);
      if (heading[1] !== "1") version ??= heading[1];
      else if (!header && next) header = { segment, next: Number(next[1]) };
      continue;
    }
    // Any line that carries a number uses it up, delivered or not.
    const numbered = /^- \[m([1-9]\d{0,8})\]/.exec(segment.line);
    if (numbered) highest = Math.max(highest, Number(numbered[1]));
    const item = parseItem(segment.line),
      size = item ? length(segment.line) : 0;
    if (!item || size > limits.itemCharacters) {
      if (segment.line.trim()) ignoredLines += 1;
      continue;
    }
    characters += size;
    // Only the leading run that fits is delivered; one that does not fit ends it.
    if (!outside && items.length < limits.items && characters <= limits.characters) delivered += 1;
    else outside += 1;
    items.push({ ...item, segment });
  }
  return { mark, segments, header, version, next: Math.max(header?.next ?? 1, highest + 1), items, ignoredLines, characters, delivered, outside };
}

function load(place) {
  const limits = MEMORY_LIMITS[place.scope];
  const found = read(place);
  if (found.status === "unusable") return found;
  const parsed = parse(found.text ?? "", limits);
  if (parsed.version)
    return unusable({
      reasonCode: "MEMORY_FORMAT_UNSUPPORTED",
      reason: `it says it uses memory format ${parsed.version}, which this version of Lode does not know`,
    });
  return { ...found, ...parsed };
}

function describe(place, state, now) {
  const limits = MEMORY_LIMITS[place.scope];
  const base = { scope: place.scope, path: place.relative, limits };
  if (state.status === "unusable")
    return {
      ...base,
      status: "unusable",
      unusable: state.unusable,
      items: [],
      used: { items: 0, characters: 0 },
      remaining: { items: 0, characters: 0 },
      ignoredLines: 0,
      itemsOutsideLimit: 0,
    };
  return {
    ...base,
    status: state.status === "absent" ? "absent" : "ready",
    unusable: null,
    items: state.items.map(({ segment, ...item }, index) => ({
      ...item,
      ageDays: Math.max(0, Math.floor(now.getTime() / DAY_MS) - Date.parse(`${item.date}T00:00:00Z`) / DAY_MS),
      delivered: index < state.delivered,
    })),
    used: { items: state.items.length, characters: state.characters },
    remaining: { items: Math.max(0, limits.items - state.items.length), characters: Math.max(0, limits.characters - state.characters) },
    ignoredLines: state.ignoredLines,
    itemsOutsideLimit: state.outside,
  };
}

// The current layer, as it is on disk now. Takes no lock and writes nothing.
export function listMemory({ root = ".", scope = "session", environment = process.env, now = new Date() } = {}) {
  requireScope(scope, environment);
  const place = locate(root, scope);
  return describe(place, load(place), now);
}

// Every refusal of a write carries the layer as it stands in error.memory.
function failWithMemory(message, code, memory) {
  throw Object.assign(new Error(message), { code, memory });
}

function change({ root, scope, environment, now }, edit) {
  requireScope(scope, environment);
  const place = locate(root, scope);
  return withProjectMutation({ root: place.storage.projectRoot, storage: place.storage, scope: "memory" }, () => {
    for (let attempt = 1; ; attempt += 1) {
      const state = load(place),
        memory = describe(place, state, now);
      if (state.status === "unusable")
        failWithMemory(
          `${place.relative} is not usable: ${state.unusable.reason}. Lode changed nothing; repair or move the file.`,
          state.unusable.reasonCode,
          memory,
        );
      const { segments, result } = edit(state, memory, place);
      const bytes = Buffer.from(state.mark + segments.map((segment) => segment.raw).join(""));
      if (bytes.length > MEMORY_FILE_MAX_BYTES)
        failWithMemory(`${place.relative} would grow past 64 KiB, counting its other lines. Nothing was written.`, "MEMORY_FILE_TOO_LARGE", memory);
      try {
        // The lock holds other Lode writers off, not an editor. Look once more right
        // before the file is replaced and start over if a person saved it meanwhile.
        if (state.status === "absent") atomicCreateArtifact(place.file, bytes);
        else
          atomicWriteArtifact(place.file, bytes, {
            beforePublish() {
              const current = read(place);
              if (current.status !== "read" || !current.bytes.equals(state.bytes))
                failWithMemory(`${place.relative} kept changing while Lode tried to write it. Nothing was written; try again.`, "MEMORY_FILE_CHANGED", memory);
            },
          });
      } catch (error) {
        if (["MEMORY_FILE_CHANGED", "EEXIST"].includes(error.code) && attempt < WRITE_ATTEMPTS) continue;
        throw error;
      }
      return { ...result, memory: describe(place, load(place), now) };
    }
  });
}

// The header is touched only when its number is missing or too low.
function withHeader(state, next, eol) {
  if (state.header?.next === next) return state.segments;
  if (!state.header) return [{ raw: headerLine(next) + eol }, ...state.segments];
  return state.segments.map((segment) =>
    segment === state.header.segment ? { ...segment, raw: segment.raw.replace(headerLine(state.header.next), headerLine(next)) } : segment,
  );
}

const lineEnding = (state) => (/\r?\n/.exec(state.segments.map((segment) => segment.raw).join("")) ?? ["\n"])[0];

export function addMemory({ root = ".", scope = "session", text, basis, environment = process.env, now = new Date() } = {}) {
  requireScope(scope, environment);
  for (const [name, value] of Object.entries({ text, basis }))
    if (typeof value !== "string" || !value.trim()) fail(`A memory item needs a non-empty ${name}.`, "MEMORY_TEXT_INVALID");
  const content = { date: now.toISOString().slice(0, 10), text: text.trim(), basis: basis.trim() };
  // An item must read back exactly as it was given: one line, one basis.
  const probe = parseItem(itemLine({ id: "m1", ...content }));
  if (/\p{Cc}/u.test(content.text + content.basis) || probe?.text !== content.text || probe?.basis !== content.basis)
    fail(`Memory text and basis must each be one plain line, and the basis must not contain "${BASIS.trim()}".`, "MEMORY_TEXT_INVALID");
  return change({ root, scope, environment, now }, (state, memory, place) => {
    const limits = MEMORY_LIMITS[scope],
      item = { id: `m${state.next}`, ...content },
      line = itemLine(item),
      size = length(line);
    if (size > limits.itemCharacters)
      failWithMemory(
        `The item is ${size} characters long; one ${scope} memory item may have ${limits.itemCharacters}, counting its number, date and basis. Nothing was shortened or saved.`,
        "MEMORY_ITEM_TOO_LONG",
        memory,
      );
    if (memory.itemsOutsideLimit || state.items.length + 1 > limits.items || state.characters + size > limits.characters)
      failWithMemory(
        `The ${scope} memory is full: ${state.items.length} of ${limits.items} items, ${state.characters} of ${limits.characters} characters, and this item needs ${size}. Nothing was dropped or saved; remove or merge an item first.`,
        "MEMORY_FULL",
        memory,
      );
    if (!parseItem(line)) failWithMemory(`${place.relative} has no item numbers left. Nothing was saved.`, "MEMORY_NUMBERS_EXHAUSTED", memory);
    const eol = lineEnding(state),
      segments = [...withHeader(state, state.next + 1, eol)],
      last = segments.at(-1);
    // A last line without a line ending gets one; its own bytes stay.
    if (!last.raw.endsWith("\n")) segments[segments.length - 1] = { ...last, raw: last.raw + eol };
    segments.push({ raw: line + eol });
    return { segments, result: { status: "added", item } };
  });
}

export function removeMemory({ root = ".", scope = "session", id, environment = process.env, now = new Date() } = {}) {
  return change({ root, scope, environment, now }, (state, memory, place) => {
    const matches = state.items.filter((item) => item.id === id);
    if (!matches.length) failWithMemory(`The ${scope} memory has no item ${String(id).slice(0, 40)}. Nothing was changed.`, "MEMORY_ITEM_NOT_FOUND", memory);
    if (matches.length > 1)
      failWithMemory(
        `${place.relative} has ${matches.length} items numbered ${id}. Nothing was changed; give one of them another number in the file.`,
        "MEMORY_ITEM_AMBIGUOUS",
        memory,
      );
    const { segment, ...item } = matches[0];
    const segments = withHeader(state, state.next, lineEnding(state)).filter((entry) => entry !== segment);
    return { segments, result: { status: "removed", item } };
  });
}

const HEADING =
  "Lode memory: the user's corrections and settled preferences from earlier conversations. Follow them; the current request, constraints and cancellations come first.";

// The delivery text, or "" when there is nothing to say. Layers switched off are left out.
// sessionNote says in the Session layer's own heading whose memory it is.
export function renderMemory({ root = ".", scopes = ["project", "session"], sessionNote = "", environment = process.env, now = new Date() } = {}) {
  const lines = [];
  for (const scope of ["project", "session"].filter((name) => scopes.includes(name) && enabledMemoryScopes(environment).includes(name))) {
    const place = locate(root, scope),
      state = load(place),
      memory = describe(place, state, now);
    if (memory.status === "unusable") {
      lines.push(`${memory.path} was not used: ${memory.unusable.reason}.`);
      continue;
    }
    if (!memory.items.length) continue;
    lines.push(scope === "project" ? "Project memory:" : `Session memory${sessionNote && ` ${sessionNote}`}:`);
    memory.items.forEach((item, index) => {
      if (!item.delivered) return;
      lines.push(state.items[index].segment.line + (item.ageDays > MEMORY_AGE_NOTICE_DAYS ? ` (${item.ageDays} days old)` : ""));
    });
    if (memory.itemsOutsideLimit) lines.push(`(${memory.itemsOutsideLimit} more in ${memory.path} are outside the limit and not shown.)`);
  }
  return lines.length ? [HEADING, ...lines].join("\n") : "";
}
