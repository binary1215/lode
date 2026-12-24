import { inspectStorageReaderCompatibility } from "../world/snapshot-storage-compatibility.mjs";
import { inspectCodexHookTrust } from "../distribution/codex-hook-trust.mjs";
import { verifyWorldModelPointerOriginal } from "../world/world-model.mjs";
import { verifyGraphProjectionPointer } from "../world/graph-projection-adapter.mjs";
import fs from "node:fs";
import { formatForVerifiedOwner, resolveProjectStorage } from "../storage/project-storage-format.mjs";
import { ARTIFACT_COMPOSITION, publicHintCall, publicHintText, publicToolName } from "../lode-artifact-composition.mjs";
import path from "node:path";
import { readProjectDirectionView } from "./project-direction-view.mjs";
import { noteProjectGraphChange, projectGraphIndexPath } from "../world/discovery-index.mjs";
import { fileURLToPath } from "node:url";
import { addedRuntimeName, convergeProjectInstallation, initializeProject, inspectProject, isProjectRecoveryReadable } from "./lode-core.mjs";
import {
  inspectOnboarding,
  inspectOptionalOnboarding,
  inspectOptionalOnboardingForEntry,
  recoverOnboardingPromotion,
  refreshOnboardingCandidates,
  startOnboarding,
} from "./onboarding.mjs";
import { buildRepositorySourceScope } from "../world/repository-source-scope.mjs";
import { inspectRecoveryCheckpointDiagnosis } from "./recovery-checkpoint-diagnosis.mjs";
import { actionability, withExperienceProjections } from "./experience-projection.mjs";
import { linkProjectInstructions, validateInstructionIntegration } from "../storage/project-instruction-link.mjs";
import { inspectPendingProjectImport } from "../storage/project-portability.mjs";
import {
  resumeProjectLocation,
  inspectProjectResumeLocation,
  inspectProjectByteRepairForResume,
  repairProjectBytesForResume,
} from "../storage/project-relocation.mjs";
import {
  withSessionCallContext,
  validateRelocationSessionSelection,
  sessionSelectionUnresolved,
  defaultSessionStatePath,
  sessionStatePath,
} from "./session-routing.mjs";
import { coreEntryGuidance } from "./lode-entry-guidance.mjs";
import { safeSnapshotPath } from "../world/snapshot-storage-codec.mjs";
import { fail, listedFields } from "../core/errors.mjs";
import { hostNotRecordedText } from "../core/refusal-text.mjs";
import { sameFolder } from "../storage/project-root-spelling.mjs";
import { captureEntryBasis } from "./entry-basis-capture.mjs";

export const PROJECT_BOOTSTRAP_PROTOCOL_VERSION = "0.6.0";

const activePluginRoot = fs.realpathSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", ".."));
const packageVersion = JSON.parse(fs.readFileSync(path.join(activePluginRoot, "package.json"), "utf8")).version;

const PROJECT_PROFILES = new Set(["core", "product"]);

const ALLOWED_ONBOARDING_FIELDS = new Set(["mode", "storage", "brief", "semanticProposal", "sourceScope"]);

function validateOnboardingInput(value) {
  const source = value == null ? {} : value;
  if (!source || typeof source !== "object" || Array.isArray(source)) {
    fail("Onboarding input must be an object.", "PROJECT_BOOTSTRAP_INPUT_INVALID");
  }
  const unexpected = Object.keys(source).filter((field) => !ALLOWED_ONBOARDING_FIELDS.has(field));
  if (unexpected.length) fail(`Onboarding input contains unsupported fields: ${listedFields(unexpected.sort())}`, "PROJECT_BOOTSTRAP_INPUT_INVALID");
  if (source.sourceScope != null) buildRepositorySourceScope(source.sourceScope);
  return source;
}

function validateProfile(value) {
  const profile = value == null ? "core" : String(value).trim();
  if (!PROJECT_PROFILES.has(profile)) {
    fail(`Project profile must be one of: ${[...PROJECT_PROFILES].join(", ")}.`, "PROJECT_BOOTSTRAP_PROFILE_INVALID");
  }
  return profile;
}

const WITHOUT_PRODUCT_GOVERNANCE = ["initialized", "migration_required", "not_transferred"];

function onboardingSummary(inspected) {
  if (inspected.status === "not_transferred")
    return {
      status: inspected.status,
      reasonCode: inspected.reasonCode,
      candidateSetId: null,
      candidateCount: null,
      verification: inspected.verification,
    };
  if (inspected.status === "integrity_attention")
    return {
      status: inspected.status,
      reasonCode: inspected.reasonCode,
      candidateSetId: null,
      candidateCount: null,
      verification: "unverified",
    };
  // A legacy Project: no onboarding state is recorded.
  if (inspected.status === "migration_required")
    return { status: inspected.status, phase: inspected.migration.phase, candidateSetId: null, candidateCount: null };
  const latestReviewDecisionId = inspected.state.latestReviewDecisionId ?? inspected.state.reviewDecisionId ?? null;
  return {
    status: inspected.status,
    phase: inspected.state.phase,
    stateRevision: inspected.state.stateRevision,
    storageMode: inspected.storageSelection.mode,
    candidateSetId: inspected.state.candidateSetId,
    candidateCount: inspected.candidateSet?.candidates.length || 0,
    latestReviewDecisionId,
    reviewDecisionId: latestReviewDecisionId,
    productModelId: inspected.state.productModelId,
    worldModelId: inspected.state.worldModelId,
    sourceSnapshotId: inspected.state.sourceSnapshotId,
  };
}

function productReadiness(status) {
  const states = {
    not_transferred: {
      state: "not_transferred",
      status: "core_ready",
      action: "work_directly",
      summary:
        "Selected Core/Session originals were transferred. Optional Product governance and World data were outside this bundle; they were not recreated or judged corrupt.",
    },
    integrity_attention: {
      state: "integrity_attention",
      status: "product_integrity_attention",
      action: "inspect_product_governance",
      summary: "Core remains available. Inspect optional Product evidence before work that depends on it; no automatic repair or new review is performed.",
    },
    initialized: {
      state: "not_activated",
      status: "core_ready",
      action: "work_directly",
      summary: "The constitutional Core is ready. Use Product governance only when product meaning or governed projections are needed.",
    },
    migration_required: {
      state: "migration_required",
      status: "product_migration_required",
      action: "resume_product_governance",
      summary: "Core is ready, but legacy Product onboarding state must be migrated before Product governance can continue.",
    },
    awaiting_evidence: {
      state: "evidence_required",
      status: "product_evidence_required",
      action: "provide_product_evidence",
      summary: "Product governance is active and needs a user-owned brief or a fresh Lode semantic proposal bound to current repository evidence.",
    },
    awaiting_review: {
      state: "review_required",
      status: "product_review_required",
      action: "review_product_candidates",
      summary: "Evidence-linked Product candidates are waiting for an explicit user ReviewDecision.",
    },
    revision_required: {
      state: "review_required",
      status: "product_review_required",
      action: "review_product_candidates",
      summary: "A revised Product candidate set is waiting for an explicit user ReviewDecision.",
    },
    rejected: {
      state: "rejected",
      status: "product_rejected",
      action: "resume_product_governance",
      summary: "The current Product candidate set was rejected. Core remains ready and Product governance may be resumed explicitly.",
    },
    ready: {
      state: "ready",
      status: "product_ready",
      action: "work_with_product_context",
      summary: "Core and the reviewed Product/World path are ready for task-scoped use.",
    },
    ready_world_unchecked: {
      state: "reviewed_world_unchecked",
      status: "core_ready",
      action: "work_directly",
      summary:
        "Core and reviewed Product originals are available. Detailed World freshness was not inspected for this conversation; continue the task and validate World evidence only when it is needed.",
    },
    ready_world_changed: {
      state: "refresh_required",
      status: "product_refresh_required",
      action: "refresh_product_world",
      summary: "Reviewed Product Canon is preserved, but its derived World projection must be refreshed or reconciled.",
    },
    promotion_recovery_pending: {
      state: "refresh_required",
      status: "product_refresh_required",
      action: "resume_product_governance",
      summary:
        "The Product decision is already recorded. Product resume completes its interrupted application and derived projection without another user review; ordinary Core work remains available.",
    },
    review_recovery_pending: {
      state: "refresh_required",
      status: "product_refresh_required",
      action: "resume_product_governance",
      summary:
        "The revision or rejection is already recorded. Product resume completes its interrupted application without another user decision; ordinary Core work remains available.",
    },
  };
  return (
    states[status] || {
      state: "inspection_required",
      status: "product_inspection_required",
      action: "inspect_product_governance",
      summary: `Product governance reported an unrecognized state: ${status}.`,
    }
  );
}

// Machine-emitted CLI hints use the entry point every install has; the
// `<identity>-agent` launcher exists only after scripts/install.sh|ps1.
const CLI_DISPLAY = `node <plugin-root>/scripts/${ARTIFACT_COMPOSITION.identity}.mjs`;

// An MCP entrypoint as mcpTool + mcpArguments: the grouped tool and its action.
function hintEntrypoint(operation) {
  const { tool, arguments: args } = publicHintCall(operation);
  return { mcpTool: tool, mcpArguments: args };
}

function contextReadiness({ coreState, productState, onboardingInspection = null }) {
  const entrypoint = {
    cli: `${CLI_DISPLAY} context-prepare <project> --task <exact-task>`,
    ...hintEntrypoint("lode_context_prepare"),
  };
  if (coreState !== "ready")
    return {
      state: "blocked",
      repositoryEvidence: "blocked-until-core-ready",
      worldModelId: null,
      entrypoint,
    };
  if (productState === "integrity_attention")
    return {
      state: "curated-only",
      repositoryEvidence: "unverified-excluded",
      worldModelId: null,
      entrypoint,
    };
  if (onboardingInspection?.worldModel?.status === "not-inspected")
    return {
      state: "world-not-inspected",
      repositoryEvidence: "not-inspected",
      worldModelId: null,
      entrypoint,
    };
  if (onboardingInspection?.worldModel?.status === "current")
    return {
      state: "repository-ready",
      repositoryEvidence: "available-current-world",
      worldModelId: onboardingInspection.worldModel.worldModelId,
      entrypoint,
    };
  if (productState === "refresh_required" || onboardingInspection?.worldModel)
    return {
      state: "world-refresh-required",
      repositoryEvidence: onboardingInspection?.worldModel?.status === "unavailable" ? "missing-excluded" : "stale-excluded",
      worldModelId: onboardingInspection?.worldModel?.status === "unavailable" ? null : onboardingInspection?.worldModel?.worldModelId || null,
      entrypoint,
    };
  return {
    state: "curated-only",
    repositoryEvidence: "requires-explicit-product-world",
    worldModelId: null,
    entrypoint,
  };
}

// The same comparison as a resume makes: the record as it is written, so whatever
// matches is the running folder and a resume leaves it. Null: no Project was read.
const matchesActivePluginRoot = (projectInspection) =>
  projectInspection?.installation ? sameFolder(projectInspection.installation.pluginRoot, activePluginRoot) : null;
// The record is a Project file and can arrive with a repository. Only one line that
// starts as an absolute path does, on this or another system, is passed on. A real
// folder with a format character in its name, or a longer one, is not shown either.
const RECORDED_FOLDER_MAX_LENGTH = 1024;
const plausibleFolder = (value) =>
  typeof value === "string" && value.length <= RECORDED_FOLDER_MAX_LENGTH && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value) && path.win32.isAbsolute(value);

// Only status and doctor show it: the folder of the program that answers, and the
// one the Project records, which stays behind after an update until a resume.
// Without an inspection the recorded folder was not read, and the answer omits it.
// A record that cannot be shown, or is missing, gives `recordedPath: null, recordedMatches: false`.
export function withPluginFolder(value, projectInspection) {
  if (!projectInspection) return { ...value, pluginFolder: { path: activePluginRoot } };
  const recorded = projectInspection.installation?.pluginRoot,
    recordedMatches = matchesActivePluginRoot(projectInspection);
  return { ...value, pluginFolder: { path: activePluginRoot, recordedPath: recordedMatches || plausibleFolder(recorded) ? recorded : null, recordedMatches } };
}

function runtimeProjection(projectInspection = null) {
  const configuredPackageVersion = projectInspection?.installation?.packageVersion || null;
  const configuredRootMatchesLoaded = matchesActivePluginRoot(projectInspection);
  const state =
    configuredPackageVersion == null
      ? "version-unrecorded"
      : configuredPackageVersion === packageVersion && configuredRootMatchesLoaded
        ? "current"
        : "project-integration-outdated";
  return {
    activePackageVersion: packageVersion,
    loadedPackageVersion: packageVersion,
    loadedPackageScope: "executing-cli-or-library-not-host-tool-inventory",
    hostLoadObservation: "not-observed-by-project-package-inspection",
    configuredPackageVersion,
    configuredRootMatchesLoaded,
    state,
    restartRequired: state === "project-integration-outdated",
    restartReason: state === "project-integration-outdated" ? "project-integration-points-to-a-different-package-root-or-version" : null,
    reloadSequence: state === "project-integration-outdated" ? ["converge-project-integration", "restart-host"] : [],
    reloadPolicy: "restart-host-after-install-or-upgrade",
    providerSessionIdentityPersisted: false,
    compactionLifecycle: {
      conversationEntryRecovery: "active",
      injectedHostContract: "active",
      packagedProviderEventAdapters: {
        claude: "not-bound",
        codex: "not-bound",
        opencode: "not-bound",
      },
      unavailableBehavior: "non-blocking-p2-artifact-entry-recovery",
    },
  };
}

export function recoveryReadiness(projectInspection, { includeRestore = false } = {}) {
  const authority = {
    advisoryOnly: true,
    writesRecoveryDirection: false,
    consumesContinuation: false,
    attachesProvider: false,
  };
  if (projectInspection.status === "not_initialized") {
    return {
      state: "unavailable-until-core-ready",
      currentCheckpoint: false,
      restorable: false,
      ...actionability({ headActionRequired: false }),
      authority,
    };
  }
  if (!isProjectRecoveryReadable(projectInspection)) {
    return {
      state: "blocked-by-core-drift",
      currentCheckpoint: Boolean(projectInspection.state?.latestCheckpoint),
      restorable: false,
      ...actionability({
        headActionRequired: true,
        recoveryDependentWorkBlocked: Boolean(projectInspection.state?.latestCheckpoint),
        blockedOperations: ["lode-managed-mutation", ...(projectInspection.state?.latestCheckpoint ? ["checkpoint-dependent-work"] : [])],
      }),
      reasonCode: "CORE_DRIFT",
      authority,
    };
  }
  if (!projectInspection.state.latestCheckpoint) {
    return {
      state: "no-current-checkpoint",
      currentCheckpoint: false,
      restorable: false,
      ...actionability(),
      authority,
    };
  }
  const diagnosis = inspectRecoveryCheckpointDiagnosis({ root: projectInspection.project.projectRoot, includeRestore });
  if (diagnosis.diagnosis.state === "no-current-checkpoint") {
    return {
      state: "no-current-checkpoint",
      currentCheckpoint: false,
      restorable: false,
      ...actionability(),
      authority,
    };
  }
  if (new Set(["verified-checkpoint", "verified-checkpoint-with-missing-result-evidence"]).has(diagnosis.diagnosis.state)) {
    return {
      state: "verified-current-checkpoint",
      currentCheckpoint: true,
      restorable: true,
      ...actionability({
        headActionRequired: diagnosis.headActionRequired,
        recoveryDependentWorkBlocked: diagnosis.recoveryDependentWorkBlocked,
        blockedOperations: diagnosis.recoveryDependentWorkBlocked ? ["run-storage-transition"] : [],
      }),
      checkpointId: diagnosis.currentCheckpoint.checkpointId,
      sessionRestoreId: diagnosis.artifactRecovery.sessionRestoreId,
      currentExecutionStatus: diagnosis.artifactRecovery.currentExecutionStatus,
      reasonCode: diagnosis.diagnosis.reasonCode,
      optionalResultEvidence: diagnosis.artifactRecovery.optionalResultEvidence,
      reviewDependentWorkBlocked: diagnosis.reviewDependentWorkBlocked,
      checkpointUpdate: diagnosis.checkpointUpdate,
      semanticFreshness: diagnosis.semanticFreshness,
      observationConsistency: diagnosis.observationConsistency,
      recoveryNextHeadAction: diagnosis.nextHeadAction,
      ...(includeRestore ? { restore: diagnosis.restore } : {}),
      authority,
    };
  }
  return {
    state: "attention-required",
    currentCheckpoint: Boolean(diagnosis.currentCheckpoint.checkpointId),
    restorable: false,
    ...actionability({
      headActionRequired: true,
      recoveryDependentWorkBlocked: diagnosis.recoveryDependentWorkBlocked,
      blockedOperations: diagnosis.recoveryDependentWorkBlocked ? ["checkpoint-dependent-work"] : [],
    }),
    reasonCode: diagnosis.diagnosis.reasonCode,
    checkpointDiagnosis: diagnosis.diagnosis.state,
    checkpointUpdate: diagnosis.checkpointUpdate,
    semanticFreshness: diagnosis.semanticFreshness,
    observationConsistency: diagnosis.observationConsistency,
    recoveryNextHeadAction: diagnosis.nextHeadAction,
    authority,
  };
}

const worldIsAbsent = (onboardingInspection) => onboardingInspection?.worldModel?.status === "unavailable";

// What a graph search answers until the World is refreshed or rebuilt.
function discoveryMeanwhile(onboardingInspection) {
  const search = publicHintText("lode_project_graph");
  return worldIsAbsent(onboardingInspection)
    ? `Until then ${search} answers from the Project's records (Sessions, work, direction) and finds nothing about code; read the source files for that.`
    : `Until then ${search} still answers from the last World. If a file changed since, it marks all code as not current and gives no relations between code; files added since are not found.`;
}

function entrypoint(action, onboardingInspection = null) {
  const worldAbsent = worldIsAbsent(onboardingInspection);
  const entries = {
    initialize_core: {
      cli: `${CLI_DISPLAY} init <project> --runtime <runtimes>`,
      mcpTool: publicToolName("lode_project_initialize_or_resume"),
      mcpArguments: { profile: "core" },
    },
    resume_line_ending_repair: {
      cli: `${CLI_DISPLAY} resume <project>`,
      mcpTool: publicToolName("lode_project_initialize_or_resume"),
      mcpArguments: { profile: "core" },
      note: "Explicit resume restores the recorded bytes; status never repairs.",
    },
    review_managed_projection_drift: {
      cli: `${CLI_DISPLAY} doctor <project>`,
      mcpTool: publicToolName("lode_project_status"),
      note: "Review each reported managed-file drift before choosing an explicit repair.",
    },
    work_directly: {
      cli: null,
      mcpTool: null,
      note: "Continue the current authorized task using supplied context. Inspect status only for a relevant change or diagnosis.",
    },
    provide_product_evidence: {
      cli: `${CLI_DISPLAY} resume <project> --profile product --input <onboarding.json>`,
      mcpTool: publicToolName("lode_project_initialize_or_resume"),
      mcpArguments: { profile: "product" },
    },
    review_product_candidates: {
      cli: `${CLI_DISPLAY} onboarding-status <project>`,
      ...hintEntrypoint("lode_onboarding_guide"),
    },
    resume_product_governance: {
      cli: `${CLI_DISPLAY} resume <project> --profile product`,
      mcpTool: publicToolName("lode_project_initialize_or_resume"),
      mcpArguments: { profile: "product" },
    },
    refresh_product_world: {
      cli: worldAbsent ? `${CLI_DISPLAY} world-index <project>` : `${CLI_DISPLAY} world-refresh <project>`,
      worldOperation: worldAbsent ? "rebuild" : "incremental-refresh",
      ...hintEntrypoint("lode_world_refresh"),
      note: `${worldAbsent ? "The derived World is absent; it is built from the files, retained Canon and evidence, and no Product reapproval is needed. " : ""}It can take minutes in a large repository. The MCP tool works in a process of its own and waits up to 45 seconds; if it answers "running", ${publicHintText("lode_incremental_refresh_status")} says later how it ended.`,
    },
    work_with_product_context: {
      cli: null,
      mcpTool: null,
      note: "Continue the user's task with the needed files and available Product evidence. Prepare a Capsule only for reproducible selected-context handoff, durable Run or recovery needs.",
      optionalContextTool: publicHintText("lode_context_prepare"),
    },
    inspect_product_governance: {
      cli: `${CLI_DISPLAY} onboarding-status <project>`,
      ...hintEntrypoint("lode_onboarding_guide"),
    },
  };
  return entries[action];
}

function capabilityGuide({ coreState, productState, contextState, runtimes = [] }) {
  const coreAvailable = coreState === "ready";
  const blocked = coreAvailable ? null : "blocked-until-core-ready";
  return [
    {
      id: "direct-work",
      // Core readiness scopes HEAD-managed capabilities, never ordinary work.
      availability: "available",
      useWhen: "The task can be completed coherently in the current Project and Session without durable execution governance.",
      entrypoint: "Use the active coding conversation; Lode artifacts are not required for ordinary edits.",
    },
    {
      id: "product-governance",
      availability:
        blocked ||
        (productState === "not_activated"
          ? "available-not-activated"
          : productState === "reviewed_world_unchecked"
            ? "available-on-demand"
            : productState === "ready"
              ? "active-ready"
              : "active-action-required"),
      useWhen: "The task needs reviewed product meaning, World/Graph evidence, or governed document projections.",
      entrypoint: `${publicToolName("lode_project_initialize_or_resume")} profile=product, then ${publicHintText("lode_onboarding_guide")}`,
    },
    {
      id: "context-compiler",
      availability: blocked || contextState.repositoryEvidence,
      useWhen:
        "Reproducible selected-context handoff, a durable Run or recovery actually needs a Capsule. Ordinary reading/editing uses needed files directly; the Compiler does not decide semantic sufficiency.",
      entrypoint: publicHintText("lode_context_prepare"),
    },
    {
      id: "durable-run",
      availability: blocked || "available-on-demand",
      useWhen: "Execution is long, risky, review-sensitive, or must survive provider/context loss.",
      entrypoint: "WholePlanSnapshot -> ExecutionContract + ContextCapsule -> ResultPacket -> Fresh Lode review",
    },
    {
      id: "bounded-workers",
      availability: blocked || "requires-session-or-run-authorization",
      useWhen: "Inspect or settle retained managed work, not ordinary parallel delegation or an automatic fallback.",
      entrypoint:
        "Use exact status/cancel diagnostics; explicit retained-work maintenance keeps original authorization and effect checks. Ordinary delegation uses available Host tools.",
    },
    {
      id: "compaction-recovery",
      availability: blocked || "available-on-demand",
      useWhen: "Direction must survive intentional compaction or provider replacement.",
      entrypoint: "Prepare and verify an immutable checkpoint before one-shot continuation.",
    },
    {
      id: "provider-runtime",
      availability: blocked || "requires-capability-inspection-and-authorization",
      useWhen: "A selected provider must execute an explicitly bounded Session or Run action.",
      entrypoint: `${publicHintText("lode_runtime_adapters")}, then an exact ExecutionAuthorization`,
      selectedRuntimes: runtimes,
    },
  ];
}

// Local configuration evidence only. Do not attach it to Project canon or infer
// the effective merged Host config, plugin loading, or a live MCP connection.
function opencodeConnection(projectInspection) {
  if (!projectInspection.project?.runtimes?.includes("opencode")) return null;
  const root = projectInspection.project.projectRoot,
    storage = projectInspection.storage;
  const expected = ["generated/" + formatForVerifiedOwner(storage).dialect + "-instructions.md", "instructions/project.md"].map(
    (relative) => storage.directory + "/" + relative,
  );
  const projection = storage.directory + "/generated/opencode.json";
  const observation = {
    configPath: "opencode.json",
    projection,
    scope: "bounded-local-files-only; merged Host configuration not inspected",
    hostLoaded: "unknown",
    ordinaryWorkBlocked: false,
    persisted: false,
    instructions: {},
    mcp: {},
  };
  function readText(relative) {
    const file = safeSnapshotPath(root, path.join(root, relative));
    let descriptor;
    try {
      descriptor = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
      const before = fs.fstatSync(descriptor);
      if (!before.isFile() || before.nlink !== 1 || before.size > 1024 * 1024)
        throw Object.assign(new Error("Uninspectable configuration"), { code: "CONFIG_UNAVAILABLE" });
      const buffer = Buffer.alloc(before.size + 1),
        count = fs.readSync(descriptor, buffer, 0, buffer.length, 0);
      const after = fs.fstatSync(descriptor),
        named = fs.lstatSync(file);
      if (
        count !== before.size ||
        before.size !== after.size ||
        before.mtimeMs !== after.mtimeMs ||
        named.isSymbolicLink() ||
        named.dev !== before.dev ||
        named.ino !== before.ino ||
        named.size !== after.size ||
        named.mtimeMs !== after.mtimeMs
      ) {
        throw Object.assign(new Error("Configuration changed during inspection"), { code: "CONFIG_CHANGED_CONCURRENTLY" });
      }
      const bytes = buffer.subarray(0, count),
        text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      if (text.includes("\0")) throw Object.assign(new Error("Unsupported configuration encoding"), { code: "CONFIG_UNAVAILABLE" });
      return { bytes, text };
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    } finally {
      if (descriptor !== undefined) fs.closeSync(descriptor);
    }
  }
  const unknown = (reason) => ({
    ...observation,
    configStatus: "unknown",
    reasonCode: reason,
    instructions: {
      status: "unknown",
      nextAction: "Inspect the existing instructions and AGENTS.md in place; reuse sufficient links instead of adding duplicates.",
    },
    mcp: { status: "unknown", nextAction: `Inspect the existing MCP entry against ${projection}; preserve disabled entries and user overrides.` },
  });
  try {
    // OpenCode supports JSONC and layered configs. This observer deliberately
    // does not strip comments or pretend to implement the Host's merge parser.
    if (fs.lstatSync(path.join(root, "opencode.jsonc"), { throwIfNoEntry: false })) return unknown("JSONC_CONFIG_NOT_INTERPRETED");
    const original = readText("opencode.json");
    const config = original ? JSON.parse(original.text) : {};
    if (!config || typeof config !== "object" || Array.isArray(config)) return unknown("CONFIG_SHAPE_UNKNOWN");
    observation.configStatus = original ? "observed" : "missing";
    const list = config.instructions;
    const invalidInstructions = list !== undefined && (!Array.isArray(list) || list.some((item) => typeof item !== "string"));
    const normalized = (invalidInstructions ? [] : list || []).map((item) =>
      /[*?{}]/.test(item) ? item : path.relative(root, path.resolve(root, item)).replaceAll("\\", "/"),
    );
    let missing = expected.filter((item) => !normalized.includes(item));
    let agents, agentsError;
    try {
      agents = readText("AGENTS.md");
    } catch (error) {
      agentsError = error.code || "INSTRUCTIONS_UNAVAILABLE";
    }
    const managedAgents =
      projectInspection.project.integrations?.codex?.status === "managed" && !projectInspection.drift.some((item) => item.path === "AGENTS.md") && agents;
    const explicitLink = agents?.text.includes(`For Lode work, read \`${expected[0]}\` and \`${expected[1]}\`.`);
    const referenced = agents && expected.some((item) => agents.text.includes(item));
    if (managedAgents || explicitLink) missing = [];
    observation.instructions = {
      status: missing.length ? (referenced || normalized.some((item) => /[*?{]/.test(item)) ? "unknown" : "missing") : "configured",
      via: managedAgents ? "managed-AGENTS.md" : explicitLink ? "explicit-AGENTS.md-link" : "instructions-array",
      missing,
      duplicateCount: normalized.length - new Set(normalized).size,
      nextAction: !missing.length
        ? "Reuse the existing instruction connection; do not add duplicates. Host consumption remains unverified."
        : referenced
          ? "Review the existing AGENTS.md reference in place before adding anything; do not duplicate a sufficient connection."
          : `Use ${projection} for only the missing instructions: ${missing.join(", ")}. Edit within existing setup authority; preserve order and settings.`,
    };
    if (invalidInstructions || (agentsError && missing.length))
      observation.instructions = {
        status: "unknown",
        reasonCode: agentsError || "CONFIG_INSTRUCTIONS_SHAPE_UNKNOWN",
        nextAction:
          "Inspect only the existing instruction configuration in place; do not rewrite or duplicate it. The independently observed MCP entry remains available.",
      };
    const invalidMcp = config.mcp !== undefined && (!config.mcp || typeof config.mcp !== "object" || Array.isArray(config.mcp));
    const entries = [];
    for (const [key, item] of Object.entries(invalidMcp ? {} : config.mcp || {})) {
      const conventional = ["lode", "head"].includes(key),
        command = item?.command;
      let status = "conflicting",
        reason = "different-launch";
      if (
        item?.type === "local" &&
        Array.isArray(command) &&
        command.length === 2 &&
        typeof command[0] === "string" &&
        typeof command[1] === "string" &&
        /^node(?:\.exe)?$/i.test(path.basename(command[0]))
      ) {
        if (command[1] === "{env:LODE_PLUGIN_ROOT}/scripts/mcp-server.mjs") {
          status = "unknown";
          reason = "host-plugin-root-substitution-unverified";
        } else if (/[{}$]/.test(command[1])) {
          status = "unknown";
          reason = "host-variable-unresolved";
        } else {
          try {
            const script = path.join(projectInspection.installation.pluginRoot, "scripts/mcp-server.mjs");
            if (sameFolder(fs.realpathSync(path.resolve(root, command[1])), fs.realpathSync(script))) {
              status = "configured";
              reason = "exact-local-script";
            }
          } catch {
            /* Unresolved files, or a recorded folder that is no path, are not evidence of a working launch. */
          }
        }
      }
      // A variable-shaped command alone does not identify Lode. Unrelated
      // servers stay unrelated; a nonconventional alias needs the exact script.
      if (!conventional && status !== "configured") continue;
      if (item?.enabled === false) {
        status = "disabled";
        reason = "user-disabled-entry";
      }
      entries.push({ key, status, reason });
    }
    const state = entries.length > 1 ? "multiple-entries" : entries[0]?.status || "missing";
    observation.mcp = {
      status: state,
      entries,
      nextAction:
        state === "configured"
          ? "Reuse the existing exact launch; no duplicate server is needed. Actual Host loading remains unverified."
          : state === "missing"
            ? `Compare the missing Lode MCP entry with ${projection}; add only that entry within the current authorized setup request, preserving other servers, model and permissions.`
            : state === "unknown"
              ? "Verify the launch variable (normally LODE_PLUGIN_ROOT) in the OpenCode Host or its existing managed plugin resolver; do not replace it or infer loading from this process environment."
              : "Preserve the existing entries and disabled state. Resolve only the specific override or duplicate with the user when that change is needed; ordinary work continues.",
    };
    if (invalidMcp)
      observation.mcp = {
        status: "unknown",
        reasonCode: "CONFIG_MCP_SHAPE_UNKNOWN",
        nextAction: `Inspect only the existing MCP shape against ${projection}; preserve the independent instruction connection and user settings.`,
      };
    // A read observation cannot lock an external editor. Detect an observed
    // change across this bounded inspection; never write/repair the config.
    const latest = readText("opencode.json");
    if (original ? !latest?.bytes.equals(original.bytes) : latest) return unknown("CONFIG_CHANGED_CONCURRENTLY");
    return observation;
  } catch (error) {
    return unknown(error instanceof SyntaxError ? "JSON_OR_JSONC_NOT_INTERPRETED" : error.code || "CONFIG_UNAVAILABLE");
  }
}

function projectExperience(projectInspection, onboardingInspection = null, recoveryOverride = null) {
  if (projectInspection.status === "not_initialized") {
    const action = "initialize_core";
    const context = contextReadiness({ coreState: "not_initialized", productState: "unavailable" });
    return withExperienceProjections(
      {
        kind: formatForVerifiedOwner(projectInspection.storage).kind("LodeProjectExperienceProjection"),
        protocolVersion: PROJECT_BOOTSTRAP_PROTOCOL_VERSION,
        status: "not_initialized",
        projectRoot: projectInspection.projectRoot,
        readiness: {
          core: { state: "not_initialized", managedProjectionDriftCount: 0 },
          product: { state: "unavailable", governanceActivated: false, onboardingStatus: null },
          context,
          recovery: recoveryOverride || recoveryReadiness(projectInspection),
        },
        nextAction: {
          id: action,
          summary: "Initialize the constitutional Core and one canonical Project/Session before using optional capabilities.",
          entrypoint: entrypoint(action),
        },
        capabilities: capabilityGuide({ coreState: "not_initialized", productState: "unavailable", contextState: context }),
        runtime: runtimeProjection(projectInspection),
        authority: { advisoryOnly: true, persisted: false, mutatesProject: false, activatesCapabilities: false, grantsAuthorization: false },
      },
      projectInspection.storage,
    );
  }

  const pendingCandidateNeedsWorld =
    ["awaiting_review", "revision_required"].includes(onboardingInspection?.status) &&
    onboardingInspection.worldModel?.status !== "not-inspected" &&
    (onboardingInspection.worldModel?.status !== "current" || onboardingInspection.worldModel.matchesCandidateSource === false);
  const product = onboardingInspection
    ? productReadiness(pendingCandidateNeedsWorld ? "ready_world_changed" : onboardingInspection.status)
    : {
        state: "inspection_blocked",
        status: "core_drifted",
        action: "review_managed_projection_drift",
        summary: "Managed project projections have drifted. Product readiness is not inferred until Core integrity is restored.",
      };
  const coreState = projectInspection.status === "ready" ? "ready" : "drifted";
  const projectionDriftOnly = coreState === "drifted" && isProjectRecoveryReadable(projectInspection);
  const unrelatedDefaultProductLoss = onboardingInspection?.unavailableDependency === "default-session";
  const context = contextReadiness({ coreState, productState: product.state, onboardingInspection });
  const recovery = recoveryOverride || recoveryReadiness(projectInspection);
  // Same read-only preflight as resume: drift that is only line endings.
  const lineEndingRepair =
    coreState === "drifted" ? inspectProjectByteRepairForResume({ root: projectInspection.project.projectRoot, pluginRoot: activePluginRoot }) : null;
  const action =
    coreState === "ready"
      ? unrelatedDefaultProductLoss
        ? "work_directly"
        : product.action
      : lineEndingRepair
        ? "resume_line_ending_repair"
        : projectionDriftOnly
          ? "work_directly"
          : "review_managed_projection_drift";
  return withExperienceProjections(
    {
      kind: "HeadProjectExperienceProjection",
      protocolVersion: PROJECT_BOOTSTRAP_PROTOCOL_VERSION,
      status: coreState === "ready" ? product.status : "core_drifted",
      project: { ...projectInspection.project, sessionId: projectInspection.state.sessionId },
      ...(projectInspection.project.runtimes.includes("opencode") ? { opencodeConnection: opencodeConnection(projectInspection) } : {}),
      state: projectInspection.state,
      ...readProjectDirectionView({ root: projectInspection.project.projectRoot }),
      drift: projectInspection.drift,
      ...(lineEndingRepair ? { byteRepair: lineEndingRepair } : {}),
      readiness: {
        core: { state: coreState, managedProjectionDriftCount: projectInspection.drift.length, ...(projectionDriftOnly ? { projectionDriftOnly: true } : {}) },
        product: {
          state: product.state,
          governanceActivated:
            onboardingInspection && onboardingInspection.status !== "integrity_attention"
              ? !WITHOUT_PRODUCT_GOVERNANCE.includes(onboardingInspection.status)
              : null,
          onboardingStatus: onboardingInspection?.status || null,
          ...(onboardingInspection?.reasonCode ? { reasonCode: onboardingInspection.reasonCode } : {}),
        },
        context,
        storage: inspectStorageReaderCompatibility({
          root: projectInspection.project.projectRoot,
          storage: projectInspection.storage,
          verifyWorldPointer: (pointer) => verifyWorldModelPointerOriginal(pointer, projectInspection.project.projectId),
          verifyGraphPointer: (pointer) => {
            const ofThisProject = () => {
              if (pointer.projectId !== projectInspection.project.projectId)
                throw Object.assign(new Error("Graph pointer Project mismatch."), { code: "GRAPH_PROJECTION_PROJECT_MISMATCH" });
            };
            try {
              verifyGraphProjectionPointer(pointer, null, projectInspection.storage);
            } catch (error) {
              if (error.unknownPointerFields) ofThisProject();
              throw error;
            }
            ofThisProject();
          },
        }),
        recovery,
      },
      nextAction: {
        id: action,
        summary: unrelatedDefaultProductLoss
          ? "Continue from the selected Session. Optional Product facts depending on the damaged default Session are unavailable; they are not a prerequisite for this work."
          : coreState === "ready"
            ? action === "refresh_product_world"
              ? `${product.summary} ${discoveryMeanwhile(onboardingInspection)}`
              : product.summary
            : lineEndingRepair
              ? "Managed files differ from their recorded bytes only in line endings. Explicit resume restores the recorded bytes and keeps backups; ordinary work is not blocked."
              : projectionDriftOnly
                ? "Continue the task from verified records. Generated projection differences remain untouched; review them only before an affected managed mutation."
                : "Review managed-file drift before any mutating Lode operation. No automatic repair is attempted.",
        entrypoint: entrypoint(action, onboardingInspection),
      },
      capabilities: capabilityGuide({ coreState, productState: product.state, contextState: context, runtimes: projectInspection.project.runtimes }),
      runtime: runtimeProjection(projectInspection),
      ...(projectInspection.project.runtimes.includes("codex")
        ? {
            codexHookTrust: inspectCodexHookTrust({ projectRoot: projectInspection.project.projectRoot, pluginRoot: activePluginRoot }),
          }
        : {}),
      authority: { advisoryOnly: true, persisted: false, mutatesProject: false, activatesCapabilities: false, grantsAuthorization: false },
    },
    projectInspection.storage,
  );
}

// Physical location facts only: no Session selection, recovery, binding lookup,
// publication lock, or adoption. Normal owned roots retain their existing route.
export function inspectProjectLocationExperience({ root = ".", sessionId } = {}) {
  const pendingImport = inspectPendingProjectImport({ root });
  if (pendingImport)
    return withExperienceProjections({
      kind: "LodeProjectExperienceProjection",
      status: "project_import_pending",
      projectRoot: pendingImport.projectRoot,
      projectImport: pendingImport,
      readiness: {
        core: { state: "import_pending" },
        product: { state: "not-inspected" },
        context: { state: "not-inspected" },
        recovery: { state: "not-restored", headActionRequired: true },
      },
      nextAction: {
        id: "continue_selected_import",
        summary:
          "The selected import is incomplete. Reuse its exact bundle through the import entrypoint; ordinary coding remains available and no task execution was replayed.",
        entrypoint: {
          ...publicHintCall("lode_project_bundle_import", { target_root: pendingImport.projectRoot, expected_bundle_id: pendingImport.bundleId }),
          bundleId: pendingImport.bundleId,
          bundleRootHint: pendingImport.bundleRootHint,
        },
      },
      authority: { plane: "P4", advisoryOnly: true, persisted: false, mutatesProject: false, grantsAuthorization: false, writesRecoveryDirection: false },
    });
  const location = inspectProjectResumeLocation({
    root,
    pluginRoot: activePluginRoot,
    validateSelection:
      sessionId === undefined
        ? null
        : (owner) => {
            if (typeof sessionId !== "string") throw new Error("An explicit logical Session route must be text.");
            validateRelocationSessionSelection(owner, { sessionId });
          },
  });
  if (!location) return null;
  const state = location.publicationPending ? "relocation_pending" : "relocation_available";
  return withExperienceProjections({
    kind: "LodeProjectExperienceProjection",
    protocolVersion: PROJECT_BOOTSTRAP_PROTOCOL_VERSION,
    status: state,
    projectRoot: location.projectRoot,
    retainedProject: { projectId: location.projectId, previousRoot: location.previousRoot },
    projectLocation: { ...location, authorityPlane: "P4", executionReplayAllowed: false, nativeBindingTransferred: false },
    selectedSession: { status: "not-inspected", selectionClaimed: false },
    readiness: {
      core: { state },
      product: { state: "not-inspected" },
      context: { state: "not-inspected" },
      recovery: { state: "not-inspected", directionRestored: false, headActionRequired: false },
    },
    nextAction: {
      id: "resume_existing_project",
      summary: `Explicitly resume this existing Project at the new folder; do not initialize a replacement.${
        location.byteRepair ? " Resume first restores the recorded bytes of managed files whose line endings changed (backups are kept)." : ""
      } This read has not selected or restored a Session.`,
      entrypoint: { cli: "resume", tool: "lode_project_initialize_or_resume", profile: "core" },
    },
    authority: { plane: "P4", advisoryOnly: true, persisted: false, mutatesProject: false, grantsAuthorization: false, writesRecoveryDirection: false },
  });
}

function missingDefaultSessionProjection(root, error) {
  if (!["INVALID_CANON", "INVALID_SESSION_CANON", "ENOENT"].includes(error.code)) return null;
  const storage = resolveProjectStorage(root);
  if (!storage) return null;
  const file = defaultSessionStatePath(root, storage);
  if (error.headSessionRecordPath !== file && error.path !== file) return null;
  if (sessionStatePath(root, storage) !== file) return null;
  try {
    fs.lstatSync(file);
    return null;
  } catch (observed) {
    if (observed.code !== "ENOENT") throw error;
  }
  return sessionSelectionUnresolved(root, { reasonCode: "DEFAULT_SESSION_ABSENT" });
}

// `hostRuntime` is the calling Host as the MCP server knows it, or null. Only a
// Host the Project was not set up for changes the answer, by one more field.
export async function inspectProjectExperience({ root = ".", recoveryOverride = null, hostRuntime = null } = {}) {
  const location = inspectProjectLocationExperience({ root });
  if (location) return withPluginFolder(location);
  let project;
  try {
    project = inspectProject(root);
  } catch (error) {
    const projection = missingDefaultSessionProjection(root, error);
    if (projection) return withPluginFolder(projection);
    throw error;
  }
  const onboarding = project.status === "ready" ? await inspectOptionalOnboarding({ root }) : null;
  const experience = withPluginFolder(projectExperience(project, onboarding, recoveryOverride), project);
  const summary = hostNotRecordedText(project.project?.runtimes, hostRuntime);
  return summary
    ? {
        ...experience,
        hostSetup: { status: "host_not_recorded", host: hostRuntime, projectRuntimes: project.project.runtimes, summary, ordinaryWorkBlocked: false },
      }
    : experience;
}

function conversationLocationExperience(root) {
  try {
    return inspectProjectLocationExperience({ root });
  } catch (error) {
    if (error?.code !== "PROJECT_NOT_READY") return null;
    return withExperienceProjections({
      kind: "LodeProjectExperienceProjection",
      protocolVersion: PROJECT_BOOTSTRAP_PROTOCOL_VERSION,
      status: "relocation_blocked",
      projectRoot: path.resolve(root),
      projectLocation: { status: "relocation_blocked", adopted: false, reason: error.message, authorityPlane: "P4", executionReplayAllowed: false },
      selectedSession: { status: "not-inspected", selectionClaimed: false },
      readiness: {
        core: { state: "relocation_blocked", reason: error.message },
        product: { state: "not-inspected" },
        context: { state: "not-inspected" },
        recovery: { state: "not-inspected", directionRestored: false, headActionRequired: false },
      },
      nextAction: { id: "review_managed_projection_drift", summary: error.message, entrypoint: { tool: "lode_project_status" } },
      authority: { plane: "P4", advisoryOnly: true, persisted: false, mutatesProject: false, grantsAuthorization: false, writesRecoveryDirection: false },
    });
  }
}

// Fixed internal consumer boundary. Keep the later managed-file/selected-owner
// observation; the entry's final pointer check does not rehash managed files.
export async function inspectConversationProjectExperience({ root = ".", recoveryOverride = null } = {}) {
  const project = inspectProject(root);
  if (project.status === "not_initialized") {
    // A folder holding a Project recorded for another root is an existing
    // Project: the nested status names resume (or the blocking files), the
    // same as the entry's top level, never Core initialization.
    const location = conversationLocationExperience(root);
    if (location) return location;
  }
  if (project.status !== "ready") return projectExperience(project, null, recoveryOverride);
  return projectExperience(project, await inspectOptionalOnboardingForEntry({ root }), recoveryOverride);
}

function bootstrapResponse({ root, profile, before, installation, onboardingAction, inputDisposition, inspected, extra = {} }) {
  // 4-D (b2): no-op unless the MCP dispatcher opened a capture for a verified caller.
  captureEntryBasis(root);
  const experience = projectExperience(inspectProject(root), inspected);
  return {
    ...experience,
    profile,
    coreGuidance: coreEntryGuidance(),
    profileSemantics: "operation-choice-not-persisted-project-mode",
    projectAction: before.status === "not_initialized" ? "initialized" : "resumed",
    installationAction: installation.status,
    ...(installation.runtimeAddition ? { runtimeAddition: installation.runtimeAddition } : {}),
    ...(installation.location ? { projectLocation: installation.location } : {}),
    ...(installation.byteRepair ? { byteRepair: installation.byteRepair } : {}),
    ...(installation.instructionIntegration ? { instructionIntegration: installation.instructionIntegration } : {}),
    onboardingAction,
    inputDisposition,
    productGovernanceActivated: experience.readiness.product.governanceActivated,
    onboarding: onboardingSummary(inspected),
    ...extra,
  };
}

// The answer after a Host was added, when what it describes can no longer be read.
// The write checked the Project itself, so only the rest is not known.
function additionAnswer({ root, profile, installation, error }) {
  return withExperienceProjections({
    kind: "LodeProjectExperienceProjection",
    protocolVersion: PROJECT_BOOTSTRAP_PROTOCOL_VERSION,
    status: "core_ready",
    projectRoot: fs.realpathSync(path.resolve(root)),
    profile,
    projectAction: "resumed",
    installationAction: installation.status,
    runtimeAddition: installation.runtimeAddition,
    ...(installation.location ? { projectLocation: installation.location } : {}),
    ...(installation.byteRepair ? { byteRepair: installation.byteRepair } : {}),
    unread: { reasonCode: error.code || "PROJECT_STATUS_UNAVAILABLE", message: error.message },
    readiness: {
      core: { state: "ready" },
      product: { state: "not-inspected" },
      context: { state: "not-inspected" },
      recovery: { state: "not-inspected", directionRestored: false, headActionRequired: false },
    },
    nextAction: {
      id: "read_project_status",
      summary: `The Host was added; do not add it again. Read the Project status: it could not be read after the change (${error.message}).`,
      entrypoint: { cli: "status", tool: "lode_project_status" },
    },
    authority: { plane: "P4", advisoryOnly: true, persisted: false, mutatesProject: false, grantsAuthorization: false, writesRecoveryDirection: false },
  });
}

export async function initializeOrResumeProject(options = {}) {
  const runtime = addedRuntimeName(options.addRuntime),
    answer = await initializeOrResume({ ...options, addRuntime: runtime });
  // Some answers end the call before a named Host is added, and are no error.
  return runtime && !answer.runtimeAddition ? { ...answer, runtimeAddition: { runtime, status: "not-added" } } : answer;
}

async function initializeOrResume(options) {
  const {
    root = ".",
    pluginRoot,
    runtimes = null,
    profile: requestedProfile = "core",
    onboarding = null,
    instructionIntegration = null,
    projectSessionRoute = null,
    copiedProject = null,
    addRuntime,
    writeRootInstructionFiles = false,
  } = options;
  validateInstructionIntegration(instructionIntegration);
  const profile = validateProfile(requestedProfile);
  if (addRuntime && (profile !== "core" || instructionIntegration != null))
    fail(
      "Add the Host as its own step, without the product profile or an instruction integration: those steps can fail after the Host was added. Nothing was changed.",
      "PROJECT_RUNTIME_ADDITION_SEPARATE",
    );
  const onboardingInput = validateOnboardingInput(onboarding);
  if (profile === "core" && Object.keys(onboardingInput).length) {
    const fields = Object.keys(onboardingInput).sort().join(", ");
    fail(
      `For Core initialization or resume, omit Product onboarding fields (${fields}). The mode existing/new choice belongs to Product onboarding. Use the explicit product profile when that is the requested outcome.`,
      "PROJECT_BOOTSTRAP_PROFILE_REQUIRED",
    );
  }
  if (copiedProject !== null && copiedProject !== "verified-copy") fail("copiedProject must be verified-copy.", "PROJECT_COPY_CHOICE_INVALID");
  if (inspectPendingProjectImport({ root })) return inspectProjectLocationExperience({ root });
  const route = projectSessionRoute ? { sessionId: projectSessionRoute.sessionId, context: projectSessionRoute.context } : null;
  let contextResolved = false;
  const resolveContext = async () => {
    if (!route || route.context || !projectSessionRoute.resolveContext || contextResolved) return null;
    contextResolved = true;
    try {
      route.context = await projectSessionRoute.resolveContext();
      return null;
    } catch (error) {
      if (route.sessionId === undefined) return error.code || "SESSION_CONTEXT_UNAVAILABLE";
      return null;
    }
  };
  const validateSelection = (owner) => validateRelocationSessionSelection(owner, route ?? {});
  // Decide the explicit copy scope before even an exact-byte repair.
  const locationPreview = inspectProjectResumeLocation({ root, pluginRoot, runtimes, copiedProject, validateSelection });
  if (locationPreview?.requiredChoice && copiedProject !== "verified-copy")
    fail(
      "The initial origin cannot be proved. Choose copiedProject=verified-copy for this exact local copy; no file has been changed.",
      "PROJECT_COPY_CHOICE_REQUIRED",
    );
  if (!locationPreview) {
    const failure = await resolveContext();
    if (failure) return sessionSelectionUnresolved(root, { reasonCode: failure });
  }
  let byteRepair;
  try {
    byteRepair = repairProjectBytesForResume({ root, pluginRoot, runtimes, validateSelection });
  } catch (error) {
    const projection = missingDefaultSessionProjection(root, error);
    if (projection) return projection;
    throw error;
  }
  const location = resumeProjectLocation({ root, pluginRoot, runtimes, copiedProject, validateSelection });
  if (location && byteRepair) location.byteRepair = byteRepair;
  const operation = async () => {
    try {
      return await initializeOrResumeCurrentProject({ ...options, root, profile, onboardingInput, location, byteRepair });
    } catch (error) {
      // What follows the adoption can still be refused; the folder stays adopted.
      if (location) error.message += " Before this, the call adopted this folder for the Project, and that stays.";
      throw error;
    }
  };
  if (!projectSessionRoute) return await operation();
  const unresolved = (reasonCode) => {
    const value = sessionSelectionUnresolved(root, { reasonCode });
    if (!location) return byteRepair ? { ...value, byteRepair } : value;
    const summary = "Project folder location recovery was applied. Logical Session selection and Host linkage remain unconfirmed; no execution was replayed.";
    return {
      ...value,
      projectLocation: location,
      ...(byteRepair ? { byteRepair } : {}),
      nextHeadAction: `${summary} ${value.nextHeadAction}`,
      presentation: { ...value.presentation, mode: "exception", summary },
    };
  };
  const contextFailure = await resolveContext();
  if (contextFailure) return unresolved(contextFailure);
  try {
    return await withSessionCallContext({ root, ...route }, operation);
  } catch (error) {
    if (error.code === "SESSION_SELECTION_LOST") return unresolved(error.code);
    throw error;
  }
}

async function initializeOrResumeCurrentProject({
  root,
  pluginRoot,
  runtimes = null,
  addRuntime = null,
  profile,
  onboardingInput,
  instructionIntegration = null,
  onValidatedSessionSelection = null,
  location = null,
  byteRepair = null,
  installationContext = null,
  writeRootInstructionFiles = false,
}) {
  const before = inspectProject(root);
  let initialization;
  let installation;
  if (before.status === "not_initialized") {
    if (addRuntime)
      fail(
        "Adding a Host needs an existing Lode Project, and this folder holds none. To create one, name its Hosts instead (CLI init --runtime, MCP runtimes). Nothing was created.",
        "NOT_INITIALIZED",
      );
    initialization = initializeProject({ root, pluginRoot, runtimes: runtimes || undefined, installationContext, writeRootInstructionFiles });
    installation = {
      status: "initialized-current",
      projectId: initialization.project.projectId,
      sessionId: inspectProject(root).state.sessionId,
      pluginRootChanged: false,
      updatedManagedFiles: [],
    };
  } else {
    // The answer is put together once before the Host is added, so that a Project
    // that cannot be described is refused with nothing written.
    if (addRuntime && before.status === "ready") {
      const inspected = await inspectOptionalOnboarding({ root }),
        project = { ...before.project, runtimes: [...new Set([...before.project.runtimes, addRuntime])] };
      onboardingSummary(inspected);
      projectExperience({ ...before, project }, inspected);
    }
    initialization = {
      status: "resumed-existing-project",
      project: before.project,
      integrations: before.project.integrations,
    };
    installation = convergeProjectInstallation({
      root,
      pluginRoot,
      runtimes,
      addRuntime,
      onValidatedSessionSelection,
      installationContext,
      writeRootInstructionFiles,
    });
  }
  if (location) installation.location = location;
  // A repair is reported whether or not the folder moved.
  if (byteRepair) installation.byteRepair = byteRepair;

  if (instructionIntegration != null) installation.instructionIntegration = linkProjectInstructions({ root, choice: instructionIntegration });
  if (profile === "product") await recoverOnboardingPromotion({ root });
  // Explicit resume can initialize a missing optional inventory. Existing
  // inventories are refreshed by actual record writers or explicit indexing;
  // unchanged resume must not create a new derived generation after view loss.
  if (!fs.existsSync(path.join(root, projectGraphIndexPath(initialization.storage ?? before.storage)))) noteProjectGraphChange(root);
  if (profile === "core")
    try {
      const inspected = await inspectOptionalOnboarding({ root });
      const productGovernanceActivated = !WITHOUT_PRODUCT_GOVERNANCE.includes(inspected.status);
      return bootstrapResponse({
        root,
        profile,
        onboardingAction:
          inspected.status === "not_transferred"
            ? "optional-state-outside-transfer-scope"
            : productGovernanceActivated
              ? "preserved-existing-state"
              : "not-activated",
        inputDisposition: "not-applicable",
        before,
        installation,
        inspected,
      });
    } catch (error) {
      if (installation.runtimeAddition?.status !== "added") throw error;
      return additionAnswer({ root, profile, installation, error });
    }
  let current = await inspectOnboarding({ root });

  let onboardingAction;
  if (
    ["initialized", "migration_required"].includes(current.status) ||
    (current.status === "rejected" && Object.keys(onboardingInput).length) ||
    (current.status === "awaiting_evidence" && Object.keys(onboardingInput).length)
  ) {
    const started = await startOnboarding({ root, ...onboardingInput });
    onboardingAction = current.status === "initialized" || current.status === "migration_required" ? "started" : "resumed-analysis";
    const inspected = await inspectOnboarding({ root });
    return bootstrapResponse({
      root,
      profile,
      onboardingAction,
      inputDisposition: "applied",
      before,
      installation,
      inspected,
      extra: { onboardingOperationStatus: started.status },
    });
  }

  if (current.status === "awaiting_evidence") {
    return bootstrapResponse({
      root,
      profile,
      onboardingAction: "evidence-required",
      inputDisposition: "semantic-proposal-or-user-brief-required",
      before,
      installation,
      inspected: current,
    });
  }

  if (current.status === "awaiting_review" || current.status === "revision_required") {
    const refresh = await refreshOnboardingCandidates({ root, semanticProposal: onboardingInput.semanticProposal || null });
    current = await inspectOnboarding({ root });
    if (refresh.refreshed) {
      return bootstrapResponse({
        root,
        profile,
        onboardingAction: "refreshed-stale-candidates",
        inputDisposition: Object.keys(onboardingInput).length ? "not-reapplied-to-existing-authority-state" : "not-required",
        before,
        installation,
        inspected: current,
        extra: { previousCandidateSetId: refresh.previousCandidateSetId },
      });
    }
    if (refresh.status === "onboarding_semantic_reproposal_required") {
      const response = bootstrapResponse({
        root,
        profile,
        onboardingAction: "fresh-lode-semantic-reproposal-required",
        inputDisposition: "semantic-proposal-required",
        before,
        installation,
        inspected: current,
        extra: { currentSourceSnapshotId: refresh.currentSourceSnapshotId },
      });
      return {
        ...response,
        status: "product_evidence_required",
        readiness: {
          ...response.readiness,
          product: { ...response.readiness.product, state: "evidence_required" },
        },
        nextAction: {
          id: "provide_product_evidence",
          summary:
            "Repository evidence changed. Re-inspect the current SourceSnapshot and submit a fresh Lode semantic proposal; do not review the stale candidate set.",
          entrypoint: entrypoint("provide_product_evidence"),
        },
      };
    }
  }

  const resumableWithoutMutation = new Set([
    "awaiting_review",
    "revision_required",
    "ready",
    "ready_world_changed",
    "promotion_recovery_pending",
    "review_recovery_pending",
    "rejected",
  ]);
  if (!resumableWithoutMutation.has(current.status)) {
    fail(`Unsupported onboarding resume status: ${current.status}`, "PROJECT_BOOTSTRAP_STATE_UNSUPPORTED");
  }
  return bootstrapResponse({
    root,
    profile,
    onboardingAction:
      current.status === "promotion_recovery_pending"
        ? "approved-projection-pending"
        : current.status === "review_recovery_pending"
          ? "review-projection-pending"
          : current.status === "rejected"
            ? "rejected-preserved"
            : current.status === "awaiting_review" || current.status === "revision_required"
              ? "review-required"
              : "already-ready",
    inputDisposition: Object.keys(onboardingInput).length ? "not-reapplied-to-existing-authority-state" : "not-required",
    before,
    installation,
    inspected: current,
  });
}
