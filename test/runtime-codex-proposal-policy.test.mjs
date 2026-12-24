import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  buildCodexFreshProposalPolicyPlan,
  verifyCodexFreshProposalPolicyPlan,
  codexFreshProposalStartupArguments,
  codexFreshProposalThreadParams,
  codexFreshProposalTurnParams,
  assertCodexFreshProposalEffectiveConfig,
  assertCodexFreshProposalSkills,
  codexFreshProposalEnvironment,
  assertCodexFreshProposalInstructionSources,
  codexProviderContact,
  codexRecordedStopReason,
  CODEX_FRESH_PROPOSAL_EXECUTABLE_DIGEST,
  CODEX_PROPOSAL_NOTIFICATIONS,
  CODEX_REMOTE_CONTROL_STATUS,
  assertCodexProposalNotification,
} from "../scripts/lib/runtime/runtime-codex-proposal-policy.mjs";
import { buildCodexNativePrefixPolicyPlan, verifyCodexNativePrefixPolicyPlan } from "../scripts/lib/runtime/runtime-codex-prefix-policy.mjs";

const copy = (value) => JSON.parse(JSON.stringify(value));
const hash = (value) => crypto.createHash("sha256").update(value).digest("hex");
function fixture(t, options = {}) {
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(process.env.LODE_AGENT_TEST_TMP || process.env.HEAD_AGENT_TEST_TMP || os.tmpdir(), "head-proposal-policy-")),
  );
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const codexHome = path.join(root, "home");
  fs.mkdirSync(codexHome);
  return {
    root,
    codexHome,
    policy: buildCodexFreshProposalPolicyPlan({ executablePath: fs.realpathSync(process.execPath), codexHome, evidenceMode: "protocol-fixture", ...options }),
  };
}

test("fresh proposal plan is explicitly separate and never a serialized enforcement capability", (t) => {
  const { policy } = fixture(t);
  assert.equal(policy.mode, "fresh-selected-patch-proposal");
  assert.equal(policy.workspaceMode, "read-only");
  assert.equal(policy.enforcementVerified, false);
  assert.deepEqual(verifyCodexFreshProposalPolicyPlan(policy), policy);
  assert.throws(() => verifyCodexFreshProposalPolicyPlan({ ...policy, kind: "CodexWorkerPolicyPlan", protocolVersion: "0.2.0" }));
  for (const field of ["enforcementVerified", "instructionAuthority", "promotionAuthority", "recoveryAuthority"]) {
    assert.throws(() => verifyCodexFreshProposalPolicyPlan({ ...policy, [field]: true }));
  }
});

test("a policy made for a build that is no longer pinned has its own reason code; other changes keep the policy conflict", (t) => {
  const { policy, root } = fixture(t);
  // Constants only: no Codex executable exists or is started here.
  const madeFor = (contentDigest) => {
    const executablePath = path.join(root, "codex.exe");
    return { ...copy(policy), evidenceMode: "actual-provider", executablePath, executableIdentity: { pathDigest: hash(executablePath), contentDigest } };
  };
  const pinned = madeFor(CODEX_FRESH_PROPOSAL_EXECUTABLE_DIGEST),
    earlier = madeFor("a".repeat(64));
  assert.deepEqual(verifyCodexFreshProposalPolicyPlan(pinned), pinned);
  assert.throws(() => verifyCodexFreshProposalPolicyPlan(earlier), {
    code: "CODEX_FRESH_PROPOSAL_PINNED_BUILD_CHANGED",
    message: /it cannot start\. Prepare the task again under another task key\.$/u,
  });
  const prefix = buildCodexNativePrefixPolicyPlan({ freshPolicy: pinned, seedText: "Synthetic seed." });
  assert.throws(() => verifyCodexNativePrefixPolicyPlan({ ...prefix, recipe: earlier }), { code: "CODEX_FRESH_PROPOSAL_PINNED_BUILD_CHANGED" });
  // A recipe that moved together with the pin is still the same answer.
  const earlierRecipe = copy(earlier);
  delete earlierRecipe.startupConfig.features.hooks;
  assert.throws(() => verifyCodexFreshProposalPolicyPlan(earlierRecipe), { code: "CODEX_FRESH_PROPOSAL_PINNED_BUILD_CHANGED" });
  for (const damaged of [
    { ...earlier, workspaceMode: undefined, model: "other" },
    { ...earlier, executableIdentity: { contentDigest: "short" } },
    { ...pinned, enforcementVerified: true },
  ])
    assert.throws(() => verifyCodexFreshProposalPolicyPlan(damaged), { code: "CODEX_FRESH_PROPOSAL_POLICY_CONFLICT" });
});

// Every other notification the protocol defines at the pinned source commit.
const REFUSED_NOTIFICATIONS = `guardianWarning thread/archived thread/deleted thread/unarchived thread/closed thread/reverted thread/goal/updated
  thread/goal/cleared thread/queue/changed thread/project/updated thread/environment/connected thread/environment/disconnected thread/settings/updated
  thread/compacted thread/realtime/started thread/realtime/itemAdded thread/realtime/item/started thread/realtime/item/transcript/delta
  thread/realtime/item/completed thread/realtime/transcript/delta thread/realtime/transcript/done thread/realtime/outputAudio/delta thread/realtime/sdp
  thread/realtime/error thread/realtime/closed turn/diff/updated turn/plan/updated item/autoApprovalReview/started item/autoApprovalReview/completed
  item/plan/delta item/commandExecution/outputDelta item/commandExecution/terminalInteraction item/fileChange/outputDelta item/fileChange/patchUpdated
  item/mcpToolCall/progress rawResponseItem/completed rawResponse/completed hook/started hook/completed command/exec/outputDelta process/outputDelta
  process/exited autoApprovalReview/strictReviewRequired serverRequest/resolved mcpServer/oauthLogin/completed mcpServer/startupStatus/updated
  mcpServer/event/stream/notification app/list/updated account/login/completed model/rerouted modelProvider/authRecoveryStarted
  modelProvider/authRecoveryCompleted skills/changed project/changed externalAgentConfig/import/progress
  externalAgentConfig/import/completed fs/changed fuzzyFileSearch/sessionUpdated fuzzyFileSearch/sessionCompleted windowsSandbox/setupCompleted`.split(/\s+/u);
test("of the 83 notifications defined at the pinned commit 23 are accepted, and any other name stops the run by name only", () => {
  assert.equal(CODEX_PROPOSAL_NOTIFICATIONS.size, 23);
  assert.equal(new Set([...CODEX_PROPOSAL_NOTIFICATIONS.keys(), ...REFUSED_NOTIFICATIONS]).size, 83);
  for (const [name, use] of CODEX_PROPOSAL_NOTIFICATIONS) {
    assert.ok(use);
    if (name !== CODEX_REMOTE_CONTROL_STATUS) assertCodexProposalNotification(name);
  }
  for (const name of [...REFUSED_NOTIFICATIONS, "future/unknown", "Turn/started"])
    assert.throws(
      () => assertCodexProposalNotification(name),
      (error) => error.code === "CODEX_RPC_PROPOSAL_NOTIFICATION_UNEXAMINED" && error.notification === name && error.message.includes(name),
    );
  for (const name of [7, ["hook/started"], null, undefined])
    assert.throws(
      () => assertCodexProposalNotification(name),
      (error) => error.code === "CODEX_RPC_PROPOSAL_NOTIFICATION_UNEXAMINED" && error.notification === "(name not shown)",
    );
  for (const name of ["a secret with spaces", "x".repeat(129), "line\nbreak"])
    assert.throws(
      () => assertCodexProposalNotification(name),
      (error) => error.notification === "(name not shown)" && !error.message.includes(name),
    );
});

test("a recorded stop reason gives back only its code and a refused name, in Lode's own words", () => {
  const code = "CODEX_RPC_PROPOSAL_NOTIFICATION_UNEXAMINED";
  for (const name of ["hook/started", "(name not shown)", CODEX_REMOTE_CONTROL_STATUS]) {
    const reason = codexRecordedStopReason({ code, notification: name, text: "A sentence that is not Lode's", other: 1 });
    assert.deepEqual(Object.keys(reason), ["code", "notification", "text"]);
    assert.equal(reason.text.startsWith(`Codex sent the notification ${name}, `), true);
    assert.match(reason.text, /This is a refusal to continue, not a failure of the task\.$/u);
  }
  for (const recorded of [
    undefined,
    null,
    "text",
    [],
    { notification: "hook/started" },
    { code: "SOMETHING_ELSE", notification: "hook/started" },
    ...["two words", "a".repeat(129), "", 7, null, ["hook/started"], "turn/started"].map((notification) => ({ code, notification })),
  ])
    assert.equal(codexRecordedStopReason(recorded), null);
});

test("the remote control notice is accepted only while it says disabled, and nothing else of it is repeated", () => {
  const defined = { serverName: "a private server", installationId: "a private id" };
  for (const params of [
    { status: "disabled" },
    { status: "disabled", ...defined },
    { status: "disabled", ...defined, environmentId: null },
    { status: "disabled", ...defined, environmentId: "a private environment" },
  ])
    assertCodexProposalNotification(CODEX_REMOTE_CONTROL_STATUS, params);
  for (const params of [
    ...["connecting", "connected", "errored", "Disabled", "", ["disabled"], null, false].map((status) => ({ status, ...defined })),
    defined,
    { status: "disabled", ...defined, threadId: "thread" },
    { status: "disabled", ...defined, turnId: "turn" },
    { status: "disabled", ...defined, thread: { id: "thread" } },
    { status: "disabled", ...defined, serverName: { threadId: "thread" } },
    { status: "disabled", ...defined, installationId: ["turn"] },
    { status: "disabled", ...defined, environmentId: { turnId: "turn" } },
    { status: "disabled", ...defined, serverName: null },
    undefined,
    null,
    "disabled",
    ["disabled"],
  ])
    assert.throws(
      () => assertCodexProposalNotification(CODEX_REMOTE_CONTROL_STATUS, params),
      (error) =>
        error.code === "CODEX_RPC_PROPOSAL_NOTIFICATION_UNEXAMINED" &&
        error.notification === CODEX_REMOTE_CONTROL_STATUS &&
        /did not say plainly that remote control is off/.test(error.message) &&
        !/private|connect|errored/.test(error.message),
    );
});

test("a started thread and a requested generation are told apart, and a missing fact is never a no", () => {
  const started = codexProviderContact({ threadStartAttempted: true, modelCallAttempted: false });
  assert.deepEqual(started, {
    threadStartAttempted: true,
    modelCallAttempted: false,
    text: "A Codex thread was requested, so the provider may have been contacted. Generation was not requested.",
  });
  assert.equal(
    codexProviderContact({ threadStartAttempted: false, modelCallAttempted: false }).text,
    "No Codex thread was requested. Generation was not requested.",
  );
  assert.deepEqual(codexProviderContact({ modelCallAttempted: true }), {
    threadStartAttempted: "not recorded",
    modelCallAttempted: true,
    text: "Not recorded: whether a Codex thread was requested. Generation was requested.",
  });
  assert.equal(codexProviderContact(undefined).modelCallAttempted, "not recorded");
  assert.equal(codexProviderContact(null, { unreadable: true }).threadStartAttempted, "unreadable");
});

test("unselected global instructions fail only this optional proposal mode; exact selection binds bytes", (t) => {
  const { codexHome } = fixture(t);
  const file = path.join(codexHome, "AGENTS.md"),
    bytes = "Synthetic worker: retain the selected proposal boundary.\n";
  fs.writeFileSync(file, bytes, { flag: "wx" });
  const options = { executablePath: fs.realpathSync(process.execPath), codexHome, evidenceMode: "protocol-fixture" };
  assert.throws(() => buildCodexFreshProposalPolicyPlan(options), { code: "CODEX_FRESH_PROPOSAL_POLICY_CONFLICT", reason: "unselected-global-instructions" });
  fs.writeFileSync(path.join(codexHome, "AGENTS.override.md"), "\n", { flag: "wx" });
  assert.throws(() => buildCodexFreshProposalPolicyPlan(options), /Unselected global/);
  const approved = { "AGENTS.md": hash(bytes) };
  const selected = buildCodexFreshProposalPolicyPlan({ ...options, approvedGlobalInstructionDigests: approved });
  assert.equal(selected.globalInstructionState[1].selected, true);
  assert.equal(JSON.stringify(selected).includes(bytes.trim()), false);
  fs.writeFileSync(file, "changed synthetic instructions\n");
  assert.throws(() => buildCodexFreshProposalPolicyPlan({ ...options, approvedGlobalInstructionDigests: approved }), /Unselected/);
  assert.deepEqual(verifyCodexFreshProposalPolicyPlan(selected), selected, "historical proof remains readable without current Host state");
});

test("startup controls use real fixed keys and quoted MCP table names, not an empty-table erasure", (t) => {
  const { policy } = fixture(t, { mcpServerNames: ["a.b", "ordinary"] });
  const args = codexFreshProposalStartupArguments(policy);
  assert.deepEqual(args.slice(0, 3), ["app-server", "--listen", "stdio://"]);
  const mcp = args.find((value) => value.startsWith("mcp_servers="));
  assert.match(mcp, /"a\.b"=\{"enabled"=false\}/);
  assert.equal(args.includes("--ignore-user-config"), false);
  assert.equal(policy.startupConfig.features.memories, false);
  assert.equal(policy.startupConfig.features.request_permissions_tool, false);
  assert.equal(Object.hasOwn(policy.startupConfig.features, "memory_tool"), false);
  assert.equal(policy.startupConfig.features.code_mode_host, false);
  assert.deepEqual(policy.startupConfig.notify, []);
  assert.equal(policy.startupConfig.features.hooks, false);
  assert.equal(policy.startupConfig.features.plugins, false);
  assert.equal(policy.startupConfig.skills.bundled.enabled, false);
  assert.equal(policy.startupConfig.compact_prompt, policy.startupConfig.developer_instructions);
  const altered = copy(policy);
  altered.startupConfig.features.plugins = true;
  assert.throws(() => verifyCodexFreshProposalPolicyPlan(altered));
});

test("approved nonempty override does not demand approval for the inactive fallback", (t) => {
  const { codexHome } = fixture(t),
    override = "Synthetic selected override.\n";
  fs.writeFileSync(path.join(codexHome, "AGENTS.override.md"), override, { flag: "wx" });
  fs.writeFileSync(path.join(codexHome, "AGENTS.md"), "Inactive synthetic fallback.\n", { flag: "wx" });
  const options = {
    executablePath: fs.realpathSync(process.execPath),
    codexHome,
    evidenceMode: "protocol-fixture",
    approvedGlobalInstructionDigests: { "AGENTS.override.md": hash(override) },
  };
  const policy = buildCodexFreshProposalPolicyPlan(options);
  assert.equal(policy.globalInstructionState.length, 1);
  fs.writeFileSync(path.join(codexHome, "AGENTS.md"), "Changed inactive fallback.\n");
  assert.deepEqual(buildCodexFreshProposalPolicyPlan(options), policy);
  fs.unlinkSync(path.join(codexHome, "AGENTS.override.md"));
  assert.throws(() => buildCodexFreshProposalPolicyPlan(options), /disappeared/);
});

test("effective managed/config drift and any inherited enabled MCP registration are rejected", (t) => {
  const { policy } = fixture(t, { mcpServerNames: ["known"] });
  assert.equal(assertCodexFreshProposalEffectiveConfig({ policy, response: { config: copy(policy.startupConfig) } }).verified, true);
  for (const mutate of [
    (config) => {
      config.features.plugins = true;
    },
    (config) => {
      delete config.features.hooks;
    },
    (config) => {
      config.mcp_servers.surprise = { command: "must-not-run", enabled: true };
    },
    (config) => {
      config.mcp_servers.surprise = {};
    },
    (config) => {
      config.notify = ["must-not-run"];
    },
    (config) => {
      config.model_instructions_file = "unselected";
    },
    (config) => {
      config.skills.include_instructions = true;
    },
  ]) {
    const config = copy(policy.startupConfig);
    mutate(config);
    assert.throws(() => assertCodexFreshProposalEffectiveConfig({ policy, response: { config } }));
  }
});

test("provider identifier cannot silently select a custom endpoint", (t) => {
  const { policy } = fixture(t);
  assert.equal(
    assertCodexFreshProposalEffectiveConfig({
      policy,
      response: {
        config: {
          ...copy(policy.startupConfig),
          chatgpt_base_url: "https://chatgpt.com/backend-api/",
        },
      },
    }).verified,
    true,
  );
  for (const extra of [
    { openai_base_url: "https://example.invalid" },
    { chatgpt_base_url: "https://example.invalid" },
    { model_providers: { openai: { base_url: "https://example.invalid" } } },
  ]) {
    assert.throws(() => assertCodexFreshProposalEffectiveConfig({ policy, response: { config: { ...copy(policy.startupConfig), ...extra } } }));
  }
});

test("effective readback accepts documented empty omission, object order and disabled structured multi-agent", (t) => {
  const { root, codexHome, policy } = fixture(t);
  const config = copy(policy.startupConfig);
  delete config.skills.config;
  config.features.multi_agent_v2 = { enabled: false, instructions: "inactive" };
  assert.equal(assertCodexFreshProposalEffectiveConfig({ policy, response: { config } }).verified, true);
  const selected = buildCodexFreshProposalPolicyPlan({
    executablePath: fs.realpathSync(process.execPath),
    codexHome,
    evidenceMode: "protocol-fixture",
    disabledSkillPaths: [path.join(root, "synthetic", "SKILL.md")],
  });
  const ordered = copy(selected.startupConfig);
  ordered.skills.config[0] = { enabled: false, path: ordered.skills.config[0].path };
  assert.equal(assertCodexFreshProposalEffectiveConfig({ policy: selected, response: { config: ordered } }).verified, true);
  config.features.code_mode_host = { enabled: false, disable_in_process_fallback: true };
  assert.throws(() => assertCodexFreshProposalEffectiveConfig({ policy, response: { config } }));
});

test("skill readback validates discovered disabled paths rather than claiming full disk enumeration", (t) => {
  const { root, codexHome } = fixture(t),
    skillPath = path.join(root, "synthetic-skill", "SKILL.md");
  const policy = buildCodexFreshProposalPolicyPlan({
    executablePath: fs.realpathSync(process.execPath),
    codexHome,
    evidenceMode: "protocol-fixture",
    disabledSkillPaths: [skillPath],
  });
  const response = { data: [{ cwd: root, errors: [], skills: [{ path: skillPath, enabled: false }] }] };
  assert.equal(assertCodexFreshProposalSkills({ policy, response, executionRoot: root }).disabledCount, 1);
  for (const mutate of [
    (data) => {
      data[0].skills[0].enabled = true;
    },
    (data) => {
      data[0].skills[0].path = path.join(root, "other", "SKILL.md");
    },
    (data) => {
      data[0].errors.push({ path: "synthetic", message: "unreadable" });
    },
    (data) => {
      data[0].cwd = codexHome;
    },
  ]) {
    const changed = copy(response);
    mutate(changed.data);
    assert.throws(() => assertCodexFreshProposalSkills({ policy, response: changed, executionRoot: root }));
  }
});

test("fresh thread and turn requests name no environment, selected capabilities, dynamic tools or config change", (t) => {
  const { root, policy } = fixture(t);
  const start = codexFreshProposalThreadParams({ policy, executionRoot: root });
  assert.equal(start.ephemeral, true);
  assert.equal(start.allowProviderModelFallback, false);
  for (const field of ["environments", "runtimeWorkspaceRoots", "selectedCapabilityRoots", "dynamicTools"]) assert.deepEqual(start[field], []);
  assert.equal(start.approvalPolicy, "never");
  assert.equal(start.approvalsReviewer, "user");
  assert.equal(Object.hasOwn(start, "config"), false);
  const turn = codexFreshProposalTurnParams({ policy, threadId: "owned", input: "selected only", outputSchema: { type: "object" } });
  assert.deepEqual(turn.environments, []);
  assert.deepEqual(turn.runtimeWorkspaceRoots, []);
  assert.equal(turn.input[0].text, "selected only");
  assert.equal(Object.hasOwn(turn, "config"), false);
});

test("provider environment drops keys, custom endpoints and startup overrides but keeps existing home", (t) => {
  const { policy } = fixture(t);
  const environment = codexFreshProposalEnvironment({
    policy,
    environment: {
      SystemRoot: "system",
      PATH: "path",
      CODEX_HOME: "wrong",
      OPENAI_API_KEY: "synthetic-secret",
      CODEX_API_KEY: "synthetic-secret",
      OPENAI_BASE_URL: "https://example.invalid",
      NODE_OPTIONS: "--import unselected",
      CODEX_INTERNAL_APP_SERVER_REMOTE_CONTROL_DISABLED: "0",
    },
  });
  assert.deepEqual(environment, { SystemRoot: "system", PATH: "path", CODEX_HOME: policy.codexHome, CODEX_INTERNAL_APP_SERVER_REMOTE_CONTROL_DISABLED: "1" });
});

test("advisory instruction paths may report selected sources but cannot add unselected inputs", (t) => {
  const { codexHome } = fixture(t),
    bytes = "Synthetic selected instructions.\n";
  const selected = path.join(codexHome, "AGENTS.md");
  fs.writeFileSync(selected, bytes, { flag: "wx" });
  const policy = buildCodexFreshProposalPolicyPlan({
    executablePath: fs.realpathSync(process.execPath),
    codexHome,
    evidenceMode: "protocol-fixture",
    approvedGlobalInstructionDigests: { "AGENTS.md": hash(bytes) },
  });
  assert.equal(assertCodexFreshProposalInstructionSources({ policy }).verified, true);
  assert.equal(
    assertCodexFreshProposalInstructionSources({ policy, instructionSources: [selected, policy.startupConfig.model_instructions_file] }).verified,
    true,
  );
  assert.throws(() => assertCodexFreshProposalInstructionSources({ policy, instructionSources: [path.join(codexHome, "unselected.md")] }));
});

test("historical structural verification does not bind a retained policy to the current cache location", (t) => {
  const { root, policy } = fixture(t),
    retained = copy(policy);
  retained.startupConfig.model_instructions_file = path.join(root, "retired-cache", "codex-proposal-instructions.txt");
  retained.startupConfig.experimental_compact_prompt_file = retained.startupConfig.model_instructions_file;
  assert.deepEqual(verifyCodexFreshProposalPolicyPlan(retained), retained);
  retained.startupConfig.compact_prompt = "unselected historical prompt";
  assert.throws(() => verifyCodexFreshProposalPolicyPlan(retained));
});

test("a Codex plan without an effort keeps its exact bytes; with one it records and passes model_reasoning_effort", (t) => {
  const { codexHome, policy } = fixture(t);
  const build = (options) =>
    buildCodexFreshProposalPolicyPlan({ executablePath: fs.realpathSync(process.execPath), codexHome, evidenceMode: "protocol-fixture", ...options });
  // Taken from the tree before the option existed; only what names this machine
  // (paths, the home's digest, the Node executable's identity) is replaced.
  const portable = JSON.stringify({ ...policy, executableIdentity: "MACHINE", codexHomeDigest: "MACHINE" }, (_, value) =>
    typeof value === "string" && path.isAbsolute(value) ? "PATH" : value,
  );
  assert.equal(hash(portable), "91c8a8e7bd473603ee3e246df7a8c4ec79c51f09cb4888f20c1ba94a362c13dc");
  assert.deepEqual(build({ effort: undefined }), policy);
  assert.ok(!Object.hasOwn(policy, "effort") && !Object.hasOwn(policy.startupConfig, "model_reasoning_effort"));

  const chosen = build({ effort: "some-new-level" });
  assert.equal(chosen.effort, "some-new-level");
  const args = codexFreshProposalStartupArguments(chosen);
  assert.deepEqual(
    args.filter((value) => value.startsWith("model_reasoning_effort")),
    ['model_reasoning_effort="some-new-level"'],
  );
  assert.equal(args.length, codexFreshProposalStartupArguments(policy).length + 2);
  assert.deepEqual(verifyCodexFreshProposalPolicyPlan(copy(chosen)), chosen);
  const { effort, ...dropped } = chosen;
  for (const edited of [dropped, { ...chosen, effort: "low" }, { ...policy, effort }, { ...chosen, effort: "High" }])
    assert.throws(() => verifyCodexFreshProposalPolicyPlan(edited), { code: "CODEX_FRESH_PROPOSAL_POLICY_CONFLICT" });
  for (const invalid of ["", "High", "two words", '"', "x".repeat(33), null, 3])
    assert.throws(() => build({ effort: invalid }), { code: "CODEX_FRESH_PROPOSAL_POLICY_CONFLICT" }, String(invalid));

  // A build that ignores the key is refused; it never runs at another effort.
  const config = copy(chosen.startupConfig);
  assert.equal(assertCodexFreshProposalEffectiveConfig({ policy: chosen, response: { config } }).verified, true);
  for (const reported of [undefined, null, "low"])
    assert.throws(() => assertCodexFreshProposalEffectiveConfig({ policy: chosen, response: { config: { ...config, model_reasoning_effort: reported } } }), {
      code: "LOCAL_WORKER_EFFORT_UNAVAILABLE",
    });
});
