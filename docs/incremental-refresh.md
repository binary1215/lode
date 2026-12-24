# Incremental observed-state refresh

Lode refreshes the World Model on request, after file changes and after CI events. When you turn it on, it also regenerates the Markdown view after a refresh.

Protocol version: `0.2.0`; digest-verified `0.1.0` requests and receipts remain readable

## Purpose

Incremental refresh reconstructs observed project state without granting a watcher, compute backend, graph, or document authority over Product Canon. Manual, debounced filesystem, and structured CI triggers now enter the same verified refresh pipeline.

The pipeline is:

```text
manual request or verified RefreshTriggerBatch
  -> exclusive project World Model writer lease
  -> verified current World Model
  -> content-derived IncrementalRefreshRequest
  -> rediscover every eligible file
  -> re-read and byte-hash a file unless the stat taken before the read still matches the stat taken after it and that agreed stat matches the last verified scan; only that agreed pair reuses the verified digest and analysis
  -> re-read a file whose modification time has no sub-second part until two seconds have passed since that time (a filesystem that keeps whole seconds can hide a second write inside one tick)
  -> when those agreed stats and the non-snapshot inputs are unchanged, keep the published World and Graph instead of rebuilding them
  -> the non-snapshot inputs are the project store outside snapshots and the local git head and refs, as they were before the scan and the build read anything: a record saved or a commit made while a refresh runs is seen by the next refresh
  -> a full refresh that finds nothing changed renews that record; a different plugin or analysis version takes the full path once
  -> a caller that supplies its own store, projection, history, runtime-state or scan source always takes the full path
  -> the fast path also requires the snapshot files (whole files, bundles, the git snapshot store) to be as they were when the current World was last written or verified, and the files the scan skips (links, unsupported types, over-size files, excluded folders) to match the World's skipped counters; otherwise the full path reads the snapshot and reports what it finds
  -> the first refresh of a store whose pointers predate minimumReader upgrades the pointers and keeps the published World when only these still match: the recorded source file paths and digests, the git head (status, commit, ref) and the Product Model canon hash. It does not compare other store records (Sessions, work records, direction, runs, observations), other git refs or history, the skipped-file counters, the source scope or runtime state; it writes no fast-path record, so the next refresh takes the full path and sees a change there
  -> reuse analysis only for digest-identical verified files
  -> validate one complete RepositoryScanResult
  -> preview a child SourceSnapshot and GraphSnapshot and build the refresh receipt from that preview
  -> persist the refresh request, then publish the World only when its id is the preview id
  -> persist an immutable IncrementalRefreshReceipt after the published World matches that receipt
  -> advance the refresh receipt pointer
  -> evaluate a separate PostRefreshProjectionPolicy
  -> persist an immutable PostRefreshProjectionReceipt
```

The filesystem and CI adapters never provide the changed-file truth. They supply bounded evidence that causes the pipeline above to run: it looks up every eligible file, and reads and hashes each one that no longer matches the last verified read. The refresh core itself never publishes documents; a separate safe-default-manual policy may regenerate deterministic Markdown after refresh succeeds. See [`refresh-trigger.md`](refresh-trigger.md) and [`post-refresh-projection.md`](post-refresh-projection.md).

## Authority boundary

Refresh may update observed facts:

- file content digests and classification;
- heuristic symbols, imports, dependencies, bindings, and calls;
- immutable File, Symbol, and Test revisions;
- SourceSnapshot, GraphSnapshot, and World Model materializations;
- read-only runtime observations supplied through an already validated adapter.

Refresh cannot:

- mutate Feature, Capability, Requirement, Constraint, Decision, or other Product Canon;
- accept Feature mappings, Change impacts, onboarding candidates, or document changes;
- grant instruction, promotion, canon-mutation, or control authority;
- rewrite an existing World Model, SourceSnapshot, revision, Capsule, contract, Run, or ResultPacket;
- replace the ContextCapsule pinned to an active Run;
- use document publication as Canon, promotion, instruction, or active-Run mutation authority.

An explicit post-refresh operational policy may publish Markdown only after the World Model transition verifies. Edited or unmanaged views are preserved, current edits are captured as non-authoritative candidates against the base graph, and projection failures do not roll the verified World Model pointer back. The policy writes into the Project folder only; for Obsidian and Notion, see [document projection](document-projection-adapter.md).

The graph remains a rebuildable projection. Git and GraphDB are optional and are not needed for refresh identity, ancestry, or recovery.

## Changed-file reuse boundary

Incremental means that verified results are reused; watcher hints are never trusted. Every eligible path is looked up. A file whose size, times and file id match the last verified read is not read again, and its verified digest and analysis are used. Every other file is read, and its raw bytes are SHA-256 hashed under the same limits as `repository.scan.v1`. Asking for the state with `world-status` reads every file.

Prior analysis is reused only when all of these match the digest-verified previous scan:

- normalized relative path;
- raw-byte digest;
- byte length;
- classification;
- language;
- repository-scan and source-analysis protocol versions.

Changed and added files are analyzed with the JavaScript reference semantics. Removed paths are detected from the complete before/after path sets. The final `RepositoryScanResult` uses the existing `repository.scan.v1` schema and identity, so a conforming full scan and incremental scan produce the same result, result digest, semantic graph, and World Model inputs.

Reuse counts, analyzed paths, backend name, and execution mode are operational diagnostics. They do not participate in repository-scan, World Model, SourceSnapshot, GraphSnapshot, ContextCapsule, request, or receipt semantic identity.

## Request contract

`IncrementalRefreshRequest` binds:

- project identity;
- exact base World Model and SourceSnapshot identities;
- trigger kind and sorted evidence identities;
- either discovered changes or an exact sorted changed-path expectation;
- optional explicit additional SourceSnapshot parents;
- false instruction, promotion, and canon-mutation authority.

The explicit CLI emits `trigger.kind: manual`. The filesystem watcher and structured CI ingestion emit `filesystem` and `ci`; each request names exactly one immutable `RefreshTriggerBatch` as evidence. The contract also accepts `change-set` and `runtime-observation`, but nothing in Lode sends them. Event paths are hints and never become an exact change expectation.

An exact changed-path expectation fails before any World Model pointer mutation when the observed added, changed, and removed path union differs.

## Snapshot and revision ancestry

When no observed or canonical input changed and no new explicit parent was supplied, refresh records an `unchanged` receipt and keeps the current World Model and SourceSnapshot identities.

When a refresh is required:

- the verified current SourceSnapshot becomes a parent automatically;
- optional explicit additional parents are sorted and deduplicated;
- unchanged logical entities keep their existing revision identity and parent set;
- changed logical entities create a new revision whose parent is the previous current revision;
- new entities start with no revision parent;
- removed entities are absent from the next current projection but remain addressable in prior immutable snapshots.

This supports multiple-parent DAG shape without implementing automatic merge or conflict resolution.

## Active execution drift

An active Run is not stopped or mutated by refresh. Its Run record, ExecutionContract, WholePlanSnapshot, and ContextCapsule remain fixed. The receipt records:

- Run, plan, contract, and Capsule identities;
- the Capsule-pinned SourceSnapshot when present;
- the refreshed SourceSnapshot;
- whether drift exists;
- the required Lode choice: continue with pinned inputs, recompile, revise, or cancel.

A Run can start before there is a World. Its Capsule then names no SourceSnapshot, so there is nothing to compare: `pinnedSourceSnapshotId` is null, and `driftDetected` is true because a World exists now that the Run did not have.

A pending ResultPacket likewise remains frozen for Fresh Lode review. The refresh compares nothing for it: both pinned identities are null, and `driftDetected` is always true, also when nothing changed. Refresh evidence may inform review, but cannot rewrite the result or its accepted execution inputs.

## Immutable artifacts

The local reference implementation stores:

```text
.lode/refresh/requests/incremental-refresh-request-*.json
.lode/refresh/receipts/incremental-refresh-receipt-*.json
.lode/refresh/current.json
.lode/refresh/triggers/batches/refresh-trigger-batch-*.json
.lode/refresh/triggers/deliveries/refresh-trigger-delivery-*.json
.lode/refresh/triggers/current.json
.lode/document-projection/post-refresh/policies/post-refresh-projection-policy-*.json
.lode/document-projection/post-refresh/receipts/post-refresh-projection-receipt-*.json
.lode/document-projection/post-refresh/current-policy.json
.lode/document-projection/post-refresh/current.json
```

Requests and receipts are content-derived immutable artifacts. The current file is a digest-verified replaceable pointer. A later full index or refresh can make the latest receipt stale without invalidating its historical evidence.

`refresh/` also holds files of two other kinds. `refresh/file-stat-cache.json` and `refresh/input-generation.json` are caches: deleting either loses nothing and at most makes one refresh slower. `refresh/retention-releases/retention-release-*.json` are release records a windowed storage GC wrote (see [snapshot storage](snapshot-storage.md)); they are not caches and must not be deleted. Deleting one changes nothing stored, but the history it covers looks damaged again: `world-refresh-read` of an old receipt reports its World missing instead of released, and storage GC without a window reports incomplete reference coverage and deletes nothing until the history is reconciled.

## CLI and MCP

```powershell
lode-agent world-refresh <project>
lode-agent world-refresh <project> --expect-changed src/a.mjs,src/b.mjs
lode-agent world-refresh-status <project>
lode-agent world-refresh-read <project> --receipt incremental-refresh-receipt-<24-hex>
lode-agent world-refresh-events <project> --input refresh-events.json
lode-agent world-refresh-watch <project> --debounce-ms 350 --max-events 1024
lode-agent world-refresh-trigger-status <project>
lode-agent world-refresh-trigger-read <project> --delivery refresh-trigger-delivery-<24-hex>
lode-agent world-docs-policy-set <project> --input post-refresh-policy.json
lode-agent world-docs-policy-status <project>
lode-agent world-docs-refresh-status <project>
lode-agent world-docs-refresh-read <project> --receipt post-refresh-projection-receipt-<24-hex>
```

`--trigger-evidence` adds sorted evidence identities. `--parent-snapshot` declares additional SourceSnapshot parents; it does not request or perform a merge.

Read-only MCP exposes:

- `lode_projection` (`incremental_refresh_status`);
- `lode_projection` (`incremental_refresh_receipt`);
- `lode_projection` (`refresh_trigger_status`);
- `lode_projection` (`refresh_trigger_delivery`);
- `lode_projection` (`post_refresh_projection_status`);
- `lode_projection` (`post_refresh_projection_receipt`).

A conversation can start a refresh with `lode_world` (`refresh`), as the next section describes.

## Refreshing from a conversation

`lode_world` (`refresh`) does what the two commands do. When there is a World it is refreshed as `world-refresh` does it, with the same rules, refusals and receipt. When there is none, it is built as `world-index` does it, and the answer says `rebuilt`; a rebuild writes no refresh receipt. The three optional lists are those of the command: the exact changed paths you expect, trigger evidence and additional parent snapshots. They need a World that exists. A sub-agent cannot call this operation.

A refresh can take minutes in a large repository, so it runs in a process of its own and the other Lode tools stay usable meanwhile. The call waits up to 45 seconds. Lode chose that figure to stay below the 60 seconds after which Codex ends a tool call by default; Claude Code and OpenCode allow hours. The answer is one of these:

| Status | Meaning |
| --- | --- |
| `refreshed` | Something had changed and the World is current now. The receipt is in the answer; a very long list of paths is left out (see below the table). |
| `unchanged` | Nothing had changed. The receipt is in the answer. |
| `rebuilt` | There was no World and it was built. |
| `running` | The work is not done. The conversation can go on; ask `lode_projection` (`incremental_refresh_status`) later how it ended. |

A receipt names every changed path. When the answer would be longer than 64 Ki characters (65,536), it leaves out only those paths: `receipt` then has no `observedChanges`, and `leftOut` says how many paths were added, changed and removed, and how to read them. Everything else stays, such as `executionDrift`, which says whether running work or a waiting review needs attention. Read the paths with `lode_projection` (`incremental_refresh_receipt`) or, on the command line, with `world-refresh-read`. The receipt itself has no limit: a conversation may not be able to take a very long one from its Host, and then the command line is the way to read it. The status is shortened in the same way. The refresh itself is complete, and the stored receipt is whole.

The status operation, and `world-refresh-status` on the command line, answer with one of these:

| Status | Meaning |
| --- | --- |
| `current` | The World is the one of the last receipt, and nothing it was made from has changed since. |
| `stale` | Something the World was made from has changed since, such as a file, the Git state or the state of the Session, or a later World has replaced the one of the last receipt. |
| `not-refreshed` | There is a World, but it was built and never refreshed, so there is no receipt. |
| `not-built` | There is no World. Lode says so when it also knows how the last run ended; otherwise the read is refused with the reason, for example `WORLD_MODEL_NOT_BUILT`. |
| `running` | A refresh or a rebuild is at work, whoever started it. Its result is not known yet, and a second one is refused with `REFRESH_WRITER_BUSY`. |

`lastRun` adds how the last run ended, when that is known:

- `finished` or `failed`: the last refresh started from a conversation. This is left out once a later refresh or build has replaced it.
- `ended-without-receipt`: the process ended before the work was done. Nothing needs repair; start the refresh again.
- `held-under-another-computer-name`: the lock does not carry the name of this computer. Whether that refresh still runs cannot be seen, and a refresh here is refused with `REFRESH_WRITER_BUSY` as long as the lock is there.

Lode knows a computer by its name alone. The last case therefore comes up in a Project folder that several computers share, in one that was copied during a refresh, and after this computer was renamed while a lock was left behind. Two computers with the same name are taken for one. If the refresh is still running on the other computer, wait for it. Lode has no operation that removes such a lock. When you are sure that no computer is refreshing this Project, delete the folder `refresh/writer.lock` in the Project's Lode folder (`.lode`) yourself; the World and the receipts are not in it.

How a refresh ended is known only on the computer where it ran. On another computer a refresh that failed looks like one that was never started, and an interrupted one shows only its lock, if the folder has it. `finished` and `failed` are kept in Lode's local state folder, outside the Project, and are lost when that folder is cleared; an interrupted refresh is still told afterwards, by the lock it left in the Project. The World and the stored receipts are not affected.

On Windows the refresh ends when the server of the conversation ends, for example when the application is closed. On Linux and macOS it goes on, unless the application ends every process the server started. An interrupted refresh leaves what an interrupted command leaves, and the next one on the same computer takes over its lock.

Project status names a refresh only for a Project whose Product onboarding is ready. In other Projects it says nothing about a missing or outdated World; the refresh works there all the same.

## How often the stored World is checked

A refresh that finds everything as the last one left it takes the fast path described under Purpose at the top of this document. It does not read the stored World: it compares the names, sizes and times of the snapshot files with those recorded when the World was last written or verified. Damage that keeps a file's size and time is therefore not noticed by such a refresh.

Every other refresh needs the stored World at several steps. It reads and verifies that World in full once. At each later step it reads the stored files again and compares their digests with what it verified, whatever their sizes and times say. If anything differs, or the refresh no longer holds its lock, the step reads and verifies in full and refuses what is damaged. The new World is always read back and verified after it was written.

What was verified is forgotten when the refresh ends. The next refresh that does not take the fast path, and every other operation that reads the World, verifies it in full again. Reading the refresh status works the same way within that one read.

Some Worlds are verified in full at every step:

- **A World in the Git snapshot store.**
- **A World recorded under a folder that is not known as this Project's own**, as in an adopted copy. After a move that Lode recorded, the earlier folder is known as the Project's own.
- **A World from a custom store adapter.** That is every adapter object other than Lode's own file store, including one of a class that extends it and one of its class with a method replaced.

Right before a refresh moves the pointers to the new World, it compares two things once more:

- **The pointer to the current World.** If it names another World than the one the refresh works from, or was otherwise rewritten while the new World was being stored, the refresh ends with `REFRESH_POINTER_CONFLICT`. A refresh that found no changes compares the pointer too, before it writes its receipt. Two changes are not refused. One made at the very start, before the refresh has settled on the World it works from, is taken up. A rewrite during the scan that still names the same World is replaced by the pointer to the new World, if there are changes.
- **The stored files of the previous World.** If they differ, that World is read and verified in full again, and its files are compared once more. If it is damaged or missing, the refresh is refused. If its files keep changing although it still verifies, the refresh gives up after three comparisons with `SNAPSHOT_STORAGE_DRIFT`. Setting a file's times or making a hard link to it counts as a change too, as some backup programs do. Try again when nothing else touches these files.

The stored files are compared by digest before the refresh waits for the short Project lock under which the pointers move. That wait can be long when something else holds the lock. Under the lock, only the size, the modification time and the change time of each file are compared with those it had at the digest. From the digest on, a change is therefore noticed only if it shows in one of these three. NTFS records the change time, so there a rewrite of the same size is noticed even when the modification time was set back. Where a file system has no change time or only a coarse one, as FAT, exFAT and some network shares may, a change that keeps the size and the modification time is not noticed.

A refresh refused by one of these comparisons has moved no pointer and written no receipt. Its refresh request, the files of the new World and those of its graph may already be stored; nothing points to them.

Not every file is covered by the second comparison. A custom store adapter names no files, so none are compared. Of a World in the Git snapshot store, only the bundle files outside that store are compared. An explicit rebuild (`world-index`) and the application of a document review do not make this comparison. If the previous World is already missing when they begin to store the new one, they go on without it. With Lode's own store they check, before either pointer moves, that each snapshot file the new World pointer names is there, can be read and holds that World. If not, they are refused, and no pointer has moved.

A short moment remains between the last look under the lock and the end of the refresh. This is what happens when something other than Lode changes these files in it, or changed them unnoticed after the digest:

- **A bundle file of the previous World is damaged or removed.** The refresh succeeds and the new World is complete. The next operation that reads the previous World reports it.
- **The snapshot file of the previous World is damaged or removed.** The refresh is refused, usually with `INVALID_WORLD_MODEL_STORE_DOCUMENT` for a damaged file and `SNAPSHOT_POINTER_TARGET_MISSING` for a missing one; other kinds of damage can give another error. By then the graph pointer has moved to the new graph, and the World pointer still names the previous World. The message says that the graph was published and that the publication of the World pointer failed or is uncertain. If the file is gone, `world-index` builds a new World. A damaged file is refused there too: put back an intact copy, or move the damaged file away and run `world-index`.
- **The pointer to the current World is changed.** A refresh with changes may replace it with its own, or end with `REFRESH_POINTER_CONFLICT` after both pointers had moved; the message then says that the new World was published. A refresh without changes may still answer `unchanged`; asking for the status afterwards gives `stale`.

## Failure policy

Refresh fails closed on:

- missing, tampered, or mismatched base artifacts;
- repository-scan request, response, result, or digest mismatch;
- exact changed-path expectation mismatch;
- invalid path or parent identities;
- World Model preview drift or concurrent pointer conflict;
- active, unknown, unsafe, or mismatched project World Model writer lease ownership;
- trigger batch, delivery, incremental-link, or trigger-pointer mismatch;
- graph projection failure or semantic divergence;
- request, receipt, or pointer digest mismatch;
- active Run state that disagrees with its Run or Capsule artifacts.

The existing verified World Model pointer remains authoritative for current derived state when validation fails before pointer advancement.

A document policy, adapter, renderer, or publication failure is isolated after the refresh-core transition. It records a `failed` post-refresh receipt and preserves the verified World Model, Product Canon, active execution inputs, and existing published view.

## What Lode does not do

- It does not install a background service or connect a CI provider's webhook; see [refresh triggers](refresh-trigger.md).
- It does not turn edits of the generated Markdown into Product Canon by itself; they become candidates that need an explicit review, see [document change review](document-change-review.md).
