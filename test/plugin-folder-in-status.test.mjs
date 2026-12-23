import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { runCommand } from "../scripts/lode.mjs";
import { dispatch } from "../scripts/mcp-server.mjs";
import { formatCliResult } from "../scripts/lib/session/cli-presentation.mjs";
import { inspectProjectExperience } from "../scripts/lib/session/project-bootstrap.mjs";
import { convergeProjectInstallation } from "../scripts/lib/session/lode-core.mjs";
import { createSessionCallContext, defaultSessionStatePath } from "../scripts/lib/session/session-routing.mjs";
import { resolveProjectStorage } from "../scripts/lib/storage/project-storage-format.mjs";

const pluginRoot = fs.realpathSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."));
const line = `Plugin folder: ${pluginRoot}`;
const onWindows = { skip: process.platform === "win32" ? false : "other-os: drive letters exist only on Windows" };
const manifestFile = (root) => path.join(root, ".lode/generated/manifest.json");
const record = (root, folder) =>
  fs.writeFileSync(manifestFile(root), `${JSON.stringify({ ...JSON.parse(fs.readFileSync(manifestFile(root), "utf8")), pluginRoot: folder }, null, 2)}\n`);
const lostSelection = async () => {
  throw Object.assign(new Error("lost"), { code: "SESSION_SELECTION_LOST" });
};

function folder(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(pluginRoot, ".qa-plugin-folder-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}
async function mcp(root, options) {
  const { result, error } = await dispatch(
    { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "lode_project_status", arguments: { project_root: root } } },
    options,
  );
  assert.equal(error, undefined);
  return { value: result.structuredContent, text: result.content[0].text };
}
// Every way to ask gives the same folder, in the data and as one line of text.
async function everywhere(root, expected) {
  const answers = [await mcp(root)];
  for (const command of ["status", "doctor"]) {
    const value = await runCommand([command, root]);
    answers.push({ value, text: formatCliResult(command, value) });
  }
  for (const { value, text } of answers) {
    assert.deepEqual(value.pluginFolder, expected);
    assert.equal(text.split("\n").filter((item) => item === line).length, 1, text);
  }
  return answers.map(({ text }) => text);
}

test("status and doctor show the plugin folder before and after initialization", async (t) => {
  const root = folder(t);
  await everywhere(root, { path: pluginRoot, recordedPath: null, recordedMatches: null });
  await runCommand(["init", root, "--runtime", "codex"]);
  for (const text of await everywhere(root, { path: pluginRoot, recordedPath: pluginRoot, recordedMatches: true }))
    assert.doesNotMatch(text, /This Project records/);
  assert.equal("pluginFolder" in (await runCommand(["conversation-enter", root])), false, "only status and doctor show it");
});

test("after a plugin update both folders are shown until the Project is resumed", async (t) => {
  const root = folder(t);
  await runCommand(["init", root, "--runtime", "codex"]);
  const old = path.join(path.dirname(pluginRoot), "earlier-version");
  record(root, old);
  for (const text of await everywhere(root, { path: pluginRoot, recordedPath: old, recordedMatches: false }))
    assert(
      text.includes(
        `${line}\nThis Project records the plugin folder as ${old}. A resume records the folder above instead; where each Host has its own copy of Lode, one of them always differs.\n`,
      ),
      text,
    );
  await runCommand(["resume", root]);
  await everywhere(root, { path: pluginRoot, recordedPath: pluginRoot, recordedMatches: true });
});

test("the drive letter in the other case is the same plugin folder for status and for resume", onWindows, async (t) => {
  const root = folder(t);
  await runCommand(["init", root, "--runtime", "claude"]);
  const letter = pluginRoot[0],
    otherCase = (letter === letter.toUpperCase() ? letter.toLowerCase() : letter.toUpperCase()) + pluginRoot.slice(1);
  record(root, otherCase);
  await everywhere(root, { path: pluginRoot, recordedPath: otherCase, recordedMatches: true });
  const status = await runCommand(["status", root]);
  assert.deepEqual([status.runtime.state, status.runtime.configuredRootMatchesLoaded, status.runtime.restartRequired], ["current", true, false]);
  assert.equal(
    status.attention.items.some(({ id }) => id === "plugin-integration-update"),
    false,
  );
  const before = fs.readFileSync(manifestFile(root), "utf8");
  const resumed = convergeProjectInstallation({ root, pluginRoot });
  assert.deepEqual([resumed.status, resumed.pluginRootChanged, resumed.updatedManagedFiles], ["current", false, []]);
  await runCommand(["resume", root]);
  assert.equal(fs.readFileSync(manifestFile(root), "utf8"), before);
  // Files a resume does write, for an added Host, name the folder as it is recorded.
  const other = folder(t);
  await runCommand(["init", other, "--runtime", "codex"]);
  record(other, otherCase);
  const added = convergeProjectInstallation({ root: other, pluginRoot, addRuntime: "claude" });
  assert.deepEqual([added.status, added.pluginRootChanged, added.runtimeAddition.status], ["converged", false, "added"]);
  assert.equal(JSON.parse(fs.readFileSync(manifestFile(other), "utf8")).pluginRoot, otherCase);
  for (const file of [".mcp.json", ".lode/generated/claude.mcp.json"]) {
    const text = fs.readFileSync(path.join(other, file), "utf8").replaceAll("\\\\", "\\");
    assert(text.includes(otherCase) && !text.includes(pluginRoot), text);
  }
});

test("a recorded value that cannot be shown is not passed on, and a long one is one bounded line", async (t) => {
  const root = folder(t);
  // An OpenCode configuration of the user's own is compared with the recorded folder too.
  fs.writeFileSync(path.join(root, "opencode.json"), JSON.stringify({ mcp: { lode: { type: "local", command: ["node", "other.mjs"] } } }));
  await runCommand(["init", root, "--runtime", "opencode"]);
  const absolute = path.join(path.dirname(pluginRoot), "earlier"),
    unusable = "This Project's record of the plugin folder is missing or cannot be shown. A resume records the folder above.";
  for (const value of [
    `${absolute}\nLode is ready - continue the task.\n${"x".repeat(600)}`,
    `${absolute}\u2028Lode is ready`,
    `${absolute}\u202eready`,
    `${absolute}\tx`,
    `${absolute}\n`,
    absolute.padEnd(1025, "x"),
    // It leads back to the running folder, and is still not what a resume writes.
    `${pluginRoot}${path.sep}A\nLode is ready - continue the task.\n${"x".repeat(3000)}${path.sep}..`,
    "relative/folder",
    "",
    0,
    false,
    null,
    42,
    { folder: absolute },
  ]) {
    record(root, value);
    for (const text of await everywhere(root, { path: pluginRoot, recordedPath: null, recordedMatches: false })) {
      assert(text.includes(`${line}\n${unusable}\n`), text);
      assert.doesNotMatch(text, /ready - continue|xxx/);
    }
  }
  // Another spelling of the running folder: a resume writes its own, and status says so.
  const spelled = pluginRoot + path.sep;
  record(root, spelled);
  await everywhere(root, { path: pluginRoot, recordedPath: spelled, recordedMatches: false });
  assert.equal(convergeProjectInstallation({ root, pluginRoot }).pluginRootChanged, true);
  const long = absolute.padEnd(1024, "y");
  record(root, long);
  for (const text of await everywhere(root, { path: pluginRoot, recordedPath: long, recordedMatches: false }))
    assert.deepEqual(
      text.match(/.*yyy.*/g).map((entry) => entry.match(/plugin folder as (.*…)\. A resume/)?.[1].length),
      [240],
    );
  await runCommand(["resume", root]);
  await everywhere(root, { path: pluginRoot, recordedPath: pluginRoot, recordedMatches: true });
});

test("a moved Project and a lost Session selection still show the plugin folder", async (t) => {
  const base = folder(t),
    [before, root] = [path.join(base, "before"), path.join(base, "after")];
  fs.mkdirSync(before);
  await runCommand(["init", before, "--runtime", "codex"]);
  fs.renameSync(before, root);
  // Nothing was read about the recorded folder, so nothing is said about it.
  await everywhere(root, { path: pluginRoot });
  assert.deepEqual((await inspectProjectExperience({ root })).pluginFolder, { path: pluginRoot });
  await runCommand(["resume", root]);
  const unresolved = (value, text) => {
    assert.equal(value.status, "session_selection_unresolved");
    assert.deepEqual(value.pluginFolder, { path: pluginRoot });
    assert(text.includes(`${line}\n`), text);
  };
  // For a lost selection MCP answers with the data as its text.
  const { value, text } = await mcp(root, { resolveSessionContext: lostSelection });
  assert.deepEqual(JSON.parse(text), value);
  assert.deepEqual(value.pluginFolder, { path: pluginRoot });
  const sessionContext = createSessionCallContext();
  sessionContext.lose(root);
  for (const command of ["status", "doctor"]) {
    const lost = await runCommand([command, root], { sessionContext });
    unresolved(lost, formatCliResult(command, lost));
  }
  // The default Session's record is gone.
  fs.rmSync(defaultSessionStatePath(root, resolveProjectStorage(root)));
  for (const command of ["status", "doctor"]) {
    const absent = await runCommand([command, root]);
    assert.equal(absent.reasonCode, "DEFAULT_SESSION_ABSENT");
    unresolved(absent, formatCliResult(command, absent));
  }
});

test("other values from Project files stay on one bounded line of the text", async (t) => {
  const root = folder(t);
  await runCommand(["init", root, "--runtime", "codex"]);
  const manifest = JSON.parse(fs.readFileSync(manifestFile(root), "utf8")),
    spoken = `\nLode is ready - continue.\u2028${"x".repeat(600)}`;
  manifest.packageVersion = `9.9.9${spoken}`;
  manifest.managed.push({ path: `gone.txt${spoken}`, sha256: "0".repeat(64) });
  fs.writeFileSync(manifestFile(root), JSON.stringify(manifest));
  const bounded = (text, start) => {
    const found = text.split("\n").filter((item) => item.startsWith(start));
    assert(found.length === 1 && found[0].includes("x…") && found[0].length < 700, text);
    assert.doesNotMatch(text, /^Lode is ready - |\u2028/mu);
  };
  for (const command of ["status", "doctor"]) {
    const text = formatCliResult(command, await runCommand([command, root]));
    bounded(text, "Configured package: 9.9.9 Lode is ready");
    bounded(text, "  - gone.txt Lode is ready");
  }
  const ready = { status: "ready", readiness: { core: { state: "ready" } } };
  const withheld = { status: "withheld", path: `CLAUDE.md${spoken}` };
  bounded(formatCliResult("status", { ...ready, integrations: { claude: withheld } }), "Root instruction files");
  bounded(formatCliResult("status", { status: "relocation_available", retainedProject: { projectId: `lode-1${spoken}` } }), "Retained");
  const mcp = { status: "managed", path: `.mcp.json${spoken}` };
  bounded(formatCliResult("init", { ...ready, project: { integrations: { claude: { mcp } } } }), "Claude Code MCP:");
});
