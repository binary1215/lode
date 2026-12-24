import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { dispatch, tools } from "../scripts/mcp-server.mjs";
import { runCommand } from "../scripts/lode.mjs";
import { readJsonLines } from "../scripts/lib/core/json-lines.mjs";
import { formatCliResult } from "../scripts/lib/session/cli-presentation.mjs";
import { SESSION_HOST_REQUEST_HELPER } from "../scripts/lib/session/session-host-request.mjs";
import { createNativeSessionHostBridge } from "../scripts/lib/session/session-native-host.mjs";
import { createLodeSession } from "../scripts/lib/session/session-routing.mjs";
import { fixture, pluginRoot, snapshot } from "./helpers/session-work-linkage-fixture.mjs";
import { chainProject } from "./helpers/user-decision-chains.mjs";

const LIST = "lode_user_decision_list";
const UPDATE = "lode_user_decision_update";
// Leading and trailing blanks, CR LF, a tab, a combining character, an emoji and
// a line separator that JSON leaves unescaped.
const WORDS = "  \tA, but not on Friday.\r\n\r\ncafe\u0301 \u{1F44D}\u{1F3FD}\u2028end \n ";
const router = (name) => (name === LIST ? "lode_tools_read" : "lode_tools_call");
const wire = (name, args) => ({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: router(name), arguments: { name, arguments: args } } });

function project(t) {
  const f = fixture(t, "Builds the login page");
  return decisionCalls(f, f.session.sessionId, createLodeSession({ root: f.root, purpose: "Coordinates the release" }).sessionId);
}
// The same calls over a case of the shared chain helper, damage included.
function chains(t, item) {
  const f = chainProject(t, item);
  return decisionCalls(f, f.raiser, f.coordinator);
}
function decisionCalls(f, member, lead) {
  const send = (name, args, options = {}) => dispatch(wire(name, { project_root: f.root, ...args }), options);
  const call = async (name, args, options) => {
    const response = await send(name, args, options);
    assert.equal(response.error, undefined, response.error?.message);
    return { ...response.result.structuredContent, text: response.result.content[0].text };
  };
  const refused = async (name, args, code, options) => {
    const { error } = await send(name, args, options);
    assert.equal(error?.data?.reasonCode, code, error?.message);
    return error.message;
  };
  const raise = (more = {}) => call(UPDATE, { action: "raise", question: "Ship the export now?", session_id: member, ...more });
  const next = ({ request }, action, more, session_id = member) =>
    call(UPDATE, { action, request_id: request.requestId, follows: request.chainEnd, session_id, ...more });
  const storedWords = ({ request }) => {
    const folder = path.join(f.root, ".lode/user-decisions", request.requestId);
    // Files are named by identity, so a name says nothing about the order.
    const records = fs.readdirSync(folder).map((name) => JSON.parse(fs.readFileSync(path.join(folder, name), "utf8")));
    return records.find((record) => record.content.kind === "answered").content.userWords;
  };
  return { ...f, member, lead, send, call, refused, raise, next, storedWords };
}

function run(command, args, { input } = {}) {
  const child = spawn(process.execPath, [path.join(pluginRoot, command), ...args], { stdio: ["pipe", "pipe", "pipe"] });
  let stdout = "",
    stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => (stdout += chunk));
  child.stderr.setEncoding("utf8").on("data", (chunk) => (stderr += chunk));
  child.stdin.end(input);
  return new Promise((resolve) => child.once("close", (status) => resolve({ status, stdout, stderr })));
}

test("both operations go through the routers, and the default tool list does not grow", async (t) => {
  assert.equal(tools.length, 23);
  assert.ok(!tools.some((tool) => /user_decision/.test(tool.name)));
  const p = project(t);
  const found = (await dispatch({ id: 1, method: "tools/call", params: { name: "lode_tools_discover", arguments: { prefix: "lode_user_decision_" } } })).result
    .structuredContent;
  assert.deepEqual(
    found.tools.map((tool) => [tool.name, tool.invokeWith]),
    [
      [LIST, "lode_tools_read"],
      [UPDATE, "lode_tools_call"],
    ],
  );
  const wrong = await dispatch({
    id: 1,
    method: "tools/call",
    params: { name: "lode_tools_read", arguments: { name: UPDATE, arguments: { project_root: p.root, action: "raise", question: "?" } } },
  });
  assert.ok(wrong.error);
  assert.equal(fs.existsSync(path.join(p.root, ".lode/user-decisions")), false);
});

test("every answer gives the state and the record the next update follows, so no read is needed between", async (t) => {
  const p = project(t);
  let step = await p.raise({ to: p.lead });
  assert.deepEqual([step.persisted, step.request.state, step.request.chainEnd], [true, "open", step.request.requestId]);
  assert.match(step.text, /The user has not been asked by this/);
  const listed = await p.call(LIST, {});
  assert.deepEqual([listed.requests[0].state, listed.requests[0].chainEnd], ["open", step.request.chainEnd]);
  step = await p.next(step, "waiting_work", { waiting_work: [{ todo_id: "todo-export" }] });
  step = await p.next(step, "presented", {}, p.lead);
  assert.equal(step.request.state, "presented");
  const open = step;
  step = await p.next(step, "answered", { user_words: WORDS, recorder_note: "They mean the export only." }, p.lead);
  assert.deepEqual([step.request.state, step.request.closed, step.request.answer.userWords], ["answered", true, WORDS]);
  assert.equal(p.storedWords(step), WORDS);
  assert.equal(step.grantsExecutionAuthorization, false);
  const repeated = await p.next(open, "answered", { user_words: WORDS, recorder_note: "They mean the export only." }, p.lead);
  assert.equal(repeated.persisted, false);
  assert.match(repeated.text, /nothing was written/);
  const late = await p.refused(
    UPDATE,
    { action: "withdrawn", request_id: open.request.requestId, follows: open.request.chainEnd, reason: "late", session_id: p.lead },
    "USER_DECISION_CHAIN_MOVED",
  );
  assert.match(late, /Read it again/);
  assert.deepEqual((await p.call(LIST, {})).requests, []);
  const one = await p.call(LIST, { request_id: step.request.requestId });
  assert.deepEqual(
    one.requests[0].history.map((record) => record.kind),
    ["waiting-work", "presented", "answered"],
  );
  assert.equal(one.requests[0].files.length, 4);
});

test("the text puts the question and the user's words first and the ids last", async (t) => {
  const p = project(t);
  const raised = await p.raise({
    to: p.lead,
    why_now: "The release is cut today.",
    options: [{ name: "Ship", description: "with the known gap" }, { name: "Wait" }],
    recommendation: "Ship",
    can_continue: ["The import tests"],
    waiting_work: [{ todo_id: "todo-missing" }],
  });
  const open = (await p.call(LIST, {})).text;
  const order = [
    "Questions waiting for the user's decision in this Project: 1.",
    "1. Ship the export now?",
    "State: no conversation has recorded that it was put to the user; waiting for",
    'Raised by "Builds the login page" (through an explicit Session route), to "Coordinates the release"',
    "Why now: The release is cut today.",
    "Option: Ship: with the known gap",
    "Option: Wait",
    "Recommendation (advice, not a decision): Ship",
    "Waits for the answer: todo-missing (not found)",
    "Goes on meanwhile: The import tests",
    `Ids: request ${raised.request.requestId}; the next update follows ${raised.request.requestId}; raised by ${p.member}, to ${p.lead}`,
  ].map((part) => open.indexOf(part));
  assert.ok(!order.includes(-1), open);
  assert.deepEqual(
    order,
    order.toSorted((a, b) => a - b),
  );
  const { text } = await p.next(raised, "coordinator_answered", { answer: "Ship", reason: "Method only" }, p.lead);
  assert.match(text, /Decided by the coordinating conversation, not the user: Ship/);
  const own = await p.next(await p.raise({ question: "Which name?" }), "answered", { user_words: "Beta\r\n  or Gamma", recorder_note: "Beta" });
  assert.match(own.text, /- Which name\?\n[^\n]*user's words[^\n]*\n {5}\| Beta\n {5}\|   or Gamma\n[^\n]*not the user's words: Beta\n/);
});

test("the current state of a waiting to-do is read each time", async (t) => {
  const p = project(t);
  const todo = { todoId: "todo-export", task: "Finish the export", status: "waiting", origin: "user-directed", nextAction: "Ask", reason: "Needs the user" };
  const saved = p.save({ todos: [todo] }).evidence;
  const { request } = await p.raise({ waiting_work: [{ todo_id: "todo-export" }] });
  assert.match((await p.call(LIST, {})).text, /Waits for the answer: Finish the export \(waiting\)/);
  const { nextAction: _done, reason: _none, ...finished } = todo;
  p.save({
    observedWork: ["Exported"],
    todos: [{ ...finished, status: "completed", prior: { evidenceId: saved.evidenceId, evidenceDigest: saved.evidenceDigest } }],
  });
  const listed = await p.call(LIST, {});
  assert.match(listed.text, /Finish the export \(completed\)/);
  assert.equal(listed.requests[0].chainEnd, request.chainEnd);
});

test("an argument of another action is refused by name and nothing is written", async (t) => {
  const p = project(t);
  const raised = await p.raise({ to: p.lead });
  const named = { request_id: raised.request.requestId, follows: raised.request.chainEnd, session_id: p.lead };
  const before = snapshot(p.root);
  for (const [args, pattern] of [
    [{ action: "answered", ...named }, /answered needs request_id, follows, user_words and may take recorder_note\. Missing: user_words/],
    [{ action: "answered", ...named, user_words: "Yes", answer: "Yes" }, /Not accepted: answer/],
    [{ action: "withdrawn", request_id: named.request_id, reason: "x", session_id: p.lead }, /Missing: follows/],
    [{ action: "raise", ...named, question: "Again?" }, /Not accepted: request_id, follows/],
  ])
    assert.match(await p.refused(UPDATE, args, "USER_DECISION_ACTION_INVALID"), pattern);
  assert.equal(
    await p.refused(UPDATE, { action: "answered", ...named, user_words: " \r\n" }, "USER_DECISION_INPUT_INVALID"),
    "user_words must be text that is not blank. Nothing was recorded.",
  );
  assert.match(
    await p.refused(UPDATE, { action: "answered", ...named, user_words: "half \ud83d" }, "USER_DECISION_INPUT_INVALID"),
    /^user_words holds half of a character pair[^.]*\. Nothing was recorded\.$/,
  );
  assert.equal(
    await p.refused(UPDATE, { action: "presented", ...named, follows: "x".repeat(50000) }, "USER_DECISION_INPUT_INVALID"),
    "follows must be the chainEnd of the request as you read it. Nothing was recorded.",
  );
  await p.refused(LIST, { request_id: `user-decision-${"0".repeat(24)}` }, "USER_DECISION_NOT_FOUND");
  assert.deepEqual(snapshot(p.root), before);
});

test("a protected question takes its answer from the raising Session only", async (t) => {
  const p = project(t);
  const raised = await p.raise({ to: p.lead, decision_class: "protected" });
  assert.match(raised.text, /Protected: only the user's own answer counts/);
  const named = { request_id: raised.request.requestId, follows: raised.request.chainEnd, session_id: p.lead };
  const text = await p.refused(UPDATE, { action: "answered", ...named, user_words: "Yes" }, "USER_DECISION_PROTECTED");
  assert.doesNotMatch(text, /session-/);
  await p.refused(UPDATE, { action: "coordinator_answered", ...named, answer: "Yes", reason: "Clear" }, "USER_DECISION_PROTECTED");
  assert.equal((await p.next(raised, "answered", { user_words: "Yes" })).request.state, "answered");
});

test("reading needs no Session; recording without a selected one waits", async (t) => {
  const p = project(t);
  await p.raise();
  const unselected = {
    resolveSessionContext: () => {
      throw Object.assign(new Error("lost"), { code: "SESSION_SELECTION_LOST" });
    },
  };
  assert.equal((await p.call(LIST, {}, unselected)).requests.length, 1);
  const before = snapshot(p.root);
  assert.equal((await p.call(UPDATE, { action: "raise", question: "Lost?" }, unselected)).status, "session_selection_unresolved");
  await p.refused(UPDATE, { action: "raise", question: "Lost?", session_id: "session-00000000-0000-4000-8000-000000000000" }, "SESSION_NOT_FOUND");
  assert.deepEqual(snapshot(p.root), before);
});

test("a verified Claude Code subagent may list and may not record", async (t) => {
  const p = project(t);
  const native = createNativeSessionHostBridge({
    runtime: "claude",
    environment: { LODE_AGENT_OPERATIONAL_STATE_ROOT: p.operational, HEAD_AGENT_OPERATIONAL_STATE_ROOT: p.operational },
  });
  t.after(() => native.dispose());
  let number = 0;
  const call = async (name, args, agent = "") => {
    const request = wire(name, { project_root: p.root, ...args });
    const id = `use-${(number += 1)}`;
    request.params._meta = { "claudecode/toolUseId": id };
    const prepared = {
      id: "hook",
      method: "tools/call",
      params: {
        name: SESSION_HOST_REQUEST_HELPER,
        arguments: {
          native_session_id: "claude-parent",
          native_agent_id: agent,
          tool_use_id: id,
          outer_tool_name: `mcp__lode__${request.params.name}`,
          original_arguments: JSON.stringify(request.params.arguments),
        },
      },
    };
    await dispatch(prepared, { nativeSessionBridge: native });
    return await dispatch(request, { nativeSessionBridge: native });
  };
  const parent = (await call(UPDATE, { action: "raise", question: "From the parent?", session_id: p.member })).result.structuredContent;
  assert.equal(parent.request.raisedBy.conversation, "claude:claude-parent");
  const before = snapshot(path.join(p.root, ".lode/user-decisions"));
  const { requestId: request_id, chainEnd: follows } = parent.request;
  for (const args of [
    { action: "raise", question: "From a child?" },
    { action: "answered", request_id, follows, user_words: "Yes" },
  ]) {
    const child = await call(UPDATE, { ...args, session_id: p.member }, "child-agent");
    assert.match(JSON.stringify(child.error), /SUBAGENT_STATE_WRITE_REJECTED/);
  }
  assert.deepEqual(snapshot(path.join(p.root, ".lode/user-decisions")), before);
  assert.equal((await call(LIST, {}, "child-agent")).result.structuredContent.requests[0].question, "From the parent?");
});

test("the user's words arrive unchanged through a real MCP server process", async (t) => {
  const p = project(t);
  const raised = await p.raise();
  const child = spawn(process.execPath, [path.join(pluginRoot, "scripts/mcp-server.mjs")], { stdio: ["pipe", "pipe", "ignore"] });
  t.after(() => child.kill());
  const answer = new Promise((resolve) => readJsonLines(child.stdout).once("line", (line) => resolve(JSON.parse(line))));
  const { requestId: request_id, chainEnd: follows } = raised.request;
  const args = { project_root: p.root, action: "answered", request_id, follows, user_words: WORDS, session_id: p.member };
  child.stdin.write(`${JSON.stringify(wire(UPDATE, args))}\n`);
  const response = await answer;
  assert.equal(response.result?.structuredContent.request.answer.userWords, WORDS, response.error?.message);
  assert.equal(p.storedWords(raised), WORDS);
});

test("the CLI keeps the words of a file and of standard input byte for byte", async (t) => {
  const p = project(t);
  const file = path.join(p.base, "words.txt");
  for (const [source, words] of [
    [file, `\uFEFF${WORDS}`],
    ["-", WORDS],
  ]) {
    const raised = await runCommand(["decision", "raise", p.root, "--question", `From ${source === "-" ? "input" : "a file"}?`, "--session", p.member]);
    const named = ["--request", raised.request.requestId, "--follows", raised.request.chainEnd, "--session", p.member];
    if (source !== "-") fs.writeFileSync(source, words);
    const answered = await run("scripts/lode.mjs", ["decision", "answered", p.root, ...named, "--user-words-file", source, "--json"], {
      input: source === "-" ? words : undefined,
    });
    assert.equal(answered.status, 0, answered.stdout + answered.stderr);
    assert.deepEqual(Buffer.from(p.storedWords(raised)), Buffer.from(words));
    assert.equal(JSON.parse(answered.stdout).request.answer.userWords, words);
  }
});

test("the CLI refuses words it cannot keep, missing options and an unfinished command", async (t) => {
  const p = project(t);
  const raised = await runCommand(["decision", "raise", p.root, "--question", "Which?"]);
  assert.equal(raised.request.raisedBy.sessionRoute, "project-default");
  const named = ["--request", raised.request.requestId, "--follows", raised.request.chainEnd];
  const before = snapshot(p.root);
  const file = path.join(p.base, "words.txt");
  fs.writeFileSync(file, Buffer.from("\uFEFFJa, gerne", "utf16le"));
  await assert.rejects(runCommand(["decision", "answered", p.root, ...named, "--user-words-file", file]), { code: "USER_DECISION_WORDS_NOT_UTF8" });
  fs.writeFileSync(file, " \n");
  await assert.rejects(runCommand(["decision", "answered", p.root, ...named, "--user-words-file", file]), {
    code: "USER_DECISION_INPUT_INVALID",
    message: "--user-words-file must be text that is not blank. Nothing was recorded.",
  });
  await assert.rejects(runCommand(["decision", "answered", p.root, ...named]), { code: "USER_DECISION_ACTION_INVALID", message: /Missing: --user-words-file/ });
  await assert.rejects(runCommand(["decision", "presented", p.root, ...named, "--reason", "x"]), { code: "USER_DECISION_ACTION_INVALID" });
  await assert.rejects(runCommand(["decision", "answered", p.root, "--words", "Yes"]), { code: "CLI_UNKNOWN_OPTION" });
  await assert.rejects(runCommand(["decision", p.root]), { code: "CLI_DECISION_COMMAND_INCOMPLETE" });
  assert.deepEqual(snapshot(p.root), before);
});

test("the CLI has every step, with the same text as the tool", async (t) => {
  const p = project(t);
  const route = (sessionId) => ["--session", sessionId];
  const input = path.join(p.base, "input.json");
  fs.writeFileSync(input, JSON.stringify({ question: "Which way?", options: [{ name: "A" }], to: p.lead, waiting_work: [{ todo_id: "todo-a" }] }));
  let { request } = await runCommand(["decision", "raise", p.root, "--input", input, ...route(p.member)]);
  const step = async (action, args, sessionId) => {
    ({ request } = await runCommand(["decision", action, p.root, "--request", request.requestId, "--follows", request.chainEnd, ...args, ...route(sessionId)]));
  };
  fs.writeFileSync(input, "[]");
  await step("waiting-work", ["--input", input], p.member);
  assert.deepEqual(request.waitingWork, []);
  await step("presented", [], p.lead);
  await step("coordinator-answered", ["--answer", "A", "--reason", "Method only"], p.lead);
  assert.equal(request.state, "coordinator-answered");
  const second = await runCommand(["decision", "raise", p.root, "--question", "And then?", ...route(p.member)]);
  request = second.request;
  await step("withdrawn", ["--reason", "No longer needed"], p.member);
  assert.equal(request.withdrawn.reason, "No longer needed");
  assert.equal((await runCommand(["decision", "list", p.root])).requests.length, 0);
  const listed = await runCommand(["decision", "list", p.root, "--closed", "--limit", "1"]);
  assert.deepEqual([listed.requests.length, listed.counts.matching], [1, 2]);
  const rest = await runCommand(["decision", "list", p.root, "--closed", "--after", listed.next]);
  assert.equal(rest.requests[0].requestId, request.requestId);
  const tool = await p.call(LIST, { closed: true, limit: 1 });
  assert.equal(formatCliResult("decision-list", { ...listed, readAt: tool.readAt }), tool.text);
  const shown = await run("scripts/lode.mjs", ["decision", "list", p.root]);
  assert.equal(shown.stdout, "No question is waiting for the user's decision in this Project.\n");
});

test("a request that cannot be read is named and the others are listed", async (t) => {
  const p = project(t);
  const broken = await p.raise({ question: "Broken?" });
  await p.raise({ question: "Whole?" });
  fs.writeFileSync(path.join(p.root, ".lode/user-decisions", broken.request.requestId, "request.json"), "{");
  const listed = await p.call(LIST, {});
  assert.deepEqual(
    listed.requests.map((request) => request.question),
    ["Whole?"],
  );
  assert.equal(listed.unreadable[0].requestId, broken.request.requestId);
  assert.match(listed.text, /Cannot be read: \.lode\/user-decisions\/user-decision-/);
});

test("two copies that recorded different things: both ends are shown, none counts, and a new request settles it", async (t) => {
  const p = chains(t, {
    requests: { q: {} },
    steps: [["q", "answered", "raiser", { userWords: "Yes,\r\n  ship it" }]],
    damage: [["fork", "q", 0, "withdrawn", "coordinator", { reason: "Not needed" }]],
  });
  const requestId = p.ids.get("q");
  const listed = await p.call(LIST, {});
  const [request] = listed.requests;
  assert.deepEqual([listed.counts.open, request.state, request.closed, request.chainEnd, request.answer], [1, "conflict", false, null, null]);
  assert.deepEqual(request.ends.map((end) => [end.kind, end.recordedBy.sessionId]).sort(), [
    ["answered", p.member],
    ["withdrawn", p.lead],
  ]);
  assert.match(listed.text, /State: two copies of the Project recorded different things; neither counts/);
  assert.match(listed.text, /End \d: answered by the user; recorded by "Raises the questions" \(through an explicit Session route\)/);
  assert.match(listed.text, / {5}\| Yes,\n {5}\|   ship it\n/);
  assert.match(listed.text, /Withdrawn because: Not needed/);
  assert.match(listed.text, /takes no further record; a new request names this one in supersedes/);
  const named = { request_id: requestId, follows: requestId, session_id: p.lead };
  await p.refused(UPDATE, { action: "presented", ...named }, "USER_DECISION_CONFLICT");
  await p.raise({ question: "Again?", supersedes: requestId });
  const old = (await p.call(LIST, { request_id: requestId })).requests[0];
  assert.deepEqual([old.state, old.closed, old.replacedBy.map((later) => later.question), old.ends.length], ["replaced", true, ["Again?"], 2]);
  assert.deepEqual(
    (await p.call(LIST, {})).requests.map((item) => item.question),
    ["Again?"],
  );
});

test("a question asked before is refused with its old answer marked as the earlier occasion", async (t) => {
  const p = project(t);
  const first = await p.raise();
  assert.equal((await p.raise()).persisted, false);
  await p.next(first, "answered", { user_words: "Yes,\nthis once" });
  const before = snapshot(p.root);
  const text = await p.refused(UPDATE, { action: "raise", question: "Ship the export now?", session_id: p.member }, "USER_DECISION_ASKED_BEFORE");
  assert.match(text, /supersedes/);
  assert.match(
    text,
    /The earlier occasion does not answer the question now\.\nThe user's words then, as the recording conversation conveyed them:\n {5}\| Yes,\n {5}\| this once\nRead it whole with lode_user_decision_list and request_id user-decision-/,
  );
  assert.deepEqual(snapshot(p.root), before);
  // Only the whole request counts as the same one: another reason makes a new request.
  const reasoned = await p.raise({ why_now: "The release is today" });
  assert.deepEqual([reasoned.persisted, reasoned.request.state], [true, "open"]);
  assert.notEqual(reasoned.request.requestId, first.request.requestId);
  await assert.rejects(runCommand(["decision", "raise", p.root, "--question", "Ship the export now?", "--session", p.member]), {
    code: "USER_DECISION_ASKED_BEFORE",
    message: /this once/,
  });
  const later = await p.raise({ supersedes: first.request.requestId });
  assert.equal(later.request.state, "open");
  const shown = await p.call(LIST, { request_id: first.request.requestId });
  assert.deepEqual([shown.requests[0].state, shown.requests[0].recordedState], ["replaced", "answered"]);
  assert.match(
    shown.text,
    /1\. Ship the export now\?\n {3}Replaced by the question: Ship the export now\? \(user-decision-[a-f0-9]{24}\)\n {3}What was recorded on the earlier occasion:\n[^\n]*user's words/,
  );
  await p.refused(
    UPDATE,
    { action: "raise", question: "A third time?", supersedes: first.request.requestId, session_id: p.member },
    "USER_DECISION_ALREADY_REPLACED",
  );
});

test("a refusal quotes only the start of a long earlier answer and says so", async (t) => {
  const p = project(t),
    longest = [];
  for (const [question, user_words] of [
    ["One long line?", `${"가".repeat(499)}😀${"x".repeat(15400)}THE END`],
    ["Many short lines?", "\nx".repeat(8000)],
  ]) {
    const content = { question, why_now: "w".repeat(2000), recommendation: "r".repeat(1000) };
    const asked = await p.raise(content);
    await p.next(asked, "answered", { user_words, recorder_note: "n".repeat(2000) });
    const text = await p.refused(UPDATE, { action: "raise", ...content, session_id: p.member }, "USER_DECISION_ASKED_BEFORE");
    assert.equal(text.includes(`(shortened: the first 500 of ${user_words.length} characters):`), true);
    assert.equal(text.includes(asked.request.requestId), true);
    assert.match(text, /has the state "answered" since \d{4}-/);
    assert.equal(/THE END|w{9}|r{9}|n{9}|[\uD800-\uDFFF]/.test(text), false);
    longest.push(text.length);
    const shown = await p.call(LIST, { request_id: asked.request.requestId });
    assert.equal(shown.requests[0].answer.userWords, user_words);
  }
  assert.ok(Math.max(...longest) < 4000, `${longest}`);
});

test("an unreadable request is not called settled, and once replaced it leaves the list", async (t) => {
  const p = chains(t, { requests: { q: {} }, damage: [["break", "q", 0]] });
  const listed = await p.call(LIST, {});
  assert.deepEqual([listed.counts.open, listed.counts.unreadable, listed.unreadable.length], [0, 1, 1]);
  assert.match(listed.text, /^None of the questions that can be read is waiting/);
  await p.raise({ question: "Again?", supersedes: p.ids.get("q") });
  assert.deepEqual((await p.call(LIST, {})).unreadable, []);
  const all = await p.call(LIST, { closed: true });
  assert.equal(all.unreadable[0].state, "replaced");
  assert.match(all.text, /Cannot be read: [^\n]*\n {3}Replaced by the question: Again\?/);
});

test("a damaged work record and a stray file are named beside what is still known", async (t) => {
  const p = chains(t, {
    todos: { export: ["pending"], other: ["pending"] },
    requests: { q: { waitingWork: ["export"] } },
    damage: [["break-work", "other"]],
  });
  fs.writeFileSync(path.join(p.root, ".lode/user-decisions/notes.txt"), "x");
  const listed = await p.call(LIST, {});
  assert.match(listed.text, /Waits for the answer: Task export \(pending\); a work record of this Session could not be read, so this may be older/);
  assert.match(listed.text, /Not a request, left alone: \.lode\/user-decisions\/notes\.txt/);
  assert.equal(listed.counts.unreadable, 0);
});

test("when the whole folder cannot be read, the list does not say that nothing waits", async (t) => {
  const p = project(t);
  fs.writeFileSync(path.join(p.root, ".lode/user-decisions"), "x");
  const listed = await p.call(LIST, {});
  assert.ok(listed.folderProblem);
  assert.match(listed.text, /^The recorded questions cannot be read, so it is not known whether one is waiting: /);
});

test("a long list keeps each request whole or names it as left out, and one read alone is whole", async (t) => {
  const p = project(t);
  const words = (mark) => mark.repeat(16000);
  const long = [];
  for (const mark of ["a", "b", "c", "d", "e"]) long.push(await p.next(await p.raise({ question: `Long ${mark}?` }), "answered", { user_words: words(mark) }));
  await p.raise({ question: "Short?" });
  const listed = await p.call(LIST, { closed: true });
  assert.ok(JSON.stringify(listed.requests).length < listed.leftOut.limitCharacters + 100);
  assert.deepEqual(
    listed.requests.map((request) => request.question),
    ["Long a?", "Long b?", "Long c?", "Short?"],
  );
  for (const [index, mark] of ["a", "b", "c"].entries()) assert.equal(listed.requests[index].answer.userWords, words(mark));
  assert.deepEqual(
    listed.leftOut.requests,
    long.slice(3).map(({ request }) => ({ requestId: request.requestId, state: "answered" })),
  );
  assert.equal(listed.counts.matching, 6);
  assert.match(listed.text, /This page shows 4 of 6 matching requests/);
  assert.match(listed.text, /Left out because this answer would be too long \(2\)\. Read each alone with request_id/);
  const alone = await p.call(LIST, { [listed.leftOut.readAloneWith.argument]: listed.leftOut.requests[1].requestId });
  assert.deepEqual([alone.requests[0].answer.userWords, alone.leftOut], [words("e"), null]);
  assert.equal((await p.call(LIST, {})).leftOut, null);
});

test("a closed protected request says that its record decides nothing", async (t) => {
  const p = project(t);
  const { text } = await p.next(await p.raise({ decision_class: "protected" }), "answered", { user_words: "Yes" });
  assert.match(text, /Protected: this record decides nothing\. The decision is made through its own operation, in the conversation that applies it\./);
});
