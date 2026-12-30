// Text for refusals that used to carry only their reason code. The code stays
// the caller's contract; the text says what is wrong in the caller's terms and
// what to do next. Only the modules on the init, resume, status and
// conversation-entry paths use this table (first-use bundle, beta.137).
import { fail } from "./errors.mjs";
import { ARTIFACT_COMPOSITION } from "../lode-artifact-composition.mjs";

const RUNTIMES = ["claude", "codex", "opencode"];

// One wording wherever a requested runtime set differs from the recorded one.
export function runtimeMismatchText(recorded, requested) {
  const known = (list) => (Array.isArray(list) && list.length ? list.join(", ") : "none");
  const flag = Array.isArray(recorded) && recorded.length ? recorded.join(",") : RUNTIMES.join(",");
  return (
    `This Project was set up for the runtimes ${known(recorded)}; the request named ${known(requested)}. ` +
    `Repeat with the recorded set (CLI --runtime ${flag}, MCP runtimes) or leave the runtimes out. ` +
    "To add a Host to this Project, resume it with that one Host (CLI resume --add-runtime <host>, MCP add_runtime). Lode has no step that removes one."
  );
}

const HOST_NAMES = { claude: "Claude Code", codex: "Codex", opencode: "OpenCode" };
const hostNames = (runtimes) => runtimes.map((runtime) => HOST_NAMES[runtime] ?? runtime).join(" and ");
// What is different for a Host that is not in the Project's recorded runtimes.
// The MCP server knows only these two as the calling Host.
const HOST_NOT_RECORDED = {
  claude:
    "Lode refuses managed Claude Code workers here, and `resume` does not refresh the generated Claude Code settings in the Project after a plugin update",
  codex: "Lode refuses managed Codex workers here, and status does not check whether Codex trusts Lode's hooks",
};
// One sentence for a conversation whose Host the Project was not set up for, or
// null when the Host is recorded or not known.
export function hostNotRecordedText(recorded, host) {
  if (!Object.hasOwn(HOST_NOT_RECORDED, host ?? "") || !Array.isArray(recorded) || recorded.includes(host)) return null;
  return `This Project was set up for ${hostNames(recorded)}, not for ${HOST_NAMES[host]}: work is not blocked, but ${HOST_NOT_RECORDED[host]}; to add ${HOST_NAMES[host]}, resume the Project with --add-runtime ${host} (MCP add_runtime).`;
}

// What a resume that named a Host to add did with the list.
export function runtimeAdditionText({ runtime, status, runtimes }) {
  if (status === "not-added")
    return `Host not added: ${hostNames([runtime])}. This call ended before that step; resolve what it reports, then add the Host again.`;
  return status === "added"
    ? `Host added: ${hostNames([runtime])}. This Project is now set up for ${hostNames(runtimes)}.`
    : `${hostNames([runtime])} was already on this Project's Host list; no Host was added.`;
}

// One bounded line of a text that may come from an imported bundle.
export function oneLine(value, limit) {
  const text = String(value ?? "")
    .replace(/\s+/gu, " ")
    .trim();
  return text.length <= limit ? text : `${text.slice(0, limit - 1).replace(/\p{Cs}$/u, "")}…`;
}

// A folder as one argument of a printed command, for Git Bash and PowerShell on
// Windows and for a POSIX shell elsewhere; null for a name that no quoting makes
// right there. Forward slashes also work in Windows shells. cmd.exe knows no
// single quotes and would split such a name at `&`.
function folderArgument(folder) {
  const windows = process.platform === "win32",
    text = windows ? folder.replaceAll("\\", "/") : folder;
  if (/\p{Cc}/u.test(text)) return null;
  if (/^[\w@%+=:,./-]+$/u.test(text)) return text;
  if (!/["“”„$`\\!]/u.test(text)) return `"${text}"`;
  if (!windows) return `'${text.replaceAll("'", "'\\''")}'`;
  return /['‘’‚‛&]/u.test(text) ? null : `'${text}'`;
}

export const NO_DEFAULT_SESSION = "This Project has no default Session.";

// What a call that names no Session is told when the Project has no default
// Session: the Sessions that are there and how to go on. It never chooses one.
// `commandLine` is the command at the end of the message, for a reader that
// shows it on a line of its own. `answerFields` are for programs: a command
// stands there only when it runs as it is.
export function defaultSessionAbsentText({ root, sessions, more }) {
  const folder = folderArgument(root),
    resume = (session) => `${ARTIFACT_COMPOSITION.identity}-agent resume ${folder ?? "<project>"} --session ${session}`,
    answerFields = { availableSessions: sessions, ...(more ? { moreSessions: more } : {}) };
  const purpose = (session) => (session.purpose ? ` ${JSON.stringify(oneLine(session.purpose, 120))}` : " (no purpose)");
  if (!sessions.length)
    return {
      message:
        `${NO_DEFAULT_SESSION} Nothing was changed. ` +
        (more
          ? `None of the Sessions looked at can be opened; session-list says why.`
          : "It has no other Session either. Restore sessions/current.json from a copy of this Project, or make a new Session with session-create."),
      answerFields,
    };
  const only = sessions.length === 1 && !more ? sessions[0] : null,
    commandLine = resume(only ? only.sessionId : "<session>");
  return {
    message: only
      ? `${NO_DEFAULT_SESSION} Its one Session is${purpose(only)}. Nothing was changed. To go on with it, name it in any command (--session) or tool call (session_id), or start with:\n${commandLine}`
      : `${NO_DEFAULT_SESSION} It has these Sessions:\n${sessions.map((session) => `- ${session.sessionId}${purpose(session)}\n`).join("")}` +
        (more ? `and ${more} more; session-list shows all of them.\n` : "") +
        `Nothing was changed. Name the one you want to go on with, in any command (--session) or tool call (session_id), or start with:\n${commandLine}`,
    commandLine,
    answerFields: only && folder ? { ...answerFields, nextCommand: commandLine } : answerFields,
  };
}

export const REFUSAL_TEXT = Object.freeze({
  DEFAULT_SESSION_ABSENT: `${NO_DEFAULT_SESSION} Name the Session to use; session-list shows the Sessions that are there.`,
  UNSUPPORTED_RUNTIME: `The requested runtimes must be a list of runtime names (${RUNTIMES.join(", ")}).`,
  PROJECT_COPY_IMMUTABLE_CONFLICT:
    "A location record Lode would create for this copied Project already exists with different content. Nothing was overwritten; inspect the copy's project-location records before resuming again.",
  PROJECT_COPY_PACKAGE_INVALID:
    "The Lode plugin package has no readable version, so the copy cannot be checked against it. Reinstall or update the plugin, then resume again.",
  PROJECT_COPY_PUBLICATION_CONFLICT:
    "A pending adoption of this copied Project does not match its recorded transition. No file was overwritten; inspect the pending location record before resuming again.",
  PROJECT_COPY_SOURCE_CHANGED:
    "Project files changed while Lode was checking them, or differ from the copy's recorded inventory. Nothing was adopted or repaired; stop other writers and try again.",
  PROJECT_RELOCATION_PENDING:
    "A location change of this Project to this folder is already pending. Resume the Project here (without the copied-project choice) to finish it first.",
  PROJECT_REPAIR_MANIFEST_INVALID:
    "The managed-file manifest (generated/manifest.json) is malformed, so Lode cannot tell which files it manages. Nothing was changed; restore the manifest from the original Project.",
  PROJECT_NOT_READY:
    "Managed project files differ from their recorded versions. Nothing was changed; status names the files, and resume restores only files whose line endings changed.",
  PROJECT_BUNDLE_WRITE_FAILED: "Lode could not write a bundle file. Check that the destination is writable and has free space, then export again.",
  PROJECT_COPY_AUTHORITY_CHECK_INVALID:
    "An authority check passed to the copy was not a synchronous function. This is a caller error in the code that called Lode, not a problem in the Project.",
  PROJECT_COPY_SYNCHRONOUS_AUTHORITY_REQUIRED:
    "An authority check passed to the copy returned a promise; it must answer synchronously. This is a caller error in the code that called Lode, not a problem in the Project.",
  PROJECT_COPY_CANCELLED: "The copy was cancelled before it finished. Files already written stay as they are; run the operation again.",
  PROJECT_PORTABILITY_CANCELLED: "The operation was cancelled before it finished. Files already written stay as they are; run it again.",
  PROJECT_COPY_EXCERPT_INVALID: "A copied excerpt record is malformed. Nothing was adopted; restore that record from the original Project.",
  PROJECT_COPY_INVENTORY_INVALID: "The copied Project's file inventory is malformed. Nothing was adopted; restore the Project folder from the original.",
  PROJECT_COPY_PATH_ALIAS:
    "Two recorded paths in the copied Project name the same file (a case or link alias). Nothing was adopted; remove the duplicate before trying again.",
  PROJECT_COPY_PATH_INVALID: "A recorded path in the copied Project is malformed or points outside the Project folder. Nothing was adopted.",
  PROJECT_COPY_UNSAFE_FILE:
    "A file in the copied Project is a link or not a regular file, which Lode does not follow. Replace it with the regular file and try again.",
  PROJECT_COPY_UNSAFE_PATH: "A folder on a copied Project path is a link, which Lode does not follow. Replace it with the real folder and try again.",
  PROJECT_COPY_REFERENCE_INVALID: "A record in the copied Project refers to another record by a malformed id. Nothing was adopted.",
  INVALID_CANON: "The copied Project's metadata is malformed. Nothing was adopted; restore it from the original Project.",
  INVALID_SESSION_CANON: "A copied Session record is malformed. Nothing was adopted; restore it from the original Project.",
  INVALID_PROJECT_DIRECTION: "The copied common direction record is malformed. Nothing was adopted; restore it from the original Project.",
  PROJECT_DIRECTION_UNAVAILABLE:
    "The copied Project has common direction revisions but no current direction pointer. Nothing was adopted; restore the pointer from the original Project.",
  COMPACTION_RUN_POINTER_MISMATCH: "A copied Session checkpoint points at a Run that does not match it. Nothing was adopted.",
  RUN_LINEAGE_KIND_MISMATCH: "A copied Run record has an unexpected kind. Nothing was adopted.",
  RUN_SESSION_MISMATCH: "A copied Run record belongs to another Session than the one that names it. Nothing was adopted.",
  PROJECT_REPAIR_BACKUP_CONFLICT:
    "A backup Lode would keep before restoring line endings already exists with different content. Nothing was changed; inspect the existing backup first.",
  PROJECT_REPAIR_INTENT_INVALID: "A pending line-ending repair record is malformed. Nothing was changed; inspect the pending repair record first.",
  SNAPSHOT_GIT_INVENTORY_LIMIT: "The copied Project's snapshot store holds more Git objects than Lode checks in one pass. Nothing was adopted.",
});

// failCode with text: a module on the first-use path imports this as its
// fail. An explicit message still wins.
export function failExplained(code, message = REFUSAL_TEXT[code] ?? code) {
  return fail(message, code);
}
