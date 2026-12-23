import fs from "node:fs";
import path from "node:path";
import { publicToolName } from "../lode-artifact-composition.mjs";
import { RUNTIME_OPERATIONAL_STATE_CANONICAL_ENV, RUNTIME_OPERATIONAL_STATE_ENV } from "../runtime/runtime-execution-lease.mjs";
import { listMemory } from "./bounded-memory.mjs";
import { enterConversationRecovery } from "./compaction-lifecycle.mjs";
import { startupProjection } from "./session-host-context-projection.mjs";
import { createSessionCallContext, projectHasSingleSession, withSessionCallContext } from "./session-routing.mjs";
import { readSessionWorkEvidenceOwner } from "./session-work-context.mjs";

// The plain sentences of a conversation's start, around the start context that
// session-host-context-projection.mjs builds. This module changes nothing in
// that context: it stands before it, or stands in for it when it is empty.

export const nothingSavedLine = () =>
  `Lode is set up for this Project and nothing has been saved for this conversation yet, so work goes on as usual; once something is saved, ${publicToolName("lode_conversation_enter")} reads it.`;

const STATE_ROOTS_DIFFER =
  `${RUNTIME_OPERATIONAL_STATE_CANONICAL_ENV} and ${RUNTIME_OPERATIONAL_STATE_ENV} name different folders, so memory and Lode's state for this conversation are not being read; ` +
  `remove ${RUNTIME_OPERATIONAL_STATE_ENV}, the older name, and let ${RUNTIME_OPERATIONAL_STATE_CANONICAL_ENV} name the folder to keep.`;

// What a person has to know before anything else, one sentence a line, or "".
export function startNotices(entry) {
  return entry.reasonCode === "RUNTIME_OPERATIONAL_STATE_ROOT_CONFLICT" ? STATE_ROOTS_DIFFER + "\n" : "";
}

// Fields that say nothing about saved work. A start with any other field that
// is not empty here has something to carry, also one added later.
const FRAME = [
  "status",
  "projectRoot",
  "logicalSessionId",
  "route",
  "scope",
  "hostCapability",
  "ordinaryWorkBlocked",
  "userDecisionRequired",
  "persisted",
  "expansion",
  "coreGuidance",
];
const empty = (value) => value === null || value === 0 || (Array.isArray(value) && !value.length);
function carriesNothing(context, frame = FRAME) {
  return Object.entries(context).every(([key, value]) => {
    if (frame.includes(key) || empty(value)) return true;
    if (key === "workCoverage") return value.status === "work_context_not_recorded";
    return key === "todoContext" && value.knownOpenCount === 0 && value.coverage?.status === "all-current-originals-inspected" && value.coverage.originalCount === 0;
  });
}
// Attention that entry reports but no start context shows, such as an integration
// written by an earlier package, does not count: nobody would read it there.
// A Run, a plan or a pending review without a checkpoint is in no start context
// either, but the Session state names it.
const STATE_FRAME = ["schemaVersion", "sessionId", "mode", "updatedAt"];
const readyAndEmpty = (entry, context) =>
  entry.status === "conversation_ready" &&
  entry.recoveryDependentWorkBlocked === false &&
  Object.entries(entry.projectStatus.state).every(([key, value]) => STATE_FRAME.includes(key) || empty(value)) &&
  carriesNothing(context);

// The layers as they are on disk, also when their delivery is switched off.
function holdsMemory(root) {
  return ["project", "session"].some((scope) => {
    const memory = listMemory({ root, scope, environment: {} });
    return memory.status === "unusable" || memory.items.length > 0 || memory.ignoredLines > 0;
  });
}

// The start context, or the one plain sentence when it carries nothing.
// `projection` is the finished context, so the decision is made from what the
// conversation would have been given. A conversation that never selected a
// Session gets the sentence only if the Project has one Session and that one is
// empty too; it stays unselected. Any doubt or failure keeps the context.
export async function plainStart({ root, runtime, entry, projection, adapter }) {
  try {
    const context = JSON.parse(projection),
      call = createSessionCallContext();
    if (readyAndEmpty(entry, context)) call.select(root, context.logicalSessionId);
    else {
      if (
        entry.status !== "session_selection_unresolved" ||
        !["SINGLE_SESSION_ENTRY_AVAILABLE", "SESSION_SELECTION_LOST"].includes(entry.reasonCode) ||
        !carriesNothing(context, [...FRAME, "reasonCode", "sessionDiscovery"]) ||
        adapter.read({ root }).status !== "absent" ||
        !projectHasSingleSession(root)
      )
        return projection;
      const { sessionId } = call.select(root, "");
      // Most Sessions that hold something hold a work record: look for one
      // before the whole Session is read.
      const owner = readSessionWorkEvidenceOwner({ root, sessionId }),
        folder = path.join(owner.root, owner.workDirectory);
      if (fs.existsSync(folder) && fs.readdirSync(folder).length) return projection;
      const only = await withSessionCallContext({ root, context: call }, async () => await enterConversationRecovery({ root }));
      if (!readyAndEmpty(only, JSON.parse(startupProjection(only, root, runtime)))) return projection;
    }
    return withSessionCallContext({ root, context: call }, () => holdsMemory(root)) ? projection : nothingSavedLine();
  } catch {
    return projection;
  }
}
