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
  return { surface: managed ? "managed-maintenance" : "ordinary", argv: joinedMemoryCommand(managed ? argv.slice(1) : argv) };
}

// `memory list|add|remove <project>` is written as two words and registered as one.
const MEMORY_COMMANDS = Object.freeze(["list", "add", "remove"]);
function joinedMemoryCommand(argv) {
  return argv[0] === "memory" && MEMORY_COMMANDS.includes(argv[1]) ? [`memory-${argv[1]}`, ...argv.slice(2)] : argv;
}
