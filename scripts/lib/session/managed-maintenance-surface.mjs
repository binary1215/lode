// Routing only: the retained implementations still enforce their own contracts.
// Keep discovery and raw CLI/MCP dispatch on this same exact classification.
import { resolveOperation } from "../core/lode-operation-contract.mjs";
const mutations = Object.freeze(
  [
    ["worker-prepare", "lode_bounded_worker_prepare"],
    ["worker-start", "lode_bounded_worker_start"],
    ["worker-dispatch", "lode_bounded_worker_dispatch"],
    ["worker-execute", null],
    ["worker-apply", "lode_bounded_worker_apply_result"],
    ["worker-reconcile", "lode_bounded_worker_reconcile"],
    ["worker-job-reconcile", "lode_bounded_worker_job_reconcile"],
    ["worker-integrate", "lode_worker_integration"],
    ["worker-wave-create", "lode_bounded_worker_wave_create"],
    ["worker-wave-seal", "lode_bounded_worker_wave_seal"],
    ["worker-wave-abandon", "lode_bounded_worker_wave_abandon"],
  ].map(Object.freeze),
);

export function requireSurface(surface) {
  if (surface !== "ordinary" && surface !== "managed-maintenance") throw new Error("Unknown Lode command surface.");
  return surface;
}

export function isManagedMutation(name) {
  const semantic = resolveOperation(name)?.semanticName ?? name;
  return typeof semantic === "string" && mutations.some((pair) => pair.includes(semantic));
}

export function requireOperationSurface(name, surface = "ordinary", { workerBound = false } = {}) {
  requireSurface(surface);
  if (surface === "ordinary" && (isManagedMutation(name) || workerBound)) {
    const error = new Error(
      `${name} is not available on the ordinary command surface. No operation was started; ordinary work and existing-work diagnostics remain available.`,
    );
    error.code = "MANAGED_OPERATION_NOT_ON_DEFAULT_SURFACE";
    throw error;
  }
}

export function commandEntry(argv) {
  const managed = argv[0] === "managed-maintenance" || argv[0] === "managed";
  return { surface: managed ? "managed-maintenance" : "ordinary", argv: joinedCommand(managed ? argv.slice(1) : argv) };
}

// Commands written as two words and registered as one: `memory list <project>`.
const TWO_WORD_COMMANDS = Object.freeze({
  memory: Object.freeze(["list", "add", "remove"]),
  decision: Object.freeze(["list", "raise", "presented", "answered", "coordinator-answered", "withdrawn", "waiting-work"]),
});
function joinedCommand(argv) {
  const [first, second, ...rest] = argv;
  return Object.hasOwn(TWO_WORD_COMMANDS, first ?? "") && TWO_WORD_COMMANDS[first].includes(second) ? [`${first}-${second}`, ...rest] : argv;
}
