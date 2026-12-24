import fs from "node:fs";
import path from "node:path";
import { copiedProjectFile } from "./project-copy-evidence.mjs";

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
export const MEMORY_SCOPE_VARIABLE = "LODE_AGENT_MEMORY";

export const BASIS = " · basis: ";
const READ_ATTEMPTS = 5;
const pause = new Int32Array(new SharedArrayBuffer(4));
export const memoryLineLength = (line) => [...line].length;

// all (default) | session | none. Anything else means session: a misspelt value
// must not switch the wider layer on.
export function enabledMemoryScopes(environment = process.env) {
  const value = environment[MEMORY_SCOPE_VARIABLE];
  if (value === undefined || value === "" || value === "all") return ["project", "session"];
  return value === "none" ? [] : ["session"];
}

// The two files of one Session's view, by scope. `sessionFolder` is relative too.
export const memoryPaths = (directory, sessionFolder) => ({
  project: `${directory}/${MEMORY_FILE_NAME}`,
  session: `${sessionFolder}/${MEMORY_FILE_NAME}`,
});

// The text of memory bytes, or null when they are not UTF-8. A byte order mark stays.
export function memoryText(bytes) {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  }
}

const unusable = (why) => ({ status: "unusable", unusable: why });

function readBytes(root, relative) {
  // The folders above the file must not be links; the file itself is judged below.
  const file = path.join(copiedProjectFile(root, path.posix.dirname(relative)), path.posix.basename(relative));
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return { status: "absent" };
  // A file Lode is just creating has a second name for a moment; read() looks again.
  if (stat.isFile() && stat.nlink !== 1) throw Object.assign(new Error("The memory file has a second name."), { code: "EMLINK" });
  if (!stat.isFile()) return unusable({ reasonCode: "MEMORY_FILE_NOT_REGULAR", reason: "it is a link or not a regular file" });
  const descriptor = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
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

// One reading of a memory file: absent, unusable with the reason, or its bytes and
// text. `relative` is the file's path in the Project, with forward slashes.
export function readMemoryFile(root, relative) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      const found = readBytes(root, relative);
      if (found.status !== "read") return found;
      const text = memoryText(found.bytes);
      return text === null ? unusable({ reasonCode: "MEMORY_FILE_NOT_UTF8", reason: "it is not UTF-8 text" }) : { ...found, text };
    } catch (error) {
      if (error.code === "PROJECT_COPY_UNSAFE_PATH") return unusable({ reasonCode: "MEMORY_FILE_NOT_REGULAR", reason: "a folder above it is a link" });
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

export function parseItem(line) {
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
    tooLong = 0,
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
      size = item ? memoryLineLength(segment.line) : 0;
    if (!item || size > limits.itemCharacters) {
      if (segment.line.trim()) ignoredLines += 1;
      if (item) tooLong += 1;
      continue;
    }
    characters += size;
    // Only the leading run that fits is delivered; one that does not fit ends it.
    if (!outside && items.length < limits.items && characters <= limits.characters) delivered += 1;
    else outside += 1;
    items.push({ ...item, segment });
  }
  return { mark, segments, header, version, next: Math.max(header?.next ?? 1, highest + 1), items, ignoredLines, tooLong, characters, delivered, outside };
}

// The same reading with its lines parsed; a format this version does not know is unusable.
export function loadMemoryFile(root, relative, scope) {
  const found = readMemoryFile(root, relative);
  if (found.status === "unusable") return found;
  const parsed = parse(found.text ?? "", MEMORY_LIMITS[scope]);
  if (parsed.version)
    return unusable({
      reasonCode: "MEMORY_FORMAT_UNSUPPORTED",
      reason: `it says it uses memory format ${parsed.version}, which this version of Lode does not know`,
    });
  return { ...found, ...parsed };
}
