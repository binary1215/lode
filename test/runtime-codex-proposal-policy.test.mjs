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
  CODEX_FRESH_PROPOSAL_EXECUTABLE_DIGEST,
  CODEX_FRESH_PROPOSAL_SOURCE_COMMIT,
  codexFreshProposalThreadParams,
  codexFreshProposalTurnParams,
  assertCodexFreshProposalEffectiveConfig,
  assertCodexFreshProposalSkills,
  codexFreshProposalEnvironment,
  assertCodexFreshProposalInstructionSources,
} from "../scripts/lib/runtime/runtime-codex-proposal-policy.mjs";
import { CODEX_FORK_AUDITED_EXECUTABLE, CODEX_FORK_AUDITED_SOURCE } from "../scripts/lib/runtime/runtime-codex-fork-compatibility.mjs";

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

// The build pinned before 0.160.0. Nothing accepts it any more.
const RETIRED = { commit: "3d2ee51ca2d5db578f328aa75e20aa22c0197c9a", digest: "444a3f0008050605cae73cd9b7a2dcac61294062dfaab56dd20430fd6498518b" };

test("only the audited 0.160.0 executable is accepted for the actual provider; the retired 0.153.4 build is refused", (t) => {
  assert.equal(CODEX_FRESH_PROPOSAL_EXECUTABLE_DIGEST, "fdda5fa3cf3fb3d000b876720742857676293e4315e4b045fae6f8bd7e866d1d");
  assert.equal(CODEX_FRESH_PROPOSAL_SOURCE_COMMIT, "a956835d020762cb2b570053af06f643a11c0ecc");
  assert.deepEqual([CODEX_FORK_AUDITED_EXECUTABLE, CODEX_FORK_AUDITED_SOURCE], [CODEX_FRESH_PROPOSAL_EXECUTABLE_DIGEST, CODEX_FRESH_PROPOSAL_SOURCE_COMMIT]);
  const { root, codexHome, policy } = fixture(t);
  const refused = { code: "CODEX_FRESH_PROPOSAL_POLICY_CONFLICT" };
  const named = path.join(root, "codex.exe");
  fs.writeFileSync(named, "codex-cli 0.160.0\n");
  const build = { executablePath: named, codexHome, evidenceMode: "actual-provider" };
  assert.throws(() => buildCodexFreshProposalPolicyPlan(build), { ...refused, message: "Fresh proposal provider build is not the audited executable." });

  // Structural check of a written plan: only the exact digest, commit and file name pass.
  const plan = (digest, commit = CODEX_FRESH_PROPOSAL_SOURCE_COMMIT, executablePath = named) => ({
    ...copy(policy),
    evidenceMode: "actual-provider",
    executablePath,
    executableIdentity: { pathDigest: hash(executablePath), contentDigest: digest },
    sourceAuditCommit: commit,
  });
  const current = plan(CODEX_FRESH_PROPOSAL_EXECUTABLE_DIGEST);
  assert.deepEqual(verifyCodexFreshProposalPolicyPlan(current), current);
  for (const edited of [
    plan(RETIRED.digest),
    plan(RETIRED.digest, RETIRED.commit),
    plan(CODEX_FRESH_PROPOSAL_EXECUTABLE_DIGEST, RETIRED.commit),
    plan(hash("another build")),
    plan(CODEX_FRESH_PROPOSAL_EXECUTABLE_DIGEST, undefined, path.join(root, "other.exe")),
  ])
    assert.throws(() => verifyCodexFreshProposalPolicyPlan(edited), refused);
  // A plan stored before the move names the old commit, so it is refused, fixture plans included.
  assert.throws(() => verifyCodexFreshProposalPolicyPlan({ ...copy(policy), sourceAuditCommit: RETIRED.commit }), refused);
});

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

test("fresh thread and turn have no environment, selected capabilities, dynamic tools or config mutation", (t) => {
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
  // (paths, the home's digest, the Node executable's identity) is replaced, and
  // the audit commit, which has moved since.
  const portable = JSON.stringify({ ...policy, sourceAuditCommit: RETIRED.commit, executableIdentity: "MACHINE", codexHomeDigest: "MACHINE" }, (_, value) =>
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
