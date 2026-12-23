// The World refresh as a conversation reaches it: the grouped tool and its router,
// the same receipt as the command, and what status and the command line show.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { initializeProject, inspectProject } from "../scripts/lib/session/lode-core.mjs";
import { formatCliResult, formatMcpToolContent } from "../scripts/lib/session/cli-presentation.mjs";
import { runCommand } from "../scripts/lode.mjs";
import { dispatch } from "../scripts/mcp-server.mjs";

const pluginRoot = path.resolve(import.meta.dirname, "..");
const remove = (target) => fs.rmSync(target, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });

function project(t) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "lode-refresh-tool-")));
  t.after(() => remove(base));
  const root = path.join(base, "project");
  fs.mkdirSync(root);
  initializeProject({ root, pluginRoot, runtimes: ["codex", "claude", "opencode"] });
  const write = (value) => fs.writeFileSync(path.join(root, "kept.py"), `def kept_value():\n    return ${value}\n`);
  write(1);
  fs.writeFileSync(path.join(root, "other.py"), "def other_value():\n    return 1\n");
  const router = (tool, args) =>
    dispatch({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: tool, arguments: { name: "lode_world", arguments: { action: "refresh", project_root: root, ...args } } },
    });
  return { base, root, write, router, refresh: (args) => router("lode_tools_call", args), store: path.join(root, inspectProject(root).storage.directory) };
}

test("a conversation builds and refreshes the World with the receipt of the command", async (t) => {
  const f = project(t);
  const absent = await f.refresh({ expected_changed_paths: ["kept.py"] });
  assert.equal(absent.error?.data?.reasonCode, "WORLD_MODEL_NOT_BUILT");
  const built = (await f.refresh()).result;
  assert.equal(built.structuredContent.status, "rebuilt");
  assert.match(built.content[0].text, /^World: rebuilt\. .*no refresh receipt\.\nFiles analyzed: \d+; reused: 0; removed: 0\.\nWorld snapshot: world-model-/);

  f.write(2);
  const copy = path.join(f.base, "store");
  fs.cpSync(f.store, copy, { recursive: true });
  const command = await runCommand(["world-refresh", f.root, "--expect-changed", "kept.py"]);
  remove(f.store);
  fs.cpSync(copy, f.store, { recursive: true });

  const mismatch = await f.refresh({ expected_changed_paths: ["other.py"] });
  assert.equal(mismatch.error?.data?.reasonCode, "REFRESH_CHANGE_EXPECTATION_MISMATCH");
  const shown = formatCliResult("world-refresh-status", await runCommand(["world-refresh-status", f.root]));
  assert.match(shown, /The last refresh started from a conversation was refused or failed/);

  const { content, structuredContent } = (await f.refresh({ expected_changed_paths: ["kept.py"] })).result;
  assert.equal(structuredContent.status, "refreshed");
  assert.deepEqual(structuredContent.receipt, command.receipt);
  assert.equal(content[0].text.includes(`Refresh receipt: ${command.receipt.refreshReceiptId}`), true);
  assert.equal((await f.refresh()).result.structuredContent.status, "unchanged");
});

test("the refresh stays out of the default list and is not a read", async (t) => {
  const f = project(t);
  const { result } = await dispatch({ jsonrpc: "2.0", id: 1, method: "tools/list" });
  assert.equal(result.tools.length, 23);
  assert.equal(
    result.tools.some(({ name }) => /^lode_world/.test(name)),
    false,
  );
  assert.ok((await f.router("lode_tools_read")).error);
  assert.equal(fs.existsSync(path.join(f.store, "world-model/current.json")), false);
});

test("the command line says in words that a refresh is running", () => {
  const summary = "A refresh or rebuild of the World is running and not done. Its result is not known yet; ask again later.";
  const shown = formatCliResult("world-refresh-status", { status: "running", startedAt: "2026-12-23T00:00:00.000Z", processId: 1, summary });
  assert.match(shown, /^World: running\.\nState\n  \| A refresh or rebuild of the World is running and not done\./);
});

test("the text answers count the paths a receipt leaves out and name a Run that kept its inputs", () => {
  const receiptCoverage = { refreshReceiptId: "refresh-receipt-1", changedPaths: { added: 3, changed: 2, removed: 1 } };
  const receipt = { refreshReceiptId: "refresh-receipt-1", executionDrift: { status: "active-run-pinned-inputs", driftDetected: true } };
  const text = formatMcpToolContent("lode_world_refresh", { status: "refreshed", nextStep: "Done.", receipt, receiptCoverage });
  assert.equal(
    text,
    "World: refreshed. Done.\nRefresh receipt: refresh-receipt-1\nPaths added: 3; changed: 2; removed: 1. They are too many to list here.\nAt this refresh the active Run kept the World it started with. If it is still active, continue it with that, recompile, revise or cancel it.\n",
  );
  const shown = formatCliResult("world-refresh-status", { status: "current", receipt, receiptCoverage });
  for (const line of ["added\n  | 3", "changed\n  | 2", "removed\n  | 1"]) assert(shown.includes(`Recorded refresh source ${line}\n`), shown);
  assert.match(shown, /Unfinished work\n  \| At this refresh the active Run kept the World/);
  assert.match(shown, /Read them: lode-agent world-refresh-read "<project>" --receipt "refresh-receipt-1" --json\n/);
});
