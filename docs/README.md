# Lode Agent Core documentation

[한국어 문서](ko/README.md)

## You just installed Lode

Read these, in this order. The first is enough to start working.

1. [Your first request](../README.md#first-request): put your real task in it.
2. [Glossary](glossary.md): what Project, Session and Checkpoint mean when Lode says them.
3. [What a conversation saves and gets back](session-work-context.md): what carries over to
   the next conversation, and what your client supports.
4. [Graph Explorer](graph-explorer.md): look at what Lode knows about your project.

Not installed yet? See [Install](../README.md#install). To pick up work after a lost or
compacted conversation, see [Recovery](../README.md#recovery). For scripts and CI, see
[Running the command line](#running-the-command-line).

## Using Lode

For the person whose project it is.

- [User decision requests: questions Lode leaves for you](user-decision-requests.md)
- [What a conversation saves and gets back, by Host](session-work-context.md)
- [Move or copy a Project](project-portability.md)
- [Work documents in Notion and Obsidian](work-document-projection.md)
- [Why is this code here: recorded reasons and before/after](context-lineage.md)
- [Look at the graph in a browser](graph-explorer.md)
- [Using the product graph](product-graph-usage.md)
- [Set up reviewed product meaning (Product onboarding)](onboarding.md)
- [Second opinions and parallel work](role-coordination.md)
- [Messages between conversations of one Project](conversation-messaging.md)
- [Prepare selected context for a task](context-compiler.md)
- [Where work files are saved](artifact-storage.md)

## Installing and operating

For the person who installs, updates and cleans up.

- [Codex marketplace](codex-marketplace.md)
- [Claude Code marketplace](claude-marketplace.md)
- [Stored snapshots: formats, size and cleanup](snapshot-storage.md)
- [Old onboarding records: the separate migrator](onboarding-migrator.md)

Command examples for one task: [prepare context](context-compiler.md#context-examples),
[Product setup](onboarding.md#product-cli-examples).

## Looking something up

- [Glossary](glossary.md)
- [MCP tools and deprecated names](mcp-surface.md)
- [Product graph: node types, connections and rules](product-graph.md)

## Changing Lode

For people who change Lode's code: the contracts it keeps.

### Foundations

- [Architecture](architecture.md)
- [Constitution](lode-constitution.md)
- [Authority planes](authority-plane-contract.md)
- [Verification evidence and its limits](verification-evidence.md)

### Sessions, recovery and execution

- [Recovery, Session selection and World state](recovery-state-separation.md)
- [Compaction recovery](compaction-recovery.md)
- [Session restore and reviewed results](session-recovery.md)
- [Execution lineage and Runs](execution-lineage.md)
- [Worker admission](worker-admission.md)
- [Bounded worker waves](bounded-worker-wave.md)
- [Worker context and integration](worker-context-integration.md)
- [Runtime adapters](runtime-adapters.md)
- [Runtime state evidence](runtime-state.md)
- [Compute adapter](compute-adapter.md)

### World and graph

- [Graph discovery and independent Sessions](graph-discovery.md)
- [World Model](world-model.md)
- [Incremental refresh](incremental-refresh.md)
- [Refresh triggers](refresh-trigger.md)
- [Markdown after a refresh](post-refresh-projection.md)
- [Temporal provenance](temporal-provenance.md)
- [Graph projection adapter](graph-projection-adapter.md)

### Product, observations and documents

- [Product Model](product-model.md)
- [Product Operating Loop](product-operating-loop.md)
- [Feature mapping](feature-mapping.md)
- [ChangeSets and reviewed impact](change-sets.md)
- [Conformance reconciliation](conformance-reconciliation.md)
- [Observations and their adapters](observation-adapters.md)
- [Delivery observation](delivery-observation.md)
- [Release observation](release-observation.md)
- [Document projection adapter](document-projection-adapter.md)
- [Document change review](document-change-review.md)

## Records

Measurements, comparisons and designs of a stated date or version. They do not override the
documents above.

- [Comparison with the original HEAD Core](original-head-core-comparison.md)
- [Reason code audit](reason-code-audit.md)
- [Rule surface audit](rule-surface-audit.md)
- [Fast path design](performance-fast-path-design.md)
- [GraphDB brief v4](Lode_GraphDB_Brief_v4.md)

<a id="command-reference"></a>

## CLI, automation, and advanced setup

The normal path starts with [your task in the README](../README.md#first-request). Use the following CLI
surface when a script, CI job, offline recovery procedure, or host integration
needs the same deterministic Core behavior without a guided conversation.

<a id="running-the-command-line"></a>

### Running the command line

Every example in these documents is written `lode-agent <command>`. How you run it
depends on how Lode was installed:

| Installed with | Run |
| --- | --- |
| `scripts/install.ps1` or `scripts/install.sh` | `lode-agent <command>` as written, when the launcher's folder is on your PATH. That is `~/.local/bin`, or the folder you set with `--bin-dir` or `LODE_AGENT_BIN_DIR`; the installer does not change PATH |
| the Codex or Claude Code marketplace | `node "<plugin-root>/scripts/lode.mjs" <command>`; there is no launcher |
| nothing, from a source checkout | `node scripts/lode.mjs <command>` in that folder |

`<plugin-root>` is the installed plugin folder. Ask for Lode's status in a conversation:
the answer names it (`pluginFolder`). A marketplace update can put the plugin in another
folder, so ask again after an update.

A command that Lode itself gives you is written for the copy of Lode that gives it:
`lode-agent <command>` when that name starts the same copy, and otherwise `node` with
the plugin folder filled in. A longer text may keep the short name and say once, after
`Command:`, what to type instead. Some limits:

- Lode looks for `lode-agent` once per process, on the PATH that this process has. When
  it cannot tell, it writes the `node` form. It does not see that your own shell has
  another PATH or an alias of that name, or that cmd.exe looks in the current folder
  first.
- A conversation that is still open keeps the spelling it started with. After an upgrade,
  `lode-agent` there starts the new release. After an uninstall, or when another
  `lode-agent` has come first on PATH since, it starts that other program or nothing.
- The lines are written for a POSIX shell, and on Windows for Git Bash and PowerShell.
  In cmd.exe, a folder name with `%`, `$`, `!`, a backtick or a typographic double quote
  can come out wrong.
- On Windows, some folder names cannot be written so that every shell reads them right,
  for example one with both `$` and `&`. A placeholder such as `<plugin-root>` or `<path>`
  then stands in the command; put the folder in yourself.
- Texts that Lode stores in a Project or puts in a shared copy keep the short name alone,
  so that they name no folder of your computer. Some texts on an Explorer page keep it
  alone too.

`lode-agent help` lists the everyday commands and `lode-agent help-all` nearly all.
Commands that change managed runs are written `lode-agent managed <command>`;
`lode-agent managed help-all` lists them too. In the older HEAD package the names are
`head-agent` and `scripts/head.mjs`.

### Set up a Project and read its status

The default path initializes only the provider-neutral Lode constitution and its
fixed Project/Session recovery anchors:

```powershell
lode-agent init C:\path\to\project --runtime claude,codex,opencode
```

It returns `core_ready`, preserving identities and updating the lightweight
existing-observation index where available. Product inference, governed World
construction and document governance remain optional. The same bounded status is available
at any time:

```powershell
lode-agent status C:\path\to\project
```

Successful human-readable status starts with one line ("Lode is ready — continue the
task."), adds one line for each notice that applies, such as root instruction files
that were not written or a managed file that differs, and then names the folder of the
plugin that answered; it is usually two to seven lines. That folder is the
`<plugin-root>` of [Running the command line](#running-the-command-line). When the Project records another folder,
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
lode-agent resume C:\path\to\project --add-runtime claude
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
