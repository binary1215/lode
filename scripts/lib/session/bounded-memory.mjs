import path from "node:path";
import { atomicCreateArtifact, atomicWriteArtifact } from "../core/fs-atomic.mjs";
import { fail } from "../core/errors.mjs";
import { withProjectMutation } from "../storage/project-mutation-lock.mjs";
import { resolveProjectStorage } from "../storage/project-storage-format.mjs";
import {
  BASIS,
  enabledMemoryScopes,
  loadMemoryFile,
  MEMORY_FILE_MAX_BYTES,
  MEMORY_LIMITS,
  MEMORY_SCOPE_VARIABLE,
  memoryLineLength,
  memoryPaths,
  parseItem,
  readMemoryFile,
} from "../storage/memory-file.mjs";
import { sessionStatePath } from "./session-routing.mjs";

// Reading, changing and rendering the bounded memory of a Project and of the
// selected Session. The file format and its limits live in storage/memory-file.mjs.
export { enabledMemoryScopes, MEMORY_FILE_MAX_BYTES, MEMORY_LIMITS, MEMORY_SCOPE_VARIABLE };
export const MEMORY_AGE_NOTICE_DAYS = 45;

const DAY_MS = 24 * 60 * 60 * 1000;
const WRITE_ATTEMPTS = 5;
const headerLine = (next) => `<!-- lode-memory 1 next=${next} -->`;
const itemLine = ({ id, date, text, basis }) => `- [${id}] ${date} · ${text}${BASIS}${basis}`;

function requireScope(scope, environment) {
  if (!Object.hasOwn(MEMORY_LIMITS, scope)) fail("The memory scope must be session or project.", "MEMORY_SCOPE_INVALID");
  if (!enabledMemoryScopes(environment).includes(scope))
    fail(`The ${scope} memory layer is switched off by ${MEMORY_SCOPE_VARIABLE}. Nothing was read or written.`, "MEMORY_SCOPE_DISABLED");
}

function locate(root, scope) {
  const storage = resolveProjectStorage(root);
  if (!storage) fail("Lode Agent Core is not initialized.", "NOT_INITIALIZED");
  const sessionFolder = () => path.relative(storage.projectRoot, path.dirname(sessionStatePath(storage.projectRoot, storage))).replaceAll("\\", "/");
  const relative = memoryPaths(storage.directory, scope === "session" ? sessionFolder() : null)[scope];
  return { storage, scope, relative, file: path.join(storage.projectRoot, relative) };
}

const load = (place) => loadMemoryFile(place.storage.projectRoot, place.relative, place.scope);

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
              const current = readMemoryFile(place.storage.projectRoot, place.relative);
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
      size = memoryLineLength(line);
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
    if (!memory.items.length && !state.tooLong) continue;
    lines.push(scope === "project" ? "Project memory:" : `Session memory${sessionNote && ` ${sessionNote}`}:`);
    memory.items.forEach((item, index) => {
      if (!item.delivered) return;
      lines.push(state.items[index].segment.line + (item.ageDays > MEMORY_AGE_NOTICE_DAYS ? ` (${item.ageDays} days old)` : ""));
    });
    // A person's own notes in the file are no item and need no word; an item that is not given does.
    if (state.tooLong)
      lines.push(
        `(${state.tooLong} more in ${memory.path} ${state.tooLong === 1 ? "is" : "are"} not shown: one ${scope} memory item may have ${memory.limits.itemCharacters} characters, counting its number, date and basis.)`,
      );
    if (memory.itemsOutsideLimit) lines.push(`(${memory.itemsOutsideLimit} more in ${memory.path} are outside the limit and not shown.)`);
  }
  return lines.length ? [HEADING, ...lines].join("\n") : "";
}
