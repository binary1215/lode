import fs from "node:fs";
import path from "node:path";
import { publicToolName } from "../lode-artifact-composition.mjs";
import { listMemory } from "./bounded-memory.mjs";
import { createSessionCallContext, projectHasSingleSession, withSessionCallContext } from "./session-routing.mjs";
import { readSessionWorkEvidenceOwner } from "./session-work-context.mjs";

// The plain sentences of a conversation's start, around the start context that
// session-host-context-projection.mjs builds. This module changes nothing in
// that context: it stands before it, or stands in for it when it is empty.

export const nothingSavedLine = () =>
  `Lode is set up for this Project and nothing has been saved for this conversation yet, so work goes on as usual; once something is saved, ${publicToolName("lode_conversation_enter")} reads it.`;

// Names only, never a folder. runtime-execution-lease.mjs, which refuses the
// two, is a layer above this one.
const STATE_ROOTS_DIFFER =
  "LODE_AGENT_OPERATIONAL_STATE_ROOT and HEAD_AGENT_OPERATIONAL_STATE_ROOT name different folders, so memory and Lode's state for this conversation are not being read; " +
  "remove HEAD_AGENT_OPERATIONAL_STATE_ROOT, the older name, and let LODE_AGENT_OPERATIONAL_STATE_ROOT name the folder to keep.";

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
const empty = (value) => value === null || value === 0 || value === "" || (Array.isArray(value) && !value.length);
function carriesNothing(context, frame = FRAME) {
  return Object.entries(context).every(([key, value]) => {
    if (frame.includes(key) || empty(value)) return true;
    if (key === "workCoverage") return value.status === "work_context_not_recorded";
    return (
      key === "todoContext" && value.knownOpenCount === 0 && value.coverage?.status === "all-current-originals-inspected" && value.coverage.originalCount === 0
    );
  });
}
// Attention that entry reports but no start context shows, such as an integration
// written by an earlier package, does not count: nobody would read it there.
// A Run, a plan or a pending review without a checkpoint is in no start context
// either, but the Session state names it.
const STATE_FRAME = ["schemaVersion", "projectId", "sessionId", "mode", "updatedAt"];
const emptyState = (state) => Object.entries(state).every(([key, value]) => STATE_FRAME.includes(key) || empty(value));
const readyAndEmpty = (entry, context) =>
  entry.status === "conversation_ready" && entry.recoveryDependentWorkBlocked === false && emptyState(entry.projectStatus.state) && carriesNothing(context);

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
export function plainStart({ root, entry, projection, adapter }) {
  try {
    const context = JSON.parse(projection),
      call = createSessionCallContext();
    if (readyAndEmpty(entry, context)) call.select(root, context.logicalSessionId);
    else {
      if (
        entry.status !== "session_selection_unresolved" ||
        !["SINGLE_SESSION_ENTRY_AVAILABLE", "SESSION_SELECTION_LOST"].includes(entry.reasonCode) ||
        !carriesNothing(context, [...FRAME, "reasonCode", "sessionDiscovery"]) ||
        !projectHasSingleSession(root)
      )
        return projection;
      const { sessionId } = call.select(root, "");
      // Its own state and the names in its work folder say whether it is empty.
      // A whole entry read would say the same for the price of a selected start,
      // and OpenCode would pay it on every request.
      const owner = readSessionWorkEvidenceOwner({ root, sessionId }),
        folder = path.join(owner.root, owner.workDirectory);
      if (!emptyState(owner.state) || (fs.existsSync(folder) && fs.readdirSync(folder).length)) return projection;
      // A selection that was lost has the same reason code; it keeps its context.
      if (adapter.read({ root }).status !== "absent") return projection;
    }
    return withSessionCallContext({ root, context: call }, () => holdsMemory(root)) ? projection : nothingSavedLine();
  } catch {
    return projection;
  }
}
