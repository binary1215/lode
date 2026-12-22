import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { ENVIRONMENT_NAME_PAIRS } from "../compat/head/public-names.mjs";

// The live verifier makes real model calls once its gate is passed. No case here
// may start a provider: the supervisor root is an empty folder, so the first
// step behind the gate refuses, and PATH is an empty folder, so no provider
// executable could be found even if that refusal were lost.
const root = path.resolve(import.meta.dirname, "..");
const PAST_THE_GATE = "PROCESS_SUPERVISOR_NOT_AVAILABLE";

function runVerifier(t, settings) {
  const empty = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "lode-live-settings-"));
  t.after(() => fs.rmSync(empty, { recursive: true, force: true }));
  const environment = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !/^(?:path|(?:LODE|HEAD)_AGENT_(?:LIVE_|PROCESS_SUPERVISOR_FIXTURE_ROOT).*)$/iu.test(name)),
  );
  const child = spawnSync(process.execPath, [path.join(root, "scripts", "verify-live-codex-runtime.mjs")], {
    cwd: empty,
    env: { ...environment, PATH: empty, LODE_AGENT_PROCESS_SUPERVISOR_FIXTURE_ROOT: empty, ...settings },
    encoding: "utf8",
    timeout: 60_000,
    windowsHide: true,
  });
  assert.equal(child.status, 1, child.stderr);
  assert.equal(child.stdout, "");
  // One line and nothing else: a started child process would add a line of its own.
  const lines = child.stderr.trim().split("\n");
  assert.equal(lines.length, 1, child.stderr);
  return JSON.parse(lines[0]);
}

test("the live verifier refuses without an opt-in and names the LODE_AGENT_ setting", (t) => {
  for (const settings of [{}, { LODE_AGENT_LIVE_RUNTIME_E2E: "0" }, { LODE_AGENT_LIVE_RUNTIME_E2E: "", HEAD_AGENT_LIVE_RUNTIME_E2E: "" }]) {
    const refused = runVerifier(t, settings);
    assert.equal(refused.code, "LIVE_RUNTIME_E2E_OPT_IN_REQUIRED");
    assert.match(refused.error, /^LODE_AGENT_LIVE_RUNTIME_E2E=1 is required/u);
  }
});

test("every documented opt-in name passes the gate, in either spelling", (t) => {
  for (const name of ["LIVE_RUNTIME_E2E", "LIVE_CODEX_E2E"]) {
    for (const prefix of ["LODE_AGENT_", "HEAD_AGENT_"]) {
      assert.equal(runVerifier(t, { [prefix + name]: "1" }).code, PAST_THE_GATE, prefix + name);
    }
  }
  assert.equal(runVerifier(t, { LODE_AGENT_LIVE_RUNTIME_E2E: "1", HEAD_AGENT_LIVE_RUNTIME_E2E: "1" }).code, PAST_THE_GATE, "both, same value");
});

test("runtime, model and mode are read in either spelling", (t) => {
  for (const prefix of ["LODE_AGENT_", "HEAD_AGENT_"]) {
    const run = (settings) => runVerifier(t, Object.fromEntries(Object.entries(settings).map(([name, value]) => [prefix + name, value])));
    const runtime = run({ LIVE_RUNTIME_E2E: "1", LIVE_RUNTIME: "unknown" });
    assert.match(runtime.error, /^LODE_AGENT_LIVE_RUNTIME must be/u);
    const model = run({ LIVE_RUNTIME_E2E: "1", LIVE_RUNTIME: "opencode" });
    assert.match(model.error, /^LODE_AGENT_LIVE_RUNTIME_MODEL=provider\/model is required/u);
    assert.equal(run({ LIVE_RUNTIME_E2E: "1", LIVE_RUNTIME: "opencode", LIVE_RUNTIME_MODEL: "provider/model" }).code, PAST_THE_GATE);
    for (const name of ["LIVE_RUNTIME_E2E_MODE", "LIVE_CODEX_E2E_MODE"]) {
      const chosen = run({ LIVE_RUNTIME_E2E: "1", [name]: "session-and-run" });
      assert.deepEqual([chosen.code, chosen.mode], [PAST_THE_GATE, "session-and-run"], prefix + name);
      const invalid = run({ LIVE_RUNTIME_E2E: "1", [name]: "everything" });
      assert.equal(invalid.code, "LIVE_CODEX_E2E_MODE_INVALID");
      assert.match(invalid.error, /^LODE_AGENT_LIVE_RUNTIME_E2E_MODE must be/u);
    }
  }
});

test("two spellings with different values are refused before anything else", (t) => {
  const pairs = ENVIRONMENT_NAME_PAIRS.filter(({ canonical }) => canonical.startsWith("LODE_AGENT_LIVE_"));
  assert.equal(pairs.length, 6);
  for (const { canonical, legacy } of pairs) {
    const refused = runVerifier(t, { LODE_AGENT_LIVE_RUNTIME_E2E: "1", [canonical]: "1", [legacy]: "0" });
    assert.equal(refused.code, "LIVE_RUNTIME_E2E_SETTING_CONFLICT", canonical);
    assert.ok(refused.error.includes(`${canonical} and ${legacy}`), refused.error);
  }
});
