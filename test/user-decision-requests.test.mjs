import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { createLodeSession, createSessionCallContext, withSessionCallContext, withSessionRoute } from "../scripts/lib/session/session-routing.mjs";
import { recordSessionWorkEvidence } from "../scripts/lib/session/session-work-context.mjs";
import { noteProjectGraphChange } from "../scripts/lib/world/discovery-index.mjs";
import { raiseUserDecisionRequest, readUserDecisionRequests, reviseUserDecisionRequest } from "../scripts/lib/session/user-decision-requests.mjs";
import {
  createUserDecisionRevision,
  readUserDecisionChain,
  readUserDecisionStore,
  USER_DECISION_LIMITS as LIMITS,
  userDecisionFile,
  userDecisionLink,
} from "../scripts/lib/storage/user-decision-record.mjs";
import { CHAINS, chainProject } from "./helpers/user-decision-chains.mjs";
import { exact, fixture, pluginRoot, snapshot } from "./helpers/session-work-linkage-fixture.mjs";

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
  assert.deepEqual(Object.keys(third).sort(), ["request.json", `${presented.recordId}.json`, `${answered.recordId}.json`].sort());
  for (const name of Object.keys(second)) assert.equal(third[name], second[name]);
  assert.equal(JSON.parse(third[`${answered.recordId}.json`]).content.userWords, words);
  const { request } = answered;
  assert.deepEqual([request.state, request.closed, request.answer.by, request.answer.userWords], ["answered", true, "user", words]);
  assert.equal(request.chainEnd, answered.recordId);
  assert.equal(request.revisions[1].follows.id, presented.recordId);
  assert.equal(request.request.grantsExecutionAuthorization, false);
  assert.equal(p.list().requests.length, 0);
  assert.equal(p.list({ includeClosed: true }).requests.length, 1);
});

for (const item of CHAINS)
  test(`shared case, read by the reader and from the store alone: ${item.name}`, (t) => {
    const p = chainProject(t, item),
      read = readUserDecisionRequests({ root: p.root, includeClosed: true, limit: null }),
      store = readUserDecisionStore({ root: p.root, directory: ".lode", projectId: p.owner.project.projectId }),
      entries = [...read.requests, ...read.unreadable],
      stored = [...store.requests, ...store.unreadable];
    assert.equal(entries.length, Object.keys(item.expected).length);
    for (const [name, { state, closed, waitingWork, mayBeOlder, ends, replacedBy = [] }] of Object.entries(item.expected)) {
      const requestId = p.ids.get(name),
        entry = entries.find((one) => one.requestId === requestId),
        fromStore = stored.find((one) => one.requestId === requestId);
      for (const one of [entry, fromStore]) {
        assert.equal(one.state, state, name);
        if (one.request) assert.equal(one.closed, closed, name);
        assert.deepEqual(
          one.replacedBy.map((later) => later.requestId),
          replacedBy.map((later) => p.ids.get(later)),
        );
      }
      assert.deepEqual(entry.ends?.map((end) => end.kind).sort(), ends && [...ends].sort());
      assert.deepEqual(fromStore.ends?.map((end) => end.content.kind).sort(), ends && [...ends].sort());
      if (waitingWork) {
        const seen = entry.waitingWork.map((todo) => [todo.todoId, todo.status === "found" ? todo.todoStatus : todo.status]);
        assert.deepEqual(
          seen,
          Object.entries(waitingWork).map(([todo, status]) => [p.todoId(todo), status]),
        );
      }
      if (mayBeOlder)
        assert.deepEqual(
          entry.waitingWork
            .filter((todo) => todo.mayBeOlder)
            .map((todo) => todo.todoId)
            .sort(),
          mayBeOlder.map(p.todoId),
        );
    }
    const states = Object.values(item.expected);
    assert.equal(read.counts.open, states.filter((one) => one.closed === false).length);
    assert.equal(read.counts.unreadable, states.filter((one) => one.state === "unreadable").length);
    // The record index changes nothing in the answer.
    fs.rmSync(path.join(p.root, ".lode/graph-discovery"), { recursive: true, force: true });
    assert.deepEqual(readUserDecisionRequests({ root: p.root, includeClosed: true, limit: null }).requests, read.requests);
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
  assert.deepEqual(snapshot(p.folder(request)), before);
  assert.deepEqual(p.list({ readTodos: false }).requests[0].waitingWork[0], { todoId: "todo-build", sessionId: p.member });
  const gone = p.raise({ question: "Elsewhere?", waitingWork: [{ todoId: "todo-x", sessionId: "session-12345678-1234-1234-1234-123456789abc" }] });
  assert.equal(gone.request.waitingWork[0].status, "not-found");
  // Something else under a record's name, or a record past its bound, is a record that cannot be read.
  const other = path.join(path.dirname(done.file), `work-evidence-${"0".repeat(24)}.json`);
  for (const put of [() => fs.mkdirSync(other), () => fs.writeFileSync(other, " ".repeat(64 * 1024 + 1))]) {
    put();
    const { waitingWork } = p.one(request.requestId);
    assert.deepEqual(
      waitingWork.map(({ status, mayBeOlder }) => [status, mayBeOlder]),
      [
        ["found", true],
        ["unreadable", false],
        ["not-found", false],
      ],
    );
    assert.equal(waitingWork[1].reasonCode, "SESSION_WORK_REFERENCE_UNAVAILABLE");
    fs.rmSync(other, { recursive: true });
  }
  fs.appendFileSync(done.file, "x");
  assert.deepEqual(seen()[0], ["found", "Build the thing", "waiting", true]);
  assert.equal(p.one(request.requestId).waitingWork[0].mayBeOlder, true);
  // To-dos are read only for the requests a reader asks them for.
  const some = p.list({ readTodos: (item) => item.requestId === request.requestId }).requests;
  assert.deepEqual(
    some.map((item) => Object.hasOwn(item.waitingWork[0], "status")),
    some.map((item) => item.requestId === request.requestId),
  );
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
  const next = p.raise({ question: "Again?", supersedes: closed.requestId }).request;
  assert.equal(next.state, "open");
  assert.throws(
    () => p.raise({ question: "And again?", supersedes: closed.requestId }),
    refused("USER_DECISION_ALREADY_REPLACED", new RegExp(`${next.requestId}. Continue there; once that one is closed`)),
  );
  // Two requests can replace one after an import; here the first is out of the way for a moment.
  fs.renameSync(p.folder(next), path.join(p.root, "aside"));
  const second = p.raise({ question: "Again, differently?", supersedes: closed.requestId }).request;
  fs.renameSync(path.join(p.root, "aside"), p.folder(next));
  assert.throws(
    () => p.raise({ question: "And again?", supersedes: closed.requestId }),
    (error) => {
      assert.equal(error.code, "USER_DECISION_ALREADY_REPLACED");
      for (const { requestId } of [next, second]) assert(error.message.includes(requestId));
      assert.match(error.message, /Continue there; once they are closed, supersede one of them instead\.$/);
      return true;
    },
  );
  // No refusal of a recorder names a Session.
  assert.throws(
    () => p.revise(p.other, p.one(own.requestId), "answered", words),
    (error) => /raising or the coordinating Session/.test(error.message) && !/session-[0-9a-f]/.test(error.message),
  );
});

test("a question asked again after it was settled is refused, not answered with the old words", (t) => {
  const p = project(t),
    input = { question: "Deploy to production?", to: p.lead },
    { request } = p.raise(input);
  const presented = p.revise(p.lead, request, "presented").request;
  assert.equal(p.raise(input).status, "user_decision_reused");
  p.revise(p.lead, presented, "answered", { userWords: "Yes, this once." });
  const before = snapshot(path.join(p.root, ".lode/user-decisions"));
  assert.throws(
    () => p.raise(input),
    (error) =>
      refused("USER_DECISION_ASKED_BEFORE", new RegExp(`earlier occasion, ${request.requestId}, has the state "answered"`))(error) &&
      error.requestId === request.requestId &&
      !error.message.includes("this once"),
  );
  assert.deepEqual(snapshot(path.join(p.root, ".lode/user-decisions")), before);
  const next = p.raise({ ...input, supersedes: request.requestId }).request;
  assert.equal(next.answer, null);
  assert.throws(() => p.raise(input), refused("USER_DECISION_ASKED_BEFORE", new RegExp(`replaced by ${next.requestId}`)));
  const replaced = p.one(request.requestId);
  assert.deepEqual([replaced.state, replaced.recordedState, replaced.answer.userWords], ["replaced", "answered", "Yes, this once."]);
  assert.deepEqual(
    p.list().requests.map((item) => item.requestId),
    [next.requestId],
  );
});

test("a conflict takes no further record, and a repeat of a stored one still finds it", (t) => {
  const p = chainProject(
      t,
      CHAINS.find((item) => item.name.startsWith("two copies merged: presented")),
    ),
    { root } = p,
    requestId = p.ids.get("q"),
    [item] = readUserDecisionRequests({ root, requestId }).requests;
  assert.equal(item.chainEnd, null);
  assert.equal(item.ends.find((end) => end.kind === "answered").userWords, "A");
  const revise = (kind, input, follows) => withSessionRoute(root, p.raiser, () => reviseUserDecisionRequest({ root, requestId, follows, kind, input }));
  for (const end of item.ends) assert.throws(() => revise("withdrawn", { reason: "x" }, end.recordId), refused("USER_DECISION_CONFLICT"));
  assert.equal(revise("answered", { userWords: "A" }, requestId).persisted, false);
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
  // An inner route to the same Session keeps what the call did; one to another Session names it.
  const inner = (question, sessionId) =>
    withSessionCallContext({ root, context }, () => withSessionRoute(root, sessionId, () => raiseUserDecisionRequest({ root, input: { question } }))).request
      .raisedThrough;
  assert.equal(inner("Same Session inside", p.other), "verified-host-selection");
  assert.equal(inner("Another Session inside", p.member), "explicit");
  const { request } = p.raise({ question: "Who?" }),
    { answer } = p.revise(p.member, request, "answered", { userWords: "me" }).request;
  assert.deepEqual([answer.recordedBy, answer.recordedThrough], [p.member, "explicit"]);
});

test("an answer stays readable whatever route it was recorded through", (t) => {
  const p = project(t),
    { request } = p.raise({ question: "Guarded?", decisionClass: "protected" }).request,
    { requestId, projectId } = request;
  for (const sessionRoute of ["verified-host-selection", "explicit", "project-default"]) {
    const { bytes, id } = createUserDecisionRevision({
        request,
        follows: userDecisionLink(request),
        sessionId: p.member,
        sessionRoute,
        content: { kind: "answered", userWords: "yes" },
        recordedAt: new Date().toISOString(),
      }),
      file = path.join(p.root, userDecisionFile(".lode", requestId, id));
    fs.writeFileSync(file, bytes);
    assert.equal(readUserDecisionChain({ root: p.root, directory: ".lode", projectId, requestId }).state, "answered");
    assert.equal(p.one(requestId).answer.recordedThrough, sessionRoute);
  }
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

test("the record index answers what reading every work record answers, and only while it covers them all", (t) => {
  const p = project(t),
    todo = (todoId, more = {}) => ({ todoId, task: `Do ${todoId}`, status: "pending", nextAction: "Go", origin: "user-directed", ...more }),
    first = p.save({ todos: [todo("todo-a")] }),
    plain = p.save({ summary: "No to-do here" }),
    last = p.save({ todos: [{ ...todo("todo-a"), task: "Do it now", prior: exact(first) }] });
  p.save({ todos: [todo("todo-b")] });
  p.save({ todos: [todo("todo-b", { task: "Do it the other way" })] });
  const ids = ["todo-a", "todo-b", "todo-none"],
    { request: early } = p.raise({ question: "First?", waitingWork: [{ todoId: "todo-b" }, { todoId: "todo-a" }] }),
    { request } = p.raise({ question: "Go?", waitingWork: ids.map((todoId) => ({ todoId })) }),
    folder = path.dirname(last.file),
    index = path.join(p.root, ".lode/graph-discovery/index.json"),
    original = fs.readFileSync;
  // The states, and how many work records were read for them.
  const look = (options = {}) => {
    let reads = 0;
    const mocked = t.mock.method(fs, "readFileSync", (file, ...rest) => {
      if (path.basename(String(file)).startsWith("work-evidence-")) reads += 1;
      return original(file, ...rest);
    });
    try {
      const { waitingWork } = readUserDecisionRequests({ root: p.root, requestId: request.requestId, ...options }).requests[0];
      return { reads, waitingWork };
    } finally {
      mocked.mock.restore();
    }
  };
  // What reading every record gives, whatever the index says.
  const readAll = () => {
    fs.renameSync(index, `${index}.aside`);
    try {
      return look();
    } finally {
      fs.renameSync(`${index}.aside`, index);
    }
  };
  const same = (label, { usesIndex }) => {
    const { reads, waitingWork } = look(),
      all = readAll();
    assert.deepEqual(waitingWork, all.waitingWork, label);
    assert.equal(reads < all.reads, usesIndex, `${label}: ${reads} of ${all.reads} reads`);
    return waitingWork.map(({ status, mayBeOlder }) => [status, mayBeOlder]);
  };
  const healthy = [
    ["found", false],
    ["conflict", false],
    ["not-found", false],
  ];
  assert.deepEqual(same("covered", { usesIndex: true }), healthy);
  assert.equal(look({ todoRecordLimit: 0 }).waitingWork[0].status, "found", "a limit does not matter while the index covers the Session");

  // A record the index does not know, and an index that does not say which records name to-dos.
  const extra = path.join(folder, `work-evidence-${"0".repeat(24)}.json`);
  fs.writeFileSync(extra, "{}");
  const damaged = [
    ["found", true],
    ["conflict", true],
    ["unreadable", false],
  ];
  assert.deepEqual(same("unknown record", { usesIndex: false }), damaged);
  // Damaged before the index was built: the index holds no row for it.
  noteProjectGraphChange(p.root);
  assert.deepEqual(same("damaged before indexing", { usesIndex: false }), damaged);
  const limited = look({ todoRecordLimit: 5 });
  assert.deepEqual([limited.reads, limited.waitingWork.map(({ status, open }) => [status, open])], [0, ids.map(() => ["not-read", null])]);
  assert.deepEqual(look({ todoRecordLimit: 6 }).waitingWork, readAll().waitingWork, "the limit itself is still read");
  fs.unlinkSync(extra);
  noteProjectGraphChange(p.root);
  assert.deepEqual(same("built again", { usesIndex: true }), healthy);
  const built = fs.readFileSync(index, "utf8"),
    { sessionTodoNavigation, ...older } = JSON.parse(built);
  fs.writeFileSync(index, JSON.stringify(older));
  assert.deepEqual(same("an index without to-do rows", { usesIndex: false }), healthy);
  fs.writeFileSync(index, "damaged");
  assert.deepEqual(same("a damaged index", { usesIndex: false }), healthy);
  fs.writeFileSync(index, built);
  assert.deepEqual(same("put back", { usesIndex: true }), healthy);

  // Damaged after it was indexed: another size, or the same size written later.
  const file = path.join(folder, `${exact(plain).evidenceId}.json`),
    bytes = fs.readFileSync(file),
    times = fs.statSync(file),
    broken = Buffer.from(bytes);
  broken[0] = 120;
  const later = new Date(fs.statSync(index).mtimeMs + 5000);
  fs.writeFileSync(file, Buffer.concat([bytes, Buffer.from("x")]));
  fs.utimesSync(file, times.atime, times.mtime);
  assert.deepEqual(same("another size", { usesIndex: false }), damaged);
  fs.writeFileSync(file, broken);
  fs.utimesSync(file, later, later);
  assert.deepEqual(same("the same size, written later", { usesIndex: false }), damaged);
  // Another work record saved after the damage rewrites the index; the damage stays known.
  const beforeSave = fs.readFileSync(index, "utf8"),
    now = new Date();
  fs.utimesSync(file, now, now);
  const saved = p.save({ summary: "Saved after the damage." });
  assert.notEqual(fs.readFileSync(index, "utf8"), beforeSave);
  assert.deepEqual(same("another record saved after the damage", { usesIndex: false }), damaged);
  fs.unlinkSync(saved.file);
  fs.writeFileSync(file, bytes);
  noteProjectGraphChange(p.root);
  assert.deepEqual(same("put back after the save", { usesIndex: true }), healthy);
  fs.writeFileSync(file, broken);
  // Neither shows: the state stands and only the line about an unreadable record is missing.
  fs.utimesSync(file, times.atime, times.mtime);
  assert.deepEqual(
    look().waitingWork.map(({ status, mayBeOlder }) => [status, mayBeOlder]),
    healthy,
  );
  fs.writeFileSync(file, bytes);
  fs.utimesSync(file, times.atime, times.mtime);
  // Unless that record holds the current version: it is read every time, and then all are.
  const head = fs.readFileSync(last.file),
    headTimes = fs.statSync(last.file);
  fs.writeFileSync(last.file, Buffer.concat([Buffer.from("x"), head.subarray(1)]));
  fs.utimesSync(last.file, headTimes.atime, headTimes.mtime);
  const [older_] = look().waitingWork;
  assert.deepEqual([older_.task, older_.mayBeOlder], ["Do todo-a", true]);
  assert.deepEqual(older_, readAll().waitingWork[0]);
  // To-dos asked before that one get the answer of the same reading, in one request or over several.
  for (const options of [{ requestId: early.requestId }, {}]) {
    const answers = () => p.list(options).requests.map(({ waitingWork }) => waitingWork),
      withIndex = answers();
    assert.deepEqual([withIndex[0][0].todoId, withIndex[0][0].mayBeOlder], ["todo-b", true]);
    fs.renameSync(index, `${index}.aside`);
    assert.deepEqual(withIndex, answers());
    fs.renameSync(`${index}.aside`, index);
  }
  assert.throws(() => p.list({ todoRecordLimit: -1 }), { code: "USER_DECISION_INPUT_INVALID" });
});

test("a damaged request is named and the others are still listed", (t) => {
  const p = project(t),
    good = p.raise({ question: "Good?" }).request,
    make = (question) => p.revise(p.member, p.raise({ question }).request, "presented").request;
  const newer = (file) => fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file)), schemaVersion: 2 }));
  // [reason code, the file the reader names, what happens to the folder]
  const damage = [
    ["USER_DECISION_RECORD_INVALID", "request", (folder) => fs.writeFileSync(path.join(folder, "request.json"), "{")],
    ["USER_DECISION_FOREIGN_FILE", "notes (1).json", (folder) => fs.writeFileSync(path.join(folder, "notes (1).json"), "{}")],
    ["USER_DECISION_CHAIN_BROKEN", null, (folder) => fs.rmSync(path.join(folder, "request.json"))],
    ["USER_DECISION_NEWER_VERSION", "request", (folder) => newer(path.join(folder, "request.json"))],
    ["USER_DECISION_NEWER_VERSION", "revision", (folder, revision) => newer(path.join(folder, revision))],
    [
      "USER_DECISION_RECORD_INVALID",
      "revision",
      (folder, revision) => fs.writeFileSync(path.join(folder, revision), fs.readFileSync(path.join(folder, revision), "utf8").replace(p.member, p.other)),
    ],
  ];
  const expected = damage.map(([code, file, harm], index) => {
    const request = make(`Damaged ${index}`),
      revision = `${request.chainEnd}.json`,
      folder = `.lode/user-decisions/${request.requestId}`;
    harm(p.folder(request), revision);
    return [request.requestId, code, file && `${folder}/${{ request: "request.json", revision }[file] ?? file}`];
  });
  const edited = { requestId: expected.at(-1)[0], chainEnd: "x" };
  fs.writeFileSync(path.join(p.root, ".lode/user-decisions/notes.txt"), "mine");
  fs.writeFileSync(path.join(p.folder(good), ".DS_Store"), "system");
  fs.mkdirSync(path.join(p.root, ".lode/user-decisions", `user-decision-${"0".repeat(24)}`));
  const listed = p.list();
  assert.deepEqual(
    listed.requests.map((entry) => entry.requestId),
    [good.requestId],
  );
  assert.deepEqual(listed.unreadable.map((entry) => [entry.requestId, entry.reasonCode, entry.file]).sort(), expected.sort());
  // A file that is no request is named apart and is not counted as one.
  assert.deepEqual(
    listed.strayFiles.map((entry) => [entry.path, entry.reasonCode]),
    [[".lode/user-decisions/notes.txt", "USER_DECISION_FOREIGN_FILE"]],
  );
  assert.deepEqual([listed.counts, listed.folderProblem], [{ stored: 7, open: 1, unreadable: 6, matching: 1 }, null]);
  const before = snapshot(path.join(p.root, ".lode/user-decisions"));
  assert.throws(() => p.revise(p.member, edited, "withdrawn", { reason: "x" }), refused("USER_DECISION_UNREADABLE"));
  assert.throws(() => p.raise({ question: "Damaged 5" }), refused("USER_DECISION_ASKED_BEFORE", /cannot be read/));
  assert.deepEqual(snapshot(path.join(p.root, ".lode/user-decisions")), before);
  // The whole folder unreadable is one problem of its own.
  fs.rmSync(path.join(p.root, ".lode/user-decisions"), { recursive: true });
  fs.writeFileSync(path.join(p.root, ".lode/user-decisions"), "x");
  const none = p.list();
  assert.deepEqual([none.requests, none.unreadable, none.strayFiles, none.folderProblem.path], [[], [], [], ".lode/user-decisions"]);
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
  assert.deepEqual(p.list({ limit: 1 }).counts, { stored: 5, open: 4, unreadable: 0, matching: 4 });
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
