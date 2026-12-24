# Repository World Model

Read [`architecture.md`](architecture.md) and
[`authority-plane-contract.md`](authority-plane-contract.md) before changing
this plane.

## Authority and storage contract

The Repository World Model is a rebuildable materialized view. It is evidence for the Context Compiler, not project canon and not instruction authority.

The World Model separates its content-addressed semantic snapshot from physical storage through `WorldModelStoreAdapter` version `0.1.0`. Every adapter must declare:

- `authority: derived-evidence-only`;
- `rebuildable: true`;
- `uniqueAuthority: false`;
- version-compatible pointer, immutable snapshot, and listing operations.

The interface methods are `describe`, `readPointer`, `readSnapshot`, `writePointer`, `writeSnapshot`, and `listSnapshotIds`. Core code performs semantic digest verification; adapters only persist and retrieve documents. This prevents a backend from weakening identity checks.

The active dependency-free local JSON adapter stores:

```text
.lode/world-model/current.json                    Warm pointer and change summary
.lode/world-model/snapshots/world-model-*.json.gz  New compact + gzip snapshots
.lode/world-model/snapshots/world-model-*.json     Retained legacy snapshots
```

New complete snapshots written with a selected Project owner use a `chunked-code-v3` root in `.json.gz` and shared immutable parts. Pure lower adapters without a selected owner retain whole-document storage. The root reconstructs the complete snapshot; it is not a partial context or a chain of earlier snapshots. Existing whole `.json`/`.json.gz`, Git, domain-bundles-v1 and shared-domains-v2 snapshots remain unchanged and readable. Clients that do not support composition schema 3 reject such a root; update every client sharing a store before writing it. See [Snapshot storage and preservation](snapshot-storage.md) for reader compatibility, physical bounds, ignore rules and cleanup.

`current.json` points to the Hot snapshot, records the physical adapter descriptor, and records added, changed, and removed paths as the Warm tier. Previous content-addressed snapshots form the Cold tier. The physical adapter descriptor is not part of the semantic snapshot hash, so the same canonical inputs produce the same World Model ID through every conforming adapter.

GraphDB is not required, and the World Model store itself never queries or changes a remote database. Once ArcadeDB was activated for a Project, an index or refresh publishes the graph to it as well. Graph traversal uses a separate `GraphProjectionAdapter`; the World Model store continues to preserve the complete recoverable snapshot independently of the graph backend. A separate `DocumentProjectionAdapter` explicitly renders the current verified GraphSnapshot as deterministic Markdown without placing document adapter or filesystem identity in the World Model. See [`graph-projection-adapter.md`](graph-projection-adapter.md) and [`document-projection-adapter.md`](document-projection-adapter.md).

## Commands

Ordinary indexing and domain-projection rebuilds reuse the existing validated
incremental source scan when the scan settings and producer match. Every eligible
file is looked up, but a file whose size, times and file id match the last verified
read is not read again. The complete semantic graph is reused only
when every source fact, scope, rule and verified source-relation input is identical;
new, removed, renamed or changed sources rebuild the graph, including cross-file
import resolution. An explicit compute adapter keeps its requested execution path.
These optimizations apply to explicit whole snapshots as well as the default layout.

Omitting ancestry in `world-index` preserves the verified current parent sets.
Explicit parent inputs, including an empty array or merge parents, remain distinct.
Identical complete inputs therefore retain the same World/Graph identities across
index and refresh. Necessary pointer/projection repair and no-op refresh receipts
still occur; no new immutable snapshot is not a claim of zero filesystem writes.
Canon, pointer, digest and permission failures remain errors.

```text
lode-agent world-index <project>
lode-agent source-scope-set <project> --input <source-scope.json>
lode-agent source-scope-status <project>
lode-agent world-index <project> --git-log <host-exported-log-file>
lode-agent world-index <project> --runtime-state <host-exported-json-file>
lode-agent world-index <project> --parent-snapshot <source-snapshot-id,source-snapshot-id>
lode-agent world-index <project> --revision-parents <logical-entity-to-parent-revisions.json>
lode-agent world-refresh <project>
lode-agent world-refresh <project> --expect-changed <path,path>
lode-agent world-refresh-status <project>
lode-agent world-refresh-read <project> --receipt <incremental-refresh-receipt-id>
lode-agent world-refresh-events <project> --input <refresh-events.json>
lode-agent world-refresh-watch <project> --debounce-ms 350 --max-events 1024
lode-agent world-refresh-trigger-status <project>
lode-agent world-refresh-trigger-read <project> --delivery <refresh-trigger-delivery-id>
lode-agent world-status <project>
lode-agent world-graph-status <project>
lode-agent world-docs-build <project>
lode-agent world-docs-status <project>
lode-agent world-docs-capture <project>
lode-agent world-docs-candidates <project> --candidate-set <document-change-candidate-set-id>
lode-agent world-docs-policy-set <project> --input <policy.json>
lode-agent world-docs-policy-status <project>
lode-agent world-docs-refresh-status <project>
lode-agent world-docs-refresh-read <project> --receipt <post-refresh-projection-receipt-id>
lode-agent world-query <project> --query <symbol-or-path> --depth 1 --limit 100
lode-agent world-temporal <project> --query <path-or-symbol> --relations HAS_REVISION,CURRENT_REVISION,DECLARES --depth 2 --limit 100 --edge-limit 200
lode-agent world-temporal <project> --query <candidate-id> --include-candidates true --depth 1 --limit 100 --edge-limit 200
lode-agent world-history <project> --query <decision-terms> --limit 20
lode-agent world-runtime <project> --runtime codex --state active --kind session --limit 20
lode-agent change-set-status <project>
```

`world-index` invokes the validated `repository.scan.v1` operation and materializes a deterministic snapshot. Repeating it without repository changes returns the same World Model ID. The optional `.lode/context/repository-source-scope.json` selection supplies normalized include/exclude roots, remains evidence-only, and participates in scan and World Model identity. `world-status` first performs complete eligible-file discovery and byte hashing. When path, digest, byte length, classification, language, and scope match the verified snapshot, it reuses stored semantic analysis and does not rebuild the temporal graph merely to prove freshness. When files have changed, it analyzes those files again before it reports what is stale; it repeats the complete scan only when they changed and the snapshot came from another scanner version.

`world-refresh` is the explicit incremental path after a verified base index. It looks up every eligible file, but does not read a file whose size, times and file id match the last verified read. It reuses symbol/dependency/semantic analysis for a file only when its path, digest, byte length, classification, language, and analysis protocol match the verified prior snapshot. The resulting `RepositoryScanResult` remains identical to a complete reference scan. No-change refresh keeps the current snapshot identity; a changed refresh automatically links the prior SourceSnapshot, reuses unchanged revision identities, parents changed revisions to their prior revisions, verifies graph materialization, and records immutable request/receipt evidence. An exact `--expect-changed` set fails before pointer advancement when observed paths differ. See [`incremental-refresh.md`](incremental-refresh.md).

`world-refresh-events` ingests one strict CI batch; `world-refresh-watch` is the only filesystem CLI adapter and runs recursively in the foreground until `SIGINT` or `SIGTERM`. Both use a bounded deterministic debounce/coalescing contract and a project-scoped exclusive writer lease. Event paths do not limit the scan and may disagree with the actual changed files; the scan of all eligible files decides what changed, never the events. Read-only trigger status and delivery inspection verify the linked incremental request/receipt without starting a watcher. See [`refresh-trigger.md`](refresh-trigger.md).

Repository file changes, product Git refs, semantic Lode lifecycle state, and indexer protocol versions all participate in the source digest. Product Git refs are exactly local branches, remote-tracking refs, and tags. Host-operational refs such as `refs/codex/turn-diffs/**` are excluded whether loose or packed; they are P5 conversation bookkeeping rather than product evidence. The currently checked-out HEAD remains observed even when it points at an excluded namespace because checkout state changes working-tree semantics. Volatile timestamps, ref-storage layout, and physical store identity are excluded.

The read-only MCP operation `lode_world` (`model`) performs the same complete snapshot digest, structure, and repository-freshness verification as `world-status`, but returns only a bounded `WorldModelStatusProjection`. The projection contains identities, digests, numeric counts, at most 20 paths per change class, non-active file samples, explicit omitted counts, and the omitted full snapshot's compact serialized byte length. It never returns the complete `snapshot`, physical snapshot paths, or unbounded freshness arrays. Its projection is capped at 512 KiB and the duplicated JSON-RPC text/structured MCP envelope is capped at 4 MiB; these are transport limits, not reduced verification or indexing limits. Use `lode_world` (`query`), `lode_temporal_graph`, `lode_vcs` (`git_history`), or `lode_runtime` (`state`) for bounded detail, and the local `world-status` CLI only when a complete snapshot is operationally required.

`lode_context` (`preview`) discloses current, missing or stale-excluded World in its
non-persisted `ContextWorkflowProjection`. It provides source-linked selections,
omissions and uncertainty without fixed tiers or an inclusion-proof gate.
Missing World does not prevent direct current-source context. Lode decides whether
expansion or refresh is useful; preview cannot mutate World, grant approval,
select meaning or write recovery direction.

`lode_projection` (`graph_projection_status`) exposes graph-projection verification. `lode_projection` (`incremental_refresh_status`) and `lode_projection` (`incremental_refresh_receipt`) expose refresh freshness, ancestry, changes, and active-execution drift without mutation authority. `lode_projection` (`refresh_trigger_status`) and `lode_projection` (`refresh_trigger_delivery`) verify event batches, serialized delivery, and linked refresh evidence but cannot ingest events or start a watcher. `lode_projection` (`post_refresh_projection_status`) and `lode_projection` (`post_refresh_projection_receipt`) verify the effective policy and exact document outcome without changing either. `lode_world` (`query`) returns a bounded zero-to-three-hop heuristic semantic neighborhood. `lode_temporal_graph` returns a deterministic allowlisted temporal traversal with graph/query/result digests through the current projection adapter, or a disclosed embedded-graph fallback when no projection exists. `lode_vcs` (`git_history`) performs a bounded query over verified current Git evidence. `lode_runtime` (`state`) performs a bounded query over verified point-in-time runtime observations. No query presents outdated evidence as current: `lode_world` (`query`) answers empty and points to the original source, `lode_temporal_graph` leaves out the outdated parts, and `lode_vcs` (`git_history`) and `lode_runtime` (`state`) refuse.

## Temporal provenance graph

The World Model protocol is `0.19.0`. The temporal graph inside it has protocol version `0.16.0`, which its edges also carry as their producer version; its nodes carry `0.15.0`. Schema `3` of the snapshot's root is a storage format, not one of these protocol versions. See [temporal provenance](temporal-provenance.md) and [storage compatibility](snapshot-storage.md). Older readable protocols retain their original verification and may require an explicit refresh for current queries.

The following describes the historical protocol composition, not the current producer.

World Model version `0.14.0` included repository scan protocol `0.4.0`, repository source-scope protocol `0.1.0`, source-analysis protocol `0.2.0`, semantic graph protocol `0.2.0`, onboarding projection protocol `0.1.0`, Feature mapping protocol `0.2.0`, ChangeSet protocol `0.1.0`, ChangeSet projection protocol `0.2.0`, document-change graph projection protocol `0.1.0`, Product Operating Loop protocol `0.2.0` with `0.1.0` artifact read compatibility, release observation protocol `0.1.0`, VCS evidence protocol `0.1.0`, GraphProjectionAdapter `0.1.0`, incremental refresh protocol `0.2.0`, refresh-trigger protocol `0.2.0`, and a separate P4 `GraphSnapshot` built by temporal provenance protocol `0.11.0`. Version `0.14.0` adds digest-verified release-observation projection manifests and keeps canonical product-ref state separate from Host-operational refs. The P4 boundary is verified through the content-derived AuthorityPlaneContract, and graph materialization is fenced from Product Canon bytes. World Model `0.11.0`, `0.12.0`, and `0.13.0` remain digest- and cross-projection-verifiable but become stale until rebuilt under the current indexer contract. Legacy repository scan `0.2.0` and `0.3.0` snapshots remain digest-verifiable and become stale until rebuilt under the new indexer contract. Repository scan `0.4.0` excludes common Python runtime and cache directories from eligible product evidence while preserving user-selected source scope. The temporal graph adds immutable onboarding history, Feature/code/test mapping candidates, reviewed provider-neutral ChangeSets, exact revision deltas, review-gated Feature/Capability impact, optional ChangeSet-to-Git evidence, document review/application audit lineage, epistemically typed product-operating evidence, and provider-neutral branch/deployment/release observations. Non-persisted product notes never enter the World Model. A v0.2 Initiative candidate may use inline reasoning and defer Feature resolution until its explicit review; the separate reviewed Initiative carries the exact resolution. Candidate surfaces remain hidden by default; only scoped explicit ReviewDecisions create reviewed receipts or canonical relations. Document ReviewDecisions remain P1 normative records, application receipts remain immutable P3 evidence, and their graph nodes remain P4 derived evidence. Incremental refresh and trigger ingestion change no snapshot schema; batching, timing, writer ownership, reuse, and adapter diagnostics stay outside World Model and GraphSnapshot semantic identity. Legacy refresh `0.1.0` artifacts remain readable.

The repository scan is the first built-in `ComputeAdapter` operation. Its semantic output contains only normalized relative paths and deterministic source facts. The scan root is operational input and is excluded from the repository-scan result; backend identity, execution mode, timing, and process details remain pointer diagnostics outside World Model identity. The JavaScript reference adapter runs every scan in-process; no other backend is probed or selected. The World Model continues to record its separately validated canonical project root.

The temporal graph never reads live Git state. A project without `.git` constructs and queries the same required temporal identities from the same project ID, source scan, explicit parent sets, and producer version. When an operator explicitly attaches commits already present in verified Git history, the graph consumes only the resulting immutable `VcsEvidence` artifact and embedded commit observations. The same optional evidence plane therefore rebuilds after Git disappears. See [`temporal-provenance.md`](temporal-provenance.md) for identity, ancestry, validation, and bounded traversal contracts.

## Git decision evidence

`GitHistoryAdapter` version `0.2.0` is a provider-neutral, derived-evidence-only boundary. A conforming adapter must declare `rebuildable: true` and `uniqueAuthority: false`; its physical identity is excluded from the content-derived Git history ID and World Model ID. Version `0.1.0` adapters remain readable for upgrade continuity, but normalization, Host-ref filtering, and every newly emitted GitDecisionHistory use the current `0.2.0` contract.

The default `git-cli` adapter asynchronously reads commits reachable from the exact current branch, remote-tracking, tag, and HEAD roots supplied by the World Model. It records commit and parent identities, authored/committed timestamps, a digest of author email, product refs, subject, body, and `git:<sha>` evidence provenance. The CLI and byte-preserving parser both exclude `refs/codex/turn-diffs/**`, including decorations on otherwise product-reachable commits. Current local branches, remote refs, and tags are independently read from `.git` and used to validate and prune the adapter result to the exact parent-reachable set. Their semantic target changes therefore make the World Model stale even when files have not changed; packing, comments, order, or Host-only refs do not.

Some constrained hosts forbid a Node process from launching Git. This is an adapter-level fail-open condition: indexing continues with `gitHistory: none` and a stable reason code. A host can instead produce a byte-preserving log file with this exact command and provide it explicitly:

```text
git -C <project> --no-pager log HEAD --branches --remotes --tags --topo-order --date-order --no-show-signature --decorate=full --decorate-refs-exclude=refs/codex/turn-diffs/** --format=%H%x00%P%x00%aI%x00%cI%x00%an%x00%ae%x00%D%x00%B%x00
lode-agent world-index <project> --git-log <host-exported-log-file>
```

The log file adapter rejects missing files, symlinks, non-files, and oversized inputs. The core still validates the exported commits against current refs. Commit messages are historical decision evidence only: every record has `instructionAuthority: false` and `evidence-not-instruction`; the index never turns a message into an authorized project `Decision`.

## External runtime state

`RuntimeStateAdapter` version `0.1.0` imports strict point-in-time host exports as rebuildable evidence. It is read-only and separate from `AgentRuntimeAdapter`, which describes and probes a provider runtime and whose control methods are switched off. Raw provider IDs are hashed; non-project workspace paths are hashed; raw commands, endpoints, environment, prompts, transcripts, credentials, and arbitrary metadata are rejected. Advertised capabilities never grant control authority.

The adapter descriptor and physical source path live only in the World Model pointer so freshness checks can re-read the export without changing semantic identity. Normalized observation content determines `runtimeStateId`. A changed export makes the World Model stale and excludes runtime candidates until rebuild. See [`runtime-state.md`](runtime-state.md) for the schema and exact boundary.

## Active coverage

- supported text files up to 512 KiB;
- deterministic path and content digests;
- validated `repository.scan.v1` output with maximum file, per-file byte, total-byte, input, output, and timeout bounds;
- source, test, documentation, and configuration classification;
- heuristic JavaScript/TypeScript, Python, and Markdown symbols;
- JavaScript/TypeScript/Python module references, local module resolution, and package manifest dependencies;
- content-derived File, Symbol, and ExternalDependency nodes;
- evidence-linked `DECLARES`, `IMPORTS`, and resolvable `CALLS` edges;
- stable temporal Repository/File/Symbol/Test logical entities and immutable File/Symbol/Test revisions;
- stable FeatureGroup, Capability, Feature, Requirement, Constraint, and Decision logical entities with immutable canon-projected revisions;
- onboarding-triggered explicit indexing before semantic candidate proposal and a verified child SourceSnapshot/GraphSnapshot rebuild after ReviewDecision-gated Product Canon promotion;
- digest-verified onboarding CandidateSet, Evidence, Unknown, ReviewDecision, and ProductModelRevision receipt projection with candidate-to-evidence, review, disposition, and promotion lineage;
- bounded Feature/Capability-to-File/Symbol/Test mapping candidates, explicit accept/reject ReviewDecisions, separate reviewed relationship receipts, and canonical-direction `IMPLEMENTS`/`VERIFIED_BY` edges;
- accepted-execution ChangeSets with exact before/after SourceSnapshot and File/Symbol/Test revision differences, sorted zero-or-more ChangeSet parents, and Git-independent identity;
- immutable Change-impact candidates derived only through reviewed mappings, explicit accept/reject ReviewDecisions, separate ReviewedImpact receipts, and canonical `IMPACTS` edges;
- optional immutable VCS evidence attachments with explicit commit selection, embedded Git commit observations, unchanged ChangeSet identity, and `MATERIALIZED_AS` / `REFERENCES` graph relations;
- validated `CONTAINS`, `REALIZES`, and `GOVERNED_BY` product relationships independent from repository directory structure;
- zero-or-more SourceSnapshot and Revision parents with no automatic merge claim;
- provenance-complete product/repository edges plus `PROPOSES_FROM`, `PROPOSES_TO`, `SUPPORTED_BY`, `REVIEWED_BY`, `ACCEPTED_BY`, `REJECTED_BY`, `PRODUCES`, and `PROMOTED_FROM` onboarding edges;
- deterministic bounded temporal traversal with kind/relation/authority/freshness allowlists, confidence policy, inclusion/exclusion reasons, and graph/query/result digests;
- local JSON and in-memory graph projection adapters with identical GraphSnapshot and traversal identities, verified pointer/snapshot materialization, embedded-graph fallback disclosure, and stale/tamper/authority rejection;
- activated ArcadeDB projection with snapshot-scoped semantic vertices and edges, content-derived node/edge set receipts, exact partial-write resume, complete status-time remote re-verification, and prepared bounded server expansion that verifies the exact query radius without reloading the full remote snapshot/topology;
- file digest and line provenance, heuristic confidence, unresolved counts, and bounded traversal;
- local HEAD and product ref resolution, including normal linked worktrees after reciprocal gitfile/admin/commondir verification; arbitrary external gitdir pointers remain unavailable;
- content-addressed all-reachable Git commit-message evidence through replaceable CLI and host-export adapters;
- create-only `BranchStateObservation`, `DeploymentResultObservation`, and `ReleaseObservation` P3 evidence with `AT_REVISION`, `OBSERVED_ON`, `EVIDENCED_BY`, and optional `DEPLOYS` P4 relations;
- content-addressed point-in-time external runtime observations through a replaceable read-only host-export adapter;
- semantic Lode lifecycle state including current plan, active Run/contract, pending review, and required plan action;
- added, changed, and removed path calculation;
- file-level freshness;
- Context Compiler candidates containing path, digest, classification, language, symbols, dependencies, pre-indexed structural adjacency, bounded ProductContext projections, and separate Lode-exact `GraphTraversalEvidence` bound to current Project/World/Graph identities. That traversal starts only from anchors Lode names, never from words it shares with the task.

Managed root projections and these directories are excluded: `.lode`, `.git`, VCS metadata, dependency/vendor directories, generated build outputs, caches (including uv and pytest caches), virtual environments, coverage outputs. Other tool-generated evidence is excluded through the existing source scope, for example `excludeRoots: [".generated-evidence"]`; unlisted dot directories such as `.github` remain eligible. Symlinks and unsupported/binary or oversized files are skipped and counted. A user-selected source scope may additionally include or exclude normalized project-relative roots without changing Product Canon.

## Context Compiler behavior

- no World Model: Capsule coverage remains `curated-lode-canon-only` (`curated-head-canon-only` in `.head` projects);
- current World Model: task-relevant repository files, bounded semantic and temporal relationships, history-class-eligible Git evidence, and runtime observations compete within the normal context budget;
- matching Product Canon concepts compete as one bounded `ProductContext` derived projection under the same budget;
- partly stale World Model: only the evidence of the stale part (code, product, Git or runtime) is left out; when that is the code, Capsule coverage records `repository-code-evidence-excluded`;
- every repository candidate, semantic node, and edge remains `evidence-not-instruction`.
- unreviewed onboarding, Feature mapping, and Change-impact candidate-space nodes are excluded by default and require explicit CLI/MCP opt-in; Context Capsules never opt in and consume only reviewed mappings and impacts.

This prevents a stale index from silently directing execution while still allowing normal curated-canon compilation.

## What Lode does not do

The World Model does not:

- read symbols and calls with the accuracy of a compiler: they come from pattern rules, and dynamic dispatch and part of the calls stay unresolved;
- infer from Git evidence that a decision was made or replaced, or promote Git evidence to a project decision;
- observe a provider or a running process itself: runtime observations come only from a point-in-time host export;
- recognize generated or vendored source beyond the exclusion rules above;
- record relationships between repositories;
- promote candidate knowledge into the Project's curated knowledge;
- infer parents other than the previous snapshot, merge snapshots, or resolve conflicts between them.

Publishing the Markdown view of the graph to Obsidian or Notion is not implemented; work and Project documents have their own publication to both. See [work documents](work-document-projection.md).

The limits of neighboring parts are in their own documents: [refresh triggers](refresh-trigger.md), [ChangeSets](change-sets.md), [graph projection](graph-projection-adapter.md) and [compute adapters](compute-adapter.md).

Another store must implement the versioned adapter contract and preserve the same content-addressed snapshot, digest verification, freshness, coverage, and rebuildability semantics. A remote graph store may accelerate traversal but cannot become the sole authority or alter semantic identity.
