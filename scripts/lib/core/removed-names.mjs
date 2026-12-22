// Operation and CLI command names a release removed. Calling one gives an
// explained refusal (OPERATION_REMOVED) instead of "unknown": which version
// removed it, why, and that nothing replaces it.
//
// One entry per removed name: `operation` (canonical lode_* name) and `command`
// (CLI), either of them null when the feature had none; `reason` completes
// "because ...". A name that is still registered is never refused here, so a
// call reaches this table only after its registry entry is gone.
import { canonicalOperationName, legacyOperationName } from "../../../compat/head/public-names.mjs";
import { resolveOperation } from "./lode-operation-contract.mjs";

export const REMOVED_NAMES = Object.freeze(
  [
    {
      operation: "lode_project_native_history",
      command: "project-native-history",
      removedIn: "0.3.0-beta.143",
      reason: "it worked only with exact client builds on Windows, and Lode continues work from Project records, not from old conversations",
    },
  ].map(Object.freeze),
);

const removedError = (name, { removedIn, reason }) =>
  Object.assign(new Error(`${name} was removed in ${removedIn} because ${reason}. Nothing replaces it. Nothing was run.`), { code: "OPERATION_REMOVED" });

// The refusal for a removed operation name (canonical or head_* spelling), or
// null for any other name. identity selects the presented spelling, as for
// every other tool name.
export function removedOperationError(name, identity = "lode") {
  if (typeof name !== "string" || resolveOperation(name)) return null;
  const canonical = canonicalOperationName(name);
  const entry = REMOVED_NAMES.find((item) => item.operation !== null && item.operation === canonical);
  return entry ? removedError(identity === "head" ? legacyOperationName(entry.operation) : entry.operation, entry) : null;
}

// The refusal for a removed CLI command, or null. The caller has already found
// that no command of that name is registered.
export function removedCommandError(command) {
  const entry = REMOVED_NAMES.find((item) => item.command !== null && item.command === command);
  return entry ? removedError(entry.command, entry) : null;
}
