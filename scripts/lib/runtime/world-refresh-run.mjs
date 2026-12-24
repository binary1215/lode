import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { failWith } from "../core/errors.mjs";
import { atomicWriteText } from "../core/fs-atomic.mjs";
import { sha256Hex } from "../core/digest.mjs";
import { publicHintCall, publicHintText } from "../lode-artifact-composition.mjs";
import { runnableCommand } from "../core/cli-launcher.mjs";
import { resolveProjectStorage } from "../storage/project-storage-format.mjs";
import { inspectRefreshWriterLease, withRefreshWriterLease } from "../world/refresh-writer-lease.mjs";
import { resolveRuntimeOperationalStateRoot } from "./runtime-execution-lease.mjs";

// The World refresh a conversation can start. It runs the code of the CLI command
// in a process of its own: the work is synchronous and can take minutes, and inside
// the MCP server it would stop every other Lode tool of the conversation.

// How long a call waits for that process. Codex ends a tool call after 60 seconds
// unless it is set otherwise; Claude Code and OpenCode allow hours.
export const WORLD_REFRESH_WAIT_MS = 45_000;

// The most characters an answer holds with its receipt complete, here and in the status.
// A receipt names every changed path; past this the answer gives their counts instead.
export const WORLD_REFRESH_ANSWER_CHARACTERS = 64 * 1024;

// The most characters of a failure's message the record of a run keeps. The call that
// failed answered with the whole message.
const RUN_MESSAGE_CHARACTERS = 2_000;

const ENTRY = fileURLToPath(import.meta.url);
const RUN_KIND = "WorldRefreshRun";
// The states in which `status` calls the World absent and names a rebuild.
const ABSENT = new Set(["WORLD_MODEL_NOT_BUILT", "WORLD_MODEL_SNAPSHOT_MISSING", "WORLD_MODEL_SNAPSHOT_RELEASED"]);
const fail = failWith("WORLD_REFRESH_PROCESS_ENDED");
const statusHint = () => publicHintText("lode_incremental_refresh_status");

function projectOf(root) {
  const storage = resolveProjectStorage(root);
  if (!storage) fail("Lode Agent Core is not initialized.", "NOT_INITIALIZED");
  return { storage, projectRoot: storage.projectRoot, projectId: storage.projectId };
}

// How the last run ended, kept with this computer's other operational state for a
// conversation that was answered before the end. Losing it loses only that answer;
// the World and its receipts do not use it.
function runFile({ storage, projectRoot, projectId }, create) {
  const operational = resolveRuntimeOperationalStateRoot({ projectRoot, storage, create });
  return path.join(operational, "world-refresh", `${projectId}-${sha256Hex(projectRoot).slice(0, 16)}.json`);
}
function writeRun(project, run) {
  try {
    const file = runFile(project, true);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    atomicWriteText(file, `${JSON.stringify(run, null, 2)}\n`);
  } catch {
    /* The refresh itself does not depend on this record. */
  }
}
function readRun(project) {
  try {
    const run = JSON.parse(fs.readFileSync(runFile(project, false), "utf8"));
    return run?.kind === RUN_KIND && run.schemaVersion === 1 && run.projectId === project.projectId ? run : null;
  } catch {
    return null;
  }
}

const changedAfter = ({ storage, projectRoot }, time, files) =>
  files.some((file) => Math.floor(fs.statSync(path.join(projectRoot, storage.directory, file), { throwIfNoEntry: false })?.mtimeMs ?? 0) > Date.parse(time));

const endedAs = {
  refreshed: "The last refresh started from a conversation finished; the receipt here is its receipt.",
  unchanged: "The last refresh started from a conversation finished and found nothing changed.",
  rebuilt: "The last run built the World again. A rebuild writes no receipt, so a receipt shown here belongs to an earlier World.",
  failed: "The last refresh started from a conversation was refused or failed; the outcome says why.",
};

// How the last run ended, or null when a later World or receipt has made it old news.
// A lock whose process is gone is what an interrupted run leaves, whoever started it;
// one that got as far as its receipt is told by the receipt.
function lastRun(project, writer) {
  if (writer.otherComputerName)
    return {
      status: "held-under-another-computer-name",
      startedAt: writer.owner.startedAt,
      outcome: null,
      summary:
        "The lock for refreshing this World does not carry this computer's name: another computer took it, or this one was renamed since. Whether that refresh still runs cannot be seen from here, and while the lock is there a refresh here is refused.",
    };
  if (writer.ownerEnded && !changedAfter(project, writer.owner.startedAt, ["refresh/current.json"]))
    return {
      status: "ended-without-receipt",
      startedAt: writer.owner.startedAt,
      outcome: null,
      summary: "The last refresh or rebuild ended before it was done. Nothing needs repair: start it again when a current World is useful.",
    };
  const run = readRun(project);
  if (!run?.outcome || changedAfter(project, run.outcome.finishedAt, ["refresh/current.json", "world-model/current.json"])) return null;
  const { startedAt, operation, outcome } = run;
  return { status: outcome.status === "failed" ? "failed" : "finished", startedAt, operation, outcome, summary: endedAs[outcome.status] };
}

const refreshResult = ({ status, receipt, worldModel, diagnostics: { repositoryScan }, postRefreshProjection }) => ({
  status,
  receipt,
  worldModel,
  files: {
    analyzed: repositoryScan.analyzedFileCount,
    reused: repositoryScan.reusedFileCount,
    removed: repositoryScan.removedFileCount,
  },
  documents: { status: postRefreshProjection.status, reasonCode: postRefreshProjection.receipt.outcome.reasonCode },
});
const rebuildResult = ({ snapshot }) => ({
  status: "rebuilt",
  receipt: null,
  worldModel: {
    worldModelId: snapshot.worldModelId,
    sourceSnapshotId: snapshot.temporalProvenanceGraph.sourceSnapshotId,
    graphSnapshotId: snapshot.temporalProvenanceGraph.graphSnapshotId,
  },
  files: { analyzed: snapshot.files.length, reused: 0, removed: 0 },
});

// The work itself, in the process that does it. A second call finds the writer
// lock taken and is refused before it can touch the record of the first.
export async function performWorldRefresh({ root = ".", expectedChangedPaths = null, triggerEvidenceIds = [], parentSourceSnapshotIds = [] } = {}) {
  const project = projectOf(root);
  return await withRefreshWriterLease(project, async (writerLease) => {
    const run = {
      schemaVersion: 1,
      kind: RUN_KIND,
      projectId: project.projectId,
      startedAt: new Date().toISOString(),
      operation: "incremental-refresh",
    };
    const finish = (outcome) => writeRun(project, { ...run, outcome: { ...outcome, finishedAt: new Date().toISOString() } });
    try {
      const result = await refreshOrRebuild();
      finish({ status: result.status, refreshReceiptId: result.receipt?.refreshReceiptId ?? null, worldModelId: result.worldModel.worldModelId });
      return result;
    } catch (error) {
      finish({ status: "failed", reasonCode: error.code ?? "WORLD_MODEL_ERROR", message: error.message.slice(0, RUN_MESSAGE_CHARACTERS) });
      throw error;
    }

    async function refreshOrRebuild() {
      const { refreshWorldModel } = await import("../world/incremental-refresh.mjs");
      try {
        return refreshResult(
          await refreshWorldModel({
            root: project.projectRoot,
            triggerKind: "manual",
            triggerEvidenceIds,
            expectedChangedPaths,
            additionalParentSourceSnapshotIds: parentSourceSnapshotIds,
            writerLease,
          }),
        );
      } catch (error) {
        // The lists speak about a World that is there; without one they are refused as they are on the command line.
        if (!ABSENT.has(error.code) || expectedChangedPaths || triggerEvidenceIds.length || parentSourceSnapshotIds.length) throw error;
      }
      run.operation = "rebuild";
      const { buildWorldModel } = await import("../world/world-model.mjs");
      return rebuildResult(await buildWorldModel({ root: project.projectRoot, persist: true, writerLease }));
    }
  });
}

const nextStep = {
  refreshed: "The World is current. Search it as usual.",
  unchanged: "Nothing had changed; the World was already current.",
  rebuilt: "The World was built again and is current. A rebuild writes no refresh receipt.",
};

// Only the paths are left out: what the receipt says about running work stays in sight.
export function boundedRefreshAnswer(answer) {
  if (!answer.receipt || JSON.stringify(answer).length <= WORLD_REFRESH_ANSWER_CHARACTERS) return answer;
  const { observedChanges, ...receipt } = answer.receipt,
    { refreshReceiptId } = receipt,
    action = `Read them with ${publicHintText("lode_incremental_refresh_receipt")}, receipt ${refreshReceiptId}, or on the command line with ${runnableCommand(`world-refresh-read <project> --receipt ${refreshReceiptId}`)}.`;
  return {
    ...answer,
    receipt,
    leftOut: {
      limitCharacters: WORLD_REFRESH_ANSWER_CHARACTERS,
      readAloneWith: publicHintCall("lode_incremental_refresh_receipt", { refresh_receipt_id: refreshReceiptId }),
      refreshReceiptId,
      receiptCharacters: JSON.stringify(answer.receipt).length,
      changedPaths: Object.fromEntries(["added", "changed", "removed"].map((kind) => [kind, observedChanges[kind].length])),
      action,
    },
    ...(answer.nextStep ? { nextStep: `${answer.nextStep} The changed paths are too many for this answer. ${action}` } : {}),
  };
}

// Starts the work and waits for it up to `waitMs`. The process is not detached: it
// goes on after the answer for as long as the platform lets it outlive the server.
export async function startWorldRefresh({ root = ".", waitMs = WORLD_REFRESH_WAIT_MS, onProcess = null, ...input } = {}) {
  const { projectRoot } = projectOf(root),
    startedAt = new Date().toISOString(),
    child = spawn(process.execPath, [ENTRY], { cwd: projectRoot, shell: false, windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
  const observe = (event) => onProcess?.({ phase: "world-refresh", pid: child.pid ?? null, parentPid: process.pid, ports: [], ...event });
  const ended = new Promise((resolve) => {
    // Read whole, however long: a refresh that is done must not read as one that failed.
    let reply = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => (reply += chunk));
    child.once("error", (error) => resolve({ error }));
    child.once("close", (exitCode, signal) => {
      observe({ type: "exit", exitCode, signal });
      resolve({ reply, exitCode, signal });
    });
  });
  child.once("spawn", () => observe({ type: "spawn" }));
  child.stdin.on("error", () => {}); // The process ended first; `close` says so.
  child.stdin.end(`${JSON.stringify({ ...input, root: projectRoot })}\n`);

  let timer;
  const outcome = await Promise.race([ended, new Promise((resolve) => (timer = setTimeout(resolve, waitMs, null)))]);
  clearTimeout(timer);
  if (!outcome) {
    // It must not hold the server open once the Host ends it.
    child.unref();
    child.stdout.unref();
    return {
      status: "running",
      startedAt,
      waitedMs: waitMs,
      receipt: null,
      nextStep: `The refresh is not done. It goes on in its own process while this conversation continues. Read how it ended with ${statusHint()}; until then a second refresh is refused.`,
    };
  }
  if (outcome.error) fail(`The process for the World refresh could not be started: ${outcome.error.message}`, "WORLD_REFRESH_PROCESS_UNAVAILABLE");
  let reply = null;
  try {
    reply = JSON.parse(outcome.reply);
  } catch {
    fail(
      `The World refresh ended without an answer (${outcome.signal ?? `exit code ${outcome.exitCode}`}). ${statusHint()} says what it left; it can be started again.`,
      "WORLD_REFRESH_PROCESS_ENDED",
    );
  }
  if (reply.error) {
    const { code, message } = reply.error;
    throw Object.assign(new Error(code === "REFRESH_WRITER_BUSY" ? `${message} ${statusHint()} says what is known about it.` : message), { code });
  }
  return boundedRefreshAnswer({ ...reply.result, startedAt, nextStep: nextStep[reply.result.status] });
}

// The state of the refresh: running, what the last run left, and otherwise what the
// stored receipt says. Reading that takes a while in a large Project, so the lock is
// looked at again afterwards: a refresh that began meanwhile is running.
export async function inspectWorldRefresh({ root = "." } = {}) {
  const project = projectOf(root),
    running = (writer) =>
      writer.status === "active" && {
        status: "running",
        startedAt: writer.owner.startedAt,
        processId: writer.owner.pid,
        summary: "A refresh or rebuild of the World is running and not done. Its result is not known yet; ask again later.",
      },
    writer = inspectRefreshWriterLease(project);
  if (running(writer)) return running(writer);
  const run = lastRun(project, writer),
    { inspectIncrementalRefresh } = await import("../world/incremental-refresh.mjs");
  let answer, failure;
  try {
    answer = boundedRefreshAnswer({ ...(await inspectIncrementalRefresh({ root: project.projectRoot })), ...(run ? { lastRun: run } : {}) });
  } catch (error) {
    if (run && ABSENT.has(error.code)) answer = { status: "not-built", reasonCode: error.code, lastRun: run };
    else failure = error;
  }
  const started = running(inspectRefreshWriterLease(project));
  if (started) return started;
  if (failure) throw failure;
  return answer;
}

// One line, not the end of the input: a server busy with another call delivers the
// end only when that call is done, and the refresh need not wait for it.
function readRequest() {
  const chunk = Buffer.alloc(64 * 1024),
    parts = [];
  for (let size; (size = fs.readSync(0, chunk)) > 0;) {
    parts.push(Buffer.from(chunk.subarray(0, size)));
    if (chunk[size - 1] === 10) break;
  }
  return JSON.parse(Buffer.concat(parts).toString("utf8"));
}

if (process.argv[1] && path.resolve(process.argv[1]) === ENTRY) {
  let reply;
  try {
    reply = { result: await performWorldRefresh(readRequest()) };
  } catch (error) {
    reply = { error: { code: error.code ?? null, message: error.message } };
  }
  process.stdout.on("error", () => {}); // Nobody waits for the answer any more.
  process.stdout.write(JSON.stringify(reply));
}
