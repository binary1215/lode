import { enabledMemoryScopes, renderMemory } from "./bounded-memory.mjs";
import { createSessionHostAdapter } from "./session-host-adapter.mjs";
import { createSessionCallContext, withSessionCallContext } from "./session-routing.mjs";
import { nativeClearHandoffPending } from "./session-clear-handoff.mjs";

// What a Host start hands over from the bounded memory files. Reads only: no
// lock, no write, no selection. Every failure means no memory, never an error
// in the Host's start.
//
// A resumed or forked conversation already holds the text it was given.
export const MEMORY_START_SOURCES = Object.freeze(["startup", "clear", "compact"]);
const LINK_POLL_MS = 50;
const LINK_SETTLE_MS = 500;

const selected = (binding) => ["bound", "default"].includes(binding.status);

// The memory text for one verified caller, or "". Without a selected Session it
// is the Project layer only; no Session is chosen here.
export function callerMemoryText({ root, adapter, environment = process.env } = {}) {
  try {
    if (!enabledMemoryScopes(environment).length) return "";
    const binding = adapter.read({ root });
    if (!selected(binding)) return renderMemory({ root, scopes: ["project"], environment });
    const context = createSessionCallContext();
    context.select(root, binding.sessionId);
    return withSessionCallContext({ root, context }, () => renderMemory({ root, scopes: ["project", "session"], environment }));
  } catch {
    return "";
  }
}

// After /clear, Claude Code starts a conversation with a new native ID, and the
// ordinary start command links it to the old conversation's Session while this
// command is already running. Wait while the old conversation's retained end
// says that link is still to come, and a moment longer, because the end is
// marked used just before the link is written; never past the deadline.
async function clearLinkSettled({ root, caller, adapter, environment, deadlineAt }) {
  let settleAt = null;
  while (Date.now() < deadlineAt) {
    if (adapter.read({ root }).status !== "absent") return;
    if (nativeClearHandoffPending({ root, caller, environment })) settleAt = null;
    else settleAt ??= Date.now() + LINK_SETTLE_MS;
    if (settleAt !== null && Date.now() >= settleAt) return;
    await new Promise((resolve) => setTimeout(resolve, LINK_POLL_MS));
  }
}

// The whole output of Claude Code's separate memory command, or "" for no output.
export async function claudeStartMemory({ event, environment = process.env, deadlineAt = Date.now() } = {}) {
  try {
    if (
      event?.hook_event_name !== "SessionStart" ||
      !MEMORY_START_SOURCES.includes(event.source) ||
      typeof event.cwd !== "string" ||
      typeof event.session_id !== "string" ||
      event.agent_id ||
      !enabledMemoryScopes(environment).length
    )
      return "";
    const root = event.cwd;
    const caller = { runtime: "claude", nativeSessionId: event.session_id, agentId: null };
    const adapter = createSessionHostAdapter({ ...caller, environment });
    if (event.source === "clear") await clearLinkSettled({ root, caller, adapter, environment, deadlineAt });
    return callerMemoryText({ root, adapter, environment });
  } catch {
    return "";
  }
}

// Memory follows the other start context as a part of its own.
export const memoryPart = (text) => (text ? "\n\n" + text : "");
