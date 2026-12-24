import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { fixture, pluginRoot, snapshot } from "./helpers/session-work-linkage-fixture.mjs";
import { createLodeSession, withSessionRoute } from "../scripts/lib/session/session-routing.mjs";
import { recordSessionWorkEvidence } from "../scripts/lib/session/session-work-context.mjs";
import { exportProjectBundle, inspectProjectBundle, importProjectBundle } from "../scripts/lib/storage/project-portability.mjs";
import { addMemory } from "../scripts/lib/session/bounded-memory.mjs";
import { formatExportScope } from "../scripts/lib/session/cli-presentation.mjs";
import { raiseUserDecisionRequest } from "../scripts/lib/session/user-decision-requests.mjs";
import { runCommand } from "../scripts/lode.mjs";
import { dispatch, operationCatalogTools as catalogTools } from "../scripts/mcp-server.mjs";
const sha = (raw) => crypto.createHash("sha256").update(raw).digest("hex");
test("default legacy export includes required raw proof metadata, not other Session bodies; opt-out stays partial", async (t) => {
  const f = fixture(t);
  f.save({ summary: "SELECTED_PORTABLE_EVIDENCE" });
  const other = createLodeSession({ root: f.root, purpose: "OTHER_SESSION_BODY_SENTINEL" });
  withSessionRoute(f.root, other.sessionId, () =>
    recordSessionWorkEvidence({
      root: f.root,
      input: { summary: "OTHER_SESSION_WORK_SENTINEL" },
    }),
  );
  const projectFile = path.join(f.root, ".lode/project.json"),
    project = JSON.parse(fs.readFileSync(projectFile));
  fs.writeFileSync(projectFile, JSON.stringify({ ...project, projectRoot: "C:/unverified-origin/synthetic-project" }, null, 2) + "\n");
  const mf = path.join(f.root, ".lode/generated/manifest.json"),
    generated = JSON.parse(fs.readFileSync(mf));
  generated.managed.find((entry) => entry.path === ".lode/project.json").sha256 = sha(fs.readFileSync(projectFile));
  fs.writeFileSync(mf, JSON.stringify(generated, null, 2) + "\n");
  await runCommand(["resume", f.root, "--copied-project", "verified-copy", "--session", f.session.sessionId]);
  const before = snapshot(f.root),
    destination = path.join(f.base, "full-proof");
  let notices = 0;
  const exported = f.route(() =>
    exportProjectBundle({
      root: f.root,
      destination,
      onExportScope(notice) {
        notices++;
        assert(!fs.existsSync(destination));
        assert.equal(notice.provenanceScope, "project-proof-metadata");
        assert.equal(notice.requiredProofMayMentionOtherSessions, true);
        assert.equal(notice.otherSessionBodiesIncluded, false);
        assert.equal(notice.authorityPlane, "P4");
        assert.equal(notice.persisted, false);
      },
    }),
  );
  assert.equal(notices, 1);
  assert.equal(exported.status, "exported");
  assert.equal(exported.projectAdmissionReady, true);
  const inspected = inspectProjectBundle({ bundleRoot: destination });
  assert.equal(inspected.projectAdmissionReady, true);
  assert(!Object.hasOwn(inspected.manifest, "exportScope"));
  const inventory = inspected.manifest.files.find((entry) => entry.path.includes("/copy-originals/"));
  assert(inventory);
  assert.deepEqual(fs.readFileSync(path.join(destination, "objects", inventory.sha256 + ".bin")), fs.readFileSync(path.join(f.root, inventory.path)));
  const contents = inspected.manifest.files.map((entry) => fs.readFileSync(path.join(destination, "objects", entry.sha256 + ".bin"), "utf8")).join("\n");
  assert(contents.includes(other.sessionId), "Original shared inventory retains required other-Session IDs/paths/hashes");
  assert(!contents.includes("OTHER_SESSION_BODY_SENTINEL"));
  assert(!contents.includes("OTHER_SESSION_WORK_SENTINEL"));
  assert(!inspected.manifest.files.some((entry) => entry.path.includes("/by-id/" + other.sessionId + "/")));
  const explicit = f.route(() =>
    exportProjectBundle({
      root: f.root,
      destination: path.join(f.base, "explicit-full"),
      provenanceScope: "project-proof-metadata",
    }),
  );
  assert.equal(explicit.bundleId, exported.bundleId);
  const partial = f.route(() =>
    exportProjectBundle({
      root: f.root,
      destination: path.join(f.base, "selected-only"),
      provenanceScope: "selected-only",
    }),
  );
  assert.equal(partial.status, "exported-partial-provenance");
  assert.equal(partial.projectAdmissionReady, false);
  assert.equal(inspectProjectBundle({ bundleRoot: partial.bundleRoot }).projectAdmissionReady, false);
  const fresh = path.join(f.base, "imported");
  fs.mkdirSync(fresh);
  assert.equal(importProjectBundle({ root: fresh, bundleRoot: destination, pluginRoot }).status, "imported");
  assert.deepEqual(snapshot(f.root), before);
});
test("Core, CLI and typed MCP publish scope before effects without any acknowledgement or extra tool", async (t) => {
  const f = fixture(t);
  let calls = 0;
  for (const consumer of ["core", "cli", "mcp"]) {
    const destination = path.join(f.base, consumer),
      onExportScope = (notice) => {
        calls++;
        assert(!fs.existsSync(destination));
        assert.equal(notice.provenanceScope, "project-proof-metadata");
        assert.equal(notice.otherSessionBodiesIncluded, false);
      };
    if (consumer === "core") exportProjectBundle({ root: f.root, destination, onExportScope });
    else if (consumer === "cli")
      await runCommand(["project-export", f.root, "--destination", destination], {
        onExportScope,
      });
    else {
      const response = await dispatch(
        {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name: "lode_project_bundle_export",
            arguments: { project_root: f.root, destination },
          },
        },
        { onExportScope },
      );
      assert(!response.error, JSON.stringify(response));
      assert.equal(response.result.structuredContent.exportScope.provenanceScope, "project-proof-metadata");
    }
  }
  assert.equal(calls, 3);
  const denied = Object.assign(Error("Synthetic notice delivery failed"), {
      code: "SYNTHETIC_NOTICE_FAILED",
    }),
    destination = path.join(f.base, "not-created");
  assert.throws(
    () =>
      exportProjectBundle({
        root: f.root,
        destination,
        onExportScope() {
          throw denied;
        },
      }),
    (error) => error === denied,
  );
  assert(!fs.existsSync(destination));
  const raw = exportProjectBundle({
    root: f.root,
    destination: path.join(f.base, "raw-api-without-observer"),
  });
  assert.equal(raw.status, "exported");
  const tool = catalogTools.find((tool) => tool.name === "lode_project_bundle_export");
  assert.equal(tool.inputSchema.properties.provenance_scope.default, "project-proof-metadata");
});
const wireScript = String.raw`
import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';import {pathToFileURL} from 'node:url';
const root=process.env.LODE_TEST_EXPORT_ROOT,destination=process.env.LODE_TEST_EXPORT_DEST,plugin=process.env.LODE_TEST_EXPORT_PLUGIN,mode=process.env.LODE_TEST_EXPORT_MODE;
let scope=false;const realWrite=fs.writeSync,realMkdir=fs.mkdirSync;
fs.writeSync=function(fd,data,...args){if(fd===2&&String(data).includes('projectExportScope')){assert(!fs.existsSync(destination));scope=true;}return realWrite.call(this,fd,data,...args);};
fs.mkdirSync=function(file,...args){if(path.resolve(file)===path.resolve(destination))assert(scope,'Scope must be emitted before the first destination effect');return realMkdir.call(this,file,...args);};
if(mode==='cli'){const {runCliMain}=await import(pathToFileURL(path.join(plugin,'scripts/lode.mjs')).href);await runCliMain(['project-export',root,'--destination',destination,'--json']);assert(scope);}
else{const {serveMcp}=await import(pathToFileURL(path.join(plugin,'scripts/mcp-server.mjs')).href);serveMcp({nativeSessionBridge:null});}
`;
for (const mode of ["cli", "mcp"])
  test(mode + " wire emits a pre-copy scope notice and keeps stdout JSON intact", async (t) => {
    const f = fixture(t),
      destination = path.join(f.base, "wire-" + mode);
    const child = spawn(process.execPath, ["--input-type=module", "-e", wireScript], {
      cwd: pluginRoot,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        ...process.env,
        LODE_TEST_EXPORT_ROOT: f.root,
        LODE_TEST_EXPORT_DEST: destination,
        LODE_TEST_EXPORT_PLUGIN: pluginRoot,
        LODE_TEST_EXPORT_MODE: mode,
        HEAD_AGENT_OPERATIONAL_STATE_ROOT: f.operational,
      },
    });
    let stdout = "",
      stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    const timer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill();
    }, 20000);
    t.after(() => clearTimeout(timer));
    const closed = new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("close", (code, signal) => resolve({ code, signal }));
    });
    if (mode === "mcp")
      child.stdin.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            clientInfo: { name: "synthetic-export-client", version: "1" },
            capabilities: {},
            protocolVersion: "2024-11-05",
          },
        }) +
          "\n" +
          JSON.stringify({
            jsonrpc: "2.0",
            id: 2,
            method: "tools/call",
            params: {
              name: "lode_project_bundle_export",
              arguments: { project_root: f.root, destination },
            },
          }) +
          "\n",
      );
    else child.stdin.end();
    const exit = await closed;
    assert.equal(exit.code, 0, stderr + "\n" + stdout);
    assert.equal(exit.signal, null);
    const notice = stderr
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line))
      .find((value) => value.projectExportScope);
    assert.equal(notice.projectExportScope.provenanceScope, "project-proof-metadata");
    const value =
      mode === "cli"
        ? JSON.parse(stdout)
        : stdout
            .trim()
            .split(/\r?\n/)
            .map((line) => JSON.parse(line))
            .find((value) => value.id === 2).result.structuredContent;
    assert.equal(value.status, "exported");
    assert.equal(value.exportScope.otherSessionBodiesIncluded, false);
    assert(fs.existsSync(path.join(destination, "manifest.json")));
  });

test("the plain command line names before the copy what travels and what stays behind", (t) => {
  const f = fixture(t),
    digest = sha("never retained");
  fs.mkdirSync(path.join(f.root, "src"), { recursive: true });
  fs.writeFileSync(path.join(f.root, "src/lost.js"), "never retained");
  f.save({ summary: "Cites a source", references: [{ path: "src/lost.js", digest, kind: "source" }] });
  const { request } = f.route(() => raiseUserDecisionRequest({ root: f.root, input: { question: "QUESTION_TEXT_SENTINEL" } }));
  f.route(() => addMemory({ root: f.root, text: "MEMORY_TEXT_SENTINEL", basis: "test", environment: {} }));
  const run = (name, ...more) =>
    spawnSync(
      process.execPath,
      [
        path.join(pluginRoot, "scripts/lode.mjs"),
        "project-export",
        f.root,
        "--destination",
        path.join(f.base, name),
        "--session",
        f.session.sessionId,
        ...more,
      ],
      { encoding: "utf8", windowsHide: true, env: { ...process.env, LODE_AGENT_MEMORY: "all", HEAD_AGENT_OPERATIONAL_STATE_ROOT: f.operational } },
    );
  const plain = run("plain");
  assert.equal(plain.status, 0, plain.stderr + plain.stdout);
  const lines = plain.stderr.trimEnd().split("\n");
  assert(lines.includes(`Request: ${request.requestId}.`), plain.stderr);
  assert.match(plain.stderr, /^Before export: these requests travel whole.*hold the user's later words\.$/m, "the notice is not cut short");
  assert(lines.includes(`Memory that travels: .lode/sessions/by-id/${f.session.sessionId}/memory.md.`), plain.stderr);
  assert(lines.includes("Cited originals that stay behind: 1 of 1."), plain.stderr);
  assert.match(plain.stderr, /^- src\/lost\.js \([A-Z_]+\)$/m);
  assert.doesNotMatch(plain.stderr, /SENTINEL/);
  assert.equal(run("plain").status, 0, "the same export again finds its own bundle");
  const occupied = path.join(f.base, "occupied");
  fs.mkdirSync(occupied);
  fs.writeFileSync(path.join(occupied, "mine.txt"), "mine");
  assert.match(run("occupied").stderr, /Request: /, "the notice comes before the destination is looked at");
  assert.deepEqual(fs.readdirSync(occupied), ["mine.txt"]);
  assert.match(run("refs", "--sources", "refs-only").stderr, /^Cited originals: their contents stay behind, as asked\. References that travel: 1\.$/m);
});
test("the plain notice stays short with many originals or requests and says nothing about what is not there", (t) => {
  const f = fixture(t);
  let scope;
  f.route(() =>
    exportProjectBundle({ root: f.root, destination: path.join(f.base, "empty"), environment: {}, onExportScope: (notice) => void (scope = notice) }),
  );
  assert.equal(formatExportScope(scope), `${scope.message}\n${scope.sourceNotice}\n`);
  const references = Array.from({ length: 25 }, (_, index) => ({
    path: `src/${index}\u001b[2J.js`,
    status: "retained-original-unavailable",
    reasonCode: "GONE",
  }));
  assert.equal(
    formatExportScope({ ...scope, retainedSourceOriginals: { ...scope.retainedSourceOriginals, mode: "refs-only" } }),
    formatExportScope(scope),
    "refs-only with no reference has nothing to add",
  );
  const requestIds = Array.from({ length: 23 }, (_, index) => `request-${index}`),
    text = formatExportScope({
      ...scope,
      retainedSourceOriginals: { ...scope.retainedSourceOriginals, references },
      userDecisionsIncluded: { notice: "NOTICE", requestIds },
    });
  assert(text.endsWith(`\nNOTICE\nRequests: ${requestIds.slice(0, 20).join(", ")} and 3 more; --json names them all.\n`), text);
  assert.equal(text.match(/\(GONE\)/g).length, 20);
  assert.match(text, /^- and 5 more; --json names them all\.$/m);
  assert(!text.includes("\u001b"));
});
