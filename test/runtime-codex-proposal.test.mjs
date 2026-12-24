import assert from "node:assert/strict";
import childProcess from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { syncBuiltinESMExports } from "node:module";
import test from "node:test";
import { initializeProject, inspectProject } from "../scripts/lib/session/lode-core.mjs";
import { buildRuntimeVersionEvidence } from "../scripts/lib/runtime/runtime-machine-execution.mjs";
import { buildRuntimeProjectBinding, buildRuntimeProtocolEvidence } from "../scripts/lib/runtime/runtime-protocol-evidence.mjs";
import { buildRuntimeInvocationAuthorization } from "../scripts/lib/runtime/runtime-invocation-lifecycle.mjs";
import { captureWorkerSourceBasis } from "../scripts/lib/worker/worker-source-basis.mjs";
import { captureWorkerWriteBasis } from "../scripts/lib/worker/worker-patch-basis.mjs";
import { prepareWorkerWorkspace } from "../scripts/lib/worker/worker-workspace.mjs";
import { workerPatchProposalExecutionBoundary, buildWorkerPatchProposalCandidate } from "../scripts/lib/worker/worker-patch-proposal.mjs";
import {
  buildCodexFreshProposalPolicyPlan,
  CODEX_PROPOSAL_NOTIFICATIONS,
  CODEX_REMOTE_CONTROL_STATUS,
} from "../scripts/lib/runtime/runtime-codex-proposal-policy.mjs";
import { buildCodexNativePrefixPolicyPlan } from "../scripts/lib/runtime/runtime-codex-prefix-policy.mjs";
import { createCodexFreshProposalFixtureCapability } from "../scripts/lib/runtime/runtime-codex-app-server-transport.mjs";
import {
  CODEX_FRESH_PROPOSAL_RESULT_SCHEMA,
  executeCodexFreshProposalInvocation,
  executeCodexNativePrefixProposalInvocation,
  extractCodexFreshProposalResult,
  assertCodexFreshProposalFeatureList,
  assertCodexFreshProposalResultBoundary,
  createCodexProposalExecutionControl,
} from "../scripts/lib/runtime/runtime-codex-proposal.mjs";
import { verifyCodexExecWireResultSchema } from "../scripts/lib/runtime/runtime-codex-exec.mjs";
import { resolveVerifiedProcessSupervisor } from "../scripts/lib/runtime/runtime-process-supervisor.mjs";
import {
  RUNTIME_OPERATIONAL_STATE_ENV,
  inspectRuntimeExecutionLease,
  verifyRuntimeInvocationNeverStarted,
} from "../scripts/lib/runtime/runtime-execution-lease.mjs";
import { readRuntimeInvocationRecord } from "../scripts/lib/runtime/runtime-invocation-record.mjs";
import { readRuntimeOutputSpool } from "../scripts/lib/runtime/runtime-output-spool.mjs";
import { supervisorFixtureRoot } from "./helpers/native-fixtures.mjs";
import { holdLoopAfterInputEnded, processEnded } from "./helpers/late-close.mjs";
import { movableClock } from "./helpers/movable-clock.mjs";

const pluginRoot = path.resolve(import.meta.dirname, "..");
const hash = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");
console.log(
  JSON.stringify({
    event: "owned-codex-fresh-proposal-tests",
    pid: process.pid,
    parentPid: process.ppid,
    command: process.execPath,
    args: process.argv.slice(1),
    cwd: process.cwd(),
    ports: [],
    actualProviderInvoked: false,
  }),
);

function schemaSpawn(_command, args) {
  const command = args.join(" ");
  const output =
    command === "--version"
      ? "codex 0.153.4\n"
      : command === "--help"
        ? "exec\nmcp-server\napp-server\n"
        : command === "exec --help"
          ? "Run Codex non-interactively\n--json\n--output-schema\n--color\n--sandbox\n--skip-git-repo-check\n--cd\n--ephemeral\n--ignore-user-config\n--ignore-rules\nresume\n"
          : "stdio://\ngenerate-json-schema\n--listen\n";
  const child = new EventEmitter();
  Object.assign(child, { pid: 1, stdout: new EventEmitter(), stderr: new EventEmitter(), exitCode: null, signalCode: null });
  child.kill = () => {
    throw new Error("No actual process in discovery fixture");
  };
  queueMicrotask(() => {
    child.stdout.emit("data", Buffer.from(output));
    child.exitCode = 0;
    child.emit("close", 0, null);
  });
  return child;
}

// Hooks added with t.after run in the order they were added. When one test builds
// several fixtures, each must therefore put back the value from before the first
// one, not the value it found.
const stateRootBeforeTest = new WeakMap();

// Every run here has to end by itself. One that does not ends as timed out, and
// its test fails.
const RUN_BUDGET_MS = 60_000;
// For the three runs whose time a test ends by moving the clock: the longest limit an
// authorization takes, and longer than the test runner lets one test last.
const MOVED_BUDGET_MS = 3_600_000;
// Acts once the fixture says that it hangs. How long the start takes is the machine's
// matter; the bound only keeps a run that does neither from holding the runner.
async function whenHanging(f, running, act) {
  let settled = false;
  const done = running.finally(() => (settled = true));
  done.catch(() => {});
  const end = performance.now() + 300_000;
  while (!settled && !fs.existsSync(path.join(f.codexHome, "fixture-hanging"))) {
    if (performance.now() >= end) assert.fail("The run neither hung nor ended within 300 seconds");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  if (!settled) await act(() => settled);
  return done;
}
// Replaces one spawn, and that call puts the real function back: with
// --test-isolation=none other files share this module.
function replaceNextSpawn(t) {
  const realSpawn = childProcess.spawn;
  const setSpawn = (spawn) => {
    childProcess.spawn = spawn;
    syncBuiltinESMExports();
  };
  const replaced = {
    child: null,
    arm(spawnInstead) {
      setSpawn((...call) => {
        setSpawn(realSpawn);
        return (replaced.child = spawnInstead(realSpawn, ...call));
      });
    },
  };
  t.after(() => {
    setSpawn(realSpawn);
    if (replaced.child?.pid && !processEnded(replaced.child.pid)) replaced.child.kill("SIGKILL");
  });
  return replaced;
}
// The peer reports every remote control notice it sent on its error output.
const remoteControlSent = (outputs) => outputs.stderr.toString("utf8").split('"fixtureEvent":"remote-control-sent"').length - 1;
// Moves the clock to just before the authorization's own limit, where no process
// may have been closed yet, and then to it.
async function passLimit(f, clock, { earliest, latest }, isSettled) {
  clock.moveTo(earliest - 10_000);
  await new Promise((resolve) => setTimeout(resolve, 3000));
  assert.equal(
    f.processEvents.some((event) => event.type === "exit"),
    false,
    "the process runs until its authorization's limit",
  );
  assert.equal(isSettled(), false, "the run waits until its authorization's limit");
  clock.moveTo(latest);
}

async function fixture(
  t,
  { taskKey = "fresh-proposal", nativePrefix = false, effort = undefined, authorizedEffort = effort, maxEvents = undefined, timeoutMs = RUN_BUDGET_MS } = {},
) {
  const parent = fs.realpathSync(process.env.LODE_AGENT_TEST_TMP || process.env.HEAD_AGENT_TEST_TMP || os.tmpdir());
  const directory = fs.mkdtempSync(path.join(parent, "head-fresh-proposal-"));
  // A run that a failed test left behind ends with the test, not with its budget.
  const ended = new AbortController();
  const runs = [];
  t.after(async () => {
    ended.abort();
    await Promise.allSettled(runs);
  });
  const root = path.join(directory, "project"),
    bin = path.join(directory, "bin"),
    codexHome = path.join(directory, "codex-home"),
    operational = path.join(directory, "operational");
  for (const item of [root, bin, codexHome, operational]) fs.mkdirSync(item);
  if (!stateRootBeforeTest.has(t)) stateRootBeforeTest.set(t, process.env[RUNTIME_OPERATIONAL_STATE_ENV]);
  const previous = stateRootBeforeTest.get(t);
  process.env[RUNTIME_OPERATIONAL_STATE_ENV] = operational;
  t.after(() => {
    if (previous === undefined) delete process.env[RUNTIME_OPERATIONAL_STATE_ENV];
    else process.env[RUNTIME_OPERATIONAL_STATE_ENV] = previous;
    assert.equal(path.dirname(directory), parent);
    assert.match(path.basename(directory), /^head-fresh-proposal-/u);
    fs.rmSync(directory, { recursive: true, force: true });
  });
  initializeProject({ root, pluginRoot, runtimes: ["codex"] });
  const storage = inspectProject(root).storage;
  assert.equal(storage.directory, ".lode");
  assert.equal(fs.existsSync(path.resolve(root, ".lode/project.json")), true);
  assert.equal(fs.existsSync(path.resolve(root, ".head/project.json")), false);
  fs.writeFileSync(path.join(root, "selected.txt"), "selected dirty bytes Ω\r\n");
  fs.writeFileSync(path.join(root, "unselected.txt"), "Never supplied to the proposal worker\n");
  const fakeExecutable = path.join(bin, process.platform === "win32" ? "codex.exe" : "codex");
  fs.writeFileSync(fakeExecutable, "synthetic discovery only; never executed");
  if (process.platform !== "win32") fs.chmodSync(fakeExecutable, 0o755);
  const discoveryEnvironment = { ...process.env, PATH: bin };
  delete discoveryEnvironment.Path;
  delete discoveryEnvironment.path;
  const versionEvidence = await buildRuntimeVersionEvidence({ runtimes: ["codex"], environment: discoveryEnvironment, spawnImplementation: schemaSpawn });
  const protocolEvidence = await buildRuntimeProtocolEvidence({
    runtimes: ["codex"],
    environment: discoveryEnvironment,
    versionEvidence,
    spawnImplementation: schemaSpawn,
  });
  const inspected = inspectProject(root);
  const projectBinding = buildRuntimeProjectBinding({
    storage,
    projectId: inspected.project.projectId,
    headSessionId: inspected.state.sessionId,
    projectRoot: root,
    projectStatus: "ready",
    versionEvidence,
    protocolEvidence,
  });
  const sourceBasis = captureWorkerSourceBasis({ root, paths: ["selected.txt"], maxBytes: 1024 * 1024 });
  const proposalBasis = captureWorkerWriteBasis({ root, paths: ["selected.txt"], maxBytes: 1024 * 1024 });
  const workspaceBinding = prepareWorkerWorkspace({ projectRoot: root, workspaceRoot: path.join(directory, "selected"), sourceBasis, maxBytes: 1024 * 1024 });
  const recipe = buildCodexFreshProposalPolicyPlan({ executablePath: fs.realpathSync(process.execPath), codexHome, effort, evidenceMode: "protocol-fixture" });
  const policy = nativePrefix ? buildCodexNativePrefixPolicyPlan({ freshPolicy: recipe, seedText: "Synthetic selected prefix only." }) : recipe;
  const executionBoundary = workerPatchProposalExecutionBoundary({ binding: workspaceBinding, policy, sourceBasis, proposalBasis });
  const authorization = buildRuntimeInvocationAuthorization({
    root,
    runtime: "codex",
    runtimeSelection: { model: policy.model, ...(authorizedEffort ? { effort: authorizedEffort } : {}) },
    workspaceMode: "read-only",
    scope: { kind: "session", request: "Propose a bounded text edit; do not write files." },
    protocolEvidence,
    projectBinding,
    worker: {
      taskKey,
      role: "coder",
      outcome: "Reviewable patch proposal only",
      selectedContext: "No actual model or filesystem effects",
      sourcePaths: ["selected.txt"],
      proposalPaths: ["selected.txt"],
      executionBoundary,
    },
    limits: { timeoutMs, ...(maxEvents ? { maxEvents } : {}) },
    persist: true,
  }).authorization;
  const processEvents = [];
  const onProcessEvent = (event) => {
    processEvents.push(event);
    console.log(JSON.stringify(event));
  };
  const selection = () =>
    resolveVerifiedProcessSupervisor({
      pluginRoot: supervisorFixtureRoot() || pluginRoot,
    });
  const options = () => ({
    root,
    authorization,
    policy,
    workspaceBinding,
    executablePath: policy.executablePath,
    supervisorSelection: selection(),
    signal: ended.signal,
    onProcessEvent,
    persist: true,
  });
  const invoke = (host, overrides = {}) => {
    const running = (nativePrefix ? executeCodexNativePrefixProposalInvocation : executeCodexFreshProposalInvocation)({ ...options(), ...overrides }, host);
    runs.push(running);
    return running;
  };
  const execute = (scenario = nativePrefix ? "prefix-normal" : "normal", overrides = {}, executionControl = null) =>
    invoke(
      { protocolFixtureCapability: createCodexFreshProposalFixtureCapability({ scenario }), executionControl },
      // null stands for a caller without a signal.
      overrides.signal ? { ...overrides, signal: AbortSignal.any([overrides.signal, ended.signal]) } : overrides,
    );
  const lease = () =>
    inspectRuntimeExecutionLease({ projectRoot: root, storage, projectId: authorization.projectId, authorizationId: authorization.authorizationId });
  const p2 = [path.join(root, storage.directory, "project.json"), path.join(root, storage.directory, "sessions", "current.json")];
  const p2Bytes = p2.map((file) => fs.readFileSync(file));
  const assertP2 = () => p2.forEach((file, i) => assert.deepEqual(fs.readFileSync(file), p2Bytes[i]));
  return {
    storage,
    root,
    directory,
    codexHome,
    operational,
    policy,
    authorization,
    workspaceBinding,
    proposalBasis,
    execute,
    invoke,
    options,
    processEvents,
    lease,
    assertP2,
  };
}

test("Host execution control rejects wire objects, cross authorization and expired deadlines before lease/spawn", async (t) => {
  const f = await fixture(t);
  const fixtureCapability = createCodexFreshProposalFixtureCapability();
  for (const control of [{}, createCodexProposalExecutionControl({ authorizationHash: "0".repeat(64), deadlineAt: Date.now() + RUN_BUDGET_MS })]) {
    await assert.rejects(f.invoke({ protocolFixtureCapability: fixtureCapability, executionControl: control }), {
      code: "CODEX_PROPOSAL_CONTROL_INVALID",
    });
  }
  const expired = createCodexProposalExecutionControl({ authorizationHash: f.authorization.authorizationHash, deadlineAt: Date.now() - 1 });
  await assert.rejects(f.invoke({ protocolFixtureCapability: fixtureCapability, executionControl: expired }), {
    code: "CODEX_FRESH_PROPOSAL_DEADLINE",
  });
  assert.equal(f.processEvents.length, 0);
  assert.equal(f.lease().status, "available");
  f.assertP2();
});

test("Host pre-write failure prevents physical turn and still closes product-owned tree", async (t) => {
  const f = await fixture(t);
  let cleanup = null;
  const control = createCodexProposalExecutionControl({
    authorizationHash: f.authorization.authorizationHash,
    deadlineAt: Date.now() + RUN_BUDGET_MS,
    beforeTurn() {
      throw Object.assign(new Error("Host storage unavailable"), { code: "HOST_DEBIT_FAILED" });
    },
    onCleanup(value) {
      cleanup = value;
    },
  });
  const result = await f.invoke({
    protocolFixtureCapability: createCodexFreshProposalFixtureCapability(),
    executionControl: control,
  });
  assert.equal(result.receipt.status, "failed");
  assert.equal(result.modelCallAttempted, false);
  assert.equal(cleanup.cleanup.supervision.treeCleanupVerified, true);
  assert.equal(cleanup.cleanup.supervision.ownershipEstablished, true);
  assert(result.operationalErrors.some((error) => error.code === "HOST_DEBIT_FAILED"));
  f.assertP2();
});

test("Host diagnostic and settlement failures cannot corrupt owned cleanup attestation or manufacture successful receipt", async (t) => {
  const f = await fixture(t);
  let postSend = false,
    cleanup = null;
  const control = createCodexProposalExecutionControl({
    authorizationHash: f.authorization.authorizationHash,
    deadlineAt: Date.now() + RUN_BUDGET_MS,
    onEvent(event) {
      if (event.event === "request-returned" && event.method === "turn/start") postSend = true;
      if (postSend) throw Object.assign(new Error("diagnostic storage"), { code: "HOST_DIAGNOSTIC_FAILED" });
    },
    onCleanup(value) {
      cleanup = value;
      throw Object.assign(new Error("settlement storage"), { code: "HOST_SETTLEMENT_FAILED" });
    },
  });
  const result = await f.invoke({
    protocolFixtureCapability: createCodexFreshProposalFixtureCapability(),
    executionControl: control,
  });
  assert.equal(result.receipt.status, "failed");
  assert.equal(result.modelCallAttempted, true);
  assert.equal(cleanup.cleanup.exactExitObserved, true);
  assert.equal(cleanup.cleanup.supervision.treeCleanupVerified, true);
  assert.equal(cleanup.cleanup.supervision.ownershipEstablished, true);
  assert.equal(cleanup.cleanup.supervision.controlInvalid, false);
  assert(result.operationalErrors.some((error) => error.code === "HOST_DIAGNOSTIC_FAILED"));
  assert(result.operationalErrors.some((error) => error.code === "HOST_SETTLEMENT_FAILED"));
  f.assertP2();
});

test("native prefix proposal uses controlled source, one child turn, existing lease/spool/result and no P2 writes", async (t) => {
  const f = await fixture(t, { nativePrefix: true });
  const before = fs.readFileSync(path.join(f.root, "selected.txt"));
  const result = await f.execute();
  assert.equal(result.receipt.status, "completed");
  assert.equal(result.actualProviderInvoked, false);
  assert.equal(f.authorization.workerInput.executionBoundary.mode, "native-prefix-patch-proposal");
  assert.ok(result.draft.providerResult.evidence.includes("Session fixed output contract observed on wire"));
  assert.equal(buildWorkerPatchProposalCandidate({ authorization: f.authorization, structuredResult: result.draft.providerResult }).patches.length, 1);
  assert.deepEqual(fs.readFileSync(path.join(f.root, "selected.txt")), before);
  const spool = readRuntimeOutputSpool({ operationalRoot: f.operational, authorization: f.authorization });
  assert.equal(spool.terminal.result.receipt.receiptId, result.receipt.receiptId);
  assert.equal(result.receipt.processBoundary.treeCleanupVerified, true);
  for (const forbidden of [
    "synthetic-fresh-proposal-thread",
    "synthetic-fresh-proposal-turn",
    "synthetic-prefix-child",
    "synthetic-prefix-child-turn",
    f.codexHome,
    f.workspaceBinding.executionRoot,
  ])
    assert.equal(JSON.stringify(result).includes(forbidden), false);
  f.assertP2();
  await assert.rejects(f.execute());
});

for (const scenario of [
  "prefix-source-tools",
  "prefix-history-drift",
  "prefix-child-failed",
  "prefix-lost-fork",
  "prefix-missing-result",
  "prefix-summary-without-direct",
  "prefix-summary-drift",
  "prefix-seed-missing-result",
  "prefix-seed-summary-without-direct",
  "prefix-duplicate-completion",
  "prefix-trailing-effect",
  "prefix-wrong-event-thread",
  "prefix-wrong-event-turn",
  "prefix-source-summary-read",
  "prefix-raw-config-drift",
  "prefix-stored-reordered",
  "prefix-stored-duplicate",
  "prefix-stored-missing",
  "prefix-stored-extra",
  "prefix-stored-tool",
  "prefix-stored-input-drift",
  "prefix-stored-reasoning-drift",
  "prefix-stored-agent-field-drift",
]) {
  test(`native prefix ${scenario} is failed evidence, never successful completion or replay`, async (t) => {
    const f = await fixture(t, { nativePrefix: true });
    const result = await f.execute(scenario);
    assert.equal(result.receipt.status, "failed");
    assert.equal(result.draft.providerResult, null);
    f.assertP2();
    await assert.rejects(f.execute());
  });
}

for (const scenario of ["not-loaded-result", "prefix-not-loaded-result", "prefix-seed-not-loaded-result"]) {
  test(`direct completed result remains usable with ${scenario} terminal projection`, async (t) => {
    const f = await fixture(t, { nativePrefix: scenario.startsWith("prefix-") });
    const result = await f.execute(scenario);
    assert.equal(result.receipt.status, "completed");
    assert.equal(result.actualProviderInvoked, false);
    f.assertP2();
  });
}

test("fresh proposal schema is portable0.2 and exact feature preflight fails closed", async (t) => {
  const f = await fixture(t);
  assert.equal(verifyCodexExecWireResultSchema(CODEX_FRESH_PROPOSAL_RESULT_SCHEMA), CODEX_FRESH_PROPOSAL_RESULT_SCHEMA);
  assert.deepEqual(CODEX_FRESH_PROPOSAL_RESULT_SCHEMA.properties.protocolVersion.enum, ["0.2.0"]);
  const features = Object.keys(f.policy.startupConfig.features);
  const stdout = features.map((name) => `${name.padEnd(50)}  under development  false`).join("\n");
  assert.equal(assertCodexFreshProposalFeatureList({ policy: f.policy, stdout }).fixedDisabledCount, features.length);
  for (const invalid of [
    stdout.replace("false", "true"),
    stdout.split("\n").slice(1).join("\n"),
    `${stdout}\n${features[0]} stable false`,
    "not a feature line",
  ])
    assert.throws(() => assertCodexFreshProposalFeatureList({ policy: f.policy, stdout: invalid }), /CODEX_FRESH_PROPOSAL_FEATURE/u);
  assert.equal(f.lease().status, "available");
  f.assertP2();
});

test("normal fresh fixture consumes/releases once and persists exact proposal without writing selected files", async (t) => {
  const f = await fixture(t),
    before = fs.readFileSync(path.join(f.root, "selected.txt"));
  const snapshotBefore = fs.readFileSync(path.join(f.workspaceBinding.executionRoot, "selected.txt"));
  // A caller may leave the signal out.
  const result = await f.execute("normal", { signal: null });
  assert.equal(result.status, "provider_invocation_completed");
  assert.equal(result.actualProviderInvoked, false);
  assert.equal(result.modelCallAttempted, true); // Fixed Node protocol attempted a turn, never a real model.
  assert.equal(result.receipt.status, "completed");
  assert.equal(result.receipt.inputDigestObserved, f.authorization.executionInput.digest);
  assert.equal(result.receipt.processBoundary.treeCleanupVerified, true);
  assert.equal(result.executionLease.release.consumptionId, result.executionLease.consumption.consumptionId);
  assert.equal(result.draft.providerResult.protocolVersion, "0.2.0");
  assert.ok(result.draft.providerResult.evidence.includes("Session fixed output contract observed on wire"));
  const candidate = buildWorkerPatchProposalCandidate({ authorization: f.authorization, structuredResult: result.draft.providerResult });
  assert.equal(candidate.patches.length, 1);
  assert.equal(candidate.patches[0].after.path, "selected.txt");
  assert.deepEqual(fs.readFileSync(path.join(f.root, "selected.txt")), before);
  assert.deepEqual(fs.readFileSync(path.join(f.workspaceBinding.executionRoot, "selected.txt")), snapshotBefore);
  assert.equal(readRuntimeInvocationRecord({ root: f.root, storage: f.storage, authorizationId: f.authorization.authorizationId }).status, "verified");
  const spool = readRuntimeOutputSpool({ operationalRoot: f.operational, authorization: f.authorization });
  assert.equal(spool.terminal.result.receipt.receiptId, result.receipt.receiptId);
  const durable = JSON.stringify(result);
  for (const secret of ["synthetic-fresh-proposal-thread", "synthetic-fresh-proposal-turn", f.codexHome, f.workspaceBinding.executionRoot])
    assert.equal(durable.includes(secret), false);
  assert.equal(fs.existsSync(path.join(f.operational, "runtime-fresh-proposals")), false);
  const spawned = f.processEvents.filter((event) => event.type === "spawn").length;
  await assert.rejects(f.execute(), /consum|already|replay/i);
  assert.equal(f.processEvents.filter((event) => event.type === "spawn").length, spawned);
  f.assertP2();
});

// Owned close under CPU load (see test/helpers/late-close.mjs): the provider
// ended by itself with 0, the close was seen after the EOF phase and the stop it
// sent had no effect. The finished proposal is kept. A provider that was still
// running and had to be stopped stays failed without a result.
async function proposalAfterInputEnded(t, { stayMs, holdLoop }) {
  const f = await fixture(t);
  fs.writeFileSync(path.join(f.codexHome, "fixture-after-input.json"), JSON.stringify({ stayMs }));
  const hold = holdLoop
    ? holdLoopAfterInputEnded({
        directory: f.codexHome,
        supervisorPid: () => f.processEvents.findLast((event) => event.type === "spawn" && event.phase === "provider").pid,
        minimumMs: f.authorization.limits.terminationGraceMs,
      })
    : null;
  try {
    const result = await f.execute();
    assert.equal(fs.existsSync(path.join(f.codexHome, "fixture-input-ended")), true, "the provider saw EOF from the owned close");
    return { f, result, hold: hold?.state };
  } finally {
    hold?.stop();
  }
}

test("finished fresh proposal is kept when the close's stop reached a provider that already exited by itself", async (t) => {
  const { f, result, hold } = await proposalAfterInputEnded(t, { stayMs: 400, holdLoop: true });
  assert.deepEqual(hold, { held: true, endedBeforeHold: false, endedDuringHold: true });
  assert.deepEqual(result.operationalErrors, [], "no CODEX_RPC_UNCLEAN_EXIT retained at cleanup");
  assert.equal(result.receipt.status, "completed");
  assert.equal(result.status, "provider_invocation_completed");
  assert.equal(result.receipt.exitCode, 0);
  assert.equal(result.receipt.processBoundary.terminationRequested, false);
  assert.equal(result.receipt.processBoundary.treeCleanupAttempted, true, "the stop that was sent stays visible");
  assert.equal(result.receipt.processBoundary.treeCleanupVerified, true);
  const candidate = buildWorkerPatchProposalCandidate({ authorization: f.authorization, structuredResult: result.draft.providerResult });
  assert.equal(candidate.patches.length, 1);
  assert.equal(readRuntimeInvocationRecord({ root: f.root, storage: f.storage, authorizationId: f.authorization.authorizationId }).receipt.status, "completed");
});

test("fresh proposal whose provider had to be stopped at close stays failed without a result", async (t) => {
  const { result } = await proposalAfterInputEnded(t, { stayMs: 5000, holdLoop: false });
  assert.deepEqual(result.operationalErrors, [{ phase: "cleanup", code: "CODEX_RPC_UNCLEAN_EXIT" }]);
  assert.equal(result.receipt.status, "failed");
  assert.equal(result.receipt.processBoundary.terminationRequested, true);
  assert.equal(result.draft.providerResult, null);
});

test("missing/forged fixture capability, oldpolicy and selected source drift never consume", async (t) => {
  const f = await fixture(t);
  for (const capability of [null, {}, JSON.parse(JSON.stringify(createCodexFreshProposalFixtureCapability()))]) {
    await assert.rejects(f.invoke({ protocolFixtureCapability: capability }), {
      code: "CODEX_RPC_PROPOSAL_FIXTURE_CAPABILITY",
    });
  }
  await assert.rejects(f.execute("normal", { policy: { ...f.policy, kind: "CodexWorkerPolicyPlan", protocolVersion: "0.2.0" } }));
  fs.writeFileSync(path.join(f.root, "selected.txt"), "drift after authorization");
  await assert.rejects(f.execute());
  assert.equal(f.lease().status, "available");
  assert.equal(f.processEvents.length, 0);
  f.assertP2();
});

test("pre-abort is zero consumption and post-plan drift is rejected before spawning", async (t) => {
  const f = await fixture(t),
    controller = new AbortController();
  controller.abort();
  await assert.rejects(f.execute("normal", { signal: controller.signal }), { code: "CODEX_FRESH_PROPOSAL_CANCELLED" });
  assert.equal(f.lease().status, "available");
  const events = [];
  await assert.rejects(
    f.execute("normal", {
      onProcessEvent: (event) => {
        events.push(event);
        if (event.type === "planned") fs.writeFileSync(path.join(f.codexHome, "AGENTS.md"), "unselected late instructions");
      },
    }),
  );
  assert.equal(events.filter((event) => event.type === "spawn").length, 0);
  assert.notEqual(f.lease().status, "available"); // Consumption is not erased after a late pre-spawn rejection.
  f.assertP2();
});

for (const scenario of [
  "wrong-model",
  "wrong-root",
  "inherited-thread",
  "wrong-policy",
  "enabled-mcp",
  "enabled-skill",
  "wrong-event-turn",
  "approval",
  "encoded-sensitive-result",
  "trailing-effect",
  "duplicate-completion",
  "missing-result",
  "summary-without-direct",
  "summary-drift",
  "terminal-failed",
]) {
  test(`fresh fixed transport rejects ${scenario} and settles failed evidence`, async (t) => {
    const f = await fixture(t),
      result = await f.execute(scenario);
    assert.equal(result.receipt.status, "failed");
    assert.equal(result.draft.providerResult, null);
    assert.equal(result.actualProviderInvoked, false);
    assert.equal(result.receipt.processBoundary.treeCleanupVerified, true);
    assert.equal(result.executionLease.release.lifecycleReceiptId, result.receipt.receiptId);
    assert.equal(fs.existsSync(path.join(f.operational, "runtime-fresh-proposals")), false);
    f.assertP2();
  });
}

for (const nativePrefix of [false, true])
  test(`a requested effort reaches the ${nativePrefix ? "native prefix" : "fresh"} app-server and the authorization must name the same one`, async (t) => {
    const f = await fixture(t, { effort: "high", nativePrefix });
    assert.equal(f.policy.effort, "high");
    const result = await f.execute();
    assert.equal(result.receipt.status, "completed");
    const planned = f.processEvents.filter((event) => event.args?.includes('model_reasoning_effort="high"'));
    assert.ok(planned.length > 0);
    f.assertP2();
    for (const authorizedEffort of ["low", null]) {
      const other = await fixture(t, { effort: "high", authorizedEffort, nativePrefix });
      await assert.rejects(other.execute(), { code: nativePrefix ? "CODEX_NATIVE_PREFIX_POLICY_CONFLICT" : "CODEX_FRESH_PROPOSAL_POLICY_CONFLICT" });
    }
  });

for (const [mode, status, modelCallAttempted = true] of [
  ["cancel", "cancelled"],
  ["cancel before the turn", "cancelled", false],
  ["timeout", "timed-out"],
  ["deadline of the Host", "timed-out"],
]) {
  test(`fresh ${mode} holds the consumed lease until owned-tree cleanup`, async (t) => {
    const timeoutMs = status === "timed-out" ? MOVED_BUDGET_MS : RUN_BUDGET_MS;
    const f = await fixture(t, { timeoutMs });
    const clock = movableClock(t);
    const leaseCheckpoints = [];
    const controller = new AbortController();
    const limit = { earliest: Date.now() + timeoutMs };
    const hostDeadline = Date.now() + (mode === "deadline of the Host" ? timeoutMs / 2 : timeoutMs * 2);
    let turnDeadline;
    const control = createCodexProposalExecutionControl({
      authorizationHash: f.authorization.authorizationHash,
      deadlineAt: hostDeadline,
      beforeTurn(value) {
        turnDeadline = value.deadlineAt;
      },
    });
    const running = f.execute(
      modelCallAttempted ? "hang-turn" : "hang-start",
      {
        signal: controller.signal,
        onProcessEvent: (event) => {
          f.processEvents.push(event);
          console.log(JSON.stringify(event));
          if (event.phase === "provider" && ["spawn", "exit"].includes(event.type)) {
            const lease = f.lease();
            leaseCheckpoints.push({ phase: event.type, status: lease.status, release: lease.release });
          }
        },
      },
      control,
    );
    limit.latest = Date.now() + timeoutMs;
    const result = await whenHanging(f, running, (isSettled) => {
      if (mode === "timeout") return passLimit(f, clock, limit, isSettled);
      return status === "cancelled" ? controller.abort() : clock.moveTo(hostDeadline);
    });
    assert.equal(result.receipt.status, status);
    assert.equal(result.threadStartAttempted, true);
    assert.equal(result.modelCallAttempted, modelCallAttempted);
    if (mode === "deadline of the Host") assert.equal(turnDeadline, hostDeadline);
    else if (modelCallAttempted) assert.ok(turnDeadline >= limit.earliest && turnDeadline <= limit.latest, "the turn gets the authorization's limit");
    assert.deepEqual(leaseCheckpoints, [
      { phase: "spawn", status: "consumed-active", release: null },
      { phase: "exit", status: "consumed-active", release: null },
    ]);
    assert.equal(result.receipt.processBoundary.exactChildExitObserved, true);
    assert.equal(result.receipt.processBoundary.treeCleanupVerified, true);
    assert.equal(result.draft.providerResult, null);
    assert.equal(result.executionLease.release.lifecycleReceiptId, result.receipt.receiptId);
    f.assertP2();
  });
}

// A stop that meets a supervisor before its first report cannot be verified. The
// peer that stands in for the supervisor never reports, so the stop always comes
// first, however fast the machine is.
for (const [phase, cause] of [
  ["preflight", "CODEX_FRESH_PROPOSAL_CANCELLED"],
  ["provider", "CODEX_RPC_CANCELLED"],
])
  test(`a cancel before the ${phase}'s supervisor reports claims no cleanup and keeps the cancel as its cause`, async (t) => {
    const f = await fixture(t);
    const controller = new AbortController();
    let cleanup;
    const control = createCodexProposalExecutionControl({
      authorizationHash: f.authorization.authorizationHash,
      deadlineAt: Date.now() + RUN_BUDGET_MS,
      onCleanup(value) {
        cleanup = value;
      },
    });
    const replaced = replaceNextSpawn(t);
    const onProcessEvent = (event) => {
      f.processEvents.push(event);
      if (event.phase !== phase) return;
      if (event.type === "planned") replaced.arm((spawn, command, args, options) => spawn(process.execPath, ["-e", "setTimeout(() => {}, 60_000)"], options));
      if (event.type === "spawn") controller.abort();
    };
    const scenario = phase === "preflight" ? "preflight-normal" : "normal";
    await assert.rejects(f.execute(scenario, { signal: controller.signal, onProcessEvent }, control), (error) => {
      assert.deepEqual([error.code, error.cause?.code], ["CODEX_FRESH_PROPOSAL_CLEANUP_UNCERTAIN", cause]);
      return true;
    });
    assert.equal(replaced.child.killed, true, "Lode's own stop ended the peer");
    assert.equal(processEnded(replaced.child.pid), true);
    assert.equal(cleanup.cleanup, null);
    assert.equal(cleanup.threadStartAttempted, false);
    const { status, release } = f.lease();
    assert.deepEqual([status, release.operationStatus, release.lifecycleReceiptId], ["consumed-released", "threw", null]);
    assert.equal(verifyRuntimeInvocationNeverStarted({ projectRoot: f.root, authorization: f.authorization }), false);
    f.assertP2();
  });

// Here the stop meets a supervisor that has reported its processes, so it can count
// as their end.
test("a cancel as soon as the app-server runs, before any thread request, ends cancelled with a verified close", async (t) => {
  const f = await fixture(t);
  const controller = new AbortController();
  const control = createCodexProposalExecutionControl({
    authorizationHash: f.authorization.authorizationHash,
    deadlineAt: Date.now() + RUN_BUDGET_MS,
    onEvent(event) {
      if (event.event === "supervisor-control" && event.control.type === "provider.started") controller.abort();
    },
  });
  const result = await f.execute("normal", { signal: controller.signal }, control);
  assert.equal(controller.signal.aborted, true);
  assert.equal(result.receipt.status, "cancelled");
  assert.equal(result.threadStartAttempted, false);
  assert.equal(result.modelCallAttempted, false);
  assert.equal(result.receipt.processBoundary.ownershipEstablished, true);
  assert.equal(result.receipt.processBoundary.treeCleanupVerified, true);
  assert.equal(result.draft.providerResult, null);
  assert.equal(result.executionLease.release.lifecycleReceiptId, result.receipt.receiptId);
  f.assertP2();
});

for (const nativePrefix of [false, true])
  test(`${nativePrefix ? "native prefix" : "fresh"} accepts every listed notification and still reads the result from completed items only`, async (t) => {
    const f = await fixture(t, { nativePrefix });
    const events = [];
    const control = createCodexProposalExecutionControl({
      authorizationHash: f.authorization.authorizationHash,
      deadlineAt: Date.now() + RUN_BUDGET_MS,
      onEvent: (event) => void events.push(event),
    });
    const result = await f.execute(nativePrefix ? "prefix-every-allowed" : "every-allowed", {}, control);
    assert.equal(result.receipt.status, "completed", JSON.stringify(result.operationalErrors));
    assert.equal(result.stopReason, undefined);
    const { outputs } = readRuntimeOutputSpool({ operationalRoot: f.operational, authorization: f.authorization });
    const sent = new Set(
      outputs.stdout
        .toString("utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line).method),
    );
    // The remote control notice was sent too, and nothing of it is kept.
    assert.ok(remoteControlSent(outputs) >= 1);
    assert.ok(events.length > 0);
    assert.equal(JSON.stringify(events).includes("private fixture content"), false);
    assert.deepEqual([...sent].sort(), [...CODEX_PROPOSAL_NOTIFICATIONS.keys()].filter((name) => name !== CODEX_REMOTE_CONTROL_STATUS).sort());
    assert.equal(JSON.stringify(result).includes("private fixture content"), false);
    for (const entry of fs.readdirSync(f.operational, { recursive: true, withFileTypes: true }))
      if (entry.isFile()) assert.equal(fs.readFileSync(path.join(entry.parentPath, entry.name)).includes("private fixture content"), false, entry.name);
    f.assertP2();
  });

for (const [scenario, notification] of [
  ["unexamined-early", "fixture/unexamined"],
  ["remote-control-on", "remoteControl/status/changed"],
  ["remote-control-malformed", "remoteControl/status/changed"],
  ["remote-control-on-in-turn", "remoteControl/status/changed"],
  ["prefix-remote-control-on-in-turn", "remoteControl/status/changed"],
  ["unexamined-in-turn", "fixture/unexamined"],
  ["unexamined-hook", "hook/started"],
  ["unexamined-process", "process/outputDelta"],
  // Also after the completed turn, while the process closes.
  ["unexamined-at-shutdown", "thread/closed"],
  ["prefix-unexamined-in-turn", "fixture/unexamined"],
])
  test(`${scenario}: a notification Lode has not examined ends the run and is named without its content`, async (t) => {
    const f = await fixture(t, { nativePrefix: scenario.startsWith("prefix-") });
    const result = await f.execute(scenario);
    assert.equal(result.receipt.status, "failed");
    assert.equal(result.draft.providerResult, null);
    assert.equal(result.stopReason.code, "CODEX_RPC_PROPOSAL_NOTIFICATION_UNEXAMINED");
    assert.equal(result.stopReason.notification, notification);
    assert.match(result.stopReason.text, /refusal to continue, not a failure of the task/);
    assert.equal(result.modelCallAttempted, !["unexamined-early", "remote-control-on", "remote-control-malformed"].includes(scenario));
    const { terminal } = readRuntimeOutputSpool({ operationalRoot: f.operational, authorization: f.authorization });
    assert.deepEqual(terminal.result.stopReason, result.stopReason);
    assert.equal(JSON.stringify(result.stopReason).includes("private fixture content"), false);
    f.assertP2();
  });

test("accepted remote control notices take no place among the notifications a run may keep", async (t) => {
  // The fixture sends one more than this limit before it answers the thread start.
  const f = await fixture(t, { maxEvents: 64 });
  const result = await f.execute("remote-control-many");
  assert.equal(result.receipt.status, "completed", JSON.stringify(result.operationalErrors));
  assert.equal(remoteControlSent(readRuntimeOutputSpool({ operationalRoot: f.operational, authorization: f.authorization }).outputs), 65);
});

test("a listed item notification without this run's ids is still refused", async (t) => {
  const f = await fixture(t);
  const result = await f.execute("unowned-delta");
  assert.equal(result.receipt.status, "failed");
  assert.equal(result.operationalErrors[0].code, "CODEX_RPC_PROPOSAL_EVENT_MISMATCH");
});

for (const [scenario, threadStartAttempted] of [
  ["wrong-model", true],
  ["catalog-incomplete", false],
]) {
  test(`a run that ends ${threadStartAttempted ? "between thread start and turn start" : "before thread start"} records both provider facts`, async (t) => {
    const f = await fixture(t);
    let cleanup;
    const control = createCodexProposalExecutionControl({
      authorizationHash: f.authorization.authorizationHash,
      deadlineAt: Date.now() + RUN_BUDGET_MS,
      onCleanup(value) {
        cleanup = value;
      },
    });
    const result = await f.invoke({
      protocolFixtureCapability: createCodexFreshProposalFixtureCapability({ scenario }),
      executionControl: control,
    });
    const spool = readRuntimeOutputSpool({ operationalRoot: f.operational, authorization: f.authorization });
    assert.equal(result.receipt.status, "failed");
    for (const record of [result, cleanup, spool.terminal.result]) {
      assert.equal(record.threadStartAttempted, threadStartAttempted);
      assert.equal(record.modelCallAttempted, false);
    }
    f.assertP2();
  });
}

for (const scenario of ["preflight-normal", "preflight-enabled", "preflight-hang"]) {
  test(`fresh ${scenario} preserves exact preflight cleanup and observed stderr`, async (t) => {
    const timeoutMs = scenario === "preflight-hang" ? MOVED_BUDGET_MS : RUN_BUDGET_MS;
    const f = await fixture(t, { timeoutMs });
    const clock = movableClock(t);
    const limit = { earliest: Date.now() + timeoutMs };
    const running = f.execute(scenario);
    limit.latest = Date.now() + timeoutMs;
    const result = await whenHanging(f, running, (isSettled) => passLimit(f, clock, limit, isSettled));
    assert.equal(result.receipt.status, scenario === "preflight-normal" ? "completed" : scenario === "preflight-hang" ? "timed-out" : "failed");
    assert.equal(result.actualProviderInvoked, false);
    assert.equal(result.modelCallAttempted, scenario === "preflight-normal");
    assert.equal(result.receipt.processBoundary.exactChildExitObserved, true);
    assert.equal(result.receipt.processBoundary.treeCleanupVerified, true);
    assert.equal(result.executionLease.release.lifecycleReceiptId, result.receipt.receiptId);
    assert.equal(f.processEvents.filter((event) => event.type === "spawn").length, scenario === "preflight-normal" ? 2 : 1);
    if (scenario === "preflight-hang") assert.match(result.operationalErrors[0].code, /_DEADLINE$/);
    else assert.ok(result.receipt.stderrBytes > 0);
    if (scenario !== "preflight-normal") assert.equal(result.draft.providerResult, null);
    assert.equal(fs.existsSync(path.join(f.operational, "runtime-fresh-proposals")), false);
    f.assertP2();
  });
}

// "late": this event loop is held until well after the close has given up waiting
// for the exit, so its stop is sent to a supervisor that is already gone. What is
// recorded must not depend on that.
for (const [scenario, lostWhen, late = false] of [
  ["preflight-normal", "started"],
  ["normal", "started"],
  ["preflight-normal", "completed"],
  ["preflight-normal", "completed", true],
  ["normal", "completed"],
  ["normal", "completed", true],
])
  test(`fresh ${scenario} claims no cleanup when its app-server is lost as soon as it has ${lostWhen}${late ? ", also when that is seen late" : ""}`, async (t) => {
    const f = await fixture(t);
    // The provider outlives its input, so only the loss below ends the supervisor.
    if (late) fs.writeFileSync(path.join(f.codexHome, "fixture-after-input.json"), JSON.stringify({ stayMs: 5000 }));
    let supervisorPid,
      cleanup,
      closed,
      lost = false;
    // Without its supervisor nothing can report that the owned processes closed.
    const lose = (holdMs = 0) => {
      const start = performance.now();
      process.kill(supervisorPid, "SIGKILL");
      while ((!(lost = processEnded(supervisorPid)) || performance.now() - start < holdMs) && performance.now() - start < 60_000)
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
    };
    const control = createCodexProposalExecutionControl({
      authorizationHash: f.authorization.authorizationHash,
      deadlineAt: Date.now() + RUN_BUDGET_MS,
      onTerminal() {
        if (lostWhen !== "completed") return;
        // By the next check phase the close has begun to wait for the exit.
        if (late) setImmediate(lose, 700);
        else lose();
      },
      onEvent(event) {
        if (event.event === "process-closed") closed = event;
      },
      onCleanup(value) {
        cleanup = value;
      },
    });
    const onProcessEvent = (event) => {
      f.processEvents.push(event);
      if (event.phase !== "provider" || event.type !== "spawn") return;
      supervisorPid = event.pid;
      if (lostWhen === "started") lose();
    };
    await assert.rejects(f.execute(scenario, { onProcessEvent }, control), { code: "CODEX_FRESH_PROPOSAL_CLEANUP_UNCERTAIN" });
    assert.equal(lost, true, "the supervisor was gone before the run went on");
    assert.equal(closed.supervision.treeCleanupVerified, false);
    if (late) assert.equal(closed.forced, true, "the close sent its stop after the supervisor had gone");
    assert.equal(f.processEvents.filter((event) => event.type === "exit" && event.phase === "preflight").length, scenario === "normal" ? 0 : 1);
    if (late) assert.ok(closed.cleanupTiming.softStopAtMs > closed.cleanupTiming.startedAtMs + 700);
    assert.equal(cleanup.cleanup, null);
    assert.equal(cleanup.modelCallAttempted, lostWhen === "completed");
    const { status, release } = f.lease();
    assert.deepEqual([status, release.operationStatus, release.lifecycleReceiptId], ["consumed-released", "threw", null]);
    assert.throws(() => readRuntimeInvocationRecord({ root: f.root, storage: f.storage, authorizationId: f.authorization.authorizationId }), {
      code: "RUNTIME_INVOCATION_RESULT_NOT_FOUND",
    });
    assert.equal(readRuntimeOutputSpool({ operationalRoot: f.operational, authorization: f.authorization }).terminal, null);
    assert.equal(verifyRuntimeInvocationNeverStarted({ projectRoot: f.root, authorization: f.authorization }), false);
    f.assertP2();
  });

test("an app-server that could not be spawned leaves the preflight's cleanup as the run's own", async (t) => {
  const f = await fixture(t);
  const realSpawn = childProcess.spawn;
  const replaced = replaceNextSpawn(t);
  const result = await f.execute("preflight-normal", {
    onProcessEvent: (event) => {
      f.processEvents.push(event);
      // The operating system refuses the next spawn: its folder does not exist.
      if (event.phase === "provider" && event.type === "planned")
        replaced.arm((spawn, command, args, options) => spawn(command, args, { ...options, cwd: path.join(f.directory, "missing") }));
    },
  });
  assert.equal(childProcess.spawn, realSpawn);
  assert.equal(replaced.child.pid, undefined);
  assert.equal(result.receipt.status, "failed");
  assert.equal(result.threadStartAttempted, false);
  assert.equal(result.receipt.processBoundary.treeCleanupVerified, true);
  assert.equal(f.processEvents.filter((event) => event.type === "spawn" && event.pid).length, 1, "only the preflight had a process");
});

test("typed result rejects stale/crossauth proposal basis, ambiguous output and legacy result", async (t) => {
  const f = await fixture(t);
  const result = {
    schemaVersion: 1,
    kind: "RuntimeStructuredResult",
    protocolVersion: "0.2.0",
    outcome: "Proposal only",
    evidence: [],
    planDelta: "",
    impactRadius: [],
    verification: [],
    unknowns: [],
    patchProposal: {
      proposalBasisDigest: f.authorization.workerInput.executionBoundary.proposalBasisDigest,
      changes: [{ path: "selected.txt", after: { contentBase64: Buffer.from("proposal").toString("base64"), mode: f.proposalBasis[0].mode } }],
    },
  };
  const item = (value) => ({ id: "result", type: "agentMessage", phase: "final_answer", text: JSON.stringify(value) });
  assert.deepEqual(extractCodexFreshProposalResult({ authorization: f.authorization, items: [item(result)] }), result);
  for (const changed of [
    { ...result, protocolVersion: "0.1.0" },
    { ...result, patchProposal: { ...result.patchProposal, proposalBasisDigest: hash("different authorization basis") } },
    { ...result, patchProposal: { ...result.patchProposal, changes: [{ path: "unselected.txt", after: result.patchProposal.changes[0].after }] } },
  ])
    assert.throws(() => extractCodexFreshProposalResult({ authorization: f.authorization, items: [item(changed)] }));
  assert.throws(() => extractCodexFreshProposalResult({ authorization: f.authorization, items: [item(result), item(result)] }), {
    code: "CODEX_FRESH_PROPOSAL_AMBIGUOUS_RESULT",
  });
  for (const forbidden of [f.root, f.workspaceBinding.executionRoot, f.codexHome, "synthetic-fresh-proposal-thread", "synthetic-fresh-proposal-turn"]) {
    for (const bytes of [Buffer.from(forbidden), Buffer.from(forbidden, "utf16le"), Buffer.from(forbidden, "utf16le").swap16()]) {
      const encoded = {
        ...result,
        patchProposal: {
          ...result.patchProposal,
          changes: [
            {
              path: "selected.txt",
              after: {
                ...result.patchProposal.changes[0].after,
                contentBase64: bytes.toString("base64"),
              },
            },
          ],
        },
      };
      const verified = extractCodexFreshProposalResult({ authorization: f.authorization, items: [item(encoded)] });
      assert.throws(() => assertCodexFreshProposalResultBoundary(verified, [forbidden]), { code: "CODEX_FRESH_PROPOSAL_SENSITIVE_RESULT" });
    }
  }
  assert.equal(f.lease().status, "available");
  f.assertP2();
});
