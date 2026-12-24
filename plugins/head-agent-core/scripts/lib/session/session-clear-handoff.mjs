// P5 carrier continuity only. No P2 direction, new logical Session, approval,
// task replay or last/recent-caller search can be supplied by this cache.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { resolveProjectStorage, formatForVerifiedOwner } from "../storage/project-storage-format.mjs";
import { resolveRuntimeOperationalStateRoot } from "../runtime/runtime-execution-lease.mjs";
import { safeSessionPath } from "./session-paths.mjs";
import { withLocalMutation, withProjectMutation } from "../storage/project-mutation-lock.mjs";
import { atomicWriteArtifact } from "../core/fs-atomic.mjs";
import { sha256Hex } from "../core/digest.mjs";

// The adapter brings the recovery code with it. An end that only voids an older
// record has one second and does without it.
const require = createRequire(import.meta.url);
const createSessionHostAdapter = (options) => require("./session-host-adapter.mjs").createSessionHostAdapter(options);

// Finite slots and the existing transient correlation window. Expiry never
// supplies a continuity proof; a pending exact old clear is still required.
const SLOTS = 64,
  MAX_BYTES = 128 * 1024,
  MAX_HINT_BYTES = 8192,
  TTL_MS = 600_000,
  VOID_LOCK_MS = 200;
const sha = (value) => sha256Hex(typeof value === "string" ? value : JSON.stringify(value));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const id = (value) => typeof value === "string" && value.length > 0 && value.length <= 512 && !/[\u0000-\u001f\u007f]/u.test(value);
const isDigest = (value) => typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
const fail = () => {
  throw Object.assign(new Error("Optional clear continuity is unavailable."), { code: "NATIVE_CLEAR_HANDOFF_UNAVAILABLE" });
};
const fields = (value, names) =>
  value &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.keys(value).length === names.length &&
  names.every((name) => Object.hasOwn(value, name));
const instanceKey = (value) => [value.platform, value.environment, value.pid, value.birth];
const validInstance = (value) =>
  value &&
  ["linux", "win32"].includes(value.platform) &&
  isDigest(value.environment) &&
  Number.isSafeInteger(value.pid) &&
  value.pid > 0 &&
  value.pid <= 0xffffffff &&
  typeof value.birth === "string" &&
  (value.platform === "win32" ? /^windows-filetime-\d{1,30}$/ : /^\d{1,30}$/).test(value.birth);
const mapping = (value) =>
  ["bound", "default"].includes(value?.status) &&
  /^session-[a-f0-9-]{36}$/iu.test(value.sessionId || "") &&
  Number.isSafeInteger(value.revision) &&
  value.revision > 0 &&
  isDigest(value.bindingDigest);
const mappingRef = (value) => ({ status: value.status, sessionId: value.sessionId, revision: value.revision, bindingDigest: value.bindingDigest });
const result = (status) => ({
  status,
  authorityPlane: "P5",
  recoveryAuthority: false,
  instructionAuthority: false,
  executionReplayAllowed: false,
  ordinaryWorkBlocked: false,
});
// Local, one-use ownership only. Neither serialized hints nor caller IDs can
// recreate this proof or authorize a reference lookup.
const promptTransfers = new WeakMap();

function location(root, caller, instance, environment, create) {
  const base = fs.realpathSync(path.resolve(root)),
    storage = resolveProjectStorage(base);
  const projectFile = safeSessionPath(base, formatForVerifiedOwner(storage).directory, "project.json");
  const stat = fs.lstatSync(projectFile);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 128 * 1024) fail();
  const project = JSON.parse(fs.readFileSync(projectFile, "utf8"));
  if (
    project.schemaVersion !== 1 ||
    project.projectRoot !== base ||
    !new RegExp(`^${formatForVerifiedOwner(storage).projectPrefix}[a-f0-9]{20}$`).test(project.projectId || "")
  )
    fail();
  const owner = { projectId: project.projectId, rootDigest: sha(base), runtime: caller.runtime, agentId: caller.agentId || null };
  const operational = resolveRuntimeOperationalStateRoot({ projectRoot: base, storage, environment, create });
  if (!fs.existsSync(operational)) return null;
  const parts = ["native-clear-handoffs", sha(owner)];
  let directory = operational;
  for (let index = 0; index < parts.length; index++) {
    directory = safeSessionPath(operational, ...parts.slice(0, index + 1));
    if (!fs.existsSync(directory)) {
      if (!create) return null;
      fs.mkdirSync(directory);
    }
    const entry = fs.lstatSync(directory);
    if (!entry.isDirectory() || entry.isSymbolicLink()) fail();
  }
  return { root: base, owner, directory, file: safeSessionPath(directory, "hints.json"), lock: safeSessionPath(directory, "writer.lock") };
}

function validateHint(hint, loc) {
  const { hintDigest, ...body } = hint;
  if (Buffer.byteLength(JSON.stringify(hint)) > MAX_HINT_BYTES) fail();
  if (
    !fields(hint, ["kind", "version", "owner", "instance", "oldNativeId", "oldMapping", "endRow", "createdAt", "expiresAt", "state", "hintDigest"]) ||
    hint.kind !== "NativeClearHandoffHint" ||
    hint.version !== 1 ||
    !same(hint.owner, loc.owner) ||
    !fields(hint.instance, ["platform", "environment", "pid", "birth"]) ||
    !validInstance(hint.instance) ||
    !id(hint.oldNativeId) ||
    !fields(hint.oldMapping, ["status", "sessionId", "revision", "bindingDigest"]) ||
    !mapping(hint.oldMapping) ||
    !fields(hint.endRow, ["key", "sequence", "observationDigest"]) ||
    !isDigest(hint.endRow.key) ||
    !isDigest(hint.endRow.observationDigest) ||
    !Number.isSafeInteger(hint.endRow.sequence) ||
    hint.endRow.sequence < 1 ||
    !Number.isSafeInteger(hint.createdAt) ||
    !Number.isSafeInteger(hint.expiresAt) ||
    hint.expiresAt !== hint.createdAt + TTL_MS ||
    !["pending", "consumed", "ambiguous"].includes(hint.state) ||
    !isDigest(hintDigest) ||
    sha(body) !== hintDigest
  )
    fail();
  return hint;
}
function readHints(loc) {
  let stat;
  try {
    stat = fs.lstatSync(loc.file);
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_BYTES) fail();
  const cache = JSON.parse(fs.readFileSync(loc.file, "utf8")),
    { cacheDigest, ...body } = cache;
  if (
    !fields(cache, ["kind", "version", "owner", "rows", "cacheDigest"]) ||
    cache.kind !== "NativeClearHandoffCache" ||
    cache.version !== 1 ||
    !same(cache.owner, loc.owner) ||
    !Array.isArray(cache.rows) ||
    cache.rows.length > SLOTS ||
    !isDigest(cacheDigest) ||
    sha(body) !== cacheDigest
  )
    fail();
  cache.rows.forEach((hint) => validateHint(hint, loc));
  if (new Set(cache.rows.map((hint) => JSON.stringify(instanceKey(hint.instance)))).size !== cache.rows.length) fail();
  return cache.rows;
}
// Whether an ended conversation still waits for its start after /clear to be
// linked. Takes no lock, writes nothing and proves nothing about this caller.
export function nativeClearHandoffPending({ root, caller, environment = process.env } = {}) {
  try {
    const loc = location(root, caller, null, environment, false);
    return Boolean(loc) && readHints(loc).some((hint) => hint.state === "pending" && hint.expiresAt > Date.now());
  } catch {
    return false;
  }
}
// A waiting record belongs to the next start after /clear in its process, and to
// no later one. Another conversation's start or end uses it up, unless
// `instance` shows that it came from another process. Without an instance it
// may have come from this one, and no link is better than a link to another
// conversation's Session. The CLI's own entry of the recorded process does not
// decide here: nothing establishes when the CLI writes it.
//
// Used up is the state "consumed", without a link. Unlike an ambiguous record it
// does not keep the next /clear of the process from recording its own end.
// Returns the digests of the records it used up.
export function voidPassedClearHints({ root, caller, instance = null, environment = process.env, deadlineAt = null } = {}) {
  try {
    const loc = location(root, caller, null, environment, false);
    if (!loc) return [];
    const passed = () =>
      readHints(loc).filter((hint) => {
        if (hint.state !== "pending" || hint.expiresAt <= Date.now() || hint.oldNativeId === caller.nativeSessionId) return false;
        return !validInstance(instance) || same(instanceKey(hint.instance), instanceKey(instance));
      });
    if (!passed().length) return [];
    const timeoutMs = Math.max(0, Math.min(VOID_LOCK_MS, deadlineAt === null ? VOID_LOCK_MS : deadlineAt - Date.now()));
    return withLocalMutation({ directory: loc.lock, timeoutMs }, () => {
      const hints = passed();
      for (const hint of hints) writeHint(loc, { ...withoutDigest(hint), state: "consumed" }, () => {});
      return hints.map((hint) => hint.endRow.observationDigest);
    });
  } catch {
    return [];
  }
}
function writeHint(loc, body, check) {
  check();
  const hint = { ...body, hintDigest: sha(body) };
  validateHint(hint, loc);
  const rows = readHints(loc).filter((row) => row.expiresAt > Date.now() && !same(instanceKey(row.instance), instanceKey(body.instance)));
  rows.push(hint);
  if (rows.length > SLOTS) fail();
  const cache = { kind: "NativeClearHandoffCache", version: 1, owner: loc.owner, rows };
  const bytes = JSON.stringify({ ...cache, cacheDigest: sha(cache) }) + "\n";
  if (Buffer.byteLength(bytes) > MAX_BYTES) fail();
  safeSessionPath(loc.directory, path.basename(loc.file));
  check();
  atomicWriteArtifact(loc.file, bytes);
}
const withoutDigest = (hint) => {
  const { hintDigest, ...body } = hint;
  return body;
};
const clearRow = (store, root, caller, instance) =>
  store
    .read({ root, caller })
    ?.rows.find(
      (row) =>
        row.observation.kind === "event" &&
        row.observation.event === "SessionEnd" &&
        row.observation.reason === "clear" &&
        same(instanceKey(row.observation.instance || {}), instanceKey(instance)),
    );

// `passed` is what this same end used up. Its own process had then recorded two
// ends and no start between them: that pair stays ambiguous.
export function reconcileNativeClearHandoff({ root, caller, observation, store, environment = process.env, deadlineAt, passed = [] } = {}) {
  if (
    caller?.runtime !== "claude" ||
    !id(caller.nativeSessionId) ||
    (caller.agentId != null && !id(caller.agentId)) ||
    !validInstance(observation?.instance) ||
    !Number.isSafeInteger(deadlineAt)
  )
    return result("unsupported");
  const ending = observation.event === "SessionEnd" && observation.reason === "clear";
  const starting = observation.event === "SessionStart" && observation.source === "clear";
  if (!ending && !starting) return result("unsupported");
  const check = () => {
    if (Date.now() >= deadlineAt) fail();
  };
  try {
    check();
    const loc = location(root, caller, observation.instance, environment, ending);
    if (!loc) return result("no-clear-witness");
    return withLocalMutation({ directory: loc.lock, timeoutMs: 0 }, () => {
      check();
      const prior = readHints(loc).find((hint) => same(instanceKey(hint.instance), instanceKey(observation.instance))),
        instance = Object.fromEntries(["platform", "environment", "pid", "birth"].map((key) => [key, observation.instance[key]]));
      if (ending) {
        const adapter = createSessionHostAdapter({ ...caller, environment, deadlineAt }),
          old = adapter.read({ root: loc.root });
        const row = clearRow(store, loc.root, caller, observation.instance);
        if (!mapping(old) || !row) return result("no-bound-clear-witness");
        // Replay cannot renew the lifetime of a previously retained end row.
        const createdAt = Date.parse(row.receivedAt);
        if (!Number.isSafeInteger(createdAt) || createdAt > Date.now() || Date.now() >= createdAt + TTL_MS) return result("expired-clear-witness");
        const body = {
          kind: "NativeClearHandoffHint",
          version: 1,
          owner: loc.owner,
          instance,
          oldNativeId: caller.nativeSessionId,
          oldMapping: mappingRef(old),
          endRow: { key: row.key, sequence: row.sequence, observationDigest: sha(row.observation) },
          createdAt,
          expiresAt: 0,
          state: "pending",
        };
        body.expiresAt = body.createdAt + TTL_MS;
        if (prior && Date.now() < prior.expiresAt) {
          if (!same(instanceKey(prior.instance), instanceKey(instance))) return result("slot-occupied");
          if (prior.oldNativeId === body.oldNativeId && same(prior.oldMapping, body.oldMapping) && same(prior.endRow, body.endRow))
            return result("clear-replay");
          if (prior.state !== "consumed" || passed.includes(prior.endRow.observationDigest)) {
            writeHint(loc, { ...withoutDigest(prior), state: "ambiguous" }, check);
            return result("ambiguous-clear");
          }
        }
        writeHint(loc, body, check);
        return result("clear-witness-retained");
      }
      if (
        !prior ||
        prior.state !== "pending" ||
        Date.now() >= prior.expiresAt ||
        prior.createdAt > Date.now() ||
        !same(instanceKey(prior.instance), instanceKey(instance))
      )
        return result("no-pending-clear-witness");
      const starts = store.read({ root: loc.root, caller });
      // This is a bounded observation snapshot, not a complete event history.
      // Replaced/evicted rows cannot prove which start was first. An unknown
      // first witness also cannot be assigned to this or another OS instance
      // retroactively by a later replay that happens to obtain a witness.
      if (!starts || starts.omitted || starts.sequence !== starts.rows.length) return result("clear-order-unconfirmed");
      const start = starts.rows
        .filter(
          (row) =>
            row.observation.event === "SessionStart" &&
            row.observation.source === "clear" &&
            (!row.observation.instance || same(instanceKey(row.observation.instance), instanceKey(instance))),
        )
        .sort((a, b) => a.sequence - b.sequence)[0];
      // A received start preceding (or indistinguishable from) the retained end
      // cannot acquire continuity from a later end or reordered event replay.
      if (!start?.observation.instance || !(Date.parse(start.receivedAt) > prior.createdAt)) return result("clear-order-unconfirmed");
      // Consume before binding. A partial P5 commit never becomes an automatic
      // retry or permission to repeat a task/tool effect.
      const consumed = { ...withoutDigest(prior), state: "consumed" };
      writeHint(loc, consumed, check);
      if (prior.oldNativeId === caller.nativeSessionId) return result("same-caller-no-handoff");
      const oldCaller = { runtime: "claude", nativeSessionId: prior.oldNativeId, agentId: caller.agentId || null };
      const oldAdapter = createSessionHostAdapter({ ...oldCaller, environment, deadlineAt });
      const nextAdapter = createSessionHostAdapter({ ...caller, environment, deadlineAt });
      // Revalidate the old source and empty new caller inside the SAME existing
      // Project binding CAS lock. No explicit selection can race between them.
      return withProjectMutation({ root: loc.root, scope: "host-session-binding", timeoutMs: Math.max(0, deadlineAt - Date.now()) }, () => {
        check();
        const old = oldAdapter.read({ root: loc.root }),
          next = nextAdapter.read({ root: loc.root });
        if (!mapping(old) || !same(mappingRef(old), prior.oldMapping) || next.status !== "absent" || next.revision !== 0)
          return result("selection-basis-changed");
        const row = clearRow(store, loc.root, oldCaller, prior.instance);
        if (!row || row.key !== prior.endRow.key || row.sequence !== prior.endRow.sequence || sha(row.observation) !== prior.endRow.observationDigest)
          return result("clear-source-changed");
        check();
        const selected = nextAdapter.select({ root: loc.root, sessionId: old.sessionId, expectedRevision: 0 });
        const handoff = result(selected.retained ? "same-session-link-retained" : "linkage-unconfirmed");
        if (selected.retained && mapping(selected.binding))
          promptTransfers.set(handoff, {
            root: loc.root,
            owner: loc.owner,
            directory: loc.directory,
            instance,
            oldCaller,
            nextCaller: { runtime: caller.runtime, nativeSessionId: caller.nativeSessionId, agentId: caller.agentId || null },
            oldMapping: mappingRef(old),
            nextMapping: mappingRef(selected.binding),
            endRow: prior.endRow,
            consumedDigest: sha(consumed),
            store,
            expiresAt: Math.min(prior.expiresAt, Date.now() + 10_000),
          });
        return handoff;
      });
    });
  } catch {
    return result("handoff-unavailable");
  }
}

// Private Host composition, not a Core/MCP API. Long prompt ACL work happens
// outside binding/clear locks. The destination commit alone reacquires the
// existing clear lock then binding CAS, after the caller's sorted prompt locks.
export function withVerifiedClearPromptTransfer({ handoff, root, caller, environment = process.env, deadlineAt } = {}, transfer) {
  const proof = handoff && promptTransfers.get(handoff);
  if (!proof) return { transferred: false, reasonCode: "CLEAR_REFERENCE_UNVERIFIED" };
  promptTransfers.delete(handoff);
  try {
    const check = () => {
      if (
        !Number.isSafeInteger(deadlineAt) ||
        Date.now() >= deadlineAt ||
        Date.now() >= proof.expiresAt ||
        !same(proof.nextCaller, { runtime: caller?.runtime, nativeSessionId: caller?.nativeSessionId, agentId: caller?.agentId || null })
      )
        fail();
      const loc = location(root, caller, proof.instance, environment, false);
      if (!loc || loc.root !== proof.root || loc.directory !== proof.directory || !same(loc.owner, proof.owner)) fail();
      const hint = readHints(loc).find((row) => same(instanceKey(row.instance), instanceKey(proof.instance)));
      if (hint?.state !== "consumed" || hint.hintDigest !== proof.consumedDigest) fail();
      for (const [which, expected] of [
        [proof.oldCaller, proof.oldMapping],
        [proof.nextCaller, proof.nextMapping],
      ]) {
        const current = createSessionHostAdapter({ ...which, environment, deadlineAt }).read({ root: proof.root });
        if (!mapping(current) || !same(mappingRef(current), expected)) fail();
      }
      const row = clearRow(proof.store, proof.root, proof.oldCaller, proof.instance);
      if (!row || !same({ key: row.key, sequence: row.sequence, observationDigest: sha(row.observation) }, proof.endRow)) fail();
      return loc;
    };
    const loc = check();
    return transfer({
      root: proof.root,
      oldCaller: proof.oldCaller,
      nextCaller: proof.nextCaller,
      environment,
      commit: (operation) =>
        withLocalMutation({ directory: loc.lock, timeoutMs: 0 }, () =>
          withProjectMutation({ root: proof.root, scope: "host-session-binding", timeoutMs: Math.max(0, deadlineAt - Date.now()) }, () => {
            check();
            return operation();
          }),
        ),
    });
  } catch {
    return { transferred: false, reasonCode: "CLEAR_REFERENCE_UNAVAILABLE" };
  }
}
