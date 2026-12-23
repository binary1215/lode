// A conversation whose Host is not one the Project was set up for: status says so
// in one sentence, and says nothing else than before for any other Host.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { hostNotRecordedText } from "../scripts/lib/core/refusal-text.mjs";
import { buildRuntimeInvocationAuthorization } from "../scripts/lib/runtime/runtime-invocation-lifecycle.mjs";
import { convergeProjectInstallation, initializeProject } from "../scripts/lib/session/lode-core.mjs";
import { createNativeSessionHostBridge } from "../scripts/lib/session/session-native-host.mjs";
import { dispatch } from "../scripts/mcp-server.mjs";
import { pluginRoot } from "./helpers/session-work-linkage-fixture.mjs";

const CLIENTS = { codex: "codex-mcp-client", claude: "claude-code", other: "opencode" };
function project(t, runtimes) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(pluginRoot, ".qa-host-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  initializeProject({ root, pluginRoot, runtimes, writeRootInstructionFiles: false });
  return root;
}
// Status as a server started by that client answers it; without a client, no Host is known.
async function status(root, client) {
  const nativeSessionBridge = client ? createNativeSessionHostBridge({ environment: {} }) : null,
    call = (method, params) => dispatch({ jsonrpc: "2.0", id: 1, method, params }, { nativeSessionBridge });
  if (client) await call("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: CLIENTS[client], version: "1" } });
  const { result, error } = await call("tools/call", { name: "lode_project_status", arguments: { project_root: root } });
  assert.equal(error, undefined);
  return result.structuredContent;
}

for (const [host, recorded, names] of [
  ["claude", ["codex"], /^This Project was set up for Codex, not for Claude Code: work is not blocked, but .*managed Claude Code workers.*`resume`/],
  [
    "codex",
    ["claude", "opencode"],
    /^This Project was set up for Claude Code and OpenCode, not for Codex: work is not blocked, but .*managed Codex workers.*hooks/,
  ],
])
  test(`status tells a ${host} conversation that the Project was not set up for its Host`, async (t) => {
    const root = project(t, recorded),
      before = await status(root, null),
      { hostSetup, ...rest } = await status(root, host);
    assert.deepEqual(rest, before, "the sentence is the only difference");
    assert.match(hostSetup.summary, names);
    assert.equal(hostSetup.summary.match(/\.(\s|$)/g).length, 1, "one sentence");
    assert.deepEqual(
      [hostSetup.status, hostSetup.host, hostSetup.projectRuntimes, hostSetup.ordinaryWorkBlocked],
      ["host_not_recorded", host, recorded, false],
    );
    // Also while a managed file differs.
    fs.appendFileSync(path.join(root, ".lode/generated/lode-instructions.md"), "x");
    const drifted = await status(root, host);
    assert.deepEqual([drifted.status, drifted.hostSetup.summary], ["core_drifted", hostSetup.summary]);
  });

test("a recorded or unknown Host sees status as before", async (t) => {
  const root = project(t, ["claude", "codex"]),
    before = JSON.stringify(await status(root, null));
  assert(!before.includes("hostSetup"));
  for (const client of ["claude", "codex", "other"]) assert.equal(JSON.stringify(await status(root, client)), before, client);
  const codexOnly = project(t, ["codex"]);
  assert(!Object.hasOwn(await status(codexOnly, "other"), "hostSetup"), "a client Lode does not recognise is not named");
});

test("what the sentence says is true of the Project", (t) => {
  const root = project(t, ["codex"]);
  for (const host of ["claude", "opencode"])
    assert.throws(() => buildRuntimeInvocationAuthorization({ root, runtime: host }), { code: "RUNTIME_NOT_ENABLED_FOR_PROJECT" });
  // Another plugin version: the generated files of a Host that is not recorded stay as they are.
  const other = fs.realpathSync(fs.mkdtempSync(path.join(pluginRoot, ".qa-host-plugin-")));
  t.after(() => fs.rmSync(other, { recursive: true, force: true }));
  fs.writeFileSync(path.join(other, "package.json"), JSON.stringify({ version: "9.9.9" }));
  fs.mkdirSync(path.join(other, "scripts"));
  fs.writeFileSync(path.join(other, "scripts/mcp-server.mjs"), "");
  const claudeOnly = project(t, ["claude"]),
    file = (base) => fs.readFileSync(path.join(base, ".lode/generated/claude.mcp.json"), "utf8"),
    before = [file(root), file(claudeOnly)];
  for (const base of [root, claudeOnly]) convergeProjectInstallation({ root: base, pluginRoot: other });
  assert.equal(file(root), before[0]);
  assert.notEqual(file(claudeOnly), before[1]);
});

test("the sentence exists for each Host and for no other name", () => {
  for (const host of ["claude", "codex", "opencode"]) {
    const others = ["claude", "codex", "opencode"].filter((name) => name !== host);
    assert.match(hostNotRecordedText(others, host), /work is not blocked/);
    assert.equal(hostNotRecordedText([host], host), null);
  }
  for (const host of [null, undefined, "", "cursor", "toString"]) assert.equal(hostNotRecordedText(["codex"], host), null);
});
