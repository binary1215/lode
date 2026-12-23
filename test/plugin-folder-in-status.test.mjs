import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { runCommand } from "../scripts/lode.mjs";
import { dispatch } from "../scripts/mcp-server.mjs";
import { formatProjectStatus } from "../scripts/lib/session/cli-presentation.mjs";

const pluginRoot = fs.realpathSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."));
const line = `Plugin folder: ${pluginRoot}`;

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
    answers.push({ value, text: formatProjectStatus(value, { doctor: command === "doctor" }) });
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
    assert.doesNotMatch(text, /records another plugin folder/);
  assert.equal("pluginFolder" in (await runCommand(["conversation-enter", root])), false, "only status and doctor show it");
});

test("after a plugin update both folders are shown until the Project is resumed", async (t) => {
  const root = folder(t);
  await runCommand(["init", root, "--runtime", "codex"]);
  const file = path.join(root, ".lode/generated/manifest.json"),
    old = path.join(path.dirname(pluginRoot), "earlier-version");
  const record = (folder) => fs.writeFileSync(file, `${JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), pluginRoot: folder }, null, 2)}\n`);
  record(old);
  for (const text of await everywhere(root, { path: pluginRoot, recordedPath: old, recordedMatches: false }))
    assert(
      text.includes(`${line}\nThis Project records another plugin folder: ${old}. After a plugin update, resume the Project to record the new one.\n`),
      text,
    );
  await runCommand(["resume", root]);
  await everywhere(root, { path: pluginRoot, recordedPath: pluginRoot, recordedMatches: true });
  if (process.platform !== "win32") return;
  // The same folder with the drive letter in the other case is not another folder.
  const letter = pluginRoot[0],
    otherCase = (letter === letter.toUpperCase() ? letter.toLowerCase() : letter.toUpperCase()) + pluginRoot.slice(1);
  record(otherCase);
  await everywhere(root, { path: pluginRoot, recordedPath: otherCase, recordedMatches: true });
});

test("a moved Project and a lost Session selection still show the plugin folder", async (t) => {
  const base = folder(t),
    [before, root] = [path.join(base, "before"), path.join(base, "after")];
  fs.mkdirSync(before);
  await runCommand(["init", before, "--runtime", "codex"]);
  fs.renameSync(before, root);
  // Nothing was read about the recorded folder, so nothing is said about it.
  await everywhere(root, { path: pluginRoot });
  await runCommand(["resume", root]);
  const lost = {
    resolveSessionContext: async () => {
      throw Object.assign(new Error("lost"), { code: "SESSION_SELECTION_LOST" });
    },
  };
  const { value } = await mcp(root, lost);
  assert.equal(value.status, "session_selection_unresolved");
  assert.deepEqual(value.pluginFolder, { path: pluginRoot });
  assert(formatProjectStatus(value).includes(`${line}\n`));
});
