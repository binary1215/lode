// A command that Lode hands out runs in the installation that printed it: the
// `lode-agent` command after a script installation, node with the plugin folder
// everywhere else. Installations here are built in a temporary folder.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import test, { after, before } from "node:test";
import { pathToFileURL } from "node:url";
import { installDistribution, rollbackDistribution, stageDistributionRelease } from "../scripts/lib/distribution/distribution-lifecycle.mjs";
import { launcherStartsThisCopy, shellArgument } from "../scripts/lib/core/cli-launcher.mjs";

const source = path.resolve(import.meta.dirname, "..");
const version = JSON.parse(fs.readFileSync(path.join(source, "package.json"), "utf8")).version;
let base, installRoot, binDirectory, release, marketplace, head, empty, project;
const withPath = (...folders) => ({
  ...process.env,
  PATH: [...folders, process.env.PATH].join(path.delimiter),
  LODE_PLUGIN_ROOT: undefined,
  HEAD_PLUGIN_ROOT: undefined,
});

before(() => {
  base = fs.realpathSync(fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "lode cli launcher ")));
  installRoot = path.join(base, "install root");
  binDirectory = path.join(base, "command folder");
  release = path.join(installRoot, "releases", installDistribution({ sourceRoot: source, installRoot, binDirectory }).releaseId);
  // As long as a real marketplace cache folder, or longer: a printed command must survive every text limit.
  marketplace = path.join(base, "marketplace copy", "plugins", "cache", "a marketplace with a long name", "lode-agent-core", version);
  stageDistributionRelease({ sourceRoot: source, destinationRoot: marketplace });
  head = path.join(base, "head copy");
  stageDistributionRelease({ sourceRoot: source, destinationRoot: head, artifactIdentity: "head" });
  empty = path.join(base, "no project");
  project = path.join(base, "a project");
  for (const folder of [empty, project]) fs.mkdirSync(folder);
  const made = spawnSync(process.execPath, [path.join(marketplace, "scripts/lode.mjs"), "init", project, "--runtime", "codex"], {
    encoding: "utf8",
    env: withPath(),
    windowsHide: true,
  });
  assert.equal(made.status, 0, made.stderr);
  fs.writeFileSync(path.join(project, "app.mjs"), "export const value = 1;\n");
  const indexed = spawnSync(process.execPath, [path.join(marketplace, "scripts/lode.mjs"), "world-index", project], {
    encoding: "utf8",
    env: withPath(),
    windowsHide: true,
  });
  assert.equal(indexed.status, 0, indexed.stdout + indexed.stderr);
});
after(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));

// One MCP server of a copy; `call` asks it, `close` ends it. A server that does
// not answer is stopped, which ends the wait with a named failure.
function server(pluginRoot, env) {
  const child = spawn(process.execPath, [path.join(pluginRoot, "scripts/mcp-server.mjs")], {
    cwd: empty,
    env,
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"],
  });
  child.stderr.resume();
  const closed = new Promise((resolve) => child.once("close", resolve));
  const answers = readline.createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let id = 0;
  const ask = async (method, params) => {
    const asked = ++id;
    const limit = setTimeout(() => child.kill(), 120_000);
    try {
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: asked, method, params })}\n`);
      for (;;) {
        const { value, done } = await answers.next();
        assert.equal(done, false, `The MCP server ended, or was stopped after two minutes, before it answered ${method}.`);
        const answer = JSON.parse(value);
        if (answer.id === asked) return answer;
      }
    } finally {
      clearTimeout(limit);
    }
  };
  const ready = ask("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "synthetic", version: "0" } });
  return {
    call: async (name, args) => {
      await ready;
      return ask("tools/call", { name, arguments: args });
    },
    close: async () => {
      child.stdin.end();
      await closed;
    },
  };
}
async function mcp(pluginRoot, env, calls) {
  const asked = server(pluginRoot, env);
  try {
    const out = [];
    for (const [name, args] of calls) out.push(await asked.call(name, args));
    return out;
  } finally {
    await asked.close();
  }
}
const lode = (pluginRoot, env, ...args) =>
  spawnSync(process.execPath, [path.join(pluginRoot, "scripts/lode.mjs"), ...args], { encoding: "utf8", env, cwd: empty, windowsHide: true });
const nodePrefix = (pluginRoot) => `node "${path.join(pluginRoot, "scripts", "lode.mjs").replaceAll("\\", "/")}"`;

// What a person or an agent does with a printed command: it goes to a shell.
const shell = (command, env) => spawnSync(command, { shell: true, encoding: "utf8", env, cwd: empty, windowsHide: true });

async function handedOut(pluginRoot, env, entry = "scripts/lode.mjs") {
  const [none, ready, graph, refusal] = await mcp(pluginRoot, env, [
    ["lode_project_status", { project_root: empty }],
    ["lode_project_status", { project_root: project }],
    ["lode_product_graph", { action: "query", project_root: project, question: "overview" }],
    ["lode_checkpoint_basis", { project_root: empty }],
  ]);
  const cli = (...args) => spawnSync(process.execPath, [path.join(pluginRoot, entry), ...args], { encoding: "utf8", env, cwd: empty, windowsHide: true });
  return {
    next: none.result.structuredContent.nextAction.entrypoint.cli,
    context: ready.result.structuredContent.readiness.context.entrypoint.cli,
    build: JSON.stringify(graph).match(/"buildCommand":"((?:[^"\\]|\\.)*)"/)?.[1],
    refusal: refusal.error?.message ?? JSON.stringify(refusal.result),
    doctor: cli("doctor", empty).stdout,
    cliRefusal: cli("checkpoint-basis", empty).stdout,
  };
}

function checkHandedOut(shown, prefix) {
  const unescaped = shown.build && JSON.parse(`"${shown.build}"`);
  assert.equal(shown.next, `${prefix} init <project> --runtime <runtimes>`);
  assert.equal(shown.context, `${prefix} context-prepare <project> --task <exact-task>`);
  assert.equal(unescaped, `${prefix} product-graph-build "${project.replaceAll("\\", "/")}"`);
  assert(shown.refusal.includes(`${prefix} init <project>`), shown.refusal);
  assert(shown.doctor.includes(`Command: ${prefix} init <project> --runtime <runtimes>`), shown.doctor);
  // A person reads the short name, and where it is no command, one unbroken line says what to type.
  assert(shown.cliRefusal.replace(/\s*\n\s*\|\s*/g, " ").includes("lode-agent init <project>"), shown.cliRefusal);
  assert.deepEqual(
    shown.cliRefusal.match(/^Command: .*$/gm),
    prefix === "lode-agent" ? null : [`Command: lode-agent does not start this copy of Lode here; type ${prefix} in its place.`],
  );
}

test("a marketplace copy hands out node with its own folder, and that command runs", async () => {
  const env = withPath();
  const prefix = nodePrefix(marketplace);
  checkHandedOut(await handedOut(marketplace, env), prefix);
  const ran = shell(`${prefix} --version`, env);
  assert.equal(ran.status, 0, ran.stderr);
  assert(ran.stdout.includes(version), ran.stdout);
});

test("a script installation hands out lode-agent, and that command runs", async () => {
  const env = withPath(binDirectory);
  checkHandedOut(await handedOut(release, env), "lode-agent");
  const ran = shell("lode-agent --version", env);
  assert.equal(ran.status, 0, ran.stderr);
  assert(ran.stdout.includes(version), ran.stdout);
});

test("a marketplace copy beside a script installation still hands out its own entry", async () => {
  const { stdout } = spawnSync(process.execPath, [path.join(marketplace, "scripts/lode.mjs"), "doctor", empty], {
    encoding: "utf8",
    env: withPath(binDirectory),
    windowsHide: true,
  });
  assert(stdout.includes(`Command: ${nodePrefix(marketplace)} init <project> --runtime <runtimes>\n`), stdout);
});

test("the older HEAD package names its own entry file", () => {
  const { stdout } = spawnSync(process.execPath, [path.join(head, "scripts/head.mjs"), "doctor", empty], {
    encoding: "utf8",
    env: withPath(),
    windowsHide: true,
  });
  assert(stdout.includes(`Command: node "${path.join(head, "scripts", "head.mjs").replaceAll("\\", "/")}" init <project>`), stdout);
});

test("whenever the check cannot tell, the answer is that there is no launcher", () => {
  const asked = (env, pluginRoot = release) => launcherStartsThisCopy({ pluginRoot, identity: "lode", env });
  assert.equal(asked({ PATH: binDirectory }), true);
  assert.equal(asked({ PATH: "" }), false, "the command folder is not on PATH");
  assert.equal(asked({}), false, "there is no PATH");
  assert.equal(asked({ PATH: binDirectory }, marketplace), false, "this copy is not a release of the installation");
  const first = (folder) => asked({ PATH: [folder, binDirectory].join(path.delimiter) });
  const other = path.join(base, "other commands");
  fs.mkdirSync(other);
  assert.equal(first(other), true, "a folder without the name is passed over");
  assert.equal(first(path.join(base, "no such folder")), true, "a folder that is not there is passed over");
  // Which of these a shell starts depends on the shell: Git Bash the bare name, PowerShell .ps1, cmd what PATHEXT lists.
  for (const name of ["lode-agent", "lode-agent.cmd", "lode-agent.exe", "lode-agent.ps1", "lode-agent.js", "Lode-Agent.BAT"]) {
    fs.writeFileSync(path.join(other, name), "");
    assert.equal(first(other), false, `another ${name} comes first`);
    assert.equal(asked({ PATH: [binDirectory, other].join(path.delimiter) }), true, `${name} comes later`);
    fs.rmSync(path.join(other, name));
  }
  // These name a folder only together with something this process does not know.
  for (const entry of ["", ".", "sub", `"${other}"`, "~/bin", ...(process.platform === "win32" ? ["\\bin", "/c/bin", "C:bin", "%LODE_BIN%"] : ["$HOME/bin"])])
    assert.equal(first(entry), false, `the entry ${JSON.stringify(entry)} cannot be judged`);
  const beside = path.join(binDirectory, "lode-agent.exe");
  fs.writeFileSync(beside, "");
  assert.equal(asked({ PATH: binDirectory }), false, "another file of that name lies beside the launcher");
  fs.rmSync(beside);
  // The names alone are not enough: what the installer wrote there must still be a file that starts.
  for (const name of ["lode-agent", "lode-agent.cmd"]) {
    const [file, aside] = [path.join(binDirectory, name), path.join(base, "aside")];
    fs.renameSync(file, aside);
    assert.equal(asked({ PATH: binDirectory }), false, `${name} is missing`);
    fs.mkdirSync(file);
    assert.equal(asked({ PATH: binDirectory }), false, `${name} is a folder`);
    fs.rmdirSync(file);
    fs.renameSync(aside, file);
  }
  if (process.platform !== "win32") {
    // Without an execute bit nobody may start it, root included.
    fs.chmodSync(path.join(binDirectory, "lode-agent"), 0o644);
    assert.equal(asked({ PATH: binDirectory }), false, "lode-agent may not be started");
    fs.chmodSync(path.join(binDirectory, "lode-agent"), 0o755);
  }
  const marker = path.join(binDirectory, "lode-agent-installation.json");
  const kept = fs.readFileSync(marker);
  fs.writeFileSync(marker, JSON.stringify({ ...JSON.parse(kept), installRoot: marketplace }));
  assert.equal(asked({ PATH: binDirectory }), false, "the command belongs to another installation");
  fs.writeFileSync(marker, "not JSON");
  assert.equal(asked({ PATH: binDirectory }), false, "the record cannot be read");
  fs.rmSync(marker);
  assert.equal(asked({ PATH: binDirectory }), false, "the record is missing");
  fs.writeFileSync(marker, kept);
  assert.equal(asked({ PATH: binDirectory }), true);
});

test("an answer hands out a whole command, however long the plugin folder is", async () => {
  const command = "feature-mapping-start <project>";
  assert(nodePrefix(marketplace).length > 150, "The folder is too short to test a limit.");
  const env = withPath();
  const [answer] = await mcp(marketplace, env, [["lode_feature_mapping_status", { project_root: project }]]);
  assert(answer.result.structuredContent.nextAction.includes(`${nodePrefix(marketplace)} ${command}`));
  for (const text of [answer.result.content[0].text, lode(marketplace, env, "feature-mapping-status", project).stdout]) {
    assert(text.includes(`Next: Have fresh Lode inspect the current graph, then run lode-agent ${command} with a semantic proposal.\n`), text);
    assert(text.includes(`\nCommand: lode-agent does not start this copy of Lode here; type ${nodePrefix(marketplace)} in its place.\n`), text);
  }
});

test("the id of a World status names the state, not the installation that was asked", async () => {
  const status = async (pluginRoot, env) => (await mcp(pluginRoot, env, [["lode_world_model", { project_root: project }]]))[0].result.structuredContent;
  const [copy, installed] = [await status(marketplace, withPath()), await status(release, withPath(binDirectory))];
  assert.equal(copy.fullSnapshot.localInspectionCommand, `${nodePrefix(marketplace)} world-status <project>`);
  assert.equal(installed.fullSnapshot.localInspectionCommand, "lode-agent world-status <project>");
  assert.match(copy.statusProjectionId, /^world-model-status-[a-f0-9]{24}$/);
  assert.deepEqual([copy.statusProjectionId, copy.statusProjectionHash], [installed.statusProjectionId, installed.statusProjectionHash]);
});

test("a product graph answer that names lode-agent says once what to type instead", async () => {
  const call = [["lode_product_graph", { action: "check", project_root: project }]];
  const [copy] = await mcp(marketplace, withPath(), call);
  const [text, note] = [
    copy.result.content[0].text,
    `Command: lode-agent does not start this copy of Lode here; type ${nodePrefix(marketplace)} in its place.`,
  ];
  assert(text.includes("lode-agent product-graph-"), text);
  assert.equal(text.split(note).length, 2, text);
  assert.equal(copy.result.structuredContent.launcherNote, note);
  const [installed] = await mcp(release, withPath(binDirectory), call);
  assert(installed.result.content[0].text.includes("lode-agent product-graph-"));
  assert.equal(JSON.stringify(installed.result).includes("Command: lode-agent does not start"), false);
  assert.equal(Object.hasOwn(installed.result.structuredContent, "launcherNote"), false);
});

test("the product graph commands and the help say it in the text a person reads, once, and only where it is needed", () => {
  const note = `Command: lode-agent does not start this copy of Lode here; type ${nodePrefix(marketplace)} in its place.`;
  const commands = [["product-graph-build", project], ["product-graph-check", project], ["product-graph-query", project, "gaps"], ["help"], ["help-all"]];
  for (const command of commands) {
    const read = (pluginRoot, env) => {
      const ran = lode(pluginRoot, env, ...command);
      assert.equal(ran.status, 0, ran.stdout + ran.stderr);
      assert(ran.stdout.includes("lode-agent "), ran.stdout);
      return ran.stdout.match(/^Command: .*$/gm);
    };
    assert.deepEqual(read(marketplace, withPath()), [note], command[0]);
    // Beside a script installation the name exists, and starts the other copy.
    assert.deepEqual(read(marketplace, withPath(binDirectory)), [note], command[0]);
    assert.equal(read(release, withPath(binDirectory)), null, command[0]);
  }
});

test("a folder name reaches the program as it is and never runs as a command", () => {
  const windows = process.platform === "win32";
  const echo = path.join(base, "echo.mjs");
  fs.writeFileSync(echo, "process.stdout.write(JSON.stringify(process.argv.slice(2)));\n");
  const names = [
    "plain",
    "two words",
    "$(echo ran)",
    "a`b",
    "$HOME x",
    "a'b",
    "a & b",
    "%OS% x",
    "a!b",
    ...(windows ? ["“x” y"] : ['a"b', "a'$(echo ran)", "a\\b"]),
  ];
  for (const name of names) {
    const line = `node ${shellArgument(echo)} ${shellArgument(name)}`;
    const ran = windows
      ? spawnSync(
          "powershell.exe",
          [
            "-NoProfile",
            "-NonInteractive",
            "-EncodedCommand",
            Buffer.from(`[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); ${line}`, "utf16le").toString("base64"),
          ],
          { encoding: "utf8", windowsHide: true },
        )
      : spawnSync("/bin/sh", ["-c", line], { encoding: "utf8" });
    assert.deepEqual(JSON.parse(ran.stdout), [name], `${line}\n${ran.stderr}`);
  }
  // The spelling itself, for both kinds of system.
  assert.equal(shellArgument("plain-1.0"), "plain-1.0");
  assert.equal(shellArgument("two words"), '"two words"');
  assert.equal(shellArgument("$(echo ran)"), "'$(echo ran)'");
  assert.equal(shellArgument("a'b"), `"a'b"`);
  if (!windows) assert.equal(shellArgument("a'$b"), `'a'\\''$b'`);
  // Nothing is right for these in every Windows shell, so the place is named.
  if (windows) for (const name of ["a'$(echo ran)", "$x & y", "“a” ‘b’"]) assert.equal(shellArgument(name, "<folder>"), "<folder>");
});

test("an older release keeps its own entry after an upgrade and gets lode-agent back after a rollback", async () => {
  const nextSource = path.join(base, "next source");
  stageDistributionRelease({ sourceRoot: source, destinationRoot: nextSource });
  for (const file of ["package.json", ".codex-plugin/plugin.json"]) {
    const target = path.join(nextSource, file);
    fs.writeFileSync(target, JSON.stringify({ ...JSON.parse(fs.readFileSync(target, "utf8")), version: `${version}+next` }));
  }
  // A server that already gave the short name keeps it: the name then starts the release selected since.
  const before = path.join(base, "earlier on PATH");
  fs.mkdirSync(before);
  const env = withPath(before, binDirectory);
  const running = server(release, env);
  const shown = async () => (await running.call("lode_project_status", { project_root: empty })).result.structuredContent.nextAction.entrypoint.cli;
  assert.equal(await shown(), "lode-agent init <project> --runtime <runtimes>");
  const next = path.join(installRoot, "releases", installDistribution({ sourceRoot: nextSource, installRoot, binDirectory }).releaseId);
  try {
    assert.equal(await shown(), "lode-agent init <project> --runtime <runtimes>");
    assert(shell("lode-agent --version", env).stdout.includes(`${version}+next`));
    // A limit, and stated as one: the answer is also kept when another program takes the name.
    fs.writeFileSync(path.join(before, "lode-agent"), "");
    assert.equal(await shown(), "lode-agent init <project> --runtime <runtimes>");
    fs.rmSync(path.join(before, "lode-agent"));
  } finally {
    await running.close();
  }
  const asked = (pluginRoot) => launcherStartsThisCopy({ pluginRoot, identity: "lode", env: { PATH: binDirectory } });
  assert.deepEqual([asked(release), asked(next)], [false, true]);
  rollbackDistribution({ installRoot, binDirectory });
  assert.deepEqual([asked(release), asked(next)], [true, false]);
});

test("a graph answer names the command for every node and says once what to type instead", async () => {
  const graph = await import(pathToFileURL(path.join(source, "scripts/lib/world/terminal-graph.mjs")).href);
  const nodes = ["a", "b"].map((id) => ({ nodeId: `node-${id}`, title: id }));
  const text = graph.formatTerminalGraph({ kind: "ProjectGraphDiscoveryProjection", nodes, edges: [] }, { columns: 240 });
  assert.equal(text.match(/lode-agent graph-query/g).length, 2);
  assert.equal(text.match(/^Command: lode-agent does not start this copy of Lode here; type node ".*lode\.mjs" in its place\.$/gm).length, 1);
});
