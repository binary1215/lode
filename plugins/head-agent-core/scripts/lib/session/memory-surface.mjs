import { fail } from "../core/errors.mjs";
import { addMemory, listMemory, removeMemory } from "./bounded-memory.mjs";
import { formatMemoryLayer } from "./cli-presentation.mjs";

// What lode_memory_list / lode_memory_update and the CLI memory commands share:
// every answer carries the layer as it stands, a refusal in its text.
const FIELDS = Object.freeze({ add: ["text", "basis"], remove: ["id"] });

function withLayer(error, input) {
  if (!/^MEMORY_/.test(error?.code ?? "")) return error;
  let memory = error.memory;
  try {
    memory ??= listMemory({ root: input.root, scope: input.scope });
  } catch {
    // A layer that is switched off or not named has no list to show.
    return error;
  }
  return Object.assign(new Error(`${error.message}\n${formatMemoryLayer(memory).trimEnd()}`), { code: error.code, memory, cause: error });
}

export function readMemoryLayer({ root, scope = "session" }) {
  return listMemory({ root, scope });
}

export function updateMemoryLayer({ root, scope = "session", action, ...given }) {
  try {
    if (!Object.hasOwn(FIELDS, action)) fail("The memory action must be add or remove. Nothing was changed.", "MEMORY_ACTION_INVALID");
    const fields = FIELDS[action],
      named = Object.keys(given).filter((key) => given[key] !== undefined);
    if (fields.some((key) => !named.includes(key)) || named.some((key) => !fields.includes(key)))
      fail(`memory ${action} takes ${fields.join(" and ")} (given: ${named.join(", ") || "none"}). Nothing was changed.`, "MEMORY_ACTION_INVALID");
    return action === "add" ? addMemory({ root, scope, text: given.text, basis: given.basis }) : removeMemory({ root, scope, id: given.id });
  } catch (error) {
    throw withLayer(error, { root, scope });
  }
}
