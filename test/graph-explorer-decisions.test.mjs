// The status tab's requests for the user's decision: the page's own state
// computation, what each entry shows, and that a copy without requests is
// unchanged. Every record here is synthetic.
import assert from "node:assert/strict";
import test from "node:test";
import { explorerDom, visibleText } from "./helpers/graph-explorer-dom-fixture.mjs";
import { explorerStatus } from "../scripts/graph-explorer/status-model.js";
import { explorerText } from "../scripts/graph-explorer/i18n.js";

const NOW = "2026-12-23T12:00:00.000Z";
const RAISER = "session-raiser",
  COORDINATOR = "session-coordinator";
const descendants = (element) => [element, ...element.children.flatMap(descendants)];
const sessionNode = (sessionId, purpose) => ({ nodeId: sessionId, kind: "LodeSessionStateReference", sessionId, purpose });
const work = (id, recordedAt, todos, extra = {}) => ({
  nodeId: id,
  kind: "Evidence",
  subtype: "SessionWorkEvidence",
  sessionId: RAISER,
  recordedAt,
  workContent: { summary: `Work ${id}`, todos },
  ...extra,
});
const todo = (todoId, status, task, prior = null) => ({ todoId, status, task, ...(prior ? { prior: { evidenceId: prior } } : {}) });
const request = (id, recordedAt, content, extra = {}) => ({
  nodeId: id,
  kind: "Evidence",
  subtype: "UserDecisionRequest",
  sessionId: RAISER,
  recordedAt,
  decisionContent: { question: `Question ${id}`, to: COORDINATOR, decisionClass: "ordinary", ...content },
  ...extra,
});
const revision = (id, requestId, follows, decisionKind, recordedAt, content = {}, sessionId = COORDINATOR, extra = {}) => ({
  nodeId: id,
  kind: "Evidence",
  subtype: "UserDecisionRequestRevision",
  sessionId,
  recordedAt,
  requestId,
  follows: { id: follows, digest: "0".repeat(64) },
  decisionKind,
  decisionContent: content,
  ...extra,
});
const snapshotOf = (nodes, lang = "en") => ({
  kind: "GraphExplorerSnapshot",
  generatedAt: NOW,
  lang,
  initialView: "status",
  initialLayer: "project",
  project: { projectId: "lode-0000", root: "C:/work/notes" },
  metadataPolicy: { mode: "local" },
  focus: { kind: "project" },
  graph: {
    nodes: [sessionNode(RAISER, "Build the importer"), sessionNode(COORDINATOR, "Coordinate the release"), ...nodes],
    edges: [],
    query: {},
    initialNodeId: null,
  },
  codeGraph: { status: "unavailable", nodes: [], edges: [], focusSelection: { requestedIds: [], resolvedIds: [], unmatchedIds: [] } },
  originals: {},
  history: { status: "not-requested", entries: [], diff: null },
  unavailable: [],
  bounds: {},
  metrics: {},
  regenerate: {},
  productGraph: { status: "not-built", buildCommand: "product-graph-build <project>" },
});
const WORDS = "  Use the first one.\r\n\t# not a heading\r\n- not a list  ";
const NODES = [
  work("w1", "2026-12-20T08:00:00.000Z", [todo("t-name", "waiting", "Name the file"), todo("t-done", "pending", "Write the check")]),
  work("w2", "2026-12-21T08:00:00.000Z", [todo("t-name", "waiting", "Name the output file", "w1"), todo("t-done", "completed", "Write the check", "w1")]),
  request("r-new", "2026-12-23T10:30:00.000Z", { canContinue: ["Keep testing"] }),
  request("r-old", "2026-12-20T09:00:00.000Z", { waitingWork: [{ todoId: "t-name" }, { todoId: "t-done" }, { todoId: "t-gone" }] }),
  revision("v-old", "r-old", "r-old", "presented", "2026-12-21T09:00:00.000Z"),
  revision("v-old2", "r-old", "v-old", "presented", "2026-12-22T09:00:00.000Z"),
  request("r-answered", "2026-12-18T09:00:00.000Z", {}),
  revision("v-a1", "r-answered", "r-answered", "presented", "2026-12-18T10:00:00.000Z"),
  revision("v-a2", "r-answered", "v-a1", "answered", "2026-12-19T10:00:00.000Z", { userWords: WORDS }),
  request("r-coord", "2026-12-18T09:00:00.000Z", {}),
  revision("v-c", "r-coord", "r-coord", "coordinator-answered", "2026-12-20T10:00:00.000Z", { answer: "Take option B", reason: "It is reversible" }),
  request("r-gone", "2026-12-18T09:00:00.000Z", {}),
  revision("v-g", "r-gone", "r-gone", "withdrawn", "2026-12-18T11:00:00.000Z", { reason: "No longer needed" }, RAISER),
];

test("the page computes each request's state, waiting time and waiting to-dos from the records alone", () => {
  const { decisions } = explorerStatus.model(snapshotOf(NODES));
  assert.deepEqual(
    decisions.open.map((item) => [item.id, item.state, item.waitedMinutes]),
    [
      ["r-old", "presented", 4500],
      ["r-new", "open", 90],
    ],
    "longest waiting first",
  );
  assert.deepEqual(
    decisions.closed.map((item) => [item.id, item.state]),
    [
      ["r-coord", "coordinator-answered"],
      ["r-answered", "answered"],
      ["r-gone", "withdrawn"],
    ],
    "last closed first",
  );
  assert.equal(decisions.open[0].presentedAt, "2026-12-22T09:00:00.000Z", "the last time it was put to the user");
  assert.equal(decisions.closed[1].closing.userWords, WORDS);
  assert.deepEqual(
    decisions.open[0].waitingWork.map((item) => [item.todoId, item.status, item.task]),
    [
      ["t-name", "waiting", "Name the output file"],
      ["t-done", "completed", "Write the check"],
      ["t-gone", "not-found", null],
    ],
  );
  assert.deepEqual(decisions.unreadable, []);
});

test("a fork of valid records is a conflict with both ends; with a record that breaks a rule the request is unreadable", () => {
  const fork = [
    revision("v1", "r", "r", "presented", "2026-12-20T09:00:00.000Z"),
    revision("v2", "r", "v1", "answered", "2026-12-20T10:00:00.000Z", { userWords: "A" }),
    revision("v3", "r", "v1", "waiting-work", "2026-12-20T11:00:00.000Z", { waitingWork: [] }, RAISER),
    revision("v4", "r", "v3", "answered", "2026-12-20T12:00:00.000Z", { userWords: "B" }),
  ];
  const base = request("r", "2026-12-20T08:00:00.000Z", { waitingWork: [{ todoId: "t-gone" }] });
  const { decisions } = explorerStatus.model(snapshotOf([base, ...fork]));
  assert.deepEqual([decisions.closed, decisions.unreadable], [[], []]);
  const [item] = decisions.open;
  assert.deepEqual(
    [item.state, item.closed, item.ends.map((end) => [end.id, end.userWords])],
    [
      "conflict",
      false,
      [
        ["v2", "A"],
        ["v4", "B"],
      ],
    ],
  );
  assert.deepEqual(
    item.waitingWork.map((entry) => entry.todoId),
    ["t-gone"],
    "what both ends share",
  );
  const text = visibleText(explorerDom(snapshotOf([base, ...fork])).ids.get("view-status"));
  assert.match(text, /Its records disagree/);
  assert(text.indexOf("wrote them downA") < text.indexOf("wrote them downB"));
  const broken = explorerStatus.model(snapshotOf([base, ...fork, revision("v5", "r", "v4", "presented", NOW)]));
  assert.deepEqual([broken.decisions.open, broken.decisions.unreadable], [[], [{ id: "r", problem: "rule" }]]);
});

test("a request a readable request supersedes is replaced and closed, whatever it was before", () => {
  const nodes = [
    request("r-fork", "2026-12-20T08:00:00.000Z", {}),
    revision("f1", "r-fork", "r-fork", "withdrawn", NOW, { reason: "x" }),
    revision("f2", "r-fork", "r-fork", "answered", NOW, { userWords: "y" }),
    request("r-next", "2026-12-21T08:00:00.000Z", { supersedes: "r-fork" }),
    request("r-said", "2026-12-20T08:00:00.000Z", {}),
    revision("s1", "r-said", "r-said", "answered", "2026-12-20T09:00:00.000Z", { userWords: "Old words" }),
    request("r-new", "2026-12-22T08:00:00.000Z", { supersedes: "r-said" }),
    revision("lost", "r-lost", "r-lost", "presented", NOW),
    request("r-found", "2026-12-23T08:00:00.000Z", { supersedes: "r-lost" }),
  ];
  const { decisions } = explorerStatus.model(snapshotOf(nodes));
  assert.deepEqual(
    decisions.open.map((item) => item.id),
    ["r-next", "r-new", "r-found"],
  );
  assert.deepEqual(
    decisions.closed.map((item) => [item.id, item.state, item.replacedBy.map((by) => by.id).join()]),
    [
      ["r-lost", "replaced", "r-found"],
      ["r-fork", "replaced", "r-next"],
      ["r-said", "replaced", "r-new"],
    ],
  );
  assert.deepEqual(decisions.unreadable, []);
  const root = explorerDom(snapshotOf(nodes)).ids.get("view-status");
  for (const element of descendants(root)) if (element.tagName === "details") element.open = true;
  const text = visibleText(root);
  assert.match(text, /The question of this request could not be readReplaced by a newer requestQuestion r-found/);
  assert.match(text, /Replaced by a newer requestQuestion r-new.*Old words/s, "an answer it had stays readable");
});

test("every request that replaces one is shown, oldest first, whatever the order of the nodes", () => {
  const nodes = [
    request("r-old", "2026-12-20T08:00:00.000Z", {}),
    revision("o1", "r-old", "r-old", "withdrawn", "2026-12-20T09:00:00.000Z", { reason: "x" }),
    ...["b", "c", "a"].map((name, index) => request(`r-${name}`, `2026-12-2${index + 1}T08:00:00.000Z`, { supersedes: "r-old" })),
    revision("lost", "r-lost", "r-lost", "presented", NOW),
    request("r-e", "2026-12-22T08:00:00.000Z", { supersedes: "r-lost" }),
    request("r-d", "2026-12-22T08:00:00.000Z", { supersedes: "r-lost" }),
  ];
  for (const order of [nodes, [...nodes].reverse(), [...nodes].sort((a, b) => (a.nodeId < b.nodeId ? -1 : 1))]) {
    const { decisions } = explorerStatus.model(snapshotOf(order));
    assert.deepEqual(Object.fromEntries(decisions.closed.map((item) => [item.id, item.replacedBy.map((by) => by.id)])), {
      "r-old": ["r-b", "r-c", "r-a"],
      "r-lost": ["r-d", "r-e"],
    });
  }
  const root = explorerDom(snapshotOf(nodes)).ids.get("view-status");
  for (const element of descendants(root)) if (element.tagName === "details") element.open = true;
  assert.match(visibleText(root), /Replaced by 3 newer requestsQuestion r-bQuestion r-cQuestion r-a/);
});

test("the last waiting-work list counts, two latest to-do versions are a conflict, and a partly copied record is not called not found", () => {
  const { decisions } = explorerStatus.model(
    snapshotOf([
      work("w1", "2026-12-20T08:00:00.000Z", [todo("t-a", "pending", "First")]),
      work("w2", "2026-12-21T08:00:00.000Z", [todo("t-a", "waiting", "Second")]),
      request("r1", "2026-12-20T09:00:00.000Z", { waitingWork: [{ todoId: "t-z" }] }),
      revision("v1", "r1", "r1", "waiting-work", "2026-12-20T10:00:00.000Z", { waitingWork: [{ todoId: "t-a" }] }, RAISER),
      request("r2", "2026-12-20T09:30:00.000Z", { waitingWork: [{ todoId: "t-a" }] }),
      revision("v2", "r2", "r2", "waiting-work", "2026-12-20T10:00:00.000Z", { waitingWork: [] }, RAISER),
    ]),
  );
  assert.deepEqual(
    decisions.open.map((item) => [item.id, item.state, item.waitingWork.map((entry) => [entry.todoId, entry.status])]),
    [
      ["r1", "open", [["t-a", "conflict"]]],
      ["r2", "open", []],
    ],
  );
  const partial = explorerStatus.model(
    snapshotOf([
      work("w1", "2026-12-20T08:00:00.000Z", [], { workContentCoverage: { partial: true } }),
      request("r1", "2026-12-20T09:00:00.000Z", { waitingWork: [{ todoId: "t-a" }] }),
    ]),
  );
  assert.equal(partial.decisions.open[0].waitingWork[0].status, "unreadable");
});

test("a long closed list is drawn 50 entries at a time, each answer whole, none lost", () => {
  const words = (index) => `${index} ${"긴 답 ".repeat(4000)}`.slice(0, 16000);
  const nodes = Array.from({ length: 120 }, (_, index) => [
    request(`r-${index}`, "2026-12-20T08:00:00.000Z", {}),
    revision(`v-${index}`, `r-${index}`, `r-${index}`, "answered", new Date(Date.UTC(2026, 11, 21, 0, 0, index)).toISOString(), { userWords: words(index) }),
  ]).flat();
  const ui = explorerDom(snapshotOf(nodes));
  const root = ui.ids.get("view-status");
  const details = descendants(root).find((element) => element.tagName === "details" && /Closed decision requests: 120/.test(element.children[0].textContent));
  const shown = () => descendants(details).filter((element) => element.className === "verbatim");
  const more = descendants(details).find((element) => element.className === "fold-button");
  assert.deepEqual([shown().length, more.textContent, more.hidden], [50, "Show more (70 left)", false]);
  ui.event(more);
  assert.deepEqual([shown().length, more.textContent], [100, "Show more (20 left)"]);
  ui.event(more);
  assert.equal(more.hidden, true);
  assert.deepEqual(
    shown().map((element) => element.textContent),
    Array.from({ length: 120 }, (_, index) => words(119 - index)),
    "last closed first, every answer whole",
  );
});

test("a folder that cannot be read is said; a stray file in it is not a request and shows nothing", () => {
  const withExcluded = (excluded) => {
    const snap = snapshotOf([]);
    snap.graph.integrity = { excluded };
    return visibleText(explorerDom(snap).ids.get("view-status"));
  };
  const folder = { path: ".lode/user-decisions", reasonCode: "PROJECT_GRAPH_PATH_INVALID" };
  assert.match(withExcluded([folder]), /Waiting for the user's decision.*The folder that holds the decision requests could not be read\./);
  assert.match(withExcluded([{ layer: "userDecisions", reasonCode: "X" }]), /could not be read/);
  assert.doesNotMatch(
    withExcluded([{ layer: "userDecisions", path: ".lode/user-decisions/notes.txt", reasonCode: "USER_DECISION_FOREIGN_FILE" }]),
    /Waiting for the user's decision/,
  );
});

test("beside a work record that cannot be read, a to-do keeps its state as possibly older and a missing one is unreadable", () => {
  const snap = snapshotOf([
    work("w1", "2026-12-20T08:00:00.000Z", [todo("t-a", "waiting", "Name the file")]),
    request("r1", "2026-12-20T09:00:00.000Z", { waitingWork: [{ todoId: "t-a" }, { todoId: "t-gone" }, { todoId: "t-far", sessionId: COORDINATOR }] }),
  ]);
  snap.graph.integrity = {
    excluded: [{ path: `.lode/sessions/by-id/${RAISER}/work-evidence/work-evidence-1.json`, reasonCode: "INVALID_SESSION_WORK_EVIDENCE" }],
  };
  assert.deepEqual(
    explorerStatus.model(snap).decisions.open[0].waitingWork.map((item) => [item.todoId, item.status, item.mayBeOlder]),
    [
      ["t-a", "waiting", true],
      ["t-gone", "unreadable", false],
      ["t-far", "not-found", false],
    ],
  );
  const text = visibleText(explorerDom(snap).ids.get("view-status"));
  assert.match(text, /WaitingName the fileShow recordA work record of this Session could not be read; this may be older\.Could not be read in this copyt-gone/);
});

test("a gap, a circle, a record after the closing one, an unknown kind or a damaged file gives no state; the rest of the tab is there", () => {
  const cases = {
    gap: [revision("v2", "r", "v-missing", "answered", NOW, { userWords: "x" })],
    circle: [revision("v1", "r", "v2", "presented", NOW), revision("v2", "r", "v1", "presented", NOW)],
    after: [revision("v1", "r", "r", "withdrawn", NOW, { reason: "x" }), revision("v2", "r", "v1", "presented", NOW)],
    unknown: [revision("v1", "r", "r", "postponed", NOW)],
  };
  const problems = { gap: "gap", circle: "gap", after: "rule", unknown: "rule" };
  for (const [name, revisions] of Object.entries(cases)) {
    const { decisions } = explorerStatus.model(snapshotOf([request("r", NOW, {}), ...revisions]));
    assert.deepEqual([decisions.open, decisions.closed, decisions.unreadable], [[], [], [{ id: "r", problem: problems[name] }]], name);
  }
  const orphan = explorerStatus.model(snapshotOf([revision("v1", "r", "r", "presented", NOW)]));
  assert.deepEqual(orphan.decisions.unreadable, [{ id: "r", problem: "gap" }]);
  // A damaged last record leaves a chain that looks whole: the reported file tells.
  const snap = snapshotOf([...NODES, request("r-cut", NOW, {})]);
  snap.graph.integrity = {
    excluded: [{ layer: "userDecisions", path: ".lode/user-decisions/r-cut", reasonCode: "USER_DECISION_RECORD_INVALID", requestId: "r-cut" }],
  };
  assert.deepEqual(explorerStatus.model(snap).decisions.unreadable, [{ id: "r-cut", problem: "damaged" }]);
  const text = visibleText(explorerDom(snap).ids.get("view-status"));
  assert.match(text, /1 decision request could not be read, so no state is shown for it\./);
  assert.match(text, /Question r-old/);
  assert.doesNotMatch(text, /Question r-cut/);
  assert.match(text, /What are you looking for\?/);
});

test("an open request shows all its parts; a closed protected one says the record decides nothing, with the route beside the answer", () => {
  const nodes = [
    request("r-full", "2026-12-23T11:00:00.000Z", {
      whyNow: "The release waits",
      options: [{ name: "A", description: "Quick" }, { name: "B" }],
      recommendation: "Take A",
      decisionClass: "protected",
      canContinue: ["Tests"],
    }),
    request("r-shut", NOW, { decisionClass: "protected" }),
    revision("v", "r-shut", "r-shut", "answered", NOW, { userWords: "Yes", recorderNote: "They mean both" }, RAISER, { sessionRoute: "explicit" }),
  ];
  const page = (lang) => {
    const root = explorerDom(snapshotOf(nodes, lang)).ids.get("view-status");
    for (const element of descendants(root)) if (element.tagName === "details") element.open = true;
    return visibleText(root);
  };
  const en = page("en"),
    ko = page("ko");
  assert.match(en, /Raised by: Build the importer · raised to: Coordinate the release · recorded [^·]+ · waiting 1 hour/);
  assert.match(en, /Protected decisionWhy nowThe release waitsOptionsAQuickBRecommendation \(advice, not a decision\)Take AGoes on meanwhileTests/);
  assert.match(en, /wrote them downYesNote of the recording conversation, not the user's wordsThey mean both/);
  assert.match(en, /recorded through an explicit Session routeThis record decides nothing\./);
  assert.match(ko, /보호되는 결정왜 지금인가The release waits선택지AQuickB추천 \(조언이며 결정이 아님\)Take A/);
  assert.match(ko, /세션을 직접 지정해 적음이 기록은 아무것도 결정하지 않습니다\./);
});

test("the section stands before the Session list; the closed list is folded and holds the user's words in full", () => {
  const ui = explorerDom(snapshotOf(NODES));
  const root = ui.ids.get("view-status");
  const text = visibleText(root);
  const at = (needle) => {
    const index = text.indexOf(needle);
    assert(index >= 0, needle);
    return index;
  };
  assert(at("Waiting for the user's decision") < at("Closed decision requests: 3"));
  assert(at("Closed decision requests: 3") < at("Sessions with something to look at come first"));
  assert(at("Question r-old") < at("Question r-new"));
  assert.match(text, /Raised by: Build the importer · raised to: Coordinate the release · recorded [^·]+ · waiting 3 days/);
  assert.match(text, /waiting 1 hour(?!s)/);
  assert.match(text, /Put to the user [^;]+; no answer is recorded/);
  assert.match(text, /Not put to the user yet/);
  assert.match(text, /Waits for this decisionWaitingName the output fileShow recordFinishedWrite the checkShow recordNot found in the recordst-gone/);
  assert.match(text, /Goes on meanwhileKeep testing/);
  assert.doesNotMatch(text, /Use the first one/, "closed requests are folded");
  const details = descendants(root).find((element) => element.tagName === "details" && /Closed decision requests/.test(element.children[0].textContent));
  details.open = true;
  const words = descendants(details).filter((element) => element.className === "verbatim");
  assert.deepEqual(
    words.map((element) => element.textContent),
    [WORDS.replaceAll("\r\n", "\n")],
    "spaces and line breaks kept, no Markdown read",
  );
  const closed = visibleText(details);
  assert.match(closed, /The user's words, as the recording conversation wrote them down/);
  assert.match(closed, /Decided by the coordinating conversation, not the userTake option BReason: It is reversible/);
  assert.match(closed, /Withdrawn, with this reasonNo longer needed/);
  assert.doesNotMatch(closed, /Set by the user/);
});

test("the user's words are shown whole and as text: markup, Markdown, tabs, line ends, combining characters and emoji mean nothing", () => {
  const words = `  <b>yes</b> <script>alert(1)</script>\r\n# 1. **go** [x](javascript:1)\t\u1112\u1161\u11ab e\u0301 \u{1F469}\u200D\u{1F4BB} &amp;  `;
  for (const lang of ["en", "ko"]) {
    const ui = explorerDom(snapshotOf([request("r", NOW, {}), revision("v", "r", "r", "answered", NOW, { userWords: words })], lang));
    const quote = descendants(ui.ids.get("view-status")).find((element) => element.className === "verbatim");
    assert.equal(quote._text, words.replace("\r\n", "\n"), "one text, nothing cut, normalised or trimmed");
    assert.deepEqual(quote.children, []);
  }
  const long = "가".repeat(16000);
  const ui = explorerDom(snapshotOf([request("r", NOW, {}), revision("v", "r", "r", "answered", NOW, { userWords: long })]));
  assert.equal(descendants(ui.ids.get("view-status")).find((element) => element.className === "verbatim").textContent, long);
});

test("a raising Session without a purpose is shown by its id; one that is not in the copy opens nothing", () => {
  const nodes = [
    sessionNode("session-bare", ""),
    request("r1", NOW, {}, { sessionId: "session-bare" }),
    request("r2", NOW, {}, { sessionId: "session-elsewhere" }),
  ];
  const ui = explorerDom(snapshotOf(nodes));
  const all = descendants(ui.ids.get("view-status"))
    .filter((element) => element.className === "decision")
    .flatMap(descendants);
  assert(all.some((element) => element.tagName === "button" && element.textContent === "session-bare"));
  assert(all.some((element) => element.tagName === "span" && element.textContent === "session-elsewhere"));
  assert.equal(explorerStatus.model(snapshotOf(nodes)).counts.sessions, 3, "a Session only a request names is not counted");
});

test("cut text is never shown as the user's words", () => {
  const ui = explorerDom(
    snapshotOf([request("r", NOW, {}), revision("v", "r", "r", "answered", NOW, { userWords: "Only the beg" }, COORDINATOR, { contentPartial: true })]),
  );
  const root = ui.ids.get("view-status");
  for (const element of descendants(root)) if (element.tagName === "details") element.open = true;
  assert.doesNotMatch(visibleText(root), /Only the beg/);
  assert.match(visibleText(root), /The full text is not in this copy/);
});

test("requests change no count and no pending item; without requests nothing of the section is there; both languages have one structure", () => {
  const plain = NODES.filter((node) => node.subtype === "SessionWorkEvidence");
  const withRequests = explorerStatus.model(snapshotOf(NODES)),
    without = explorerStatus.model(snapshotOf(plain));
  assert.deepEqual(withRequests.counts, without.counts);
  assert.deepEqual(withRequests.items, without.items);
  assert.deepEqual(without.decisions, { open: [], closed: [], unreadable: [], folderUnread: false });
  for (const lang of ["en", "ko"]) {
    const text = explorerDom(snapshotOf(plain, lang)).ids.get("view-status").textContent;
    for (const key of ["decisionsTitle", "decisionsAsOf", "decisionsNote"]) assert(!text.includes(explorerText[lang][key]), key);
  }
  const shape = (element) => [element.tagName, element.className || "", element.children.filter((child) => child.tagName !== "text").map(shape)];
  const page = (lang) => explorerDom(snapshotOf(NODES, lang)).ids.get("view-status");
  assert.deepEqual(shape(page("en")), shape(page("ko")));
  assert.match(visibleText(page("ko")), /사용자의 결정을 기다리는 것이 사본 기준, 오래 기다린 것부터/);
  assert.match(visibleText(page("ko")), /3일 동안 기다림/);
});
