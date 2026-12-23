import { publicHintCall } from "../lode-artifact-composition.mjs";
import { formatForVerifiedOwner, familyFormatForOriginal } from "../storage/project-storage-format.mjs";
import { sha256CanonicalJson as digest, sha256Hex as hash } from "../core/digest.mjs";
import { canonicalValue as canonical } from "../core/canonical-json.mjs";
import { failWith } from "../core/errors.mjs";
const sessionIdOf = (record) => {
  const format = familyFormatForOriginal({ sessionIdentity: true }, record);
  return format ? record?.[format.sessionIdField] : undefined;
};
const originalFormat = (record) => familyFormatForOriginal({ kind: record?.kind }, record);
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { inspectProject } from "../session/lode-core.mjs";
import { withProjectMutation } from "../storage/project-mutation-lock.mjs";
import { buildRuntimeVersionEvidence } from "../runtime/runtime-machine-execution.mjs";
import { resolveReadOnlyRuntimeExecutableTarget } from "../runtime/runtime-machine-discovery.mjs";
import { buildRuntimeProtocolEvidence, buildRuntimeProjectBinding, readRuntimeRootHelp } from "../runtime/runtime-protocol-evidence.mjs";
import {
  isRuntimeEffort,
  buildRuntimeInvocationAuthorization,
  readRuntimeInvocationAuthorization,
  reconcileWorkerMember,
} from "../runtime/runtime-invocation-lifecycle.mjs";
import { resolveRuntimeOperationalStateRoot } from "../runtime/runtime-execution-lease.mjs";
import { captureWorkerSourceBasis } from "./worker-source-basis.mjs";
import { captureWorkerWriteBasis } from "./worker-patch-basis.mjs";
import { prepareWorkerWorkspace, verifyWorkerWorkspace } from "./worker-workspace.mjs";
import { workerPatchProposalExecutionBoundary } from "./worker-patch-proposal.mjs";
import {
  buildCodexFreshProposalPolicyPlan,
  verifyCodexFreshProposalPolicyPlan,
  codexProviderContact,
  CODEX_FRESH_PROPOSAL_PINNED_BUILD_CHANGED,
  assertCodexFreshProposalPolicy,
} from "../runtime/runtime-codex-proposal-policy.mjs";
import { buildCodexNativePrefixPolicyPlan, verifyCodexNativePrefixPolicyPlan, assertCodexNativePrefixPolicy } from "../runtime/runtime-codex-prefix-policy.mjs";
import { inspectCodexFreshProposalHostInventory } from "../runtime/runtime-codex-app-server-transport.mjs";
import {
  buildClaudeFreshProposalPolicyPlan,
  verifyClaudeFreshProposalPolicyPlan,
  assertClaudeFreshProposalPolicy,
  CLAUDE_EFFORT_OPTION,
  claudeRecipeSurfaceMissing,
  discoverClaudeExecutable,
  isClaudeModelId,
} from "../runtime/runtime-claude-proposal-policy.mjs";
import { resolveVerifiedProcessSupervisor } from "../runtime/runtime-process-supervisor.mjs";
import { createBoundedWorkerJobHost, startBoundedWorkerJob } from "./bounded-worker-job.mjs";

const pluginRoot = path.resolve(import.meta.dirname, "../../..");
const fail = failWith("LOCAL_WORKER_PREPARATION_CONFLICT");
const fixtureBackends = new WeakMap();

function regular(file, limit = 8 * 1024 * 1024, links = [1]) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || !links.includes(stat.nlink) || stat.size > limit || fs.realpathSync(file) !== path.resolve(file))
    fail("Unsafe local Host record.");
  const bytes = fs.readFileSync(file);
  const after = fs.lstatSync(file);
  if (bytes.length !== stat.size || stat.ino !== after.ino || stat.dev !== after.dev || stat.mtimeMs !== after.mtimeMs || stat.ctimeMs !== after.ctimeMs)
    fail("Local Host record changed during read.");
  return bytes;
}
function directory(parent, name, create) {
  const result = path.join(parent, name);
  if (create) {
    try {
      fs.mkdirSync(result, { mode: 0o700 });
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
  }
  if (fs.existsSync(result) && (!fs.lstatSync(result).isDirectory() || fs.lstatSync(result).isSymbolicLink() || fs.realpathSync(result) !== result))
    fail("Local Host directory traverses a link.");
  return result;
}
function location(root, projectId, sessionId, runId, taskKey, create = false, storage) {
  let parent = resolveRuntimeOperationalStateRoot({ projectRoot: root, storage, create });
  parent = directory(parent, "worker-preparations", create);
  parent = directory(parent, projectId, create);
  return { parent, file: path.join(parent, `${digest({ projectId, sessionId, runId, taskKey })}.json`) };
}
function basisFile(destination, sourceBasis, proposalBasis) {
  return destination.file.replace(/\.json$/, `--${digest({ sourceBasis, proposalBasis })}.json`);
}
function sameBasis(record, sourceBasis, proposalBasis) {
  return digest({ sourceBasis: record.sourceBasis, proposalBasis: record.proposalBasis }) === digest({ sourceBasis, proposalBasis });
}
function sameBoundedTask(previous, next) {
  // HEAD may explicitly reselect read evidence for the same task. This does
  // not change its meaning, model, proposal targets, limits or instruction scope.
  const { sourcePaths: previousSelection, ...previousTask } = previous;
  const { sourcePaths: nextSelection, ...nextTask } = next;
  return digest(previousTask) === digest(nextTask);
}
const CODEX_MODEL = /^gpt-[A-Za-z0-9._-]+$/;
const MANAGED_RUNTIMES = ["claude", "codex"];
const modelRuntime = (model) => (CODEX_MODEL.test(model) ? "codex" : isClaudeModelId(model) ? "claude" : null);
const RUNTIME_NAMES = { claude: "Claude", codex: "Codex" };
// One pure rule (the user's decision of 2026-12-02): a named runtime wins;
// otherwise the calling Host's runtime when Lode knows it (on MCP the Host as it
// names itself); otherwise the runtime the model id belongs to; otherwise
// nothing settles it and preparation is refused naming the choices. Returns the
// runtime and where it came from, so a model of the other runtime can be refused
// naming both.
export function resolveWorkerRuntime({ named = undefined, hostRuntime = null, model = undefined } = {}) {
  if (named !== undefined) return { runtime: named, source: "named" };
  if (MANAGED_RUNTIMES.includes(hostRuntime)) return { runtime: hostRuntime, source: "host" };
  const family = modelRuntime(model);
  if (family) return { runtime: family, source: "model" };
  return { runtime: null, source: null };
}
function normalize(input, { hostRuntime = null } = {}) {
  const fields = new Set([
    "task",
    "taskKey",
    "role",
    "outcome",
    "selectedContext",
    "sourcePaths",
    "proposalPaths",
    "model",
    "effort",
    "runtime",
    "timeoutMs",
    "instructionScope",
    "contextMode",
  ]);
  if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).some((key) => !fields.has(key)))
    fail("Worker preparation accepts task/member/context/source/proposal fields, not Host code, paths, environment or policy assertions.");
  if (input.runtime !== undefined && typeof input.runtime !== "string")
    fail('A worker runtime is a runtime name ("claude" or "codex"); omit it to let Lode choose.');
  const { runtime, source: runtimeSource } = resolveWorkerRuntime({ named: input.runtime, hostRuntime, model: input.model });
  if (runtime === null)
    fail(
      'No worker runtime was named, the calling Host\'s runtime is not known and the model id belongs to neither runtime; name runtime "claude" with an exact claude-... model or runtime "codex" with an exact gpt-... model.',
      "LOCAL_WORKER_RUNTIME_UNRESOLVED",
    );
  const modelGuidance =
    runtime === "claude" ? "Lode must supply the task and exact Claude model (claude-...)." : "Lode must supply the task and exact Codex model.";
  if (typeof input.task !== "string" || !input.task.trim() || typeof input.model !== "string") fail(modelGuidance);
  if (runtime !== "codex" && runtime !== "claude")
    fail("The built-in fresh proposal backend supports Codex and Claude only; no provider substitution was made.", "LOCAL_WORKER_BACKEND_UNAVAILABLE");
  // Each runtime takes only its own exact model ids; a model of the other
  // runtime is refused by name, never reinterpreted.
  const family = modelRuntime(input.model);
  if (family !== runtime) {
    if (family)
      fail(
        runtimeSource === "host"
          ? `Model ${input.model} is a ${RUNTIME_NAMES[family]} model, but the calling Host is ${RUNTIME_NAMES[runtime]} (runtime ${runtime}); name the runtime explicitly with a matching model.`
          : `Model ${input.model} is a ${RUNTIME_NAMES[family]} model, but the worker runtime is ${runtime}; name a matching runtime and model.`,
        "LOCAL_WORKER_RUNTIME_MODEL_MISMATCH",
      );
    fail(modelGuidance);
  }
  if (runtime === "claude" && input.contextMode === "native-prefix")
    fail("Native-prefix preparation is a Codex-only contract; the Claude backend runs fresh proposals only.", "LOCAL_WORKER_BACKEND_UNAVAILABLE");
  if (input.effort !== undefined && !isRuntimeEffort(input.effort))
    fail("A worker effort is a short lowercase name (letters, digits and hyphens, at most 32 characters); omit it to use the provider's default.");
  if (input.contextMode !== undefined && !["fresh", "native-prefix"].includes(input.contextMode)) fail("Unsupported worker context mode.");
  if (
    input.contextMode === "native-prefix" &&
    (typeof input.selectedContext !== "string" || !input.selectedContext.trim() || Buffer.byteLength(input.selectedContext) > 16 * 1024)
  )
    fail("Native-prefix preparation needs bounded selected context for its controlled seed, not a parent thread ID.");
  const request = {
    ...(input.contextMode === "native-prefix" ? { contextMode: "native-prefix" } : {}),
    task: input.task,
    taskKey: input.taskKey || `member-${digest({ task: input.task, role: input.role || "coder" }).slice(0, 24)}`,
    role: input.role || "coder",
    outcome: input.outcome || input.task,
    selectedContext: input.selectedContext ?? "",
    sourcePaths: input.sourcePaths ?? [],
    proposalPaths: input.proposalPaths ?? [],
    model: input.model,
    ...(input.effort === undefined ? {} : { effort: input.effort }),
    runtime,
    timeoutMs: input.timeoutMs ?? 60000,
    instructionScope: input.instructionScope ?? "selected-only",
  };
  if (
    !/^[a-z][a-z0-9-]{0,95}$/.test(request.taskKey) ||
    !["coder", "developer", "reviewer"].includes(request.role) ||
    typeof request.outcome !== "string" ||
    !request.outcome.trim() ||
    typeof request.selectedContext !== "string" ||
    !Array.isArray(request.sourcePaths) ||
    !Array.isArray(request.proposalPaths) ||
    request.sourcePaths.some((value) => typeof value !== "string") ||
    request.proposalPaths.some((value) => typeof value !== "string") ||
    !["selected-only", "host-global"].includes(request.instructionScope) ||
    !Number.isSafeInteger(request.timeoutMs) ||
    request.timeoutMs < 1000 ||
    request.timeoutMs > 3600000 ||
    Buffer.byteLength(JSON.stringify(request)) > 1024 * 1024
  )
    fail("Invalid bounded worker preparation input.");
  request.sourcePaths = [...new Set(request.sourcePaths)].sort();
  request.proposalPaths = [...new Set(request.proposalPaths)].sort();
  return request;
}
function selectedInstructions(codexHome, scope) {
  if (scope === "selected-only") return {};
  for (const name of ["AGENTS.override.md", "AGENTS.md"]) {
    const file = path.join(codexHome, name);
    try {
      const bytes = regular(file, 128 * 1024);
      if (bytes.toString("utf8").trim()) return { [name]: hash(bytes) };
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  return {};
}
function readPrepared(file, root, projectId, sessionId, runId, request = null) {
  // Short local publication/recovery transaction only; never held across
  // discovery, a provider call, a worker lease, or a user's decision.
  return withProjectMutation({ root, scope: "worker-host-preparation" }, () => readPreparedUnlocked(file, root, projectId, sessionId, runId, request));
}
function verifyPreparedPolicy({ policy, request }) {
  try {
    if (request.contextMode === "native-prefix") {
      verifyCodexNativePrefixPolicyPlan(policy);
      if (policy.seed.text !== request.selectedContext) fail("Prepared native prefix differs from the selected input.");
    } else if (policy?.kind === "ClaudeFreshProposalPolicyPlan") {
      verifyClaudeFreshProposalPolicyPlan(policy);
      if (request.runtime !== "claude" || policy.wireModel !== request.model) fail("Prepared Claude policy differs from its request.");
    } else verifyCodexFreshProposalPolicyPlan(policy);
  } catch (cause) {
    if (cause.code !== CODEX_FRESH_PROPOSAL_PINNED_BUILD_CHANGED) throw cause;
    // The old record stays as it is, so its task key keeps this answer. The key
    // is named because Lode derives one when the caller gives none.
    throw Object.assign(
      new Error(
        `The Codex build Lode pins has changed since this worker was prepared. This call started nothing, and nothing is lost. Prepare the task again under a new task key: this one is "${request.taskKey}"; name another with task_key, or --task-key on the command line.`,
      ),
      { code: cause.code, cause },
    );
  }
}
function readPreparedUnlocked(file, root, projectId, sessionId, runId, request = null) {
  // An interrupted link publication is the only accepted two-link state.
  // Validate the payload and exact owned staging path before removing anything.
  const bytes = regular(file, 8 * 1024 * 1024, [1, 2]);
  const record = JSON.parse(bytes);
  const { recordDigest, ...payload } = record;
  if (
    recordDigest !== digest(payload) ||
    record.kind !== "LocalWorkerPreparation" ||
    record.version !== "0.1.0" ||
    record.projectId !== projectId ||
    record.sessionId !== sessionId ||
    record.runId !== runId ||
    record.root !== root ||
    (request && digest(record.request) !== digest(request)) ||
    record.recoveryAuthority !== false
  )
    fail("Prepared worker differs from this exact task/member/lineage.");
  if (
    digest(normalize(record.request)) !== digest(record.request) ||
    digest(record.request.sourcePaths) !== digest(record.sourceBasis.map((entry) => entry.path))
  )
    fail("Preparation read selection does not match its exact source basis.");
  verifyPreparedPolicy(record);
  if (record.policy.effort !== record.request.effort) fail("Prepared policy effort differs from its request.");
  const destination = location(root, projectId, sessionId, runId, record.request.taskKey, false, originalFormat(record.projectBinding));
  if (file !== destination.file && file !== basisFile(destination, record.sourceBasis, record.proposalBasis))
    fail("Preparation file does not match its exact member/basis.");
  if (fs.lstatSync(file).nlink === 2) {
    const stage = path.dirname(record.workspaceBinding.executionRoot);
    if (
      path.dirname(stage) !== destination.parent ||
      !/^selected-[A-Za-z0-9_-]+$/.test(path.basename(stage)) ||
      path.basename(record.workspaceBinding.executionRoot) !== "workspace"
    )
      fail("Interrupted preparation has no exact owned pending path.");
    directory(destination.parent, path.basename(stage), false);
    const pending = path.join(stage, "preparation.json");
    const pendingBytes = regular(pending, 8 * 1024 * 1024, [2]);
    const publishedStat = fs.lstatSync(file),
      pendingStat = fs.lstatSync(pending);
    if (
      !bytes.equals(pendingBytes) ||
      publishedStat.nlink !== 2 ||
      pendingStat.nlink !== 2 ||
      publishedStat.dev !== pendingStat.dev ||
      publishedStat.ino !== pendingStat.ino ||
      !regular(file, 8 * 1024 * 1024, [2]).equals(bytes)
    )
      fail("Interrupted preparation does not own this pending link.");
    fs.unlinkSync(pending);
    if (!regular(file).equals(bytes)) fail("Preparation changed during publication recovery.");
  }
  return record;
}

// Fixed synthetic seam for component tests/embedding; never accepted from wire
// arguments or environment and never produces actual-provider evidence.
export function createLocalWorkerProtocolFixtureBackend({ codexHome, claudeHome = null, environment, spawnImplementation } = {}) {
  if (typeof spawnImplementation !== "function") fail("Expected a model-free schema observer.");
  const capability = Object.freeze(Object.create(null));
  fixtureBackends.set(capability, {
    codexHome: fs.realpathSync(codexHome),
    claudeHome: claudeHome === null ? null : fs.realpathSync(claudeHome),
    environment,
    spawnImplementation,
  });
  return capability;
}

export async function prepareLocalBoundedWorker(input, options = {}) {
  const request = normalize(input, { hostRuntime: options.hostRuntime ?? null });
  try {
    return await prepareLocalBoundedWorkerInternal(request, options);
  } catch (error) {
    // A known input-scope limitation of this optional backend, not permission
    // to discard global instructions, broaden input, or block ordinary work.
    // Unknown policy/integrity/discovery failures remain errors.
    if (
      request.instructionScope !== "selected-only" ||
      error.code !== "CODEX_FRESH_PROPOSAL_POLICY_CONFLICT" ||
      error.reason !== "unselected-global-instructions"
    )
      throw error;
    return {
      status: "unavailable_for_selected_scope",
      code: error.code,
      reason: error.reason,
      taskKey: request.taskKey,
      runtime: request.runtime,
      model: request.model,
      contextMode: request.contextMode || "fresh",
      instructionScope: request.instructionScope,
      modelCallAttempted: false,
      providerContact: codexProviderContact({ threadStartAttempted: false, modelCallAttempted: false }),
      accountInspected: false,
      workersStarted: 0,
      guidance: {
        affectedOperation: "selected-only-managed-worker-preparation",
        ordinaryWorkBlocked: false,
        userActionRequired: false,
        nextStep:
          "Continue direct Lode work or ordinary Host delegation within its existing authorized scope. This managed proposal mode cannot exclude the current CLI global instructions using the audited provider recipe.",
        scopeChange:
          "Do not switch instruction scope, copy authentication, change global settings, or retry automatically. Include global instructions only if their exact transmission is already covered by user authorization; otherwise obtain that specific authorization before a different preparation.",
        alternativeCapabilityVerified: false,
        automaticRetry: false,
        persisted: false,
      },
      grantsPermission: false,
      recoveryAuthority: false,
    };
  }
}

async function prepareLocalBoundedWorkerInternal(
  input,
  { root = ".", supervisorSelection = null, signal, onProcess = () => {}, protocolFixtureBackend = null, hostRuntime = null } = {},
) {
  const request = normalize(input, { hostRuntime }),
    inspected = inspectProject(root),
    projectRoot = fs.realpathSync(root);
  if (inspected.status !== "ready") fail("Initialize or resume this Lode Project before preparing its worker.", "PROJECT_NOT_READY");
  const { projectId } = inspected.project,
    sessionId = inspected.state.sessionId,
    runId = inspected.state.activeRunId || null;
  const memberDestination = location(projectRoot, projectId, sessionId, runId, request.taskKey, true, inspected.storage);
  let destination = memberDestination;
  const sourceBasis = captureWorkerSourceBasis({ root: projectRoot, paths: request.sourcePaths, maxBytes: 1024 * 1024, storage: inspected.storage });
  const proposalBasis = captureWorkerWriteBasis({ root: projectRoot, paths: request.proposalPaths, maxBytes: 1024 * 1024, storage: inspected.storage });
  let record;
  if (fs.existsSync(memberDestination.file)) {
    record = readPrepared(memberDestination.file, projectRoot, projectId, sessionId, runId);
    if (!sameBoundedTask(record.request, request)) fail("Prepared worker differs from this bounded task; only explicit read-evidence reselection is allowed.");
    if (!sameBasis(record, sourceBasis, proposalBasis)) {
      destination = { ...memberDestination, file: basisFile(memberDestination, sourceBasis, proposalBasis) };
      record = fs.existsSync(destination.file) ? readPrepared(destination.file, projectRoot, projectId, sessionId, runId, request) : null;
    }
  }
  if (!record) {
    const fixture = protocolFixtureBackend === null ? null : fixtureBackends.get(protocolFixtureBackend);
    if (protocolFixtureBackend !== null && !fixture) fail("Unrecognized synthetic Host capability.");
    const claude = request.runtime === "claude";
    const hostEnvironment = fixture?.environment || process.env;
    // Claude Code is found on PATH, else through CLAUDE_CODE_EXECPATH in this
    // process's own environment; the probes then discover the same executable.
    const claudeDiscovery = claude && !fixture ? discoverClaudeExecutable({ environment: hostEnvironment }) : null;
    const environment = claudeDiscovery?.discoveryEnvironment || hostEnvironment;
    // The Claude recipe turns every instruction source off; including the user's
    // own instruction file needs a recipe this backend does not have yet.
    if (claude && request.instructionScope !== "selected-only")
      fail(
        "The Claude proposal backend runs with selected-only instruction scope; Host-global instructions are not included.",
        "LOCAL_WORKER_BACKEND_UNAVAILABLE",
      );
    if (claude && fixture && !fixture.claudeHome) fail("This synthetic Host has no Claude provider profile.");
    const target = fixture
      ? { executablePath: fs.realpathSync(process.execPath) }
      : claudeDiscovery || resolveReadOnlyRuntimeExecutableTarget({ runtime: request.runtime, environment });
    // Neither source gave an executable that is safe to spawn directly (a command
    // shim such as claude.cmd, or a link, is not): the refusal names both.
    if (claudeDiscovery?.unusable)
      fail(
        `No Claude Code executable that is safe for direct spawn was discovered by the local Host (PATH: ${claudeDiscovery.unusable.path}; CLAUDE_CODE_EXECPATH: ${claudeDiscovery.unusable.host}).`,
        "LOCAL_WORKER_BACKEND_UNAVAILABLE",
      );
    if (!target.executablePath)
      fail(`${claude ? "Claude Code" : "Codex"} executable was not discovered by the local Host.`, "LOCAL_WORKER_BACKEND_UNAVAILABLE");
    const codexHome = claude ? null : fixture?.codexHome || fs.realpathSync(process.env.CODEX_HOME || path.join(os.homedir(), ".codex"));
    const initialPolicy = claude
      ? buildClaudeFreshProposalPolicyPlan({
          executablePath: target.executablePath,
          environment: fixture ? { HOME: fixture.claudeHome, USERPROFILE: fixture.claudeHome } : hostEnvironment,
          wireModel: request.model,
          effort: request.effort,
          evidenceMode: fixture ? "protocol-fixture" : "actual-provider",
          ...(claudeDiscovery ? { executableSource: claudeDiscovery.source, pathPassedOver: claudeDiscovery.pathPassedOver } : {}),
        })
      : buildCodexFreshProposalPolicyPlan({
          executablePath: target.executablePath,
          codexHome,
          model: `openai/${request.model}`,
          wireModel: request.model,
          effort: request.effort,
          evidenceMode: fixture ? "protocol-fixture" : "actual-provider",
          approvedGlobalInstructionDigests: selectedInstructions(codexHome, request.instructionScope),
        });
    const selection = supervisorSelection || resolveVerifiedProcessSupervisor({ pluginRoot });
    const stage = fs.mkdtempSync(path.join(destination.parent, "selected-"));
    const workspaceBinding = prepareWorkerWorkspace({
      projectRoot,
      workspaceRoot: path.join(stage, "workspace"),
      sourceBasis,
      maxBytes: 1024 * 1024,
      storage: inspected.storage,
    });
    let policy = initialPolicy;
    if (!fixture && !claude) {
      const inventory = await inspectCodexFreshProposalHostInventory({
        policy,
        executionRoot: workspaceBinding.executionRoot,
        controlFile: path.join(stage, "discovery-1.jsonl"),
        supervisorSelection: selection,
        signal,
        onProcess,
      });
      policy = buildCodexFreshProposalPolicyPlan({
        ...initialPolicy,
        ...inventory,
        approvedGlobalInstructionDigests: selectedInstructions(codexHome, request.instructionScope),
      });
      await inspectCodexFreshProposalHostInventory({
        policy,
        executionRoot: workspaceBinding.executionRoot,
        controlFile: path.join(stage, "discovery-2.jsonl"),
        supervisorSelection: selection,
        signal,
        onProcess,
        verifyInventory: true,
      }).catch((cause) => {
        if (cause.code === "LOCAL_WORKER_EFFORT_UNAVAILABLE")
          fail(
            "The installed Codex build does not show model_reasoning_effort in its effective config, so the requested effort cannot be passed on; prepare the worker without an effort.",
            cause.code,
          );
        throw cause;
      });
    }
    let observerFailure;
    const observeSpawn =
      fixture?.spawnImplementation ||
      ((command, args, options) => {
        onProcess({ type: "planned", phase: "runtime-capability", command, args, cwd: options.cwd, parentPid: process.pid, ports: [] });
        const child = spawn(command, args, options);
        child.once("close", (exitCode) => {
          try {
            onProcess({ type: "exit", phase: "runtime-capability", pid: child.pid, exitCode, ports: [] });
          } catch (error) {
            observerFailure ||= error;
          }
        });
        try {
          onProcess({ type: "spawn", phase: "runtime-capability", command, pid: child.pid, parentPid: process.pid, cwd: options.cwd, ports: [] });
        } catch (error) {
          observerFailure ||= error;
          child.kill();
        }
        return child;
      });
    const versionEvidence = await buildRuntimeVersionEvidence({ runtimes: [request.runtime], environment, spawnImplementation: observeSpawn });
    if (observerFailure) throw observerFailure;
    const protocolEvidence = await buildRuntimeProtocolEvidence({
      runtimes: [request.runtime],
      environment,
      versionEvidence,
      spawnImplementation: observeSpawn,
    });
    if (observerFailure) throw observerFailure;
    if (claude) {
      // Observed capability is the trust basis: the help surface must show every
      // option of the recipe, from the same executable the policy binds.
      const observation = protocolEvidence.observations.find((item) => item.runtime === "claude");
      const surface = observation?.capabilities.find((item) => item.capability === "one-shot-invocation-surface");
      if (!observation?.protocolNegotiationObserved || surface?.support !== "observed")
        fail("The installed Claude Code does not show every option of the proposal recipe.", "LOCAL_WORKER_BACKEND_UNAVAILABLE");
      if (!fixture && JSON.stringify(canonical(observation.executable)) !== JSON.stringify(canonical(target.observation)))
        fail("The Claude Code executable changed during preparation.");
      // The shared signals cover part of the recipe; every option must show in
      // the same help bytes the observation read.
      const helpTarget = resolveReadOnlyRuntimeExecutableTarget({ runtime: "claude", environment });
      const help = await readRuntimeRootHelp({ runtime: "claude", executablePath: helpTarget.executablePath, environment, spawnImplementation: observeSpawn });
      if (observerFailure) throw observerFailure;
      const evidenced = observation.probeOutcomes.find((item) => item.name === "root-help");
      if (help.outcome.status !== "verified" || help.outcome.outputDigest !== evidenced?.outputDigest) fail("The Claude Code help changed during preparation.");
      if (request.effort !== undefined && claudeRecipeSurfaceMissing(help.text, [CLAUDE_EFFORT_OPTION]).length)
        fail(
          `The installed Claude Code help does not show ${CLAUDE_EFFORT_OPTION}, so the requested effort cannot be passed on; update Claude Code or prepare the worker without an effort.`,
          "LOCAL_WORKER_EFFORT_UNAVAILABLE",
        );
      const missing = claudeRecipeSurfaceMissing(help.text);
      if (missing.length)
        fail(`The installed Claude Code help does not show every recipe option (missing: ${missing.join(", ")}).`, "LOCAL_WORKER_BACKEND_UNAVAILABLE");
    }
    const projectBinding = buildRuntimeProjectBinding({
      projectId,
      headSessionId: sessionId,
      projectRoot,
      projectStatus: inspected.status,
      versionEvidence,
      protocolEvidence,
      storage: inspected.storage,
    });
    // A controlled seed is a different, explicit two-turn contract, never an
    // arbitrary parent fork or a proof of the stronger code-worker backend.
    if (request.contextMode === "native-prefix") policy = buildCodexNativePrefixPolicyPlan({ freshPolicy: policy, seedText: request.selectedContext });
    // Validate the complete Core request before publishing a reusable Host plan.
    const payload = {
      kind: "LocalWorkerPreparation",
      version: "0.1.0",
      root: projectRoot,
      projectId,
      sessionId,
      runId,
      request,
      policy,
      workspaceBinding,
      sourceBasis,
      proposalBasis,
      protocolEvidence,
      projectBinding,
      recoveryAuthority: false,
    };
    buildRuntimeInvocationAuthorization({ ...authorizationInput(payload), persist: false });
    const pending = path.join(stage, "preparation.json");
    const pendingBytes = Buffer.from(JSON.stringify({ ...payload, recordDigest: digest(payload) }));
    fs.writeFileSync(pending, pendingBytes, { flag: "wx", mode: 0o600 });
    record = withProjectMutation({ root: projectRoot, scope: "worker-host-preparation" }, () => {
      try {
        fs.linkSync(pending, destination.file);
      } catch (error) {
        if (error.code !== "EEXIST") throw error;
      }
      fs.unlinkSync(pending);
      return readPreparedUnlocked(destination.file, projectRoot, projectId, sessionId, runId, request);
    });
  }
  if (!sameBasis(record, sourceBasis, proposalBasis)) fail("Concurrent preparation selected a different source basis; prepare the same member again.");
  if (signal?.aborted) fail("Worker preparation cancelled.", "LOCAL_WORKER_PREPARATION_CANCELLED");
  verifyWorkerWorkspace({ binding: record.workspaceBinding, sourceBasis: record.sourceBasis, storage: originalFormat(record.projectBinding) });
  const built = buildRuntimeInvocationAuthorization(authorizationInput(record));
  if (built.authorization.workerInput.executionBoundary.policyDigest !== hash(JSON.stringify(record.policy))) fail("Prepared policy changed.");
  return {
    status: built.status === "existing" ? "reused" : "prepared",
    taskKey: request.taskKey,
    role: request.role,
    authorizationId: built.authorization.authorizationId,
    model: request.model,
    ...(request.effort === undefined ? {} : { effort: request.effort }),
    runtime: request.runtime,
    sourceCount: record.sourceBasis.length,
    proposalTargetCount: record.proposalBasis.length,
    instructionScope: request.instructionScope,
    evidenceMode: record.policy.evidenceMode,
    contextMode: request.contextMode || "fresh",
    executionPlan: {
      maximumModelTurns: request.contextMode === "native-prefix" ? 2 : 1,
      durableSeedHistory: request.contextMode === "native-prefix",
      inheritsParentThread: false,
      automaticFileApplication: false,
      grantsPermission: false,
    },
    modelCallAttempted: false,
    // Codex only: the Claude backend has no thread request.
    ...(request.runtime === "codex" ? { providerContact: codexProviderContact({ threadStartAttempted: false, modelCallAttempted: false }) } : {}),
    accountInspected: false,
    workersStarted: 0,
    recoveryAuthority: false,
    nextAction: publicHintCall("lode_bounded_worker_start", { task_key: request.taskKey }),
  };
}
function authorizationInput(record) {
  const { request, root, policy, workspaceBinding, sourceBasis, proposalBasis, protocolEvidence, projectBinding } = record;
  const current = inspectProject(root);
  if (
    current.status !== "ready" ||
    current.project.projectId !== record.projectId ||
    current.state.sessionId !== record.sessionId ||
    (current.state.activeRunId || null) !== record.runId
  )
    fail("Session or Run changed during worker preparation; no new authority may use the old Host selection.");
  const boundary = workerPatchProposalExecutionBoundary({ binding: workspaceBinding, policy, sourceBasis, proposalBasis, storage: current.storage });
  return {
    root,
    runtime: request.runtime,
    runtimeSelection: { model: policy.model, ...(policy.effort === undefined ? {} : { effort: policy.effort }) },
    workspaceMode: "read-only",
    scope: record.runId ? { kind: "run" } : { kind: "session", request: request.task },
    protocolEvidence,
    projectBinding,
    limits: { timeoutMs: request.timeoutMs },
    worker: {
      taskKey: request.taskKey,
      role: request.role,
      outcome: request.outcome,
      selectedContext: request.selectedContext,
      sourcePaths: request.sourcePaths,
      proposalPaths: request.proposalPaths,
      executionBoundary: boundary,
    },
  };
}

export async function startLocalBoundedWorker({ root = ".", authorizationId, taskKey, role } = {}, options = {}) {
  if (authorizationId && taskKey) fail("Select a worker by task key or exact authorization, not both.");
  const projectRoot = fs.realpathSync(root);
  const authorization = authorizationId
    ? readRuntimeInvocationAuthorization({ root: projectRoot, authorizationId }).authorization
    : reconcileWorkerMember({ root: projectRoot, taskKey }).authorization;
  if (!authorization.workerInput) fail("This authorization has no retained worker input.", "WORKER_JOB_INPUT_REQUIRED");
  role ??= authorization.workerInput?.role;
  // Repeating a start is a historical job read, not new execution. Preserve
  // that behavior after Run/Session drift or loss of preparation-only state.
  const operational = resolveRuntimeOperationalStateRoot({ projectRoot, storage: originalFormat(authorization), create: false });
  if (fs.existsSync(path.join(operational, "worker-jobs", authorization.projectId, authorization.authorizationId, "binding.json"))) {
    return startBoundedWorkerJob({ root: projectRoot, authorizationId: authorization.authorizationId, role }, options);
  }
  if (options.host) return startBoundedWorkerJob({ root: projectRoot, authorizationId: authorization.authorizationId, role }, options);
  const destination = location(
    projectRoot,
    authorization.projectId,
    sessionIdOf(authorization),
    authorization.scope.runId,
    authorization.workerInput.taskKey,
    false,
    originalFormat(authorization),
  );
  if (!fs.existsSync(destination.file))
    fail(
      "This member has no retained built-in Host preparation. No job was started. Inspect its existing authorization and effects before deciding how to settle this managed task; ordinary independent work remains available.",
      "LOCAL_WORKER_PREPARATION_REQUIRED",
    );
  let record = readPrepared(destination.file, projectRoot, authorization.projectId, sessionIdOf(authorization), authorization.scope.runId);
  if (!sameBasis(record, authorization.workerInput.sourceBasis, authorization.workerInput.proposalBasis)) {
    record = readPrepared(
      basisFile(destination, authorization.workerInput.sourceBasis, authorization.workerInput.proposalBasis),
      projectRoot,
      authorization.projectId,
      sessionIdOf(authorization),
      authorization.scope.runId,
      { ...record.request, sourcePaths: authorization.workerInput.sourceBasis.map((entry) => entry.path) },
    );
  }
  if (
    authorization.workerInput.executionBoundary?.workspaceBindingDigest !== record.workspaceBinding.bindingDigest ||
    authorization.workerInput.executionBoundary?.policyDigest !== hash(JSON.stringify(record.policy))
  )
    fail("Worker authorization does not match its prepared Host.");
  (record.request.contextMode === "native-prefix"
    ? assertCodexNativePrefixPolicy
    : record.policy.kind === "ClaudeFreshProposalPolicyPlan"
      ? assertClaudeFreshProposalPolicy
      : assertCodexFreshProposalPolicy)({
    policy: record.policy,
    authorization,
    workspaceBinding: record.workspaceBinding,
    root: projectRoot,
    verifyWorkspace: verifyWorkerWorkspace,
  });
  const host = createBoundedWorkerJobHost({ policy: record.policy, workspaceBinding: record.workspaceBinding });
  return startBoundedWorkerJob({ root: projectRoot, authorizationId: authorization.authorizationId, role }, { ...options, host });
}
