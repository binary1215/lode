import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

// Claude Code cuts MCP server instructions after 4,096 UTF-16 units (the original
// project's record for 2.1.352; not measured here), so the end of a longer text
// never reaches the model. This is the one failing size limit; see
// docs/rule-surface-audit.md for why, and for when to remove it.
const LIMIT = 3_800;
const scripts = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "scripts");

for (const server of ["mcp-server.mjs", "mcp-managed-maintenance.mjs"])
  for (const client of ["claude-code", "codex-mcp-client", "another-client"])
    test(`${server} sends ${client} instructions a Host does not cut`, () => {
      const request = { jsonrpc: "2.0", id: 1, method: "initialize", params: { clientInfo: { name: client, version: "0" } } };
      // The real server process: what is measured is what goes over the wire.
      const run = spawnSync(process.execPath, [path.join(scripts, server)], {
        input: `${JSON.stringify(request)}\n`,
        encoding: "utf8",
        timeout: 30_000,
        windowsHide: true,
      });
      assert.equal(run.error, undefined);
      const response = run.stdout
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line))
        .find((message) => message.id === 1);
      const instructions = response?.result?.instructions;
      assert.equal(typeof instructions, "string", run.stdout + run.stderr);
      assert.ok(instructions.length > 0);
      // String length counts UTF-16 units, the unit the Host cuts by.
      assert.ok(instructions.length <= LIMIT, `${instructions.length} UTF-16 units; the Host limit leaves room for ${LIMIT}`);
    });
