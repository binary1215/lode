// Run the exact process query in Windows PowerShell to its end, twice, and print
// how long each took. CI runs this before the Windows observer contracts: on a
// fresh runner the first query takes several seconds, so the product, which
// stops one after 1 to 1.5 seconds, loses the first few in a row. The contracts
// then run under the product's own unchanged limits on a machine where Windows
// PowerShell has already started. They say nothing about a hook on a cold one.
import path from "node:path";
import { spawnSync } from "node:child_process";
import { WINDOWS_EXACT_PROCESS_QUERY } from "../../scripts/lib/runtime/windows-exact-process-query.mjs";
import { WINDOWS_PROCESS_QUERY_WIRE } from "../../scripts/lib/runtime/windows-process-query-wire.mjs";

if (process.platform === "win32") {
  const { SystemRoot = "C:\\Windows", WINDIR, TEMP, TMP } = process.env;
  const script = `$ErrorActionPreference='Stop'; ${WINDOWS_EXACT_PROCESS_QUERY}
${WINDOWS_PROCESS_QUERY_WIRE}
$taskRow=Read-TaskExactProcess ${process.pid} $true
if($taskRow.state -ne 'present'){throw 'The query did not find its own caller.'}
Write-TaskProcessQueryWire 'warm-up' ([Environment]::MachineName) @($taskRow)`;
  for (const run of ["first", "second"]) {
    const started = performance.now();
    const result = spawnSync(
      path.join(SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
      ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", "& ([scriptblock]::Create([Console]::In.ReadToEnd()))"],
      { input: script, encoding: "utf8", timeout: 60_000, windowsHide: true, env: { SystemRoot, WINDIR, TEMP, TMP } },
    );
    if (result.status !== 0 || !result.stdout) {
      console.error(`The ${run} process query failed (exit ${result.status}, signal ${result.signal}): ${result.error?.message || result.stderr}`);
      process.exit(1);
    }
    console.log(`${run} process query: ${Math.round(performance.now() - started)} ms`);
  }
}
