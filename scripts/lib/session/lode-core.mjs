import { verifyImportedDefaultSession } from "./session-import-proof.mjs";
import { ensureProjectStorageIgnore } from "../storage/project-storage-ignore.mjs";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { resolveProjectStorage, assertProjectStorageUnchanged, formatForVerifiedOwner, relativeProjectArtifact } from "../storage/project-storage-format.mjs";
import { sameFolder } from "../storage/project-root-spelling.mjs";
import { ARTIFACT_COMPOSITION } from "../lode-artifact-composition.mjs";
import { portableMcpDocument } from "../distribution/portable-client-command.mjs";
import { sessionStatePath, defaultSessionStatePath, requireDefaultSession, routesProjectAlone } from "./session-routing.mjs";
import { atomicWriteArtifact, atomicCreateArtifact } from "../core/fs-atomic.mjs";
import { coreEntryGuidance } from "./lode-entry-guidance.mjs";
import { pluginMcpServesProject } from "../distribution/plugin-mcp-composition.mjs";
import { noteProjectGraphChange } from "../world/discovery-index.mjs";
import { emptyProductModelDocument, normalizeProductModelDocument } from "../world/product-model.mjs";
import { initialOnboardingDocuments, ONBOARDING_STATE_RELATIVE_PATH, ONBOARDING_STORAGE_DIRECTORY, SESSION_RECORD_DIRECTORY } from "./onboarding-contract.mjs";
import { inspectRuntimeAdapterContracts } from "../runtime/runtime-adapter.mjs";
import { inspectRuntimeMachineInterfaces } from "../runtime/runtime-machine-discovery.mjs";
import { buildRuntimeVersionEvidence } from "../runtime/runtime-machine-execution.mjs";
import { buildRuntimeProjectBinding, buildRuntimeProtocolEvidence } from "../runtime/runtime-protocol-evidence.mjs";

import { SCHEMA_VERSION, SUPPORTED_RUNTIMES } from "../core/core-contract.mjs";
import { sha256Hex as sha256 } from "../core/digest.mjs";
import { failWith } from "../core/errors.mjs";
import { runtimeMismatchText } from "../core/refusal-text.mjs";
import { escapesRoot } from "../core/path-safety.mjs";
export { SCHEMA_VERSION, SUPPORTED_RUNTIMES, coreContract } from "../core/core-contract.mjs";

const fail = failWith("CORE_ERROR");

const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
const now = () => new Date().toISOString();

function canonicalDirectory(value) {
  const resolved = path.resolve(value || ".");
  if (!fs.existsSync(resolved)) fail(`Project root does not exist: ${resolved}`, "PROJECT_NOT_FOUND");
  if (!fs.statSync(resolved).isDirectory()) fail(`Project root is not a directory: ${resolved}`, "PROJECT_NOT_DIRECTORY");
  return fs.realpathSync(resolved);
}

function assertNoSymlinkAncestors(root, candidate) {
  const relative = path.relative(root, candidate);
  if (escapesRoot(relative)) {
    fail(`Managed path escapes the project root: ${candidate}`, "PATH_ESCAPE");
  }
  let current = root;
  for (const segment of relative.split(path.sep).filter(Boolean)) {
    current = path.join(current, segment);
    if (fs.existsSync(current) && fs.lstatSync(current).isSymbolicLink()) {
      fail(`Managed path traverses a symlink: ${current}`, "SYMLINK_PATH");
    }
  }
}

function atomicWrite(file, content) {
  atomicWriteArtifact(file, content);
}

function readJsonOriginal(file, label) {
  try {
    const bytes = fs.readFileSync(file);
    return { document: JSON.parse(bytes.toString("utf8")), bytes };
  } catch (error) {
    fail(`${label} is invalid JSON: ${error.message}`, "INVALID_CANON");
  }
}

const readJson = (file, label) => readJsonOriginal(file, label).document;

function packageVersionAt(pluginRoot) {
  for (const relative of [path.join(".codex-plugin", "plugin.json"), "package.json"]) {
    const file = path.join(pluginRoot, relative);
    if (!fs.existsSync(file)) continue;
    const value = readJson(file, "Plugin package manifest");
    if (typeof value.version === "string" && value.version.trim()) return value.version.trim();
  }
  return null;
}

function normalizeRuntimes(values) {
  const input = values?.length ? values : SUPPORTED_RUNTIMES;
  const normalized = [...new Set(input.map((value) => String(value).trim().toLowerCase()).filter(Boolean))];
  const unsupported = normalized.filter((value) => !SUPPORTED_RUNTIMES.includes(value));
  if (unsupported.length) fail(`Unsupported runtime: ${unsupported.join(", ")}`, "UNSUPPORTED_RUNTIME");
  return normalized.sort();
}

// One Host named to be added to an existing Project, or null when none was named.
export function addedRuntimeName(value) {
  if (value == null) return null;
  const name = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (!SUPPORTED_RUNTIMES.includes(name))
    fail(`Name one Host to add: ${SUPPORTED_RUNTIMES.join(", ")} (CLI --add-runtime, MCP add_runtime). Nothing was changed.`, "UNSUPPORTED_RUNTIME");
  return name;
}

function lodeInstructions() {
  return `# Lode Agent Core project instructions

${coreEntryGuidance()}

- Finish the user's whole task. Setup, recovery and Lode records serve it: continue in the same turn when no user decision is needed, and use Lode only where the repository already has it or the user asks for it.
- Ask the user only about unresolved, material decisions they own (product behavior, scope, policy, architecture, workflow, cost and consequential external actions), reuse agreement that still holds, and decide execution details yourself. Make small exact fixes directly; keep an analysis or review request read-only.
- Find what you need through the project graph, then the original sources where the graph is partial, and recheck the current sources and your authority for an effect before you act.
- Work directly by default, and delegate a bounded, independently useful part with its context when that helps. Open a Run only when the work needs persistent ownership, recovery after interruption, tracking of effects with unknown outcomes, or prevention of duplicate integration; otherwise work directly.
- Keep completed work and user edits: inspect unknown or overlapping changes before you replace them, and continue independent unfinished work.
- At a meaningful handoff, not after every step, record the reasons, results and remaining work that are not recorded yet, as Session work evidence or a checkpoint. When you report, lead with the useful result and say what is verified, what is uncertain and what remains.
`;
}

function roleInstruction(role) {
  const bodies = {
    lode: "Own the complete result, keep authoritative inputs connected to their real consumers, and integrate all delegated evidence.",
    head: "Own the complete result, keep authoritative inputs connected to their real consumers, and integrate all delegated evidence.",
    developer: "Produce one bounded, independently consumable implementation result and return direct execution evidence.",
    coder: "Implement the authorized bounded Session request or accepted Run contract exactly; return a scope conflict when observable behavior is undecided.",
    reviewer: "Provide an independent evaluation against evidence appropriate to the user's question, without implementing or choosing the final direction.",
  };
  return `# ${role[0].toUpperCase()}${role.slice(1)} role\n\n${bodies[role]}\n`;
}

function opencodeProjection(pluginRoot, storage, projectRoot) {
  return {
    $schema: "https://opencode.ai/config.json",
    instructions: [
      relativeProjectArtifact(storage, "generated", `${formatForVerifiedOwner(storage).dialect}-instructions.md`),
      relativeProjectArtifact(storage, "instructions/project.md"),
    ],
    mcp: {
      [ARTIFACT_COMPOSITION.serverName]: portableMcpDocument({ client: "opencode", pluginRoot, projectRoot }).document,
    },
  };
}

function claudeMcpProjection(pluginRoot, projectRoot) {
  return {
    mcpServers: {
      [ARTIFACT_COMPOSITION.serverName]: portableMcpDocument({ client: "claude", pluginRoot, projectRoot, projection: "installed-project" }).document,
    },
  };
}

function withheldInstruction(pathName, projection) {
  return {
    status: "withheld",
    path: pathName,
    reason: `Root ${pathName} was not created. Pass --write-root-instructions to create or modify it. Projection: ${projection}.`,
    projection,
  };
}
function integrationPlan(root, runtimes, storage, installationContext = null, { writeRootInstructionFiles = true } = {}) {
  const integrations = {};
  const instructionProjection = relativeProjectArtifact(storage, "generated", `${formatForVerifiedOwner(storage).dialect}-instructions.md`);
  let pluginMcpProvided = false;
  if (runtimes.includes("claude")) {
    const instructionFile = path.join(root, "CLAUDE.md");
    const mcpFile = path.join(root, ".mcp.json");
    const exists = (file) => {
      try {
        fs.lstatSync(file);
        return true;
      } catch (error) {
        if (error.code === "ENOENT") return false;
        throw error;
      }
    };
    const instruction = exists(instructionFile) ? "manual" : writeRootInstructionFiles ? "managed" : "withheld";
    pluginMcpProvided = !exists(mcpFile) && pluginMcpServesProject(installationContext, root, storage.projectId);
    const mcp = exists(mcpFile) || pluginMcpProvided ? "manual" : "managed";
    const claudeStatus = instruction === "managed" && mcp === "managed" ? "managed" : instruction === "withheld" && mcp !== "manual" ? "withheld" : "manual";
    integrations.claude = {
      status: claudeStatus,
      instruction: instruction === "withheld" ? withheldInstruction("CLAUDE.md", instructionProjection) : { status: instruction, path: "CLAUDE.md" },
      mcp: {
        status: mcp,
        path: ".mcp.json",
        ...(pluginMcpProvided
          ? {
              reason:
                "No project MCP file was created for this invocation; its verified plugin server handled the request. A later standalone resume can provide the absent file.",
            }
          : {}),
      },
      paths: [instruction === "managed" && "CLAUDE.md", mcp === "managed" && ".mcp.json"].filter(Boolean),
      ...(instruction === "manual" || mcp === "manual"
        ? {
            reason: pluginMcpProvided
              ? "Claude file ownership is independent of this request's verified plugin MCP access. No future Host access is assumed."
              : "Existing project-owned Claude files were preserved independently.",
            instructionProjection,
            mcpProjection: relativeProjectArtifact(storage, "generated/claude.mcp.json"),
          }
        : {}),
    };
  }
  if (runtimes.includes("codex")) {
    const file = path.join(root, "AGENTS.md");
    integrations.codex = fs.existsSync(file)
      ? {
          status: "manual",
          reason: "Existing project-owned AGENTS.md was preserved.",
          projection: instructionProjection,
        }
      : writeRootInstructionFiles
        ? { status: "managed", path: "AGENTS.md" }
        : withheldInstruction("AGENTS.md", instructionProjection);
  }
  if (runtimes.includes("opencode")) {
    const file = path.join(root, "opencode.json");
    integrations.opencode =
      fs.existsSync(file) || fs.existsSync(path.join(root, "opencode.jsonc"))
        ? {
            status: "manual",
            reason: "Existing project-owned OpenCode configuration was preserved.",
            projection: relativeProjectArtifact(storage, "generated/opencode.json"),
          }
        : writeRootInstructionFiles
          ? { status: "managed", path: "opencode.json" }
          : withheldInstruction("opencode.json", relativeProjectArtifact(storage, "generated/opencode.json"));
  }
  return { integrations, pluginMcpProvided };
}

// Legacy metadata owned both Claude files together. New metadata records each
// independently; a manual existing file is never adopted by the other part.
function claudePartManaged(integration, part) {
  return integration && Object.hasOwn(integration, part) ? integration[part]?.status === "managed" : integration?.status === "managed";
}

function projectFiles(root, pluginRoot, runtimes, integrations, storage) {
  const format = formatForVerifiedOwner(storage);
  const createdAt = now();
  const projectId = `${format.projectPrefix}${sha256(root).slice(0, 20)}`;
  const project = {
    schemaVersion: SCHEMA_VERSION,
    projectId,
    projectRoot: root,
    createdAt,
    runtimes,
    integrations,
    authority: {
      [format.roleField]: "ordinary investigation, strategy, integration, and completion judgment",
      user: "material product, policy, architecture, cost, workflow, and consequential external actions",
    },
  };
  const sessionId = `session-${crypto.randomUUID()}`;
  const productModelDocument = emptyProductModelDocument();
  const productModel = normalizeProductModelDocument(productModelDocument, storage);
  const sessionState = {
    schemaVersion: SCHEMA_VERSION,
    sessionId,
    mode: "session",
    currentWholePlanId: null,
    activeRunId: null,
    activeExecutionContractId: null,
    lastResultPacketId: null,
    pendingReview: null,
    lastReviewDecisionId: null,
    requiredPlanAction: null,
    latestCheckpoint: null,
    updatedAt: createdAt,
  };
  const onboarding = initialOnboardingDocuments({
    project,
    storage,
    sessionState,
    productModelId: productModel.productModelId,
    updatedAt: createdAt,
  });
  const files = new Map([
    [relativeProjectArtifact(storage, "project.json"), json(project)],
    [
      relativeProjectArtifact(storage, "instructions/project.md"),
      "# Project-specific Lode context\n\nRecord project identity, canonical sources, repository boundaries, and fixed constraints here.\n",
    ],
    [relativeProjectArtifact(storage, "generated/lode-instructions.md"), lodeInstructions()],
    [relativeProjectArtifact(storage, "generated/claude.mcp.json"), json(claudeMcpProjection(pluginRoot, root))],
    [relativeProjectArtifact(storage, "generated/opencode.json"), json(opencodeProjection(pluginRoot, storage, root))],
    [relativeProjectArtifact(storage, "roles/lode.md"), roleInstruction(format.roleField)],
    [relativeProjectArtifact(storage, "roles/developer.md"), roleInstruction("developer")],
    [relativeProjectArtifact(storage, "roles/coder.md"), roleInstruction("coder")],
    [relativeProjectArtifact(storage, "roles/reviewer.md"), roleInstruction("reviewer")],
    [
      relativeProjectArtifact(storage, "context/knowledge.json"),
      json({
        schemaVersion: SCHEMA_VERSION,
        evidence: [],
        claims: [],
        decisions: [],
        unknowns: [
          {
            id: "unknown-repository-index",
            statement:
              "High-resolution repository coverage remains incomplete for AST-accurate semantics, structured VCS decision inference, and live runtime systems beyond point-in-time exports; consumers must inspect the recorded coverage.",
            status: "open",
            importance: 5,
            tags: ["repository", "coverage", "context-compiler"],
          },
        ],
      }),
    ],
    [relativeProjectArtifact(storage, "context/product-model.json"), json(productModelDocument)],
    [relativeProjectArtifact(storage, "sessions/current.json"), json(sessionState)],
    [relativeProjectArtifact(storage, "sessions", "records", `${onboarding.sessionRecord.sessionId}.json`), json(onboarding.sessionRecord)],
    [
      relativeProjectArtifact(storage, "onboarding", "storage-selections", `${onboarding.storageSelection.storageSelectionId}.json`),
      json(onboarding.storageSelection),
    ],
    [relativeProjectArtifact(storage, "onboarding", "current.json"), json(onboarding.state)],
  ]);
  if (claudePartManaged(integrations.claude, "instruction")) files.set("CLAUDE.md", lodeInstructions());
  if (claudePartManaged(integrations.claude, "mcp")) files.set(".mcp.json", json(claudeMcpProjection(pluginRoot, root)));
  if (integrations.codex?.status === "managed") files.set("AGENTS.md", lodeInstructions());
  if (integrations.opencode?.status === "managed") files.set("opencode.json", json(opencodeProjection(pluginRoot, storage, root)));
  return { files, project };
}

function pruneEmptyDirectories(root, directories) {
  for (const directory of [...directories].sort((a, b) => b.length - a.length)) {
    if (directory === root || !fs.existsSync(directory)) continue;
    try {
      fs.rmdirSync(directory);
    } catch {}
  }
}

export function initializeProject({ root = ".", pluginRoot, runtimes, installationContext = null, writeRootInstructionFiles = true } = {}) {
  const canonicalRoot = canonicalDirectory(root);
  const canonicalPluginRoot = fs.realpathSync(path.resolve(pluginRoot));
  const selectedRuntimes = normalizeRuntimes(runtimes);
  if (resolveProjectStorage(canonicalRoot)) fail("Lode Agent Core is already initialized for this project.", "ALREADY_INITIALIZED");
  const storage = Object.freeze({
    projectRoot: canonicalRoot,
    projectId: `lode-${sha256(canonicalRoot).slice(0, 20)}`,
    dialect: "lode",
    directory: ".lode",
    projectFile: path.join(canonicalRoot, ".lode", "project.json"),
  });
  const projectFile = storage.projectFile;
  assertNoSymlinkAncestors(canonicalRoot, projectFile);
  const target = path.join(canonicalRoot, storage.directory);
  if (fs.existsSync(target) && (!fs.statSync(target).isDirectory() || fs.readdirSync(target).length))
    fail("Fresh Project storage target is occupied.", "MANAGED_COLLISION");

  const { integrations, pluginMcpProvided } = integrationPlan(canonicalRoot, selectedRuntimes, storage, installationContext, { writeRootInstructionFiles });
  const { files, project } = projectFiles(canonicalRoot, canonicalPluginRoot, selectedRuntimes, integrations, storage);
  const createdFiles = [];
  const createdDirectories = new Set();
  try {
    for (const [relative, content] of files) {
      const file = path.join(canonicalRoot, relative);
      assertNoSymlinkAncestors(canonicalRoot, file);
      if (fs.existsSync(file)) fail(`Managed file collision: ${relative}`, "MANAGED_COLLISION");
      let current = path.dirname(file);
      while (current !== canonicalRoot && !fs.existsSync(current)) {
        createdDirectories.add(current);
        current = path.dirname(current);
      }
      atomicWrite(file, content);
      createdFiles.push(file);
    }
    const mutableCanon = new Set([
      relativeProjectArtifact(storage, "instructions/project.md"),
      relativeProjectArtifact(storage, "context/knowledge.json"),
      relativeProjectArtifact(storage, "context/product-model.json"),
      relativeProjectArtifact(storage, "sessions/current.json"),
      relativeProjectArtifact(storage, "onboarding", "current.json"),
    ]);
    const managed = [...files.keys()]
      .filter((relative) => !mutableCanon.has(relative))
      .map((relative) => ({
        path: relative.replaceAll("\\", "/"),
        sha256: sha256(fs.readFileSync(path.join(canonicalRoot, relative))),
      }));
    const manifestFile = path.join(canonicalRoot, storage.directory, "generated", "manifest.json");
    atomicWrite(
      manifestFile,
      json({
        schemaVersion: SCHEMA_VERSION,
        generatedAt: now(),
        pluginRoot: canonicalPluginRoot,
        packageVersion: packageVersionAt(canonicalPluginRoot),
        managed,
      }),
    );
    createdFiles.push(manifestFile);
    const generatedIgnore = ensureProjectStorageIgnore({ root: canonicalRoot, storage: resolveProjectStorage(canonicalRoot) });
    if (generatedIgnore.status === "created") createdFiles.push(path.join(canonicalRoot, generatedIgnore.path));
    noteProjectGraphChange(canonicalRoot);
    return {
      status: Object.entries(integrations).some(
        ([runtime, item]) =>
          item.status === "manual" &&
          !(
            runtime === "claude" &&
            item.instruction.status === "managed" &&
            pluginMcpProvided &&
            pluginMcpServesProject(installationContext, canonicalRoot, storage.projectId)
          ),
      )
        ? "ready_with_manual_integration"
        : "ready",
      project,
      storage: resolveProjectStorage(canonicalRoot),
      integrations,
      managedFiles: managed.length,
      generatedIgnore,
    };
  } catch (error) {
    for (const file of createdFiles.reverse()) {
      try {
        fs.unlinkSync(file);
      } catch {}
    }
    pruneEmptyDirectories(canonicalRoot, createdDirectories);
    throw error;
  }
}

// The refusal names the managed files that differ, as status does. Lode has no
// step that regenerates a missing or changed managed file (only line-ending
// changes are restored by resume), so the text says that instead of a repair.
export function managedDriftRefusal(inspected) {
  const drift = Array.isArray(inspected?.drift) ? inspected.drift : [];
  if (!drift.length) return `Managed project files must be drift-free before resume or installation; current status: ${inspected?.status}.`;
  const named = drift.slice(0, 8).map((item) => `${item.path || item.kind || "managed artifact"} (${item.reason || "changed"})`);
  return (
    `Managed project files must be drift-free; these differ from their recorded versions: ${named.join(", ")}${drift.length > 8 ? `, and ${drift.length - 8} more` : ""}. ` +
    "Lode does not regenerate or overwrite a managed file, and has no step that repairs a missing or changed one; resume restores only files whose line endings changed. " +
    "Nothing was changed. Ordinary work is not blocked; restore those files to their recorded content and run resume again."
  );
}

// `addRuntime` names one Host to add to the Project's list. It is recorded, and
// its files are written, by the rules initialization uses; nothing is removed.
export function convergeProjectInstallation({
  root = ".",
  pluginRoot,
  runtimes = null,
  addRuntime = null,
  onValidatedSessionSelection = null,
  installationContext = null,
  writeRootInstructionFiles = false,
} = {}) {
  const activePluginRoot = fs.realpathSync(path.resolve(pluginRoot));
  const packageVersion = packageVersionAt(activePluginRoot);
  const namedRuntime = addedRuntimeName(addRuntime);
  const inspected = inspectProject(root);
  if (inspected.status === "not_initialized") fail("Lode Agent Core is not initialized.", "NOT_INITIALIZED");
  if (inspected.status !== "ready") {
    fail(managedDriftRefusal(inspected), "PROJECT_NOT_READY");
  }
  if (runtimes != null) {
    const requested = normalizeRuntimes(runtimes);
    if (JSON.stringify(requested) !== JSON.stringify(inspected.project.runtimes)) {
      fail(runtimeMismatchText(inspected.project.runtimes, requested), "PROJECT_RUNTIME_MISMATCH");
    }
  }
  const projectRoot = inspected.project.projectRoot;
  const storage = inspected.storage;
  const format = formatForVerifiedOwner(storage);
  const manifestFile = path.join(projectRoot, storage.directory, "generated", "manifest.json");
  const manifest = readJson(manifestFile, "Managed manifest");
  // The same folder with the drive letter in the other case keeps its recorded
  // spelling, so a resume does not rewrite files for it, as status says.
  const canonicalPluginRoot = sameFolder(manifest.pluginRoot, activePluginRoot) ? manifest.pluginRoot : activePluginRoot;
  const additions = new Map();
  if (inspected.project.runtimes.includes("claude")) {
    for (const [relative, content] of [
      ["CLAUDE.md", lodeInstructions()],
      [".mcp.json", json(claudeMcpProjection(canonicalPluginRoot, projectRoot))],
    ]) {
      const file = path.join(projectRoot, relative);
      try {
        fs.lstatSync(file);
        continue;
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
      // A missing managed original is drift, never permission to regenerate it.
      if (manifest.managed.some((item) => item.path === relative))
        fail(`Managed installation projection is missing: ${relative}`, "MANAGED_INSTALLATION_PROJECTION_MISSING");
      // A moved/imported Project does not make absent root settings ours.
      // Keep its historical integration fields unchanged; current ownership is
      // the target manifest, and existing direct installation keeps its flow.
      if (!writeRootInstructionFiles && (inspected.project.location || manifest.integrationPolicy === "preserve-unowned-root-files")) continue;
      if (relative === ".mcp.json" && pluginMcpServesProject(installationContext, projectRoot, inspected.project.projectId)) continue;
      if (relative === "CLAUDE.md" && !writeRootInstructionFiles && !claudePartManaged(inspected.project.integrations.claude, "instruction")) continue;
      assertNoSymlinkAncestors(projectRoot, file);
      additions.set(relative, content);
    }
  }
  if (writeRootInstructionFiles) {
    for (const [runtime, relative, content] of [
      ["codex", "AGENTS.md", lodeInstructions()],
      ["opencode", "opencode.json", json(opencodeProjection(canonicalPluginRoot, storage, projectRoot))],
    ]) {
      if (!inspected.project.runtimes.includes(runtime)) continue;
      const file = path.join(projectRoot, relative);
      if (fs.lstatSync(file, { throwIfNoEntry: false })) continue;
      if (runtime === "opencode" && fs.lstatSync(path.join(projectRoot, "opencode.jsonc"), { throwIfNoEntry: false })) continue;
      if (manifest.managed.some((item) => item.path === relative))
        fail("Managed installation projection is missing.", "MANAGED_INSTALLATION_PROJECTION_MISSING");
      assertNoSymlinkAncestors(projectRoot, file);
      additions.set(relative, content);
    }
  }
  const resumeAdds = additions.size > 0;
  const added = namedRuntime && !inspected.project.runtimes.includes(namedRuntime) ? namedRuntime : null;
  const currentRuntimes = added ? normalizeRuntimes([...inspected.project.runtimes, added]) : inspected.project.runtimes;
  const addedIntegration = added
    ? integrationPlan(projectRoot, [added], storage, installationContext, { writeRootInstructionFiles }).integrations[added]
    : null;
  if (added) {
    const instructions = lodeInstructions();
    for (const [managedFile, relative, content] of [
      [added === "claude" && claudePartManaged(addedIntegration, "instruction"), "CLAUDE.md", instructions],
      [added === "claude" && claudePartManaged(addedIntegration, "mcp"), ".mcp.json", json(claudeMcpProjection(canonicalPluginRoot, projectRoot))],
      [added === "codex" && addedIntegration.status === "managed", "AGENTS.md", instructions],
      [added === "opencode" && addedIntegration.status === "managed", "opencode.json", json(opencodeProjection(canonicalPluginRoot, storage, projectRoot))],
    ]) {
      if (!managedFile) continue;
      assertNoSymlinkAncestors(projectRoot, path.join(projectRoot, relative));
      additions.set(relative, content);
    }
  }
  const runtimeAddition = namedRuntime
    ? { runtimeAddition: { runtime: namedRuntime, status: added ? "added" : "already-listed", runtimes: currentRuntimes } }
    : {};
  const project = structuredClone(inspected.project);
  if (resumeAdds) {
    const integration = project.integrations.claude;
    if (additions.has("AGENTS.md")) project.integrations.codex = { status: "managed", path: "AGENTS.md" };
    if (additions.has("opencode.json")) project.integrations.opencode = { status: "managed", path: "opencode.json" };
    if (integration)
      for (const [part, relative] of [
        ["instruction", "CLAUDE.md"],
        ["mcp", ".mcp.json"],
      ]) {
        if (additions.has(relative)) integration[part] = { status: "managed", path: relative };
        else if (!integration[part])
          integration[part] = {
            status: claudePartManaged(inspected.project.integrations.claude, part) ? "managed" : "manual",
            path: relative,
          };
        // Preserve explicit withheld/manual/provider-owned state and its reasons
        // when a different part is added. Absence never implies manual setup.
      }
    if (integration)
      integration.paths = [integration.instruction.status === "managed" && "CLAUDE.md", integration.mcp.status === "managed" && ".mcp.json"].filter(Boolean);
    if (integration) integration.status = integration.paths.length === 2 ? "managed" : "manual";
  }
  if (added) {
    project.runtimes = currentRuntimes;
    project.integrations[added] = addedIntegration;
  }
  // Synchronous optional Host observation AFTER readiness/runtime/identity/input
  // preflight. No existing pure refusal can leave a P5 pending selection.
  if (onValidatedSessionSelection)
    onValidatedSessionSelection({ root: projectRoot, projectId: inspected.project.projectId, sessionId: inspected.state.sessionId });
  if (manifest.pluginRoot === canonicalPluginRoot && manifest.packageVersion === packageVersion && !additions.size && !added) {
    return {
      status: "current",
      projectId: inspected.project.projectId,
      sessionId: inspected.state.sessionId,
      pluginRootChanged: false,
      updatedManagedFiles: [],
      generatedIgnore: ensureProjectStorageIgnore({ root: projectRoot, storage }),
      ...runtimeAddition,
    };
  }

  const replacements = new Map();
  const addReplacement = (relative, content) => {
    if (additions.has(relative)) return;
    if (!manifest.managed.some((item) => item.path === relative)) {
      if (["AGENTS.md", "CLAUDE.md", ".mcp.json", "opencode.json"].includes(relative)) return;
      fail(`Managed manifest does not own installation projection: ${relative}`, "MANAGED_INSTALLATION_PROJECTION_UNOWNED");
    }
    const file = path.join(projectRoot, relative);
    if (!fs.existsSync(file) || fs.readFileSync(file, "utf8") !== content) replacements.set(relative, content);
  };
  const packageVersionChanged = manifest.packageVersion !== packageVersion;
  if (packageVersionChanged) {
    addReplacement(relativeProjectArtifact(storage, "generated", `${format.dialect}-instructions.md`), lodeInstructions());
    for (const role of [format.roleField, "developer", "coder", "reviewer"]) {
      addReplacement(relativeProjectArtifact(storage, "roles", `${role}.md`), roleInstruction(role));
    }
    if (claudePartManaged(inspected.project.integrations.claude, "instruction")) addReplacement("CLAUDE.md", lodeInstructions());
    if (inspected.project.integrations.codex?.status === "managed") addReplacement("AGENTS.md", lodeInstructions());
  }
  if (currentRuntimes.includes("claude")) {
    const projection = json(claudeMcpProjection(canonicalPluginRoot, projectRoot));
    addReplacement(relativeProjectArtifact(storage, "generated", "claude.mcp.json"), projection);
    if (claudePartManaged(inspected.project.integrations.claude, "mcp")) addReplacement(".mcp.json", projection);
  }
  if (currentRuntimes.includes("opencode")) {
    const projection = json(opencodeProjection(canonicalPluginRoot, storage, projectRoot));
    addReplacement(relativeProjectArtifact(storage, "generated", "opencode.json"), projection);
    if (inspected.project.integrations.opencode?.status === "managed") addReplacement("opencode.json", projection);
  }
  if (resumeAdds || added) addReplacement(relativeProjectArtifact(storage, "project.json"), json(project));
  assertProjectStorageUnchanged(storage);
  const manifestBefore = fs.readFileSync(manifestFile);
  const published = new Map();
  const created = new Map();
  let converged;
  try {
    for (const [relative, content] of additions) {
      const file = path.join(projectRoot, relative);
      assertNoSymlinkAncestors(projectRoot, file);
      // Atomic no-clobber creation: an intervening user file always wins.
      atomicCreateArtifact(file, content);
      created.set(file, { dev: null, ino: null, sha256: sha256(content) });
      const stat = fs.lstatSync(file);
      created.set(file, { dev: stat.dev, ino: stat.ino, sha256: sha256(content) });
    }
    for (const [relative, content] of replacements) {
      const file = path.join(projectRoot, relative);
      assertNoSymlinkAncestors(projectRoot, file);
      if (!fs.existsSync(file)) fail(`Managed installation projection is missing: ${relative}`, "MANAGED_INSTALLATION_PROJECTION_MISSING");
      const beforeBytes = fs.readFileSync(file),
        afterBytes = Buffer.from(content);
      const expected = manifest.managed.find((item) => item.path === relative);
      if (sha256(beforeBytes) !== expected.sha256) fail(`Installation projection changed: ${relative}`, "PROJECT_NOT_READY");
      // Noted first: the write can still fail after the file is in place.
      published.set(file, { before: beforeBytes, after: afterBytes });
      atomicWriteArtifact(file, afterBytes, {
        beforePublish() {
          if (!fs.readFileSync(file).equals(beforeBytes)) fail(`Installation projection changed: ${relative}`, "PROJECT_NOT_READY");
        },
      });
    }
    for (const [file, change] of published) {
      if (!fs.readFileSync(file).equals(change.after)) fail("Installation projection changed after publication.", "MANAGED_PROJECTION_CHANGED_AFTER_WRITE");
    }
    const managed = (manifest.managed || []).map((item) =>
      replacements.has(item.path) ? { ...item, sha256: sha256(fs.readFileSync(path.join(projectRoot, item.path))) } : item,
    );
    for (const [relative, content] of additions) managed.push({ path: relative, sha256: sha256(content) });
    for (const relative of replacements.keys()) {
      if (!managed.some((item) => item.path === relative)) {
        fail(`Managed manifest does not own installation projection: ${relative}`, "MANAGED_INSTALLATION_PROJECTION_UNOWNED");
      }
    }
    const manifestAfter = Buffer.from(json({ ...manifest, generatedAt: now(), pluginRoot: canonicalPluginRoot, packageVersion, managed }));
    published.set(manifestFile, { before: manifestBefore, after: manifestAfter });
    atomicWriteArtifact(manifestFile, manifestAfter, {
      beforePublish() {
        if (!fs.readFileSync(manifestFile).equals(manifestBefore)) fail("Installation manifest changed.", "PROJECT_NOT_READY");
      },
    });
    converged = inspectProject(projectRoot);
    if (converged.status !== "ready") fail("Installation convergence did not produce a ready project.", "INSTALLATION_CONVERGENCE_FAILED");
  } catch (error) {
    // Roll back only our exact after state. A later user edit is not our stage.
    for (const [file, change] of [...published.entries()].reverse()) {
      try {
        const current = fs.readFileSync(file);
        if (current.equals(change.before)) continue;
        if (!current.equals(change.after)) {
          error.projectionCleanup = { code: "MANAGED_PROJECTION_CHANGED_AFTER_WRITE", preservedPath: file };
          continue;
        }
        atomicWriteArtifact(file, change.before, {
          beforePublish() {
            if (!fs.readFileSync(file).equals(change.after)) fail("Projection changed before rollback.", "MANAGED_PROJECTION_CHANGED_AFTER_WRITE");
          },
        });
      } catch (cleanup) {
        error.projectionCleanup = { code: cleanup.code, preservedPath: file };
      }
    }
    for (const [file, owned] of [...created].reverse())
      try {
        const stat = fs.lstatSync(file);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.dev !== owned.dev || stat.ino !== owned.ino || sha256(fs.readFileSync(file)) !== owned.sha256) {
          error.projectionCleanup = { code: "CREATED_PROJECTION_CHANGED", preservedPath: file };
          continue;
        }
        fs.unlinkSync(file);
      } catch (cleanup) {
        error.projectionCleanup = { code: cleanup.code, preservedPath: file };
      }
    throw error;
  }
  return {
    status: "converged",
    projectId: converged.project.projectId,
    sessionId: converged.state.sessionId,
    pluginRootChanged: manifest.pluginRoot !== canonicalPluginRoot,
    packageVersionChanged,
    updatedManagedFiles: [...new Set([...replacements.keys(), ...additions.keys()])].sort(),
    generatedIgnore: ensureProjectStorageIgnore({ root: projectRoot, storage }),
    ...runtimeAddition,
  };
}

function inspectProjectOwner(root, sessionScope) {
  const canonicalRoot = canonicalDirectory(root);
  const storage = resolveProjectStorage(canonicalRoot);
  if (!storage) return { status: "not_initialized", projectRoot: canonicalRoot };
  const projectFile = storage.projectFile;
  const project = readJson(projectFile, "Project canon");
  if (project.schemaVersion !== SCHEMA_VERSION || project.projectRoot !== canonicalRoot) {
    fail("Project canon does not match this canonical root.", "PROJECT_IDENTITY_MISMATCH");
  }
  if (sessionScope === "selected" && routesProjectAlone(canonicalRoot)) return { canonicalRoot, storage, project, state: null };
  const stateFile = sessionScope === "default" ? defaultSessionStatePath(canonicalRoot, storage) : sessionStatePath(canonicalRoot, storage);
  if (stateFile === defaultSessionStatePath(canonicalRoot, storage)) requireDefaultSession(canonicalRoot, storage, { onlyDefault: sessionScope === "default" });
  let state;
  try {
    const original = readJsonOriginal(stateFile, "Session canon");
    state = original.document;
    if (
      state?.projectId == null &&
      stateFile !== defaultSessionStatePath(canonicalRoot, storage) &&
      !verifyImportedDefaultSession({
        root: canonicalRoot,
        directory: storage.directory,
        project,
        sessionId: state?.sessionId,
        stateFile,
        stateBytes: original.bytes,
      })
    ) {
      fail("Named Session has no verified Project owner.", "SESSION_IDENTITY_MISMATCH");
    }
    if (!state || state.schemaVersion !== SCHEMA_VERSION || !/^session-[a-fA-F0-9-]{36}$/.test(state.sessionId || "")) {
      fail("Session canon has an invalid canonical identity.", "INVALID_SESSION_CANON");
    }
    if (state.projectId && state.projectId !== project.projectId) fail("Session does not belong to this Project.", "SESSION_IDENTITY_MISMATCH");
  } catch (error) {
    // Operational error provenance, never persisted or used to grant authority.
    // Optional Product diagnostics can isolate their actual default dependency
    // without catching a selected Session, Project or manifest failure.
    error.headSessionRecordPath = stateFile;
    throw error;
  }
  return { canonicalRoot, storage, project, state };
}

function inspectManagedProjectFiles({ canonicalRoot, storage }) {
  const manifestFile = path.join(canonicalRoot, storage.directory, "generated", "manifest.json");
  const manifest = readJson(manifestFile, "Managed manifest");
  const drift = [];
  for (const item of manifest.managed || []) {
    const file = path.join(canonicalRoot, item.path);
    if (!fs.existsSync(file)) drift.push({ path: item.path, reason: "missing" });
    else if (sha256(fs.readFileSync(file)) !== item.sha256) drift.push({ path: item.path, reason: "modified" });
  }
  return { manifest, drift };
}

function projectInspectionResult({ storage, project, state }, { manifest, drift }) {
  return {
    status: drift.length ? "drifted" : "ready",
    storage,
    project,
    state,
    drift,
    installation: {
      pluginRoot: manifest.pluginRoot ?? null,
      packageVersion: manifest.packageVersion || null,
    },
  };
}

export function inspectProject(root = ".", { sessionScope = "selected" } = {}) {
  const owner = inspectProjectOwner(root, sessionScope);
  if (owner.status === "not_initialized") return owner;
  return projectInspectionResult(owner, inspectManagedProjectFiles(owner));
}

// The managed manifest also binds immutable originals. Only these known
// generated projections may drift without invalidating artifact-only recovery.
// Keep inspectProject.status and all existing mutation preflights unchanged.
const RECOVERY_INDEPENDENT_PROJECTIONS = new Set([
  "AGENTS.md",
  "CLAUDE.md",
  ".mcp.json",
  "opencode.json",
  ".head/generated/head-instructions.md",
  ".head/generated/claude.mcp.json",
  ".head/generated/opencode.json",
  ".head/roles/head.md",
  ".head/roles/developer.md",
  ".head/roles/coder.md",
  ".head/roles/reviewer.md",
]);
export function isProjectRecoveryReadable(inspected) {
  if (
    !["ready", "drifted"].includes(inspected.status) ||
    inspected.state?.schemaVersion !== SCHEMA_VERSION ||
    !/^session-[a-fA-F0-9-]{36}$/.test(inspected.state?.sessionId || "")
  )
    return false;
  const canonicalProjections = new Set([
    ".lode/generated/lode-instructions.md",
    ".lode/generated/claude.mcp.json",
    ".lode/generated/opencode.json",
    ".lode/roles/lode.md",
    ".lode/roles/developer.md",
    ".lode/roles/coder.md",
    ".lode/roles/reviewer.md",
  ]);
  return (
    inspected.status === "ready" ||
    inspected.drift.every(
      (item) => RECOVERY_INDEPENDENT_PROJECTIONS.has(item.path) || (inspected.storage?.dialect === "lode" && canonicalProjections.has(item.path)),
    )
  );
}

export async function inspectRuntimeAdapters(root = ".") {
  const inspected = inspectProject(root);
  if (inspected.status === "not_initialized") fail("Lode Agent Core is not initialized.", "NOT_INITIALIZED");
  const contracts = inspectRuntimeAdapterContracts({ runtimes: inspected.project.runtimes });
  const machineInterfaces = inspectRuntimeMachineInterfaces({ runtimes: inspected.project.runtimes });
  const versionEvidence = await buildRuntimeVersionEvidence({
    runtimes: inspected.project.runtimes,
  });
  const protocolEvidence = await buildRuntimeProtocolEvidence({
    runtimes: inspected.project.runtimes,
    versionEvidence,
  });
  const projectBinding = buildRuntimeProjectBinding({
    projectId: inspected.project.projectId,
    storage: inspected.storage,
    headSessionId: inspected.state.sessionId,
    projectRoot: inspected.project.projectRoot,
    projectStatus: inspected.status,
    versionEvidence,
    protocolEvidence,
  });
  return {
    projectId: inspected.project.projectId,
    projectStatus: inspected.status,
    ...contracts,
    status:
      projectBinding.status === formatForVerifiedOwner(inspected).value("verified-lode-project-session-capability-binding")
        ? "bounded-non-session-protocol-and-project-binding-verified"
        : "bounded-non-session-protocol-and-project-binding-partial",
    machineInterfaces,
    versionEvidence,
    protocolEvidence,
    projectBinding,
    runtimeControlEnabled: false,
    nextGate: "explicit-opt-in-live-conformance-for-each-selected-runtime-without-broadening-provider-control",
  };
}

// Current installation projections only. No source client configuration,
// Project identity, user policy, binding, or root integration is imported.
export function buildCurrentInstallationProjections({ projectRoot, pluginRoot, directory = ".lode" } = {}) {
  if (![".lode", ".head"].includes(directory)) fail("Unknown Project format.", "PROJECT_IDENTITY_MISMATCH");
  const currentPluginRoot = fs.realpathSync(path.resolve(pluginRoot)),
    version = packageVersionAt(currentPluginRoot);
  const storage = { dialect: directory === ".lode" ? "lode" : "head", directory },
    format = formatForVerifiedOwner(storage);
  const files = new Map([
    [relativeProjectArtifact(storage, "generated", format.dialect + "-instructions.md"), lodeInstructions()],
    [relativeProjectArtifact(storage, "generated", "claude.mcp.json"), json(claudeMcpProjection(currentPluginRoot, projectRoot))],
    [relativeProjectArtifact(storage, "generated", "opencode.json"), json(opencodeProjection(currentPluginRoot, storage, projectRoot))],
    ...[format.roleField, "developer", "coder", "reviewer"].map((role) => [relativeProjectArtifact(storage, "roles", role + ".md"), roleInstruction(role)]),
  ]);
  return { pluginRoot: currentPluginRoot, packageVersion: version, files, rootIntegrationPolicy: "preserve-unowned-root-files" };
}
