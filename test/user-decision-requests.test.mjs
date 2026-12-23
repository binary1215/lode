import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { createLodeSession, createSessionCallContext, withSessionCallContext, withSessionRoute } from "../scripts/lib/session/session-routing.mjs";
import { recordSessionWorkEvidence } from "../scripts/lib/session/session-work-context.mjs";
import { raiseUserDecisionRequest, readUserDecisionRequests, reviseUserDecisionRequest } from "../scripts/lib/session/user-decision-requests.mjs";
import {
  createUserDecisionRevision,
  readUserDecisionChain,
  USER_DECISION_LIMITS as LIMITS,
  userDecisionFile,
  userDecisionLink,
} from "../scripts/lib/storage/user-decision-record.mjs";
import { exact, fixture, pluginRoot, snapshot } from "./helpers/session-work-linkage-fixture.mjs";

const FIXTURES = JSON.parse(fs.readFileSync(path.join(pluginRoot, "test/fixtures/user-decision-states.json"), "utf8")).cases;
const refused = (code, pattern) => (error) => {
  assert.equal(error.code, code, error.message);
  if (pattern) assert.match(error.message, pattern);
  return true;
};

function project(t) {
  const f = fixture(t),
    member = f.session.sessionId,
    lead = createLodeSession({ root: f.root, purpose: "Coordinates" }).sessionId,
    other = createLodeSession({ root: f.root, purpose: "Something else" }).sessionId;
  const as = (sessionId, run) => withSessionRoute(f.root, sessionId, run),
    raise = (input, sessionId = member, more = {}) => as(sessionId, () => raiseUserDecisionRequest({ root: f.root, input, ...more })),
    revise = (sessionId, request, kind, input = {}, more = {}) =>
      as(sessionId, () => reviseUserDecisionRequest({ root: f.root, requestId: request.requestId, follows: request.chainEnd, kind, input, ...more })),
    list = (options = {}) => readUserDecisionRequests({ root: f.root, ...options }),
    one = (requestId) => list({ requestId }).requests[0],
    folder = (request) => path.join(f.root, ".lode/user-decisions", request.requestId);
  return { ...f, member, lead, other, as, raise, revise, list, one, folder };
}
const bytesIn = (folder) => Object.fromEntries(fs.readdirSync(folder).map((name) => [name, fs.readFileSync(path.join(folder, name), "utf8")]));

test("raise, presented and answered leave three files and change none written before", (t) => {
  const p = project(t);
  assert.deepEqual(p.list().requests, []);
  assert(!fs.existsSync(path.join(p.root, ".lode/user-decisions")), "reading creates nothing");
  const raised = p.raise({ question: "Which way?", options: [{ name: "A" }, { name: "B", description: "slower" }], recommendation: "A", to: p.lead });
  assert.equal(raised.status, "user_decision_recorded");
  const first = bytesIn(p.folder(raised.request));
  assert.deepEqual(Object.keys(first), ["request.json"]);
  const presented = p.revise(p.lead, raised.request, "presented"),
    second = bytesIn(p.folder(raised.request));
  assert.equal(second["request.json"], first["request.json"]);
  const words = "\t A — not on Friday.\r\n cafe\u0301 \u{1F44D}  ",
    answered = p.revise(p.lead, presented.request, "answered", { userWords: words, recorderNote: "They mean option A" }),
    third = bytesIn(p.folder(raised.request));
  assert.deepEqual(Object.keys(third), ["request.json", "revision-0001.json", "revision-0002.json"]);
  for (const name of Object.keys(second)) assert.equal(third[name], second[name]);
  assert.equal(JSON.parse(third["revision-0002.json"]).content.userWords, words);
  const { request } = answered;
  assert.deepEqual([request.state, request.closed, request.answer.by, request.answer.userWords], ["answered", true, "user", words]);
  assert.equal(request.chainEnd, answered.recordId);
  assert.equal(request.revisions[1].follows.id, presented.recordId);
  assert.equal(request.request.grantsExecutionAuthorization, false);
  assert.equal(p.list().requests.length, 0);
  assert.equal(p.list({ includeClosed: true }).requests.length, 1);
});

test("the shared chains give the states written beside them", (t) => {
  const p = project(t);
  for (const { name, decisionClass, steps, state, closed, waitingWork } of FIXTURES) {
    let { request } = p.raise({ question: name, to: p.lead, waitingWork: [{ todoId: "todo-first" }], ...(decisionClass ? { decisionClass } : {}) });
    for (const { kind, by, ...input } of steps) request = p.revise(by === "raiser" ? p.member : p.lead, request, kind, input).request;
    assert.deepEqual([request.state, request.closed], [state, closed], name);
    assert.deepEqual(
      p.one(request.requestId).waitingWork.map((item) => item.todoId),
      waitingWork ?? ["todo-first"],
      name,
    );
  }
});

test("what waits is read from the to-dos, without any write to the request", (t) => {
  const p = project(t),
    todo = { todoId: "todo-build", task: "Build the thing", status: "waiting", reason: "Needs the answer", nextAction: "Ask", origin: "user-directed" },
    saved = p.save({ todos: [todo] });
  const { request } = p.raise({
    question: "Go?",
    waitingWork: [{ todoId: "todo-build" }, { todoId: "todo-none" }, { todoId: "todo-build", sessionId: p.other }],
  });
  const before = snapshot(p.folder(request)),
    seen = () => p.one(request.requestId).waitingWork.map(({ status, task, todoStatus, open }) => [status, task, todoStatus, open]);
  assert.deepEqual(seen(), [
    ["found", "Build the thing", "waiting", true],
    ["not-found", null, null, null],
    ["not-found", null, null, null],
  ]);
  const { reason: _, nextAction: __, ...rest } = todo;
  const done = p.save({ todos: [{ ...rest, status: "completed", prior: exact(saved) }] });
  assert.deepEqual(seen()[0], ["found", "Build the thing", "completed", false]);
  // Without its index the answer is the same.
  fs.rmSync(path.join(p.root, ".lode/graph-discovery"), { recursive: true });
  assert.deepEqual(seen()[0], ["found", "Build the thing", "completed", false]);
  assert.deepEqual(snapshot(p.folder(request)), before);
  assert.deepEqual(p.list({ readTodos: false }).requests[0].waitingWork[0], { todoId: "todo-build", sessionId: p.member });
  const gone = p.raise({ question: "Elsewhere?", waitingWork: [{ todoId: "todo-x", sessionId: "session-12345678-1234-1234-1234-123456789abc" }] });
  assert.equal(gone.request.waitingWork[0].status, "not-found");
  fs.appendFileSync(done.file, "x");
  assert.equal(p.one(request.requestId).waitingWork[0].status, "unreadable");
});

test("each kind of record is accepted only from the Sessions it belongs to", (t) => {
  const p = project(t),
    words = { userWords: "yes" },
    decision = { answer: "A", reason: "settled before" },
    reason = { reason: "gone" };
  const who = (code, run) => assert.throws(run, refused(code));
  const { request } = p.raise({ question: "Ordinary?", to: p.lead });
  for (const [kind, input, sessions] of [
    ["presented", {}, [p.other]],
    ["answered", words, [p.other]],
    ["coordinator-answered", decision, [p.member, p.other]],
    ["withdrawn", reason, [p.other]],
    ["waiting-work", { waitingWork: [] }, [p.other]],
  ])
    for (const sessionId of sessions) who("USER_DECISION_RECORDER_REFUSED", () => p.revise(sessionId, request, kind, input));
  // Protected: the user's answer only from the raising Session, never a relayed decision.
  const guarded = p.raise({ question: "Protected?", to: p.lead, decisionClass: "protected" }).request;
  assert.throws(
    () => p.revise(p.lead, guarded, "answered", words),
    (error) => refused("USER_DECISION_PROTECTED", /in the conversation that raised it/)(error) && !error.message.includes(p.member),
  );
  who("USER_DECISION_PROTECTED", () => p.revise(p.other, guarded, "answered", words));
  who("USER_DECISION_PROTECTED", () => p.revise(p.lead, guarded, "coordinator-answered", decision));
  who("USER_DECISION_PROTECTED", () => p.revise(p.member, guarded, "coordinator-answered", decision));
  assert.deepEqual(fs.readdirSync(p.folder(guarded)), ["request.json"]);
  const presented = p.revise(p.lead, guarded, "presented").request;
  assert.equal(p.revise(p.member, presented, "answered", words).request.state, "answered");
  // Kept for the user itself: the raising conversation presents it, and no other Session decides it.
  const own = p.raise({ question: "Mine?" }).request;
  who("USER_DECISION_RECORDER_REFUSED", () => p.revise(p.lead, own, "coordinator-answered", decision));
  assert.equal(p.revise(p.member, own, "presented").request.state, "presented");
  // Closed is closed; a changed mind is a new request.
  const closed = p.revise(p.lead, request, "coordinator-answered", decision).request;
  assert.equal(closed.answer.by, "coordinating-conversation");
  assert.match(closed.answer.label, /not the user/);
  who("USER_DECISION_CLOSED", () => p.revise(p.member, closed, "withdrawn", reason));
  who("USER_DECISION_SUPERSEDES_OPEN", () => p.raise({ question: "Again?", supersedes: own.requestId }));
  assert.equal(p.raise({ question: "Again?", supersedes: closed.requestId }).request.state, "open");
});

test("a repeated call finds its record, and an outdated one is told to read again", (t) => {
  const p = project(t),
    input = { question: "Once?", to: p.lead },
    { request } = p.raise(input, p.member, { conversation: "claude:one" });
  assert.equal(request.request.conversation, "claude:one");
  assert.deepEqual([p.raise(input).status, p.raise(input).persisted], ["user_decision_reused", false]);
  const presented = p.revise(p.lead, request, "presented");
  assert.equal(p.revise(p.lead, request, "presented").recordId, presented.recordId);
  assert.throws(() => p.revise(p.member, request, "withdrawn", { reason: "x" }), refused("USER_DECISION_CHAIN_MOVED", new RegExp(presented.recordId)));
  assert.throws(() => p.revise(p.member, { requestId: request.requestId }, "withdrawn", { reason: "x" }), refused("USER_DECISION_INPUT_INVALID", /follows/));
  assert.equal(fs.readdirSync(p.folder(request)).length, 2);
});

test("a record keeps how the call came to its Session", (t) => {
  const p = project(t),
    { root } = p,
    through = (question, options) =>
      withSessionCallContext({ root, ...options }, () => raiseUserDecisionRequest({ root, input: { question } })).request.raisedThrough;
  const context = createSessionCallContext();
  context.select(root, p.member);
  assert.equal(through("Retained selection", { context }), "verified-host-selection");
  assert.equal(through("Named", { sessionId: p.member }), "explicit");
  assert.equal(through("Named beside a selection", { context, sessionId: p.other }), "explicit");
  assert.equal(through("Nothing", {}), "project-default");
  assert.equal(through("Unbound caller", { context: createSessionCallContext() }), "project-default");
  const { request } = p.raise({ question: "Who?" }),
    { answer } = p.revise(p.member, request, "answered", { userWords: "me" }).request;
  assert.deepEqual([answer.recordedBy, answer.recordedThrough], [p.member, "explicit"]);
});

test("a well-formed record that breaks a rule makes its request unreadable", (t) => {
  const p = project(t);
  const forge = (request, sessionId, content) => {
    const { bytes } = createUserDecisionRevision({
      request: request.request,
      follows: userDecisionLink(request.revisions.at(-1) ?? request.request),
      sessionId,
      sessionRoute: "explicit",
      content,
      recordedAt: new Date().toISOString(),
    });
    fs.writeFileSync(path.join(p.root, userDecisionFile(".lode", request.requestId, request.revisions.length + 1)), bytes);
    return readUserDecisionChain({ root: p.root, directory: ".lode", projectId: request.request.projectId, requestId: request.requestId });
  };
  const guarded = p.raise({ question: "Guarded?", to: p.lead, decisionClass: "protected" }).request,
    closed = p.revise(p.member, p.raise({ question: "Closed?" }).request, "withdrawn", { reason: "x" }).request,
    fine = p.raise({ question: "Fine?" }).request;
  assert.equal(forge(guarded, p.lead, { kind: "answered", userWords: "relayed" }).reasonCode, "USER_DECISION_RULE_BROKEN");
  assert.equal(forge(closed, p.member, { kind: "presented" }).reasonCode, "USER_DECISION_RULE_BROKEN");
  assert.equal(forge(fine, p.member, { kind: "presented" }).status, "readable");
  assert.deepEqual(
    p.list({ includeClosed: true }).requests.map((entry) => entry.requestId),
    [fine.requestId],
  );
});

test("two processes adding to one request at once: one is accepted, one reads again", async (t) => {
  const p = project(t),
    { request } = p.raise({ question: "Race?", to: p.lead });
  const lib = (name) => JSON.stringify(pathToFileURL(path.join(pluginRoot, "scripts/lib/session", name)).href);
  const code = `import { withSessionRoute } from ${lib("session-routing.mjs")};
    import { reviseUserDecisionRequest } from ${lib("user-decision-requests.mjs")};
    const [root, sessionId, requestId, follows, start, kind, input] = process.argv.slice(1);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.max(0, start - Date.now()));
    try { withSessionRoute(root, sessionId, () => reviseUserDecisionRequest({ root, requestId, follows, kind, input: JSON.parse(input) })); console.log("accepted"); }
    catch (error) { console.log(error.code); }`;
  const start = String(Date.now() + 1500);
  const run = (sessionId, kind, input) =>
    new Promise((resolve) => {
      const child = spawn(
        process.execPath,
        ["--input-type=module", "-e", code, p.root, sessionId, request.requestId, request.chainEnd, start, kind, JSON.stringify(input)],
        { windowsHide: true },
      );
      let out = "";
      for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => (out += chunk));
      child.on("close", () => resolve(out.trim()));
    });
  const results = await Promise.all([run(p.lead, "answered", { userWords: "one" }), run(p.member, "answered", { userWords: "two" })]);
  assert.deepEqual(results.sort(), ["USER_DECISION_CHAIN_MOVED", "accepted"]);
  assert.equal(p.one(request.requestId).revisions.length, 1);
});

test("a damaged request is named and the others are still listed", (t) => {
  const p = project(t),
    good = p.raise({ question: "Good?" }).request,
    make = (question) => p.revise(p.member, p.raise({ question }).request, "presented").request;
  const damage = {
    USER_DECISION_RECORD_INVALID: (folder) => fs.writeFileSync(path.join(folder, "request.json"), "{"),
    USER_DECISION_FOREIGN_FILE: (folder) => fs.writeFileSync(path.join(folder, "revision-0001 (1).json"), "{}"),
    USER_DECISION_CHAIN_BROKEN: (folder) => fs.renameSync(path.join(folder, "revision-0001.json"), path.join(folder, "revision-0002.json")),
  };
  const made = Object.entries(damage).map(([code, harm]) => {
    const request = make(code);
    harm(p.folder(request));
    return [code, request.requestId];
  });
  const edited = make("edited"),
    file = path.join(p.folder(edited), "revision-0001.json");
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(p.member, p.other));
  fs.writeFileSync(path.join(p.root, ".lode/user-decisions/notes.txt"), "mine");
  fs.writeFileSync(path.join(p.folder(good), ".DS_Store"), "system");
  fs.mkdirSync(path.join(p.root, ".lode/user-decisions", `user-decision-${"0".repeat(24)}`));
  const listed = p.list();
  assert.deepEqual(
    listed.requests.map((entry) => entry.requestId),
    [good.requestId],
  );
  const codes = Object.fromEntries(listed.unreadable.map((entry) => [entry.requestId ?? entry.path, entry.reasonCode]));
  assert.deepEqual(codes, {
    ...Object.fromEntries(made.map(([code, id]) => [id, code])),
    [edited.requestId]: "USER_DECISION_RECORD_INVALID",
    ".lode/user-decisions/notes.txt": "USER_DECISION_FOREIGN_FILE",
  });
  const before = snapshot(path.join(p.root, ".lode/user-decisions"));
  assert.throws(() => p.revise(p.member, edited, "withdrawn", { reason: "x" }), refused("USER_DECISION_UNREADABLE"));
  assert.throws(() => p.raise({ question: "edited" }), refused("USER_DECISION_UNREADABLE"));
  assert.deepEqual(snapshot(path.join(p.root, ".lode/user-decisions")), before);
});

test("the list is filtered and paged, oldest first", (t) => {
  const p = project(t),
    made = [];
  for (let index = 0; index < 5; index += 1)
    made.push(p.raise({ question: `Question ${index}`, ...(index % 2 ? { to: p.lead } : {}) }, index === 4 ? p.other : p.member).request.requestId);
  p.revise(p.member, p.one(made[0]), "withdrawn", { reason: "x" });
  const ids = (options) => p.list(options).requests.map((entry) => made.indexOf(entry.requestId));
  assert.deepEqual(ids().toSorted(), [1, 2, 3, 4]);
  assert.deepEqual(ids({ includeClosed: true }).toSorted(), [0, 1, 2, 3, 4]);
  assert.deepEqual(ids({ addressedTo: p.lead }).toSorted(), [1, 3]);
  assert.deepEqual(ids({ raisedBy: p.other }), [4]);
  assert.deepEqual(ids({ requestId: made[0] }), [0]);
  assert.deepEqual(ids({ requestId: `user-decision-${"0".repeat(24)}` }), []);
  const pages = [];
  for (let after = null, page; ; after = page.next) {
    page = p.list({ limit: 2, after, includeClosed: true });
    pages.push(...page.requests);
    if (!page.next) break;
  }
  const times = pages.map((entry) => entry.recordedAt);
  assert.deepEqual(times, times.toSorted());
  assert.equal(new Set(pages.map((entry) => entry.requestId)).size, 5);
  assert.deepEqual(p.list({ limit: 1 }).counts, { stored: 5, open: 4, matching: 4 });
});

test("bounds and shapes are refused by name, and nothing is shortened or written", (t) => {
  const p = project(t),
    long = (limit) => "가".repeat(limit + 1),
    bad = (input, pattern) => assert.throws(() => p.raise({ question: "Q", ...input }), refused("USER_DECISION_INPUT_INVALID", pattern));
  for (const field of ["question", "whyNow", "recommendation"])
    bad({ [field]: long(LIMITS[field]) }, new RegExp(`${field} has ${LIMITS[field] + 1} characters`));
  bad({ question: "  \n" }, /question/);
  bad({ options: Array(9).fill({ name: "x" }) }, /options has 9/);
  bad({ options: [{ name: long(120) }] }, /option name/);
  bad({ options: [{ name: "x", description: long(1000) }] }, /option description/);
  bad({ options: [] }, /options/);
  bad({ canContinue: [long(500)] }, /canContinue/);
  bad({ canContinue: Array(9).fill("x") }, /canContinue has 9/);
  bad({ waitingWork: Array.from({ length: 17 }, (_, index) => ({ todoId: `todo-${index}` })) }, /waitingWork has 17/);
  bad({ waitingWork: [{ todoId: "todo-a" }, { todoId: "todo-a" }] }, /twice/);
  bad({ waitingWork: [{ todoId: "Todo A" }] }, /todoId/);
  bad({ decisionClass: "urgent" }, /decisionClass/);
  bad({ to: p.member }, /raising Session itself/);
  bad({ to: "lead" }, /to must be/);
  bad({ urgency: "high" }, /"urgency"/);
  assert.throws(() => p.raise({ question: "Q", to: "session-12345678-1234-1234-1234-123456789abc" }), refused("USER_DECISION_ADDRESSEE_UNKNOWN"));
  assert.throws(() => p.raise({ question: "Q", supersedes: `user-decision-${"0".repeat(24)}` }), refused("USER_DECISION_NOT_FOUND"));
  assert(!fs.existsSync(path.join(p.root, ".lode/user-decisions")));
  const { request } = p.raise({ question: "Q" }),
    wrong = (kind, input, code, pattern) => assert.throws(() => p.revise(p.member, request, kind, input), refused(code, pattern));
  for (const userWords of ["", " \r\n\t", undefined, 7, "half \ud83d"]) wrong("answered", { userWords }, "USER_DECISION_INPUT_INVALID", /userWords/);
  wrong("answered", { userWords: long(16000) }, "USER_DECISION_INPUT_INVALID", /userWords has 16001 characters; the limit is 16000/);
  wrong("answered", { userWords: "\u0001".repeat(16000) }, "USER_DECISION_TOO_LARGE", /65536/);
  wrong("withdrawn", {}, "USER_DECISION_INPUT_INVALID", /reason/);
  wrong("closed", {}, "USER_DECISION_INPUT_INVALID", /kind/);
  wrong("presented", { together: [request.requestId] }, "USER_DECISION_INPUT_INVALID", /together/);
  assert.deepEqual(fs.readdirSync(p.folder(request)), ["request.json"]);
  const words = "\uFEFF" + "가".repeat(15999);
  assert.equal(p.revise(p.member, request, "answered", { userWords: words }).request.answer.userWords, words);
});

test("a decision record can be cited by work evidence like any other artifact", (t) => {
  const p = project(t),
    { request } = p.raise({ question: "Cite me?" }),
    { path: relative, sha256 } = request.files[0];
  const { evidence } = p.route(() =>
    recordSessionWorkEvidence({ root: p.root, input: { summary: "Asked", references: [{ path: relative, digest: sha256, kind: "artifact" }] } }),
  );
  const { references } = p.read({ evidenceId: evidence.evidenceId }).records[0];
  assert.deepEqual([references[0].status, references[0].originalOwner.sessionId], ["intact-retained-original", p.member]);
});
