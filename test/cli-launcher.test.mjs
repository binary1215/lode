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
  marketplace = path.join(base, "marketplace copy");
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
});
after(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));

async function mcp(pluginRoot, env, calls) {
  const child = spawn(process.execPath, [path.join(pluginRoot, "scripts/mcp-server.mjs")], {
    cwd: empty,
    env,
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"],
  });
  child.stderr.resume();
  const closed = new Promise((resolve) => child.once("close", resolve));
  const answers = readline.createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const ask = async (id, method, params) => {
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    for (;;) {
      const { value, done } = await answers.next();
      assert.equal(done, false, "The MCP server closed before it answered.");
      const answer = JSON.parse(value);
      if (answer.id === id) return answer;
    }
  };
  try {
    await ask(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "synthetic", version: "0" } });
    const out = [];
    for (const [name, args] of calls) out.push(await ask(out.length + 2, "tools/call", { name, arguments: args }));
    return out;
  } finally {
    child.stdin.end();
    await closed;
  }
}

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
  assert.equal(unescaped, `${prefix} product-graph-build ${shellArgument(project)}`);
  assert(shown.refusal.includes(`${prefix} init <project>`), shown.refusal);
  assert(shown.doctor.includes(`Command: ${prefix} init <project> --runtime <runtimes>`), shown.doctor);
  // A person reads the short name, and where it is no command, one unbroken line says what to type.
  assert(shown.cliRefusal.replace(/\s*\n\s*\|\s*/g, " ").includes("lode-agent init <project>"), shown.cliRefusal);
  assert.deepEqual(
    shown.cliRefusal.match(/^Command: .*$/gm),
    prefix === "lode-agent" ? null : [`Command: lode-agent is not installed as a command here; type ${prefix} in its place.`],
  );
}

test("a marketplace copy hands out node with its own folder, and that command runs", async () => {
  const env = withPath();
  const prefix = `node "${path.join(marketplace, "scripts", "lode.mjs").replaceAll("\\", "/")}"`;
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
  assert.match(stdout, /^Command: node "/m);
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
  const other = path.join(base, "other commands");
  fs.mkdirSync(other);
  fs.writeFileSync(path.join(other, process.platform === "win32" ? "lode-agent.cmd" : "lode-agent"), "");
  assert.equal(asked({ PATH: [other, binDirectory].join(path.delimiter) }), false, "another lode-agent comes first");
  assert.equal(asked({ PATH: [binDirectory, other].join(path.delimiter) }), true);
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

test("an older release keeps its own entry after an upgrade and gets lode-agent back after a rollback", () => {
  const nextSource = path.join(base, "next source");
  stageDistributionRelease({ sourceRoot: source, destinationRoot: nextSource });
  for (const file of ["package.json", ".codex-plugin/plugin.json"]) {
    const target = path.join(nextSource, file);
    fs.writeFileSync(target, JSON.stringify({ ...JSON.parse(fs.readFileSync(target, "utf8")), version: `${version}+next` }));
  }
  const next = path.join(installRoot, "releases", installDistribution({ sourceRoot: nextSource, installRoot, binDirectory }).releaseId);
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
  assert.equal(text.match(/^Command: lode-agent is not installed as a command here; type node ".*lode\.mjs" in its place\.$/gm).length, 1);
});
