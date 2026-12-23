import { readUserDecisionStore, USER_DECISION_LABELS, userDecisionPath } from "../storage/user-decision-record.mjs";
import { formatForVerifiedOwner } from "../storage/project-storage-format.mjs";

// Requests for the user's decision and what was recorded about them. A node
// carries the stored record, whole, and no state: a page computes that itself.
export const isDecisionNode = (node) =>
  node?.kind === "Evidence" &&
  ["UserDecisionRequest", "UserDecisionRequestRevision"].includes(node.subtype) &&
  Boolean(userDecisionPath(node.sourceReference?.path));

// Fields every record shares and no reader of the graph needs. Any other stored
// field reaches the node under its own name; authored text is in decisionContent.
const ENVELOPE = ["schemaVersion", "kind", "projectId", "content", "authorityBoundary", "grantsExecutionAuthorization"];

// One request that cannot be read is named in `skipped` and leaves the others,
// and the rest of the graph, as they are. `states` gives the state of each request,
// for naming one that an answer leaves out.
export function projectUserDecisionLayer(inventory, entries, { nodeFromRecord, relation }) {
  const { projectRoot: root, project, storage } = inventory,
    { directory } = formatForVerifiedOwner(storage),
    listed = new Map(entries.map((entry) => [entry.path, entry.sha256])),
    store = readUserDecisionStore({ root, directory, projectId: project.projectId }),
    nodes = [],
    edges = [],
    skipped = [];
  const skip = ({ path, reasonCode, requestId = null }) => skipped.push({ layer: "userDecisions", path, reasonCode, ...(requestId ? { requestId } : {}) });
  [store.folderProblem, ...store.strayFiles, ...store.unreadable].filter(Boolean).forEach(skip);
  for (const chain of store.requests) {
    const { requestId } = chain;
    // The inventory hashed these files before; a node cites only those bytes.
    const moved = chain.files.find((file) => listed.get(file.path) !== file.sha256);
    if (moved) {
      const unlisted = !listed.has(moved.path) && !inventory.complete;
      skip({ path: moved.path, requestId, reasonCode: unlisted ? "PROJECT_GRAPH_RECORD_LIMIT" : "PROJECT_GRAPH_READ_DRIFT" });
      continue;
    }
    for (const [index, record] of [chain.request, ...chain.revisions].entries()) {
      const { path, sha256: digest } = chain.files[index],
        origin = { layer: "userDecisions", path, digest };
      const stored = Object.fromEntries(Object.entries(record).filter(([key]) => !ENVELOPE.includes(key)));
      const node = nodeFromRecord(record, origin, ["work"], {
        ...stored,
        ...(record.content.kind ? { decisionKind: record.content.kind } : {}),
        decisionContent: record.content,
      });
      nodes.push(node);
      const link = (type, to) => to && edges.push(relation(type, node.nodeId, to, origin));
      if (record.subtype === "UserDecisionRequest") {
        link("RAISED_BY_SESSION", record.sessionId);
        link("ADDRESSED_TO_SESSION", record.content.to);
        link("SUPERSEDES", record.content.supersedes);
      } else {
        link("RECORDED_FOR_REQUEST", record.requestId);
        link("FOLLOWS_DECISION_RECORD", record.follows.id);
      }
    }
  }
  return { nodes, edges, sources: [], skipped, reused: false, states: new Map(store.requests.map(({ requestId, state }) => [requestId, state])) };
}

const LABELS = {
  question: "Question for the user",
  userWords: `Answer (${USER_DECISION_LABELS.userWords})`,
  answer: `Answer (${USER_DECISION_LABELS["coordinator-answered"]})`,
  reason: "Recorded reason",
  recorderNote: `Note (${USER_DECISION_LABELS.recorderNote})`,
  whyNow: "Why now",
  option: "Option",
  recommendation: `Recommendation (${USER_DECISION_LABELS.recommendation})`,
  canContinue: "Goes on without the answer",
};
// The authored texts in reading order, each whole: the user's words are searched
// and shown as they were recorded.
export function decisionTextEntries(content) {
  const entries = [];
  const add = (field, text) => {
    if (typeof text === "string" && text) entries.push({ label: LABELS[field], text });
  };
  for (const field of ["question", "userWords", "answer", "reason", "recorderNote", "whyNow"]) add(field, content?.[field]);
  for (const { name, description } of content?.options || []) add("option", description ? `${name}: ${description}` : name);
  add("recommendation", content?.recommendation);
  for (const text of content?.canContinue || []) add("canContinue", text);
  return entries;
}

// One detailed answer holds at most this many characters of requests, but always
// the first record. A record that does not fit is left out whole and named with the
// state of its request; its words are never cut.
const MAXIMUM = 64 * 1024;
export function presentDecisionContent(nodes, states) {
  let used = 0;
  return nodes.map((node) => {
    if (!isDecisionNode(node)) return node;
    const totalCharacters = JSON.stringify(node.decisionContent).length;
    if (!used || used + totalCharacters <= MAXIMUM) {
      used += totalCharacters;
      return node;
    }
    return {
      ...node,
      decisionContent: null,
      decisionContentCoverage: {
        included: false,
        requestState: states.get(node.requestId) ?? null,
        totalCharacters,
        action: "Read this record alone: its node ID as the only anchor, with details and depth 0.",
      },
      contentPartial: true,
    };
  });
}
