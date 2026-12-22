import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { legacyOperationName } from "../compat/head/public-names.mjs";
import { OPERATION_DESCRIPTORS, resolveOperation } from "../scripts/lib/core/lode-operation-contract.mjs";
import { REMOVED_NAMES, removedCommandError, removedOperationError } from "../scripts/lib/core/removed-names.mjs";
import { comparePublicationVersions } from "../scripts/lib/core/semantic-version.mjs";
import { registeredCommand } from "../scripts/lib/session/operation-registry.mjs";
import { createNativeSessionHostBridge } from "../scripts/lib/session/session-native-host.mjs";
import { runCommand, usage } from "../scripts/lode.mjs";
import { chainReadTarget, discoverTools, dispatch } from "../scripts/mcp-server.mjs";

// A name a release removed answers with one explained refusal: which version
// removed it, why, and that nothing replaces it. Never "unknown", and never a
// Project, Session or argument problem first.

const packageVersion = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
const operationLive = (entry) => entry.operation !== null && resolveOperation(entry.operation) !== null;
const commandLive = (entry) => entry.command !== null && registeredCommand(entry.command) !== null;
const gone = REMOVED_NAMES.filter((entry) => !operationLive(entry) && !commandLive(entry));

function assertExplained(message, name, entry) {
  assert.ok(message.startsWith(`${name} was removed in ${entry.removedIn} because ${entry.reason}. `), message);
  assert.match(message, /Nothing replaces it\. Nothing was run\.$/);
  assert.doesNotMatch(message, /unknown/i);
}

test("every entry names what was removed, when and why, once", () => {
  for (const entry of REMOVED_NAMES) {
    assert.ok(entry.operation !== null || entry.command !== null);
    if (entry.operation !== null) assert.match(entry.operation, /^lode_[a-z0-9_]+$/);
    if (entry.command !== null) assert.match(entry.command, /^[a-z0-9-]+$/);
    assert.equal(comparePublicationVersions(entry.removedIn, entry.removedIn), 0, "a semantic version");
    assert.ok(entry.reason.length > 0 && !/[.\n]$/.test(entry.reason), "one clause");
  }
  for (const key of ["operation", "command"]) {
    const names = REMOVED_NAMES.map((entry) => entry[key]).filter((name) => name !== null);
    assert.equal(new Set(names).size, names.length);
  }
});

test("a name is removed as a whole, and from the version that removes it on it is not registered", () => {
  for (const entry of REMOVED_NAMES) {
    if (entry.operation !== null && entry.command !== null)
      assert.equal(operationLive(entry), commandLive(entry), `${entry.operation} and ${entry.command} go together`);
    if (comparePublicationVersions(packageVersion, entry.removedIn) >= 0)
      assert.ok(!operationLive(entry) && !commandLive(entry), `${entry.operation ?? entry.command} is still registered in ${packageVersion}`);
  }
});

test("both copies of the MCP surface document list every removed name in one row", () => {
  for (const document of ["docs/mcp-surface.md", "docs/ko/mcp-surface.md"]) {
    const text = fs.readFileSync(new URL(`../${document}`, import.meta.url), "utf8");
    const rows = text.split(/\r?\n/).filter((line) => line.startsWith("|"));
    for (const entry of REMOVED_NAMES) {
      const cells = [entry.operation, entry.command].filter((name) => name !== null).map((name) => `\`${name}\``);
      assert.ok(
        rows.some((row) => cells.every((cell) => row.includes(cell)) && row.includes(entry.removedIn)),
        `${document} has no row for ${cells.join(" and ")} with ${entry.removedIn}`,
      );
    }
  }
});

test("a registered name is never refused as removed, and an unlisted one stays unknown", async () => {
  for (const { canonicalName, legacyName } of OPERATION_DESCRIPTORS) {
    assert.equal(removedOperationError(canonicalName), null);
    assert.equal(removedOperationError(legacyName), null);
  }
  for (const name of ["lode_not_an_operation", "", null, undefined, 1, {}]) assert.equal(removedOperationError(name), null);
  for (const command of ["not-a-command", undefined, null]) assert.equal(removedCommandError(command), null);
  await assert.rejects(async () => await runCommand(["not-a-command", "."]), /Unknown command: not-a-command/);
  const unknown = await dispatch({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "lode_not_an_operation", arguments: {} } });
  assert.equal(unknown.error.message, "Unknown tool: lode_not_an_operation");
});

test("a removed operation gives the explained refusal on every MCP route, by either spelling", async () => {
  // A stale caller still sends its old arguments, a folder that is no Project and a Session.
  const stale = { project_root: "/missing-root", session_id: "session-x", action: "read", anything: true };
  for (const entry of gone.filter((item) => item.operation !== null)) {
    for (const name of [entry.operation, legacyOperationName(entry.operation)]) {
      const calls = [
        { name, arguments: stale },
        { name },
        { name: "lode_tools_read", arguments: { name, arguments: stale } },
        { name: "lode_tools_call", arguments: { name, arguments: stale } },
        { name: "lode_tools_call", arguments: { name, execution_mode: "managed", arguments: stale } },
        { name: "lode_tools_discover", arguments: { name } },
      ];
      for (const params of calls)
        for (const surface of ["ordinary", "managed-maintenance"])
          for (const nativeSessionBridge of [undefined, createNativeSessionHostBridge({ runtime: "claude", environment: {} })]) {
            const response = await dispatch({ jsonrpc: "2.0", id: 1, method: "tools/call", params }, { surface, nativeSessionBridge });
            assert.equal(response.error?.data?.reasonCode, "OPERATION_REMOVED", JSON.stringify({ params, response }));
            assertExplained(response.error.message, entry.operation, entry);
          }
      const inner = chainReadTarget(name, stale);
      assert.equal(inner.code, "CHAIN_TOOL_REFUSED");
      assertExplained(inner.message, entry.operation, entry);
      assert.throws(() => discoverTools({ name }), { code: "OPERATION_REMOVED" });
      assertExplained(removedOperationError(name, "head").message, legacyOperationName(entry.operation), entry);
    }
  }
});

test("a removed CLI command gives the explained refusal whatever its arguments, and the help does not list it", async () => {
  const help = JSON.stringify([usage(), usage({ all: true }), usage({ surface: "managed-maintenance" })]);
  for (const entry of gone.filter((item) => item.command !== null)) {
    for (const argv of [
      [entry.command],
      [entry.command, "/missing-root", "--action", "read"],
      [entry.command, "/missing-root", "--session", "session-x", "--flag-without-value"],
      ["managed", entry.command, "/missing-root"],
    ])
      await assert.rejects(
        async () => await runCommand(argv),
        (error) => {
          assert.equal(error.code, "OPERATION_REMOVED", argv.join(" "));
          assertExplained(error.message, entry.command, entry);
          return true;
        },
      );
    assert.ok(!help.includes(entry.command), `${entry.command} is still in the help`);
  }
});
