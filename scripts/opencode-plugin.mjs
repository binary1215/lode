import fs from "node:fs";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createNativeObservationStore, nativeId, projectNativeObservations, appendNativeStatus } from "./lib/session/native-session-observations.mjs";
import { createSessionHostAdapter } from "./lib/session/session-host-adapter.mjs";
import { startDecisionRequests } from "./lib/session/decision-request-start.mjs";
import { startSessionId, startupProjection, MAX_CONTEXT_CHARACTERS } from "./lib/session/session-host-context-projection.mjs";
import { plainStart, startNotices } from "./lib/session/start-lines.mjs";
import { callerMemoryText, memoryPart } from "./lib/session/memory-start-delivery.mjs";
import { resolveOperation } from "./lib/core/lode-operation-contract.mjs";
import { effectiveToolCall } from "./lib/core/operation-groups.mjs";
import { assessSubagentStateWrite, subagentWriteGuardEnabled } from "./lib/session/subagent-write-guard.mjs";
import { resolveProjectStorage, assertProjectStorageUnchanged } from "./lib/storage/project-storage-format.mjs";
import { recordedRootSpelling, rootSpellingRetryPending, sameFolder, withOnDiskSpellingRetry } from "./lib/storage/project-root-spelling.mjs";
import { safeGraphFile } from "./lib/world/discovery-index.mjs";
import { ARTIFACT_COMPOSITION } from "./lib/lode-artifact-composition.mjs";
import {
  appendUserPromptReference,
  captureUserPrompt,
  freezeUserPromptReference,
  prepareUserPromptReference,
  acknowledgeUserPromptReference,
} from "./lib/session/user-prompt-reference.mjs";
import {
  deliverQueuedOpenCode,
  openCodeListCallerMark,
  prepareOpenCodeInjection,
  registerOpenCodePresence,
  writeOpenCodeCallerTicket,
} from "./lib/session/conversation-messaging.mjs";

// Dependency-free OpenCode V1 server entry, source-shaped against v1.19.0.
// No client creation, daemon, auth/config edits or canonical HEAD mutation.
const sanitize = (name) => name.replace(/[^a-zA-Z0-9_-]/gu, "_");
const packagedServer = fileURLToPath(new URL("./mcp-server.mjs", import.meta.url));
const portableOpenCodeScript = "{env:LODE_PLUGIN_ROOT}/scripts/mcp-server.mjs";
const real = (p) => fs.realpathSync(path.resolve(p));
const samePath = (a, b) => sameFolder(real(a), real(b));
function ownsPortableLaunch(directory, name, command) {
  const storage = resolveProjectStorage(directory);
  if (!storage) return false;
  const project = JSON.parse(fs.readFileSync(storage.projectFile, "utf8"));
  if (project.integrations?.opencode?.status !== "managed" || project.integrations.opencode.path !== "opencode.json") return false;
  const manifest = JSON.parse(fs.readFileSync(safeGraphFile(storage.projectRoot, `${storage.directory}/generated/manifest.json`), "utf8"));
  const packageRoot = path.dirname(path.dirname(packagedServer));
  const pkg = JSON.parse(fs.readFileSync(path.join(packageRoot, "package.json"), "utf8"));
  const plugin = JSON.parse(fs.readFileSync(path.join(packageRoot, ".codex-plugin/plugin.json"), "utf8"));
  if (
    !samePath(manifest.pluginRoot, packageRoot) ||
    manifest.packageVersion !== pkg.version ||
    plugin.version !== pkg.version ||
    pkg.name !== ARTIFACT_COMPOSITION.packageName ||
    plugin.name !== ARTIFACT_COMPOSITION.pluginName
  )
    return false;
  const bytes = fs.readFileSync(safeGraphFile(storage.projectRoot, "opencode.json"));
  const owned = manifest.managed?.filter((entry) => entry.path === "opencode.json");
  if (owned?.length !== 1 || crypto.createHash("sha256").update(bytes).digest("hex") !== owned[0].sha256) return false;
  const original = JSON.parse(bytes.toString("utf8")).mcp;
  const item = original && Object.hasOwn(original, name) ? original[name] : null;
  if (item?.type !== "local" || item.command?.length !== 2 || item.command[0] !== command[0] || item.command[1] !== portableOpenCodeScript) return false;
  assertProjectStorageUnchanged(storage);
  return true;
}
const supportedEvents = new Map([
  ["session.created", "start-observed"],
  ["session.status", "status-observed"],
  ["session.idle", "idle-observed"],
  ["session.deleted", "caller-deleted-observed"],
  ["session.error", "error-observed"],
]);
const object = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
async function bounded(call) {
  const controller = new AbortController();
  let timer;
  try {
    const result = await Promise.race([
      call(controller.signal),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error("Optional native lookup timed out."));
        }, 750);
      }),
    ]);
    if (!object(result) || result.error || Buffer.byteLength(JSON.stringify(result.data)) > 64 * 1024) return null;
    return result.data;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
const INBOX_LOOK_MS = 5000;

export default {
  id: "head-agent-native-observations",
  async server({ client, project, directory }, { environment = process.env } = {}) {
    let aliases = new Map(),
      serverPrefixes = [],
      disposed = false,
      pending = 0,
      queue = Promise.resolve();
    const userMessages = new Map();
    // Lode reads and keys the Project by its recorded root. A Host directory that
    // differs from it only in drive-letter case (Windows) uses the recorded
    // spelling; OpenCode client calls and session matching keep `directory`.
    // A directory that differs only in directory-name case is learned from the
    // first hook whose Project was not found as given (see spelledHooks below).
    let learnedRoot = null;
    const lodeRoot = () => learnedRoot ?? recordedRootSpelling(directory);
    function promptCaller(sessionID) {
      return nativeId(sessionID) ? { root: lodeRoot(), runtime: "opencode", nativeSessionId: sessionID, environment } : null;
    }
    function notePromptEvent(event) {
      const type = event?.type;
      if (type === "message.updated") {
        const info = event.properties?.info;
        if (info?.role === "user" && nativeId(info.id) && nativeId(info.sessionID)) {
          userMessages.set(info.id, info.sessionID);
          while (userMessages.size > 64) userMessages.delete(userMessages.keys().next().value);
        }
        return;
      }
      if (type === "message.part.updated") {
        const part = event.properties?.part;
        if (part?.type !== "text" || part.synthetic === true || typeof part.text !== "string") return;
        if (!nativeId(part.messageID) || userMessages.get(part.messageID) !== part.sessionID) return;
        const caller = promptCaller(part.sessionID);
        if (caller) captureUserPrompt({ ...caller, text: part.text, messageId: part.messageID });
        return;
      }
      if (type === "session.compacted") {
        const caller = promptCaller(event.properties?.sessionID);
        if (caller) freezeUserPromptReference(caller);
        return;
      }
      if (type === "command.executed" && (event.properties?.name === "clear" || event.properties?.command === "clear")) {
        const caller = promptCaller(event.properties?.sessionID);
        if (caller) freezeUserPromptReference(caller);
      }
    }
    let contextSupported = true,
      deliveries = new WeakMap(),
      watcher = null,
      watched = null,
      inboxLook = null;
    const activeSessionIds = new Set();
    const store = createNativeObservationStore({ environment });
    // The folder itself, not only its name: a new folder may have the same name.
    // Never throws: it runs in a file event, inside the Host.
    function folderId(folder) {
      try {
        const { ino, birthtimeNs } = fs.statSync(folder, { bigint: true });
        return ino + "-" + birthtimeNs;
      } catch {
        return null;
      }
    }
    function closeWatch(ended) {
      try {
        ended?.close();
      } catch {
        /* Closing the inbox watch is optional. */
      }
      if (watcher === ended) watcher = null;
    }
    // Whether the open watch is on the folder that is the inbox now. Moved away,
    // the old folder may report nothing, so a registration asks this too.
    const watchHolds = () => folderId(watched.inbox) === watched.id;
    function watchInbox() {
      if (watcher && !watchHolds()) closeWatch(watcher);
      if (watcher || disposed) return;
      try {
        const storage = resolveProjectStorage(lodeRoot());
        if (!storage) return;
        const inbox = path.join(storage.projectRoot, storage.directory, "messaging", "inbox");
        const id = folderId(inbox);
        if (id === null) return;
        const opened = fs.watch(inbox, { recursive: true }, () => {
          if (watcher !== opened) return;
          // On Windows a watch whose folder was deleted reports events without
          // end and no error.
          if (!watchHolds()) {
            closeWatch(opened);
            lookForInbox();
            return;
          }
          deliverQueuedOpenCode({ root: lodeRoot(), client, directory, environment, skipSessionIds: [...activeSessionIds] }).catch(() => {});
        });
        watcher = opened;
        watched = { inbox, id };
        opened.on("error", () => {
          closeWatch(opened);
          lookForInbox();
        });
        opened.unref?.();
        // Mail queued before this watcher existed raises no file event: scan once.
        deliverQueuedOpenCode({ root: lodeRoot(), client, directory, environment, skipSessionIds: [...activeSessionIds] }).catch(() => {});
      } catch {
        closeWatch(watcher);
      }
    }
    function endInboxLook() {
      clearInterval(inboxLook);
      inboxLook = null;
    }
    // The first message creates the inbox, and an idle conversation has no event
    // that would find it. So once a conversation is registered one timer looks
    // for the folder until it is watched, also when a first attempt to watch it
    // fails. It creates nothing, and a look is one or two file checks.
    function lookForInbox() {
      if (inboxLook || watcher || disposed) return;
      try {
        const storage = resolveProjectStorage(lodeRoot());
        if (!storage) return;
        const store = path.join(storage.projectRoot, storage.directory),
          inbox = path.join(store, "messaging", "inbox");
        inboxLook = setInterval(() => {
          if (!fs.existsSync(store)) return endInboxLook();
          if (!watcher && fs.existsSync(inbox)) watchInbox();
          if (watcher) endInboxLook();
        }, INBOX_LOOK_MS);
        inboxLook.unref?.();
      } catch {
        /* The next registration tries again. */
      }
    }
    function register(session, options = {}) {
      const registered = registerOpenCodePresence({ root: lodeRoot(), session, client, environment, ...options });
      watchInbox();
      if (registered) lookForInbox();
      return registered;
    }
    // The plugin runs inside the Host, so registering never waits for a lock.
    const registerNow = (session) => register(session, { lockTimeoutMs: 0 });
    function registerIfMailbox(session) {
      const storage = resolveProjectStorage(lodeRoot());
      if (!storage || !fs.existsSync(path.join(storage.projectRoot, storage.directory, "messaging"))) return false;
      registerNow(session);
      return true;
    }
    // A session event registers the conversation in the Host-private registry, as
    // the Claude Code and Codex start Hooks do, also before the Project has a
    // mailbox. Until then once a minute per conversation is enough: a list calls
    // a registration recent for two, and each one is a synchronous file write.
    const registeredAt = new Map();
    function registerFromEvent(session) {
      if (registerIfMailbox(session) || !resolveProjectStorage(lodeRoot())) return;
      if (performance.now() - (registeredAt.get(session.id) ?? -Infinity) < 60_000 || !registerNow(session)) return;
      registeredAt.delete(session.id);
      registeredAt.set(session.id, performance.now());
      while (registeredAt.size > 64) registeredAt.delete(registeredAt.keys().next().value);
    }
    const caller = (id) => ({ runtime: "opencode", nativeSessionId: id, agentId: null });
    function sessionScope(session, id) {
      try {
        return (
          !disposed &&
          nativeId(id) &&
          nativeId(project?.id) &&
          session?.id === id &&
          session.projectID === project.id &&
          typeof session.directory === "string" &&
          session.directory.length <= 32768 &&
          samePath(session.directory, directory)
        );
      } catch {
        return false;
      }
    }
    async function exactSession(id) {
      if (disposed || !nativeId(id) || !nativeId(project?.id) || typeof directory !== "string") return null;
      const session = await bounded((signal) => client.session.get({ path: { id }, query: { directory }, signal }));
      return sessionScope(session, id) ? session : null;
    }
    function enqueue(operation) {
      if (disposed || pending >= 64) return Promise.resolve();
      pending++;
      const work = queue
        .then(() => (disposed ? undefined : operation()))
        .catch(() => {})
        .finally(() => {
          pending--;
        });
      queue = work;
      return work;
    }
    // Each hook runs with the directory-name case retry until the recorded
    // spelling is learned; a Project found as given costs no extra read.
    const spelledHooks = (hooks) =>
      Object.fromEntries(
        Object.entries(hooks).map(([name, hook]) => [
          name,
          name === "dispose"
            ? hook
            : async (...args) => {
                if (learnedRoot !== null) return await hook(...args);
                const given = lodeRoot();
                return await withOnDiskSpellingRetry(given, async (root) => {
                  if (root !== given) learnedRoot = root;
                  return await hook(...args);
                });
              },
        ]),
      );
    return spelledHooks({
      async config(config) {
        aliases = new Map();
        serverPrefixes = [];
        contextSupported = config?.experimental?.code_mode !== true;
        if (disposed || config?.experimental?.code_mode === true) return;
        const entries = Object.entries(config?.mcp || {}),
          counts = new Map();
        for (const [name] of entries) counts.set(sanitize(name), (counts.get(sanitize(name)) || 0) + 1);
        for (const [name, item] of entries) {
          // Only this packaged local server command, not a matching suffix or
          // a remote server calling itself HEAD. Sanitized collisions skip both.
          if (
            counts.get(sanitize(name)) !== 1 ||
            item?.type !== "local" ||
            item.enabled === false ||
            !Array.isArray(item.command) ||
            item.command.length !== 2 ||
            typeof item.command[0] !== "string" ||
            !/^(node|node\.exe)$/iu.test(path.basename(item.command[0])) ||
            typeof item.command[1] !== "string"
          )
            continue;
          try {
            // OpenCode substitutes env before config hooks; an unset root is
            // already /scripts/..., not the literal placeholder. Repair only
            // the exact owned original and current package, in memory.
            if ([portableOpenCodeScript, "/scripts/mcp-server.mjs"].includes(item.command[1]) && ownsPortableLaunch(lodeRoot(), name, item.command))
              item.command = ["node", packagedServer];
            if (!samePath(path.resolve(directory, item.command[1]), packagedServer)) continue;
            serverPrefixes.push(sanitize(name) + "_");
            // Raw OpenCode tool ids keep the historical spelling these aliases have always matched.
            for (const tool of ["head_project_status", "head_tools_read", "head_tools_call"]) aliases.set(sanitize(name) + "_" + tool, tool);
          } catch {
            /* Unsupported config shape is not a user setup gate. */
          }
        }
      },
      async "experimental.chat.system.transform"(input, output) {
        try {
          const system = output?.system;
          if (
            !Array.isArray(system) ||
            !system.every((text) => typeof text === "string") ||
            !Object.isExtensible(system) ||
            !Object.getOwnPropertyDescriptor(system, "length")?.writable
          )
            return;
          const previous = deliveries.get(system);
          const ownsSlot =
            previous &&
            previous.index !== null &&
            system[previous.index] === previous.text &&
            Object.getOwnPropertyDescriptor(system, String(previous.index))?.writable;
          // Only our own slot may be refreshed. Other plugins' strings/order and
          // the caller's array stay intact. No last-Session or basis cache.
          const delivery = { index: ownsSlot ? previous.index : null, text: "", sessionID: input?.sessionID, reference: "" };
          deliveries.set(system, delivery);
          if (ownsSlot) system[delivery.index] = "";
          if (disposed || !contextSupported || !nativeId(input?.sessionID)) return;
          const session = await exactSession(input.sessionID);
          if (!session || disposed || !contextSupported || deliveries.get(system) !== delivery) return;
          if (![".head", ".lode"].some((name) => fs.existsSync(path.join(lodeRoot(), name, "project.json")))) return;
          let text, prepared;
          try {
            const adapter = createSessionHostAdapter({ runtime: "opencode", nativeSessionId: session.id, environment });
            const entry = await adapter.enter({ root: lodeRoot() });
            // This system text is rebuilt for every request and not kept in the
            // conversation, so memory comes with each one. A child session is a
            // sub-agent and gets none.
            const memory = session.parentID ? "" : memoryPart(callerMemoryText({ root: lodeRoot(), adapter, environment }));
            const decisionRequests = startDecisionRequests({ root: lodeRoot(), sessionId: startSessionId(entry) });
            const notices = startNotices(entry);
            const projection = startupProjection(entry, lodeRoot(), "opencode", undefined, {
              reservedCharacters: memory.length + notices.length,
              decisionRequests,
            });
            text = notices + plainStart({ root: lodeRoot(), entry, projection, adapter }) + memory;
            if (text.length > MAX_CONTEXT_CHARACTERS.opencode) throw new Error("Context exceeds its delivery bound.");
            prepared = prepareUserPromptReference({
              root: lodeRoot(),
              runtime: "opencode",
              nativeSessionId: session.id,
              environment,
              additionalContext: text,
              limit: MAX_CONTEXT_CHARACTERS.opencode,
            });
            const reference = prepared?.text || (ownsSlot && previous.sessionID === session.id ? previous.reference : "") || "";
            delivery.reference = reference;
            text = appendUserPromptReference(text, reference, MAX_CONTEXT_CHARACTERS.opencode);
          } catch (error) {
            const code = typeof error?.code === "string" && /^[A-Z0-9_]{1,128}$/.test(error.code) ? error.code : "HOST_CONTEXT_UNAVAILABLE";
            text =
              "Lode optional request context unavailable (" +
              code +
              "). Continue independent work; no default Session was substituted or recovery state written.";
          }
          if (disposed || !contextSupported || output.system !== system || deliveries.get(system) !== delivery || !sessionScope(session, input.sessionID))
            return;
          // Not found under this directory spelling: the retry delivers instead.
          if (rootSpellingRetryPending()) return;
          let pending = null;
          try {
            activeSessionIds.add(session.id);
            registerIfMailbox(session);
            // Never session.prompt the session whose transform is running. That
            // call is the busy session and can hang this hook. Its inbox is
            // injected below; other sessions are delivered by the inbox watcher.
            pending = prepareOpenCodeInjection({ root: lodeRoot(), session });
            if (pending?.text && Object.isExtensible(system)) Array.prototype.push.call(system, pending.text);
            else pending?.release();
            if (pending?.text && system.at(-1) === pending.text) pending.commit();
            else pending?.release();
          } catch {
            pending?.release();
          } finally {
            activeSessionIds.delete(session.id);
          }
          if (delivery.index === null) {
            delivery.index = system.length;
            Array.prototype.push.call(system, text);
          } else {
            const descriptor = Object.getOwnPropertyDescriptor(system, String(delivery.index));
            if (!descriptor?.writable || system[delivery.index] !== delivery.text) return;
            system[delivery.index] = text;
          }
          delivery.text = text;
          if (prepared && output.system === system && system[delivery.index] === text && deliveries.get(system) === delivery && !disposed && contextSupported)
            acknowledgeUserPromptReference(prepared);
        } catch {
          /* Unsupported optional delivery never blocks the Host request. */
        }
      },
      async event({ event }) {
        try {
          notePromptEvent(event);
        } catch {
          /* Prompt reference capture cannot block the host event. */
        }
        if (!supportedEvents.has(event?.type) || !nativeId(event.id)) return;
        const eventType = event.type,
          eventId = event.id;
        const id = event.properties?.sessionID || event.properties?.info?.id;
        if (!nativeId(id)) return;
        // Deletion is delivered after the upstream record may have disappeared.
        // Capture only the actually delivered scope scalars, not its free-form
        // title/body. A missing get/status entry is never deletion evidence.
        const info = event.properties?.info;
        const deletedInfo = eventType === "session.deleted" && object(info) ? { id: info.id, projectID: info.projectID, directory: info.directory } : null;
        if (
          eventType === "session.deleted" &&
          (!sessionScope(deletedInfo, id) || (Object.hasOwn(event.properties, "sessionID") && event.properties.sessionID !== deletedInfo.id))
        )
          return;
        // Keep queued input allowlisted, not an entire message/status/error body.
        const status = ["busy", "retry", "idle"].includes(event.properties?.status?.type) ? event.properties.status.type : null;
        return enqueue(async () => {
          const session = eventType === "session.deleted" ? null : await exactSession(id);
          if (eventType === "session.deleted" ? !sessionScope(deletedInfo, id) : !session) return;
          if (session) registerFromEvent(session);
          // An idle session takes its own queued mail now. A session whose
          // transform is running is never prompted from inside that transform.
          if (eventType === "session.idle" && session && !activeSessionIds.has(id))
            void deliverQueuedOpenCode({ root: lodeRoot(), client, directory, environment, sessionId: id, skipSessionIds: [...activeSessionIds] }).catch(
              () => {},
            );
          const observation = {
            kind: "event",
            event: eventType,
            phase: supportedEvents.get(eventType),
            requestId: null,
            source: null,
            reason: null,
            ...(status ? { nativeStatus: status } : {}),
          };
          await store.observe({ root: lodeRoot(), caller: caller(id), observation, eventId });
        });
      },
      async "experimental.session.compacting"(input, output) {
        // Freeze only. Do not replace the host compaction prompt or its context.
        try {
          const caller = promptCaller(input?.sessionID);
          if (caller) freezeUserPromptReference(caller);
        } catch {
          /* The host compaction continues without this reference. */
        }
        void output;
      },
      async "command.executed"(input) {
        try {
          const name = input?.name || input?.command;
          if (name !== "clear") return;
          const caller = promptCaller(input?.sessionID);
          if (caller) freezeUserPromptReference(caller);
        } catch {
          /* A missing clear signal does not block the command. */
        }
      },
      async "tool.execute.before"(input, output) {
        try {
          const aliased = aliases.get(input?.tool);
          const prefixed = serverPrefixes.find((prefix) => typeof input?.tool === "string" && input.tool.startsWith(prefix));
          const tool = aliased || (prefixed ? input.tool.slice(prefixed.length) : input?.tool);
          const semantic = resolveOperation(tool)?.semanticName || tool;
          const routed = ["lode_tools_read", "lode_tools_call"].includes(semantic);
          const inner = routed ? resolveOperation(output?.args?.name)?.semanticName : semantic;
          const targetArgs = routed ? output?.args?.arguments : output?.args;
          if (["lode_conversation_list", "lode_conversation_send"].includes(inner) && object(targetArgs) && nativeId(input?.sessionID)) {
            const session = await exactSession(input.sessionID);
            // A list is a read: it registers nothing and stores no ticket.
            const send = inner === "lode_conversation_send";
            if (session && send) register(session);
            const ticket =
              session &&
              (send
                ? writeOpenCodeCallerTicket({ root: lodeRoot(), session, args: targetArgs, environment })
                : openCodeListCallerMark({ root: lodeRoot(), session, environment }));
            if (ticket) {
              const descriptor = Object.getOwnPropertyDescriptor(targetArgs, "host_ticket");
              if (!descriptor || descriptor.writable !== false) targetArgs.host_ticket = ticket;
            }
          }
        } catch {
          /* A missing ticket fails closed in the tool instead of guessing a caller. */
        }
        let decision;
        try {
          // Apply the shared policy to this actual Host call. No argument-keyed
          // ticket can leak a child's identity into a parent or sibling call.
          const prospectiveCaller = { runtime: "opencode", subagent: true, correlation: "awaited-native-before-hook" };
          if (disposed || !subagentWriteGuardEnabled(environment, { caller: prospectiveCaller })) return;
          const aliased = aliases.get(input?.tool);
          const prefixed = serverPrefixes.find((prefix) => typeof input?.tool === "string" && input.tool.startsWith(prefix));
          const tool = aliased || (prefixed ? input.tool.slice(prefixed.length) : null);
          if (!tool || !nativeId(input?.sessionID)) return;
          // Unset default requires this actual awaited call ID. Explicit
          // enforce keeps its prior supported before-hook behavior.
          const explicitEnforce = environment?.LODE_SUBAGENT_WRITE_GUARD === "enforce";
          if (!explicitEnforce && !nativeId(input?.callID)) return;
          const raw = object(output?.args) ? output.args : null;
          if (!raw) return;
          const resolved = resolveOperation(tool);
          const routed = ["lode_tools_read", "lode_tools_call"].includes(resolved?.semanticName || tool);
          // A grouped tool is classified as the member operation its action selects.
          const { name: inner, arguments: args } = effectiveToolCall(routed ? raw.name : tool, routed ? raw.arguments : raw);
          const semantic = resolveOperation(inner)?.semanticName;
          if (!semantic || !object(args)) return;
          const { operationCatalogTools } = await import("./mcp-server.mjs");
          const selected = operationCatalogTools.find((item) => resolveOperation(item.name)?.semanticName === semantic);
          if (!selected || selected.annotations?.readOnlyHint === true) return;
          const session = await exactSession(input.sessionID);
          if (typeof session?.parentID !== "string" || !session.parentID || (!explicitEnforce && !nativeId(session.parentID))) return;
          decision = assessSubagentStateWrite({ caller: prospectiveCaller, readOnly: selected.annotations?.readOnlyHint === true });
        } catch {
          /* Unavailable optional Host evidence does not gate independent work. */
        }
        // The real Host awaits this hook before execute. Never swallow the
        // intentional policy rejection together with optional lookup failures.
        if (decision?.allowed === false) throw Object.assign(new Error(decision.message), { code: decision.code });
      },
      async "tool.execute.after"(input, output) {
        try {
          const tool = aliases.get(input?.tool),
            routed = ["head_tools_read", "head_tools_call"].includes(tool);
          const name = routed ? input.args?.name : tool,
            args = routed ? input.args?.arguments : input?.args;
          if (
            disposed ||
            name !== "head_project_status" ||
            !nativeId(input.sessionID) ||
            !nativeId(input.callID) ||
            !object(args) ||
            typeof args.project_root !== "string" ||
            !(samePath(args.project_root, directory) || samePath(recordedRootSpelling(args.project_root), lodeRoot())) ||
            !object(output) ||
            output.isError ||
            !object(output.structuredContent) ||
            !Array.isArray(output.content) ||
            !Object.isExtensible(output) ||
            !["content", "structuredContent"].every((key) => {
              const d = Object.getOwnPropertyDescriptor(output, key);
              return d?.writable === true && !d.get && !d.set;
            })
          )
            return;
          if (!(await exactSession(input.sessionID))) return;
          const projection = (await projectNativeObservations({ root: lodeRoot(), caller: caller(input.sessionID), environment })) || {
            authorityPlane: "P5",
            scope: "native-caller-not-logical-session-execution",
            caller: caller(input.sessionID),
            observations: [],
            omitted: 0,
            persisted: false,
            recoveryAuthority: false,
            instructionAuthority: false,
          };
          // One supplied map, O(A) payload, not an exact-ID status API. Absence
          // means no non-idle entry was returned, not native/process/work end.
          const map = await bounded((signal) => client.session.status({ query: { directory }, signal }));
          const state = object(map) && Object.hasOwn(map, input.sessionID) ? map[input.sessionID]?.type : null;
          projection.currentObservation = {
            state: ["busy", "retry", "idle"].includes(state) ? state : object(map) && !Object.hasOwn(map, input.sessionID) ? "no-non-idle-entry" : "unknown",
            checkedAt: new Date().toISOString(),
            scope: "supplied-opencode-session-at-check-not-task-state",
          };
          const next = appendNativeStatus(output, projection);
          if (next === output) return;
          // The real Host ignores callback return values. Commit the two prepared
          // optional additions to the actual raw result; preserve canonical items.
          output.content = next.content;
          output.structuredContent = next.structuredContent;
        } catch {
          /* Unsupported/malformed/optional API errors leave Core untouched. */
        }
      },
      async dispose() {
        disposed = true;
        endInboxLook();
        closeWatch(watcher);
        aliases.clear();
        serverPrefixes = [];
        userMessages.clear();
        deliveries = new WeakMap();
        await queue;
      },
    });
  },
};
