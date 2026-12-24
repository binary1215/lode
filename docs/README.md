# Lode Agent Core documentation

[한국어 문서](ko/README.md)

This index covers the public, current documentation shipped with the plugin.
Historical design records are labeled as such inside their documents. Development-only
work logs are intentionally excluded from the distribution and are not runtime authority.

## Start here

| I want to… | Start with |
| --- | --- |
| Install for my client | [Install](../README.md#install) |
| Start my actual task | [First request](../README.md#first-request) |
| Continue remaining work | [Recovery](../README.md#recovery), [saved work](session-work-context.md) |
| Review reasons and before/after changes | [Recorded context and diff](context-lineage.md) |
| Automate a workflow | [Core commands](#command-reference), [Context examples](context-compiler.md#context-examples), [optional Product setup](onboarding.md#product-cli-examples) |

## Architecture and Product reference

- [Glossary](glossary.md)
- [Architecture decision](architecture.md)
- [Provider-neutral Lode constitution](lode-constitution.md)
- [Authority planes and the Graph/record boundary](authority-plane-contract.md)
- [Project onboarding](onboarding.md)
- [Standalone legacy onboarding migrator boundary](onboarding-migrator.md)
- [Product Model canon](product-model.md)
- [Product Operating Loop](product-operating-loop.md)
- [Product graph (제품 그래프)](product-graph.md)
- [Using the product graph](product-graph-usage.md)
- [Release observation](release-observation.md)
- [Delivery state observation](delivery-observation.md)

## Context, world, and retrieval

- [Graph-first discovery and independent Sessions](graph-discovery.md)
- [Local read-only Graph Explorer](graph-explorer.md)
- [Recorded code context and before/after comparison](context-lineage.md)
- [Lode Context Compiler design](context-compiler.md)
- [Repository World Model semantic alpha](world-model.md)
- [Snapshot encoding, storage inspection and preservation](snapshot-storage.md)
- [Temporal provenance GraphSnapshot alpha](temporal-provenance.md)
- [Review-gated Feature mapping](feature-mapping.md)
- [Incremental observed-state refresh](incremental-refresh.md)
- [Debounced refresh triggers](refresh-trigger.md)
- [Post-refresh Markdown projection policy](post-refresh-projection.md)

## Execution, recovery, and coordination

- [Recovery meaning, Session selection and World domains](recovery-state-separation.md)
- [Work artifact storage guide](artifact-storage.md)

- [Execution Lineage contract and Run lifecycle](execution-lineage.md)
- [Provider-neutral ChangeSet and reviewed impact](change-sets.md)
- [Non-blocking Conformance reconciliation](conformance-reconciliation.md)
- [Project portability](project-portability.md)
- [Compaction recovery](compaction-recovery.md)
- [Session restore and reviewed-result integration](session-recovery.md)
- [Session work context and Host continuity](session-work-context.md)
- [Same-project conversation messaging](conversation-messaging.md)
- [Ordinary Host delegation and optional attachment](role-coordination.md)
- [User decision requests](user-decision-requests.md)
- [Provider-neutral bounded worker launch waves](bounded-worker-wave.md)
- [Worker context and Lode integration](worker-context-integration.md)
- [Optional provider-neutral worker admission](worker-admission.md)
- [External runtime state evidence](runtime-state.md)

## Adapters and projections

- [Runtime adapter contracts](runtime-adapters.md)
- [Common Observation contract and adapters](observation-adapters.md)
- [ComputeAdapter and WorkerProtocol baseline](compute-adapter.md)
- [GraphProjectionAdapter contract](graph-projection-adapter.md)
- [DocumentProjectionAdapter and deterministic Markdown projection](document-projection-adapter.md)
- [Work documents in Notion and Obsidian](work-document-projection.md)
- [Document change review and application](document-change-review.md)
- [Philosophy-preserving fast path](performance-fast-path-design.md)

## Distribution and verification

- [Verification evidence and limits](verification-evidence.md)

- [Codex marketplace distribution](codex-marketplace.md)
- [Claude Code marketplace distribution](claude-marketplace.md)
- [Rule surface audit](rule-surface-audit.md)
- [Original HEAD Core comparison](original-head-core-comparison.md)
- [Reason code audit](reason-code-audit.md)
- [MCP tool surface and deprecated names](mcp-surface.md)

## Historical design evidence

These documents explain prior design comparisons or audits. They do not override the
current executable contracts above.

- [Lode-Agent GraphDB Brief v4 summary and design review](Lode_GraphDB_Brief_v4.md)

<a id="command-reference"></a>

## CLI, automation, and advanced setup

The normal path starts with [your task in the README](../README.md#first-request). Use the following CLI
surface when a script, CI job, offline recovery procedure, or host integration
needs the same deterministic Core behavior without a guided conversation.

The CLI entry point is `node <plugin-root>/scripts/lode.mjs`, where `<plugin-root>` is the
installed plugin folder. When `scripts/install.sh` or `scripts/install.ps1` created the
`lode-agent` launcher, `lode-agent <command>` runs the same program; marketplace installs
have no launcher. Examples below use the entry point that every install has.

The default path initializes only the provider-neutral Lode constitution and its
fixed Project/Session recovery anchors:

```powershell
node <plugin-root>/scripts/lode.mjs init C:\path\to\project --runtime claude,codex,opencode
```

It returns `core_ready`, preserving identities and updating the lightweight
existing-observation index where available. Product inference, governed World
construction and document governance remain optional. The same bounded status is available
at any time:

```powershell
node <plugin-root>/scripts/lode.mjs status C:\path\to\project
```

Successful human-readable status starts with one line ("Lode is ready — continue the
task."), adds one line for each notice that applies, such as root instruction files
that were not written or a managed file that differs, and then names the folder of the
plugin that answered; it is usually two to seven lines. That folder is the
`<plugin-root>` of the examples here. When the Project records another folder,
status opens the longer view, names that folder in one more line and says under
`Attention` what to do; `--json` holds both in `pluginFolder`. That is so after a plugin
update until you resume the Project. It also stays so for one of two Hosts that each
have their own copy of the plugin, and nothing needs to be done then: the Project records
one folder, and a resume from the other Host changes that record and the MCP files Lode
wrote for the Project. A moved Project prints six lines that name resume. Exceptions name
the owner, reason, affected operation, and next action; `doctor` or `--json`
shows Core, optional Product governance, Context readiness, executing CLI/library
and configured package versions, and technical details. Host tool loading is not
observed by that package inspection. The structured projection separates
`readiness.core`, `readiness.product`, and `readiness.context`, names one
`nextAction`, and lists optional capabilities with their real prerequisites.
For example, Product appears as `available-not-activated`, while bounded workers
appear as `requires-session-or-run-authorization` for retained managed work.
Ordinary second opinions use available Host delegation; worker count alone does
not require a Run. This is a non-persisted advisory
projection: reading it never activates Product, creates a Run, grants authority,
or repairs drift. `profile` remains a choice for one initialize/resume operation,
not a hidden project mode.

`--runtime` names the Hosts the Project is set up for. To add one later, resume the
Project with that Host:

```powershell
node <plugin-root>/scripts/lode.mjs resume C:\path\to\project --add-runtime claude
```

In a conversation, ask for it; the tool `lode_project_initialize_or_resume` takes the
same Host as `add_runtime`.

This adds one Host to the list and creates only files that are missing: `.mcp.json`
for Claude Code when the plugin does not already serve the Project, and the root
instruction files when you also pass `--write-root-instructions`. It changes no root
file that is there and no settings outside the Project. Naming a Host that is already
in the list adds nothing and says so. Run it as its own step, without
`--profile product` or `--instruction-integration`; together with one of them it is
refused and nothing is changed. Lode has no step that removes a Host.

If a Project was moved, copied or imported and Lode added a Host or a root file to it
afterwards, 0.3.0-beta.146 and older cannot read it: they refuse and change nothing.
When two Hosts on one PC run different plugin versions, update both first.

You can work in the Project from a Host that is not in the list. When Claude Code or
Codex asks for status there, the answer says in one sentence (`hostSetup`) what is
different and how to add it. OpenCode and the command line get no such sentence,
because Lode cannot tell which Host is asking.

The CLI `resume` resumes an existing Project and creates nothing: on a folder
with no `.lode` it refuses and points to `init`. `init` and the MCP tool
`lode_project_initialize_or_resume` still create a Project. A CLI option a
command does not read, or an MCP argument outside the tool's schema, is refused
with its name and, when one is close, the valid spelling; nothing runs.

A conversation that starts before anything was saved gets one plain sentence from
Lode instead of an empty context. When `LODE_AGENT_OPERATIONAL_STATE_ROOT` and its
older name `HEAD_AGENT_OPERATIONAL_STATE_ROOT` name different folders, Lode reads
neither memory nor its state for the conversation, and the start says so and which
name to remove.

Top-level status is one of `core_ready`,
`product_evidence_required`, `product_review_required`, `product_ready`,
`product_refresh_required`, or `core_drifted`. The exact lower-level onboarding
state remains visible under `readiness.product.onboardingStatus`.
