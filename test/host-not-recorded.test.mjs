// A conversation whose Host is not one the Project was set up for: status says so
// in one sentence, and says nothing else than before for any other Host. One
// step adds the Host to the Project's list.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { sha256Hex } from "../scripts/lib/core/digest.mjs";
import { hostNotRecordedText } from "../scripts/lib/core/refusal-text.mjs";
import { buildRuntimeInvocationAuthorization } from "../scripts/lib/runtime/runtime-invocation-lifecycle.mjs";
import { convergeProjectInstallation, initializeProject, inspectProject } from "../scripts/lib/session/lode-core.mjs";
import { formatCliResult } from "../scripts/lib/session/cli-presentation.mjs";
import { inspectConversationalOnboarding } from "../scripts/lib/session/onboarding-conversation.mjs";
import { initializeOrResumeProject, inspectProjectExperience } from "../scripts/lib/session/project-bootstrap.mjs";
import { createNativeSessionHostBridge } from "../scripts/lib/session/session-native-host.mjs";
import { runCommand } from "../scripts/lode.mjs";
import { createLodeSession, withSessionRoute } from "../scripts/lib/session/session-routing.mjs";
import { exportProjectBundle, importProjectBundle } from "../scripts/lib/storage/project-portability.mjs";
import { resolveProjectStorage } from "../scripts/lib/storage/project-storage-format.mjs";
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
    assert(hostSetup.summary.includes(`resume the Project with --add-runtime ${host} (MCP add_runtime)`), "the step is named");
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

test("the sentence exists only for the Hosts the server recognises", () => {
  for (const host of ["claude", "codex"]) {
    assert.match(hostNotRecordedText(["opencode"], host), /work is not blocked/);
    assert.equal(hostNotRecordedText([host], host), null);
  }
  for (const host of [null, undefined, "", "opencode", "cursor", "toString"]) assert.equal(hostNotRecordedText(["gemini"], host), null);
});

const ALL = ["claude", "codex", "opencode"];
const ROOT_FILES = { claude: ["CLAUDE.md", ".mcp.json"], codex: ["AGENTS.md"], opencode: ["opencode.json"] };
const add = (root, addRuntime, options = {}) => initializeOrResumeProject({ root, pluginRoot, addRuntime, ...options });
const projectJson = (root) => JSON.parse(fs.readFileSync(path.join(root, ".lode/project.json"), "utf8"));
// Every file of the folder with its bytes; the graph index is a rebuildable note, not part of the step.
function files(root) {
  const found = {};
  for (const entry of fs.readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath, entry.name);
    found[path.relative(root, file).replaceAll("\\", "/")] = fs.readFileSync(file, "utf8");
  }
  return found;
}
const changed = (before, after) => [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((name) => before[name] !== after[name]).sort();

for (const host of ALL)
  for (const writeRootInstructionFiles of [false, true])
    test(`adding ${host}${writeRootInstructionFiles ? " with root instruction files" : ""} records what init records and writes nothing else`, async (t) => {
      const recorded = ALL.filter((name) => name !== host && name !== "claude").slice(0, 1),
        root = project(t, recorded),
        options = { writeRootInstructionFiles };
      if (writeRootInstructionFiles) await initializeOrResumeProject({ root, pluginRoot, ...options });
      const before = files(root),
        previous = projectJson(root),
        result = await add(root, host, options);
      assert.deepEqual(result.runtimeAddition, { runtime: host, status: "added", runtimes: [...recorded, host].sort() });
      assert.equal(result.status, "core_ready");
      const created = host === "claude" && !writeRootInstructionFiles ? [".mcp.json"] : writeRootInstructionFiles ? ROOT_FILES[host] : [];
      assert.deepEqual(changed(before, files(root)), [".lode/generated/manifest.json", ".lode/project.json", ...created].sort());
      // The same record as a Project set up for both Hosts from the start.
      const both = fs.realpathSync(fs.mkdtempSync(path.join(pluginRoot, ".qa-host-both-")));
      t.after(() => fs.rmSync(both, { recursive: true, force: true }));
      initializeProject({ root: both, pluginRoot, runtimes: [...recorded, host], writeRootInstructionFiles });
      const current = projectJson(root);
      assert.deepEqual([current.runtimes, current.integrations], [projectJson(both).runtimes, projectJson(both).integrations]);
      const { runtimes, integrations, ...rest } = current,
        { runtimes: oldRuntimes, integrations: oldIntegrations, ...oldRest } = previous;
      assert.deepEqual([rest, integrations[recorded[0]], oldRuntimes], [oldRest, oldIntegrations[recorded[0]], recorded]);
      assert.equal(inspectProject(root).status, "ready");
      assert.match(formatCliResult("resume", result), /^Host added: .+\. This Project is now set up for .+ and .+\.$/m);
      // The sentence goes away, and naming the Host again changes nothing.
      if (host !== "opencode") assert(!Object.hasOwn(await inspectProjectExperience({ root, hostRuntime: host }), "hostSetup"));
      const settled = files(root),
        again = await add(root, host.toUpperCase(), options);
      assert.deepEqual([again.runtimeAddition.status, again.installationAction], ["already-listed", "current"]);
      assert.deepEqual(changed(settled, files(root)), []);
      assert.match(formatCliResult("resume", again), /was already on this Project's Host list; no Host was added\./);
    });

test("adding a Host never changes a root file that is there", async (t) => {
  for (const host of ALL) {
    const root = project(t, [host === "codex" ? "opencode" : "codex"]);
    for (const name of ROOT_FILES[host]) fs.writeFileSync(path.join(root, name), `mine: ${name}\n`);
    const result = await add(root, host, { writeRootInstructionFiles: true });
    for (const name of ROOT_FILES[host]) assert.equal(fs.readFileSync(path.join(root, name), "utf8"), `mine: ${name}\n`);
    assert.equal(result.project.integrations[host].status, "manual");
    assert(!files(root)[".lode/generated/manifest.json"].includes(`"${ROOT_FILES[host][0]}"`), "the file stays the user's");
  }
});

test("an added Host is used as one that was there from the start", async (t) => {
  const root = project(t, ["codex"]),
    worker = () => buildRuntimeInvocationAuthorization({ root, runtime: "claude" });
  assert.throws(worker, { code: "RUNTIME_NOT_ENABLED_FOR_PROJECT" });
  await add(root, "claude");
  assert.throws(worker, (error) => error.code !== "RUNTIME_NOT_ENABLED_FOR_PROJECT");
  // The extended list is the recorded one now, for resume and in another folder.
  assert.equal((await initializeOrResumeProject({ root, pluginRoot, runtimes: ["codex", "claude"] })).installationAction, "current");
  await assert.rejects(initializeOrResumeProject({ root, pluginRoot, runtimes: ["codex"] }), (error) => {
    assert.equal(error.code, "PROJECT_RUNTIME_MISMATCH");
    assert.match(error.message, /--add-runtime <host>, MCP add_runtime/);
    return true;
  });
});

// The records that prove where a Project comes from do not fix its Hosts or its
// root files. Everything else in project.json is still compared with them.
test("a moved, copied or imported Project takes a Host and stays readable", async (t) => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(pluginRoot, ".qa-host-move-")));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const at = (name) => path.join(base, name),
    start = (name) => {
      fs.mkdirSync(at(name));
      initializeProject({ root: at(name), pluginRoot, runtimes: ["codex"], writeRootInstructionFiles: false });
      return at(name);
    },
    // Writes project.json by hand and records its new digest.
    rewrite = (root, change) => {
      const file = path.join(root, ".lode/project.json"),
        manifestFile = path.join(root, ".lode/generated/manifest.json"),
        manifest = JSON.parse(fs.readFileSync(manifestFile, "utf8"));
      fs.writeFileSync(file, `${JSON.stringify({ ...projectJson(root), ...change }, null, 2)}\n`);
      manifest.managed.find((entry) => entry.path === ".lode/project.json").sha256 = sha256Hex(fs.readFileSync(file));
      fs.writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`);
    },
    ready = async (root, runtimes) => {
      const { status, project } = await inspectProjectExperience({ root });
      assert.deepEqual([status, project.runtimes], ["core_ready", runtimes]);
    };

  const moved = at("moved");
  fs.renameSync(start("here"), moved);
  const added = await add(moved, "claude");
  assert.deepEqual([added.projectLocation.status, added.runtimeAddition.status], ["relocated", "added"], "in the call that adopts the folder");
  await initializeOrResumeProject({ root: moved, pluginRoot, writeRootInstructionFiles: true });
  await ready(moved, ["claude", "codex"]);
  assert.equal((await add(moved, "opencode")).runtimeAddition.status, "added");
  const again = at("moved-again");
  fs.renameSync(moved, again);
  assert.equal((await initializeOrResumeProject({ root: again, pluginRoot })).projectLocation.status, "relocated");
  await ready(again, ["claude", "codex", "opencode"]);

  // A copy whose origin cannot be proved, adopted by the user's choice.
  const source = start("source"),
    copied = at("copied");
  rewrite(source, { projectRoot: path.join(base, "elsewhere") });
  fs.renameSync(source, copied);
  const adopted = await add(copied, "claude", { copiedProject: "verified-copy" });
  assert.deepEqual([adopted.projectLocation.status, adopted.runtimeAddition.status], ["verified-copy-adopted", "added"]);
  await ready(copied, ["claude", "codex"]);

  const origin = start("origin"),
    { sessionId } = createLodeSession({ root: origin, purpose: "Carried" }),
    { bundleRoot } = withSessionRoute(origin, sessionId, () => exportProjectBundle({ root: origin, destination: at("bundle"), environment: {} })),
    imported = at("imported");
  fs.mkdirSync(imported);
  importProjectBundle({ root: imported, bundleRoot, pluginRoot, environment: {} });
  await withSessionRoute(imported, sessionId, async () => {
    assert.equal((await add(imported, "claude")).runtimeAddition.status, "added");
    await ready(imported, ["claude", "codex"]);
  });

  for (const [root, code] of [
    [again, "PROJECT_LOCATION_IDENTITY_MISMATCH"],
    [copied, "PROJECT_COPY_ADMISSION_INVALID"],
    [imported, "PROJECT_PORTABLE_ADMISSION_INVALID"],
  ])
    for (const change of [{ createdAt: "2020-01-01T00:00:00.000Z" }, { authority: { lode: "everything", user: "nothing" } }, { another: "field" }]) {
      const kept = projectJson(root);
      rewrite(root, change);
      assert.throws(() => resolveProjectStorage(root), { code }, `${path.basename(root)}: ${Object.keys(change)}`);
      rewrite(root, { another: undefined, ...kept });
      assert.doesNotThrow(() => resolveProjectStorage(root));
    }
});

test("an imported Project without Product resumes and takes a Host like any other", async (t) => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(pluginRoot, ".qa-host-import-")));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const [origin, imported] = ["origin", "imported"].map((name) => path.join(base, name));
  for (const folder of [origin, imported]) fs.mkdirSync(folder);
  await runCommand(["init", origin, "--runtime", "codex"]);
  const { bundleRoot } = await runCommand(["project-export", origin, "--destination", path.join(base, "bundle")]);
  await runCommand(["project-import", imported, "--bundle", bundleRoot]);
  const about = ({ status, readiness, nextAction }) => ({ status, product: readiness.product, nextAction }),
    never = about(await runCommand(["status", origin])),
    tool = async (more = {}) => {
      const params = { name: "lode_project_initialize_or_resume", arguments: { project_root: imported, ...more } },
        { result, error } = await dispatch({ jsonrpc: "2.0", id: 1, method: "tools/call", params });
      assert.equal(error, undefined);
      return result.structuredContent;
    };
  assert.equal(never.status, "core_ready");
  const answers = {
    status: await runCommand(["status", imported]),
    resume: await runCommand(["resume", imported]),
    "resume by the tool": await tool(),
    added: await runCommand(["resume", imported, "--add-runtime", "claude"]),
    "added by the tool": await tool({ add_runtime: "opencode" }),
    again: await runCommand(["resume", imported, "--add-runtime", "claude"]),
  };
  for (const [name, answer] of Object.entries(answers)) assert.deepEqual(about(answer), never, name);
  assert.deepEqual(
    ["added", "added by the tool", "again"].map((name) => answers[name].runtimeAddition.status),
    ["added", "added", "already-listed"],
  );
  assert.deepEqual(projectJson(imported).runtimes, ["claude", "codex", "opencode"]);
  assert(!fs.existsSync(path.join(imported, ".lode/onboarding")), "resume starts no Product onboarding");
  assert.equal((await inspectConversationalOnboarding({ root: imported })).nextAction, (await inspectConversationalOnboarding({ root: origin })).nextAction);
});

test("what could fail after the Host was added is refused or read before", async (t) => {
  const root = project(t, ["codex"]),
    before = files(root),
    refused = async (options, code) => {
      await assert.rejects(add(root, "claude", options), { code });
      assert.deepEqual(changed(before, files(root)), []);
    };
  await refused({ profile: "product" }, "PROJECT_RUNTIME_ADDITION_SEPARATE");
  await refused({ instructionIntegration: "link" }, "PROJECT_RUNTIME_ADDITION_SEPARATE");
  // The files for the answer cannot be read.
  const model = path.join(root, ".lode/context/product-model.json"),
    read = fs.readFileSync;
  t.mock.method(fs, "readFileSync", (file, ...rest) => {
    if (path.resolve(String(file)) === model) throw Object.assign(new Error("synthetic"), { code: "EIO" });
    return read(file, ...rest);
  });
  await assert.rejects(add(root, "claude"), { code: "EIO" });
  t.mock.restoreAll();
  assert.deepEqual(changed(before, files(root)), []);
});

// A record that is damaged is known before the write; a read that fails only
// afterwards leaves the Host added, and the answer says both.
test("an addition is refused with nothing written, or answers that the Host was added", async (t) => {
  const root = project(t, ["codex"]),
    directory = path.join(root, ".lode/project-direction"),
    before = files(root);
  fs.mkdirSync(directory);
  fs.writeFileSync(path.join(directory, "current.json"), "{");
  const damaged = files(root);
  for (let turn = 0; turn < 2; turn += 1) await assert.rejects(add(root, "claude"), { code: "INVALID_PROJECT_DIRECTION" });
  assert.deepEqual(changed(damaged, files(root)), []);
  fs.rmSync(directory, { recursive: true });
  // After the first change to the Project's records, the first and the last read of
  // each file fail once. The run with nothing failing lists those reads.
  const read = fs.readFileSync,
    put = fs.renameSync,
    projectFile = path.join(root, ".lode/project.json"),
    outcomes = { refused: 0, added: 0, unread: 0 };
  const turns = [-1];
  for (const failing of turns) {
    const seen = [];
    let written = false;
    t.mock.method(fs, "renameSync", (from, to) => {
      put(from, to);
      if (path.resolve(String(to)) === projectFile) written = true;
    });
    t.mock.method(fs, "readFileSync", (file, ...rest) => {
      if (written && String(file).startsWith(path.join(root, ".lode")) && seen.push(String(file)) - 1 === failing)
        throw Object.assign(new Error("synthetic"), { code: "EIO" });
      return read(file, ...rest);
    });
    const result = await add(root, "claude").catch((error) => error);
    t.mock.restoreAll();
    if (failing < 0) turns.push(...new Set([...new Set(seen)].flatMap((file) => [seen.indexOf(file), seen.lastIndexOf(file)])));
    if (result instanceof Error) {
      assert.deepEqual(changed(before, files(root)), [], `read ${failing}: ${result.message}`);
      outcomes.refused += 1;
      continue;
    }
    assert.deepEqual(result.runtimeAddition, { runtime: "claude", status: "added", runtimes: ["claude", "codex"] });
    assert.deepEqual(projectJson(root).runtimes, ["claude", "codex"]);
    assert.equal(inspectProject(root).status, "ready");
    outcomes.added += 1;
    if (result.unread) {
      outcomes.unread += 1;
      const text = formatCliResult("resume", result);
      assert.match(text, /^Host added: Claude Code\./m);
      assert.match(text, /do not add it again\. Read the Project status: it could not be read after the change/);
    }
    for (const name of Object.keys(files(root))) if (!Object.hasOwn(before, name)) fs.rmSync(path.join(root, name));
    for (const [name, bytes] of Object.entries(before)) fs.writeFileSync(path.join(root, name), bytes, "latin1");
    assert.deepEqual(changed(before, files(root)), []);
  }
  for (const [name, count] of Object.entries(outcomes)) assert(count > 0, `${name}: ${JSON.stringify(outcomes)}`);
});

// By reader: whatever this function reads after the first change cannot be read.
// A reader with an answer of its own says it there; a missing index is only a cache.
for (const [reader, expected, named, code = "EIO"] of [
  ["convergeProjectInstallation", "refused"],
  ["noteProjectGraphChange", "complete"],
  ["readProjectDirectionView", "unread", (result) => result.unread.reasonCode === "INVALID_PROJECT_DIRECTION"],
  // An error without a code of its own.
  ["inspectOptionalOnboarding", "unread", (result) => result.unread.reasonCode === "PROJECT_STATUS_UNAVAILABLE", null],
  ["inspectStorageReaderCompatibility", "complete", (result) => result.readiness.storage.layers.every((layer) => layer.reasonCode === "EIO")],
  ["inspectRecoveryCheckpointDiagnosis", "complete", (result) => result.readiness.recovery.reasonCode === "EIO"],
  ["opencodeConnection", "complete", (result) => result.opencodeConnection.reasonCode === "EIO"],
])
  test(`adding a Host when ${reader} cannot read afterwards is ${expected}`, async (t) => {
    const root = project(t, ["codex"]),
      direction = { goal: "g", constraints: [], decisions: [], cancelledActions: [] },
      params = { name: "lode_project_direction_update", arguments: { project_root: root, direction } };
    assert.equal((await dispatch({ jsonrpc: "2.0", id: 1, method: "tools/call", params })).error, undefined);
    await runCommand(["checkpoint", root, "--summary", "s", "--next", "n"]);
    fs.writeFileSync(path.join(root, "opencode.json"), "{}\n");
    fs.rmSync(path.join(root, ".lode/graph-discovery/index.json"), { force: true });
    const before = files(root),
      depth = Error.stackTraceLimit,
      put = fs.renameSync;
    let written = false,
      failed = 0;
    t.after(() => (Error.stackTraceLimit = depth));
    Error.stackTraceLimit = 100;
    t.mock.method(fs, "renameSync", (from, to) => {
      put(from, to);
      if (path.resolve(String(to)) === path.join(root, ".lode/project.json")) written = true;
    });
    for (const name of ["readFileSync", "lstatSync", "readdirSync", "openSync"]) {
      const real = fs[name];
      t.mock.method(fs, name, (file, ...rest) => {
        // While a refused addition is taken back, the files can be read again.
        if (written && !(expected === "refused" && failed) && new Error().stack.includes(` ${reader} `)) {
          failed += 1;
          throw Object.assign(new Error("synthetic"), code && { code });
        }
        return real(file, ...rest);
      });
    }
    const result = await add(root, "opencode").catch((error) => error);
    t.mock.restoreAll();
    Error.stackTraceLimit = depth;
    assert(failed > 0, "the reader was reached after the first change");
    if (expected === "refused") {
      assert(result instanceof Error);
      assert.deepEqual(changed(before, files(root)), []);
      return;
    }
    assert(!(result instanceof Error), result.stack);
    assert.deepEqual([result.runtimeAddition.status, projectJson(root).runtimes], ["added", ["codex", "opencode"]]);
    if (named) assert(named(result), "what could not be read is named");
    assert.equal(Object.hasOwn(result, "unread"), expected === "unread");
  });

test("an answer that ends before the addition says that no Host was added", async (t) => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(pluginRoot, ".qa-host-session-")));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const [from, root] = [path.join(base, "before"), path.join(base, "moved")];
  fs.mkdirSync(from);
  initializeProject({ root: from, pluginRoot, runtimes: ["codex"], writeRootInstructionFiles: false });
  fs.renameSync(from, root);
  const resolveContext = async () => {
      throw Object.assign(new Error("synthetic"), { code: "SESSION_CONTEXT_UNAVAILABLE" });
    },
    result = await add(root, "claude", { projectSessionRoute: { resolveContext } });
  assert.deepEqual([result.status, result.projectLocation.status], ["session_selection_unresolved", "relocated"]);
  assert.deepEqual(result.runtimeAddition, { runtime: "claude", status: "not-added" });
  assert.deepEqual(projectJson(root).runtimes, ["codex"]);
  assert.match(formatCliResult("resume", result), /^Host not added: Claude Code\. .*then add the Host again\.$/m);
});

test("a refusal after the call adopted a moved folder says that the folder was adopted", async (t) => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(pluginRoot, ".qa-host-adopted-")));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const move = (name) => {
      const [from, to] = [path.join(base, `${name}-before`), path.join(base, name)];
      fs.mkdirSync(from);
      initializeProject({ root: from, pluginRoot, runtimes: ["codex"], writeRootInstructionFiles: false });
      fs.writeFileSync(path.join(from, ".lode/context/product-model.json"), "{");
      fs.renameSync(from, to);
      return to;
    },
    adopted = /Before this, the call adopted this folder for the Project, and that stays\.$/,
    byCli = (root, ...rest) => runCommand(["resume", root, ...rest]).catch((error) => error),
    byTool = async (root, more) => {
      const params = { name: "lode_project_initialize_or_resume", arguments: { project_root: root, ...more } };
      return (await dispatch({ jsonrpc: "2.0", id: 1, method: "tools/call", params })).error;
    };
  for (const [name, refused] of [
    ["cli", (root) => byCli(root, "--profile", "product")],
    ["tool", (root) => byTool(root, { profile: "product" })],
  ]) {
    const root = move(name),
      first = (await refused(root)).message;
    assert.match(first, adopted);
    assert.equal(projectJson(root).projectRoot, root);
    const second = (await refused(root)).message;
    assert.doesNotMatch(second, adopted, "nothing was adopted in this call");
    assert(first.startsWith(second), "the reason itself is unchanged");
  }
  // What the arguments and the recorded Hosts decide is refused before the folder is adopted.
  const untouched = move("untouched"),
    before = files(untouched);
  for (const [code, more, ...rest] of [
    ["PROJECT_RUNTIME_ADDITION_SEPARATE", { add_runtime: "claude", profile: "product" }, "--add-runtime", "claude", "--profile", "product"],
    ...["link", "preserve"].map((choice) => [
      "PROJECT_RUNTIME_ADDITION_SEPARATE",
      { add_runtime: "claude", instruction_integration: choice },
      ...["--add-runtime", "claude", "--instruction-integration", choice],
    ]),
    ["UNSUPPORTED_RUNTIME", { add_runtime: "cursor" }, "--add-runtime", "cursor"],
    ["PROJECT_RUNTIME_MISMATCH", { add_runtime: "claude", runtimes: ["opencode"] }, "--add-runtime", "claude", "--runtime", "opencode"],
  ])
    for (const refusal of [await byCli(untouched, ...rest), await byTool(untouched, more)]) {
      assert.equal(
        refusal.code === code || refusal.data?.reasonCode === code || refusal.data?.code === code,
        true,
        `${rest.join(" ")}: ${JSON.stringify(refusal)}`,
      );
      assert.doesNotMatch(refusal.message, adopted);
      assert.deepEqual(changed(before, files(untouched)), [], rest.join(" "));
    }
});

test("a refused or failed addition changes nothing", async (t) => {
  const root = project(t, ["codex"]),
    unchanged = async (run, expected) => {
      const before = files(root);
      await assert.rejects(run, expected);
      assert.deepEqual(changed(before, files(root)), []);
    };
  for (const value of ["gemini", "claude,opencode", "", ["claude"], true]) await unchanged(() => add(root, value), { code: "UNSUPPORTED_RUNTIME" });
  await unchanged(() => add(root, "claude", { runtimes: ["claude", "codex"] }), { code: "PROJECT_RUNTIME_MISMATCH" });
  const empty = fs.realpathSync(fs.mkdtempSync(path.join(pluginRoot, ".qa-host-empty-")));
  t.after(() => fs.rmSync(empty, { recursive: true, force: true }));
  await assert.rejects(add(empty, "claude"), { code: "NOT_INITIALIZED" });
  assert.deepEqual(fs.readdirSync(empty), []);
  // The manifest cannot be written: what was written before it is taken back.
  // Lode's own ignore file is missing: a failed addition does not create it either.
  fs.rmSync(path.join(root, ".lode/.gitignore"));
  const write = fs.renameSync,
    manifest = path.join(root, ".lode/generated/manifest.json");
  let failed = false;
  t.mock.method(fs, "renameSync", (from, to) => {
    if (!failed && path.resolve(String(to)) === manifest) {
      failed = true;
      throw Object.assign(new Error("synthetic"), { code: "EIO" });
    }
    return write(from, to);
  });
  await unchanged(() => add(root, "claude"), { code: "EIO" });
  t.mock.restoreAll();
  assert(failed);
  fs.appendFileSync(path.join(root, ".lode/generated/lode-instructions.md"), "x");
  await unchanged(() => add(root, "claude"), { code: "PROJECT_NOT_READY" });
});

test("the MCP input and the command line option add a Host alike", async (t) => {
  const answers = [];
  for (const run of [
    async (root) => {
      const response = await dispatch({
        id: 1,
        method: "tools/call",
        params: { name: "lode_project_initialize_or_resume", arguments: { project_root: root, add_runtime: "claude" } },
      });
      assert.equal(response.error, undefined, response.error?.message);
      assert.match(response.result.content[0].text, /^Host added: Claude Code\./m);
      return response.result.structuredContent;
    },
    (root) => runCommand(["resume", root, "--add-runtime", "claude"]),
  ]) {
    const root = project(t, ["codex"]);
    const result = await run(root);
    answers.push([result.runtimeAddition, projectJson(root).runtimes]);
  }
  assert.deepEqual(answers[0], [{ runtime: "claude", status: "added", runtimes: ["claude", "codex"] }, ["claude", "codex"]]);
  assert.deepEqual(answers[1], answers[0]);
  const root = project(t, ["codex"]),
    before = files(root);
  await assert.rejects(runCommand(["resume", root, "--add-runtime", "claude,opencode"]), { code: "UNSUPPORTED_RUNTIME" });
  const refused = await dispatch({
    id: 1,
    method: "tools/call",
    params: { name: "lode_project_initialize_or_resume", arguments: { project_root: root, add_runtime: "gemini" } },
  });
  assert.ok(refused.error);
  assert.deepEqual(changed(before, files(root)), []);
});
