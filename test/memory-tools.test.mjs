import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { dispatch, tools } from "../scripts/mcp-server.mjs";
import { runCommand } from "../scripts/lode.mjs";
import { formatCliResult } from "../scripts/lib/session/cli-presentation.mjs";
import { SESSION_HOST_REQUEST_HELPER } from "../scripts/lib/session/session-host-request.mjs";
import { createNativeSessionHostBridge } from "../scripts/lib/session/session-native-host.mjs";
import { fixture, pluginRoot, snapshot } from "./helpers/session-work-linkage-fixture.mjs";

const LIST = "lode_memory_list";
const UPDATE = "lode_memory_update";
const router = (name) => (name === LIST ? "lode_tools_read" : "lode_tools_call");
const wire = (name, args) => ({ id: 1, method: "tools/call", params: { name: router(name), arguments: { name, arguments: args } } });
// A refusal is a JSON-RPC error; its message is what the caller reads.
const outcome = (response) =>
  response.error ? { isError: true, content: [{ text: `${response.error.message} ${response.error.data?.reasonCode ?? ""}` }] } : response.result;
const add = (text, extra = {}) => ({ action: "add", text, basis: "user, in a test", ...extra });

function project(t) {
  const f = fixture(t);
  const file = {
    project: path.join(f.root, ".lode/memory.md"),
    session: path.join(f.root, ".lode/sessions/memory.md"),
    named: path.join(f.root, ".lode/sessions/by-id", f.session.sessionId, "memory.md"),
  };
  const send = async (name, args, options = {}) => outcome(await dispatch(wire(name, { project_root: f.root, ...args }), options));
  const call = async (name, args, options) => {
    const result = await send(name, args, options);
    assert.notEqual(result.isError, true, result.content?.[0]?.text);
    return result.structuredContent;
  };
  const refused = async (name, args, options) => {
    const result = await send(name, args, options);
    assert.equal(result.isError, true, JSON.stringify(result.structuredContent));
    return result.content[0].text;
  };
  return { ...f, file, send, call, refused };
}

function setMemoryVariable(t, value) {
  const before = process.env.LODE_AGENT_MEMORY;
  const put = (next) => (next === undefined ? delete process.env.LODE_AGENT_MEMORY : (process.env.LODE_AGENT_MEMORY = next));
  t.after(() => put(before));
  put(value);
}

test("both operations go through the routers, and the default tool list does not grow", async (t) => {
  setMemoryVariable(t, undefined);
  assert.equal(tools.length, 23);
  assert.ok(!tools.some((tool) => /memory/.test(tool.name)));
  const p = project(t);
  const found = (await dispatch({ id: 1, method: "tools/call", params: { name: "lode_tools_discover", arguments: { prefix: "lode_memory_" } } })).result
    .structuredContent;
  assert.deepEqual(
    found.tools.map((tool) => [tool.name, tool.invokeWith]),
    [
      [LIST, "lode_tools_read"],
      [UPDATE, "lode_tools_call"],
    ],
  );
  const wrongRouter = await dispatch({
    id: 1,
    method: "tools/call",
    params: { name: "lode_tools_read", arguments: { name: UPDATE, arguments: { project_root: p.root, ...add("no") } } },
  });
  assert.equal(outcome(wrongRouter).isError, true);
  assert.equal(fs.existsSync(p.file.session), false);
});

test("every answer carries the current list and the room left, a refusal in its text", async (t) => {
  setMemoryVariable(t, undefined);
  const p = project(t);
  assert.deepEqual((await p.call(LIST, {})).remaining, { items: 12, characters: 2500 });
  const added = await p.send(UPDATE, add("Answer in Korean"));
  assert.equal(added.structuredContent.item.id, "m1");
  assert.equal(added.structuredContent.memory.items.length, 1);
  assert.equal(added.structuredContent.memory.remaining.items, 11);
  assert.match(added.content[0].text, /^Added m1: Answer in Korean\nSession memory \(\.lode\/sessions\/memory\.md\): 1 of 12 items/);
  for (const args of [
    { action: "remove", id: "m9" },
    { action: "remove" },
    { action: "add", text: "no basis" },
    { ...add("x"), id: "m1" },
    { action: "replace", text: "x" },
    add("x".repeat(400)),
    add("two\nlines"),
  ]) {
    const before = fs.readFileSync(p.file.session);
    const text = await p.refused(UPDATE, args);
    assert.match(text, /1 of 12 items[^]*- \[m1\] .* · Answer in Korean/, JSON.stringify(args));
    assert.deepEqual(fs.readFileSync(p.file.session), before);
  }
  const removed = await p.call(UPDATE, { action: "remove", id: "m1" });
  assert.deepEqual([removed.status, removed.memory.items], ["removed", []]);
});

test("a full layer refuses with its list and stays byte-identical", async (t) => {
  setMemoryVariable(t, undefined);
  const p = project(t);
  for (let index = 1; index <= 8; index += 1) await p.call(UPDATE, add(`note ${index}`, { scope: "project" }));
  const before = fs.readFileSync(p.file.project);
  assert.match(await p.refused(UPDATE, add("ninth", { scope: "project" })), /memory is full[^]*8 of 8 items[^]*\[m8\]/);
  assert.deepEqual(fs.readFileSync(p.file.project), before);
});

test("a hand edit between two calls is still there after the second, unknown lines included", async (t) => {
  setMemoryVariable(t, undefined);
  const p = project(t);
  await p.call(UPDATE, add("first"));
  const edited = fs.readFileSync(p.file.session, "utf8").replace("first", "first, corrected by hand") + "\r\nmy own remark\r\n";
  fs.writeFileSync(p.file.session, edited);
  const second = await p.call(UPDATE, add("second"));
  assert.equal(second.memory.ignoredLines, 1);
  const after = fs.readFileSync(p.file.session, "utf8");
  assert.ok(after.includes("first, corrected by hand") && after.includes("\r\nmy own remark\r\n"));
  assert.match((await p.send(LIST, {})).content[0].text, /keeps but does not use: 1\./);
});

test("the Session layer takes the ordinary Session route; an unknown Session never reaches the default file", async (t) => {
  setMemoryVariable(t, undefined);
  const p = project(t);
  await p.call(UPDATE, add("for the default Session"));
  await p.call(UPDATE, add("for the named Session", { session_id: p.session.sessionId }));
  assert.match(fs.readFileSync(p.file.named, "utf8"), /for the named Session/);
  assert.doesNotMatch(fs.readFileSync(p.file.session, "utf8"), /named/);
  const before = snapshot(p.root);
  for (const session_id of ["session-00000000-0000-4000-8000-000000000000", "not-a-session"])
    for (const [name, args] of [
      [LIST, {}],
      [UPDATE, add("lost")],
    ]) {
      const text = await p.refused(name, { ...args, session_id });
      assert.doesNotMatch(text, /default Session/);
      // The same refusal as another Session-bound operation gives.
      assert.equal(text, await p.refused("lode_session_work_read", { session_id }));
    }
  assert.deepEqual(snapshot(p.root), before);
});

test("without a selected Session the Session layer waits and the Project layer still works", async (t) => {
  setMemoryVariable(t, undefined);
  const p = project(t);
  const unselected = {
    resolveSessionContext: () => {
      throw Object.assign(new Error("lost"), { code: "SESSION_SELECTION_LOST" });
    },
  };
  for (const [name, args] of [
    [LIST, {}],
    [UPDATE, add("lost")],
  ])
    assert.equal((await p.call(name, args, unselected)).status, "session_selection_unresolved");
  assert.equal(fs.existsSync(p.file.session), false);
  assert.equal((await p.call(UPDATE, add("for everyone", { scope: "project" }), unselected)).item.id, "m1");
  assert.equal((await p.call(LIST, { scope: "project" }, unselected)).items.length, 1);
});

test("a verified Claude Code subagent may list and may not change either layer", async (t) => {
  setMemoryVariable(t, undefined);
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
    const hook = {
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
    await dispatch(hook, { nativeSessionBridge: native });
    return outcome(await dispatch(request, { nativeSessionBridge: native }));
  };
  for (const scope of ["session", "project"]) {
    const route = scope === "session" ? { session_id: p.session.sessionId } : {};
    const parent = await call(UPDATE, add(`from the parent, ${scope}`, { scope, ...route }));
    assert.notEqual(parent.isError, true, parent.content?.[0]?.text);
    const before = fs.readFileSync(scope === "session" ? p.file.named : p.file.project);
    for (const change of [add("from a child"), { action: "remove", id: "m1" }]) {
      const child = await call(UPDATE, { ...change, scope, ...route }, "child-agent");
      assert.match(child.content[0].text, /SUBAGENT_STATE_WRITE_REJECTED/);
    }
    assert.deepEqual(fs.readFileSync(scope === "session" ? p.file.named : p.file.project), before);
    const listed = await call(LIST, { scope, ...route }, "child-agent");
    assert.equal(listed.structuredContent.items[0].text, `from the parent, ${scope}`);
  }
});

test("LODE_AGENT_MEMORY governs the operations, and an unknown value leaves the Project layer out", async (t) => {
  setMemoryVariable(t, "all");
  const p = project(t);
  for (const [value, allowed] of [
    ["all", ["session", "project"]],
    ["", ["session", "project"]],
    ["session", ["session"]],
    ["projct", ["session"]],
    ["none", []],
  ]) {
    process.env.LODE_AGENT_MEMORY = value;
    for (const scope of ["session", "project"]) {
      if (allowed.includes(scope)) {
        await p.call(LIST, { scope });
        continue;
      }
      const before = snapshot(p.root);
      assert.match(await p.refused(LIST, { scope }), /switched off by LODE_AGENT_MEMORY/);
      assert.match(await p.refused(UPDATE, add("off", { scope })), /switched off by LODE_AGENT_MEMORY/);
      assert.deepEqual(snapshot(p.root), before);
    }
  }
});

test("the CLI has the same three steps as two words, with --session and the same text", async (t) => {
  setMemoryVariable(t, undefined);
  const p = project(t);
  const route = ["--session", p.session.sessionId];
  const added = await runCommand(["memory", "add", p.root, "--text", "Use tabs", "--basis", "user", ...route]);
  assert.equal(added.item.id, "m1");
  assert.ok(fs.existsSync(p.file.named) && !fs.existsSync(p.file.session));
  const listed = await runCommand(["memory", "list", p.root, ...route]);
  assert.equal(formatCliResult("memory-list", listed), (await p.send(LIST, { session_id: p.session.sessionId })).content[0].text);
  assert.equal((await runCommand(["memory", "remove", p.root, "--id", "m1", ...route])).status, "removed");
  await assert.rejects(runCommand(["memory", "remove", p.root, "--text", "x"]), { code: "MEMORY_ACTION_INVALID" });
  await assert.rejects(runCommand(["memory", "list", p.root, "--id", "m1"]), { code: "CLI_UNKNOWN_OPTION" });
  await assert.rejects(runCommand(["memory", "list", p.root, "--session", "session-00000000-0000-4000-8000-000000000000"]));
  for (const argv of [["memory"], ["memory", p.root], ["memory", "clear", p.root]])
    await assert.rejects(runCommand(argv), { code: "CLI_MEMORY_COMMAND_INCOMPLETE" });
  // The real process prints the text form.
  const run = spawnSync(process.execPath, [path.join(pluginRoot, "scripts/lode.mjs"), "memory", "list", p.root, "--scope", "project"], {
    encoding: "utf8",
    timeout: 60_000,
    windowsHide: true,
  });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /^Project memory \(\.lode\/memory\.md\): 0 of 8 items/);
});
