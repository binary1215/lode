import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { formatMcpToolContent } from "../scripts/lib/session/cli-presentation.mjs";
import { createLodeSession, withSessionRoute } from "../scripts/lib/session/session-routing.mjs";
import { raiseUserDecisionRequest, reviseUserDecisionRequest } from "../scripts/lib/session/user-decision-requests.mjs";
import { createUserDecisionRequest, createUserDecisionRevision, userDecisionFile, userDecisionLink } from "../scripts/lib/storage/user-decision-record.mjs";
import { collectProjectGraphInventory, projectGraphIndexPath } from "../scripts/lib/world/discovery-index.mjs";
import { buildGraphExplorerSnapshot } from "../scripts/lib/world/graph-explorer.mjs";
import { indexProjectGraph, queryProjectGraph } from "../scripts/lib/world/project-graph.mjs";
import { citation, fixture } from "./helpers/session-work-linkage-fixture.mjs";

// Local originals written by the ordinary writer, then read through the graph.
function project(t) {
  const f = fixture(t),
    member = f.session.sessionId,
    lead = createLodeSession({ root: f.root, purpose: "Coordinates" }).sessionId;
  const raise = (input) => withSessionRoute(f.root, member, () => raiseUserDecisionRequest({ root: f.root, input })).request;
  const revise = (sessionId, request, kind, input = {}) =>
    withSessionRoute(f.root, sessionId, () => reviseUserDecisionRequest({ root: f.root, requestId: request.requestId, follows: request.chainEnd, kind, input }))
      .request;
  // The file of one record: 0 is the request, then its revisions in chain order.
  const file = (request, place) => path.join(f.root, request.files[place].path);
  return { ...f, member, lead, raise, revise, file };
}
const layerOf = (result) => result.coverage.layers.find((layer) => layer.layer === "userDecisions");
const decisions = (nodes) => nodes.filter((node) => node.origin?.layer === "userDecisions");

test("a request and its revisions are nodes with the stored record, linked to each other and to their Sessions", async (t) => {
  const p = project(t),
    words = `\t ${"긴 답변 cafe\u0301 \u{1F44D}\r\n".repeat(1200)}`.slice(0, 15_990) + "zanzibar  ";
  assert.equal(words.length, 16_000);
  const closed = p.revise(p.member, p.raise({ question: "Drop the old cache format?" }), "withdrawn", { reason: "Already settled" });
  let request = p.raise({
    question: "어느 캐시 크기를 쓸까요?",
    options: [{ name: "Small", description: "less memory" }, { name: "Large" }],
    recommendation: "Small",
    canContinue: ["Writing the tests"],
    waitingWork: [{ todoId: "todo-cache-size" }],
    to: p.lead,
    supersedes: closed.requestId,
  });
  request = p.revise(p.lead, request, "presented");
  request = p.revise(p.lead, request, "answered", { userWords: words, recorderNote: "They mean Small" });
  const { graph } = await buildGraphExplorerSnapshot({ root: p.root }),
    nodes = new Map(decisions(graph.nodes).map((node) => [node.nodeId, node]));
  assert.equal(nodes.size, 5);
  for (const record of [request.request, ...request.revisions]) {
    const node = nodes.get(record.revisionId ?? record.requestId);
    // Every stored field but the common envelope is on the node, unchanged and whole.
    const { schemaVersion, kind, projectId, content, authorityBoundary, grantsExecutionAuthorization, ...fields } = record;
    for (const [key, value] of Object.entries(fields)) assert.deepEqual(node[key], value, key);
    assert.deepEqual(node.decisionContent, content);
    assert.equal(node.contentPartial, false);
    assert.equal(node.integrity, "verified");
    assert.equal(node.executionAuthority, false);
  }
  const [presented, answered] = request.revisions;
  assert.equal(nodes.get(answered.revisionId).decisionContent.userWords, words);
  const edges = graph.edges.filter((edge) => edge.provenance?.layer === "userDecisions").map(({ type, from, to }) => [type, from, to]);
  for (const edge of [
    ["RAISED_BY_SESSION", request.requestId, p.member],
    ["ADDRESSED_TO_SESSION", request.requestId, p.lead],
    ["SUPERSEDES", request.requestId, closed.requestId],
    ["RECORDED_FOR_REQUEST", presented.revisionId, request.requestId],
    ["FOLLOWS_DECISION_RECORD", presented.revisionId, request.requestId],
    ["RECORDED_FOR_REQUEST", answered.revisionId, request.requestId],
    ["FOLLOWS_DECISION_RECORD", answered.revisionId, presented.revisionId],
  ])
    assert(
      edges.some((item) => JSON.stringify(item) === JSON.stringify(edge)),
      edge.join(" "),
    );
  assert(graph.nodes.some((node) => node.nodeId === p.lead) && graph.nodes.some((node) => node.nodeId === p.member));
});

test("discovery finds a request by its question and by the last word of a long answer, and shows both as text", async (t) => {
  const p = project(t),
    words = `${"x ".repeat(7000)}zanzibar`;
  let request = p.raise({ question: "어느 캐시 크기를 쓸까요?", recommendation: "Small" });
  request = p.revise(p.member, request, "answered", { userWords: words });
  const byQuestion = await queryProjectGraph({ root: p.root, query: "캐시 크기" });
  assert.equal(byQuestion.nodes[0].nodeId, request.requestId);
  assert.equal(byQuestion.nodes[0].subtype, "UserDecisionRequest");
  assert.match(formatMcpToolContent("lode_project_graph", byQuestion), /A question recorded for the user; not an answer and no permission/);
  const byAnswer = await queryProjectGraph({ root: p.root, query: "zanzibar" });
  assert.equal(byAnswer.nodes[0].nodeId, request.revisions[0].revisionId);
  assert.equal(byAnswer.nodes[0].decisionKind, "answered");
  assert.equal(byAnswer.nodes[0].contentPartial, true, "a short excerpt says that it is one");
  const whole = await queryProjectGraph({ root: p.root, anchorIds: [request.requestId, request.revisions[0].revisionId], details: true, depth: 0 });
  assert.equal(whole.nodes.find((node) => node.requestId && node.follows).decisionContent.userWords, words);
  const text = formatMcpToolContent("lode_project_graph", whole);
  assert.match(text, /Question for the user/);
  assert.match(text, /the user's words, as the recording conversation conveyed them/);
  assert.match(text, /advisory, not a decision/);
  assert.match(text, /recorded through an explicit Session route/);
  assert.match(text, /zanzibar/);
});

test("one detailed answer leaves out whole records past its bound and says so; each can be read alone", async (t) => {
  const p = project(t),
    ids = [];
  // The files the writer would leave, without its index refresh after each one.
  for (let i = 0; i < 40; i++) {
    const common = { projectId: p.owner.project.projectId, sessionId: p.member, sessionRoute: "explicit", recordedAt: "2026-01-01T00:00:00.000Z" },
      request = createUserDecisionRequest({ ...common, content: { question: `Overflow question ${i}`, decisionClass: "ordinary" } }),
      content = { kind: "answered", userWords: `${"w".repeat(15_900)} ${i}` },
      answer = createUserDecisionRevision({ ...common, request: request.record, follows: userDecisionLink(request.record), content });
    for (const [revisionId, { bytes }] of [
      [null, request],
      [answer.id, answer],
    ]) {
      const file = path.join(p.root, userDecisionFile(".lode", request.id, revisionId));
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, bytes);
    }
    ids.push(answer.id);
  }
  const found = await queryProjectGraph({ root: p.root, query: "answered wwww Overflow", details: true, depth: 1, maxNodes: 200, maxEdges: 400 }),
    { nodes } = found,
    answers = nodes.filter((node) => node.decisionKind === "answered"),
    left = answers.filter((node) => node.decisionContent === null);
  assert.deepEqual(answers.map((node) => node.nodeId).sort(), ids.sort());
  assert(left.length > 0 && left.length < 40);
  for (const node of answers) assert(node.decisionContent === null || node.decisionContent.userWords.length > 15_900, "never a cut text");
  for (const node of left) {
    const { included, requestState } = node.decisionContentCoverage;
    assert.deepEqual([node.contentPartial, included, requestState], [true, false, "answered"]);
  }
  const carried = decisions(nodes).filter((node) => node.decisionContent);
  assert(JSON.stringify(carried.map((node) => node.decisionContent)).length <= 64 * 1024 + 100);
  const text = formatMcpToolContent("lode_project_graph", found).replace(/\s*\n\s*\|\s*/g, " ");
  for (const node of left)
    assert(text.includes(`${node.nodeId}, ${node.decisionContentCoverage.totalCharacters} characters. State of the request: answered. Read`));
  const alone = await queryProjectGraph({ root: p.root, anchorIds: [left[0].nodeId], details: true, depth: 0 });
  assert.equal(alone.nodes[0].decisionContent.userWords.length > 15_900, true);
  // The explorer reads the inventory, which has no such bound.
  const { graph } = await buildGraphExplorerSnapshot({ root: p.root, query: "Overflow" });
  assert(decisions(graph.nodes).every((node) => node.decisionContent));
});

test("a left-out record is named with the state of its request, and is whole when read alone", async (t) => {
  const p = project(t),
    words = "y".repeat(16_000),
    state = new Map();
  let supersedes;
  for (let i = 0; i < 6; i++) {
    const request = p.revise(p.member, p.raise({ question: `Question ${i}`, ...(supersedes ? { supersedes } : {}) }), "answered", {
      userWords: `${words.slice(2)} ${i}`,
    });
    if (supersedes) state.set(supersedes, "replaced");
    state.set(request.requestId, "answered");
    supersedes = i % 2 ? undefined : request.requestId;
  }
  const { nodes } = await queryProjectGraph({ root: p.root, anchorIds: [...state.keys()], details: true, depth: 1, maxNodes: 60 }),
    left = decisions(nodes).filter((node) => !node.decisionContent);
  assert(left.length >= 2);
  for (const node of left) assert.equal(node.decisionContentCoverage.requestState, state.get(node.requestId));
  const alone = await queryProjectGraph({ root: p.root, anchorIds: [left[0].nodeId], details: true, depth: 0 });
  assert.equal(alone.nodes[0].decisionContent.userWords.length, 16_000);
});

test("a damaged request is named and leaves the other requests and the rest of the graph", async (t) => {
  const p = project(t),
    good = p.revise(p.member, p.raise({ question: "Good question" }), "presented"),
    damage = {
      USER_DECISION_RECORD_INVALID: (request) => fs.writeFileSync(p.file(request, 0), "{"),
      USER_DECISION_CHAIN_BROKEN: (request) => fs.unlinkSync(p.file(request, 1)),
      USER_DECISION_FOREIGN_FILE: (request) => fs.writeFileSync(path.join(path.dirname(p.file(request, 0)), "notes.txt"), "mine"),
    },
    expected = [];
  p.save({ summary: "Unrelated work" });
  for (const [reasonCode, apply] of Object.entries(damage)) {
    const request = p.revise(p.member, p.revise(p.member, p.raise({ question: `Damaged: ${reasonCode}` }), "presented"), "withdrawn", { reason: "Settled" });
    apply(request);
    expected.push([request.requestId, reasonCode]);
  }
  fs.writeFileSync(path.join(p.root, ".lode/user-decisions/stray.json"), "{}");
  const { graph } = await buildGraphExplorerSnapshot({ root: p.root });
  assert.equal(layerOf(graph).status, "verified");
  assert.deepEqual(new Set(decisions(graph.nodes).map((node) => node.requestId)), new Set([good.requestId]));
  for (const layer of ["sessions", "sessionWork"]) assert.equal(graph.coverage.layers.find((item) => item.layer === layer).status, "verified");
  const named = graph.integrity.excluded.filter((item) => item.layer === "userDecisions");
  assert.deepEqual(new Map(named.filter((item) => item.requestId).map((item) => [item.requestId, item.reasonCode])), new Map(expected));
  assert(named.every((item) => item.path.startsWith(".lode/user-decisions/")));
  assert(named.some((item) => item.path === ".lode/user-decisions/stray.json"));
  assert.equal(named.length, 4);
  assert.equal(indexProjectGraph({ root: p.root }).status === "unavailable", false);
});

test("two copies that each added a record give every record of the request as a node", async (t) => {
  const p = project(t),
    request = p.revise(p.member, p.raise({ question: "Asked in both copies" }), "presented"),
    [presented] = request.revisions,
    answered = p.revise(p.member, request, "answered", { userWords: "Yes, in this copy" }).revisions[1],
    // What the other copy wrote after the same record, as a git merge brings it in.
    other = createUserDecisionRevision({
      request: request.request,
      follows: userDecisionLink(presented),
      sessionId: p.member,
      sessionRoute: "explicit",
      content: { kind: "withdrawn", reason: "No longer needed in the other copy" },
      recordedAt: "2026-01-01T00:00:00.000Z",
    });
  fs.writeFileSync(path.join(p.root, userDecisionFile(".lode", request.requestId, other.id)), other.bytes);
  const { graph } = await buildGraphExplorerSnapshot({ root: p.root }),
    nodes = new Map(decisions(graph.nodes).map((node) => [node.nodeId, node]));
  assert.deepEqual(new Set(nodes.keys()), new Set([request.requestId, presented.revisionId, answered.revisionId, other.id]));
  for (const id of [answered.revisionId, other.id]) assert.equal(nodes.get(id).follows.id, presented.revisionId);
  // Each node cites its own file.
  for (const node of nodes.values()) {
    const stored = JSON.parse(fs.readFileSync(path.join(p.root, node.sourceReference.path), "utf8"));
    assert.equal(stored.revisionId ?? stored.requestId, node.nodeId);
    assert.equal(node.sourceReference.digest, node.origin.digest);
  }
  assert.deepEqual(nodes.get(other.id).decisionContent, other.record.content);
  assert(!graph.integrity.excluded.some((item) => item.layer === "userDecisions"));
});

test("a work record that cites a request file is linked to its node", async (t) => {
  const p = project(t),
    request = p.raise({ question: "Cited question" });
  const saved = p.save({ summary: "Asked", references: [citation(p, { file: p.file(request, 0) })] });
  const { edges } = await queryProjectGraph({ root: p.root, anchorIds: [saved.evidence.evidenceId], details: true, depth: 1 });
  assert(edges.some((edge) => edge.type === "CITES_ARTIFACT" && edge.to === request.requestId));
});

test("a Project without requests keeps its inventory walk; the folder joins it with the first request", async (t) => {
  const p = project(t),
    folder = ".lode/user-decisions",
    page = (options = {}) => queryProjectGraph({ root: p.root, inventoryPage: true, ...options });
  assert(!(await page()).inventoryPage.scopes.includes(folder));
  assert(!collectProjectGraphInventory(p.root).entries.some((entry) => entry.path.startsWith(folder)));
  assert.equal((await page({ inventoryPaths: [folder] })).inventoryPage.rows.length, 0, "naming the folder is allowed before it exists");
  const request = p.raise({ question: "First question" });
  assert((await page()).inventoryPage.scopes.includes(folder));
  const relative = request.files[0].path;
  assert.deepEqual(
    (await page({ inventoryPaths: [folder] })).inventoryPage.rows.map((row) => row.path),
    [relative],
  );
  const index = JSON.parse(fs.readFileSync(path.join(p.root, projectGraphIndexPath(p.storage)), "utf8"));
  assert.equal(index.version, 1);
  assert(index.entries.some((entry) => entry.path === relative));
});
