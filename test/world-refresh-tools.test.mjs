// The World refresh as a conversation reaches it: the grouped tool and its router,
// the same receipt as the command, and what status and the command line show.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { initializeProject, inspectProject } from "../scripts/lib/session/lode-core.mjs";
import { formatCliResult, formatMcpToolContent } from "../scripts/lib/session/cli-presentation.mjs";
import { boundedRefreshAnswer } from "../scripts/lib/runtime/world-refresh-run.mjs";
import { runCommand } from "../scripts/lode.mjs";
import { dispatch } from "../scripts/mcp-server.mjs";
import { runnableCommand } from "../scripts/lib/core/cli-launcher.mjs";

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

// The answer as Lode bounds it, so the texts are read against its real shape.
const receiptId = `incremental-refresh-receipt-${"a1".repeat(12)}`;
const kept = { status: "active-run-pinned-inputs", pinnedSourceSnapshotId: "one", driftDetected: true };
const bounded = (executionDrift, paths = 2_000) =>
  boundedRefreshAnswer({
    status: "refreshed",
    nextStep: "Done.",
    receipt: {
      refreshReceiptId: receiptId,
      executionDrift,
      observedChanges: {
        added: Array.from({ length: paths }, (_, index) => ({ path: `src/a-long-folder-name/added-${index}.py` })),
        changed: [{ path: "one.py" }, { path: "two.py" }],
        removed: ["three.py"],
      },
    },
  });

test("the text answers count the paths a receipt leaves out and name a Run that kept its inputs", () => {
  const answer = bounded(kept);
  assert(answer.leftOut && !answer.receipt.observedChanges);
  assert.equal(
    formatMcpToolContent("lode_world_refresh", answer),
    `World: refreshed. ${answer.nextStep}\nRefresh receipt: ${receiptId}\nPaths added: 2000; changed: 2; removed: 1. They are too many to list here.\nAt this refresh the active Run kept the World it started with. If it is still active, continue it with that, recompile, revise or cancel it.\n`,
  );
  const shown = formatCliResult("world-refresh-status", { ...answer, status: "current" });
  for (const line of ["added\n  | 2000", "changed\n  | 2", "removed\n  | 1"]) assert(shown.includes(`Recorded refresh source ${line}\n`), shown);
  assert.match(shown, /Unfinished work\n  \| At this refresh the active Run kept the World/);
  assert(shown.includes(`Read them: ${runnableCommand('world-refresh-read "<project>"')} --receipt "${receiptId}" --json\n`), shown);
  // That answer leaves the paths out in --json as well, so it is not called the full result.
  assert.match(shown, /The other details: node "[^"]+\/scripts\/lode\.mjs" world-refresh-status "<project>" --json\n/);
  assert.doesNotMatch(shown, /Full original result/);
  const odd = { ...answer, leftOut: { ...answer.leftOut, refreshReceiptId: 'x" --json; other' } };
  assert.doesNotMatch(formatCliResult("world-refresh-status", odd), /; other/);
});

test("the texts speak of unfinished work only when a Run or a waiting result kept something", () => {
  const texts = (drift) => {
    const answer = bounded(drift, 1);
    assert.equal(answer.leftOut, undefined);
    return [
      formatMcpToolContent("lode_world_refresh", answer),
      ...["world-refresh", "world-refresh-status", "world-refresh-read"].map((command) => formatCliResult(command, answer)),
    ];
  };
  for (const text of texts(kept)) assert.match(text, /the active Run kept the World it started with/);
  for (const text of texts({ status: "pending-review-result-frozen", pinnedSourceSnapshotId: null, driftDetected: true }))
    assert.match(text, /a result waited for review/);
  for (const drift of [
    { status: "no-active-execution", driftDetected: false },
    { ...kept, driftDetected: false },
    { ...kept, pinnedSourceSnapshotId: null, pinnedWorldModelId: null },
  ])
    for (const text of texts(drift)) assert.doesNotMatch(text, /At this refresh|Unfinished work/);
});
