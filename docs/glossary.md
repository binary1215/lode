# Glossary

Short definitions of the terms Lode uses in tool results, Skills and these
documents. Each entry links to the document that defines it in full.

| Term | Definition | Defined in |
| --- | --- | --- |
| Project | The one canonical record of a repository's Lode state, stored in its `.lode/` folder (older Projects: `.head/`). It owns the common user direction and the logical Sessions, and stays the same across providers, Hosts and conversations. | [Constitution](lode-constitution.md), [portability](project-portability.md) |
| Session | A logical Lode Session: one independently routed line of work inside a Project with its own purpose, progress and recovery. It is not a provider conversation; a request selects it with `session_id` or `--session`. | [Graph discovery and Sessions](graph-discovery.md), [Session restore](session-recovery.md) |
| P2 direction | The user's current direction kept as P2 (canonical recovery) records: the common Project direction (goal, constraints, decisions and cancelled actions) plus the selected Session's own purpose, position and next step. Evidence, summaries and historical approvals cannot rewrite it; a later cancellation always applies. | [Authority planes](authority-plane-contract.md), [Session restore](session-recovery.md) |
| Run | A durable unit of managed execution with an execution contract, a ResultPacket and a Fresh Lode review. Use it only when ownership, interruption recovery or uncertain effects need tracking; ordinary work needs none. | [Execution lineage](execution-lineage.md) |
| Capsule | A ContextCapsule: a reproducible, content-addressed bundle of selected context for one exact task. Prepare it only for a selected-context handoff, a durable Run or recovery; reading files directly is the default. | [Context Compiler](context-compiler.md) |
| Canon | Product Canon: approved product meaning and policy (P1). It changes only through an explicit user ReviewDecision for an exact current candidate; graphs, results and messages never promote themselves into it. Other records under `.lode/` are managed by Lode but are not Canon. | [Product Model](product-model.md), [authority planes](authority-plane-contract.md) |
| World | The Repository World Model: a rebuildable view of code structure (files, symbols, imports, calls) derived from the repository. It is evidence for context and impact queries, not canon or instruction authority. | [World Model](world-model.md) |
| Product | The optional governance layer for reviewed product meaning (features, requirements, policies) activated with `profile: "product"`. Core work, graph discovery and recovery work without it. | [Product Model](product-model.md), [onboarding](onboarding.md) |
| Host | The client that runs the conversation on your computer: Claude Code, Codex or OpenCode. It supplies native session identity, hooks and delegation; Host success or availability grants no Lode authority. | [Session work context and Host continuity](session-work-context.md), [runtime adapters](runtime-adapters.md) |
| Provider | The company or service behind a Host and its model. A provider conversation or provider session is the Host's own chat, which Lode does not depend on for recovery. | [Constitution](lode-constitution.md) |
| Lode, as an actor | The agent that works under Lode's rules in your conversation ("provider Lode" where the text stresses that a provider's model does it). A Fresh Lode is a review that starts from the saved records instead of the conversation. | [Constitution](lode-constitution.md), [execution lineage](execution-lineage.md) |
| Checkpoint | A SessionRunCheckpoint: the P2 record of a Session's current position, decisions and next expected result, written by checkpoint sync. Without one, ordinary work simply continues. | [Session restore](session-recovery.md), [compaction recovery](compaction-recovery.md) |
| Capability | An optional function an adapter or Host can prove it provides, such as a tool family found through discovery. Its absence is disclosed and limits only the work that depends on it; having a capability never grants authorization. | [Constitution](lode-constitution.md), [architecture](architecture.md) |
| Observation | A recorded fact from an external source (tests, deployments, releases, metrics, source collection) kept as P3 evidence. Observations inform judgment but cannot approve, recover or direct work. Two other things carry the word: the P4 observation index, a rebuildable list of a Project's own records for graph discovery, and native observations, what a Host's hooks reported about a conversation. | [Observation adapters](observation-adapters.md) |

## The five planes, P1 to P5

The records Lode makes each belong to one plane. A plane says what a record may
decide. Text you own, such as `.lode/instructions/project.md`, is outside the planes.

| Plane | Holds | It cannot |
| --- | --- | --- |
| P1 | what the user approved: Product Canon and ReviewDecisions | come from a graph, a result or a message |
| P2 | the direction work continues from: Project, Session, Run, checkpoint | be rewritten by evidence or a provider's summary |
| P3 | evidence: results, observations, candidates, receipts | approve itself |
| P4 | views that can be rebuilt: graph, search results, Markdown | change P1 or be the only source for recovery |
| P5 | effects on one computer: processes, leases, deliveries | authorize work, review or recovery |

The full contract is in [authority planes](authority-plane-contract.md).

## Four things with similar names

| Name | What it is | Commands | Read |
| --- | --- | --- | --- |
| Product graph | a graph that sets the documents you write about what a user does beside what Lode reads from the code about what the system does, and shows where the two do not meet | `product-graph-build`, `product-graph-check` | [Using the product graph](product-graph-usage.md) |
| Product Model | approved features, requirements and policies: the Product Canon | `onboarding-review` | [Product Model](product-model.md) |
| Product Operating Loop | signals, hypotheses and initiative proposals about what to do next, and what came of them | `product-signal-record` | [Product Operating Loop](product-operating-loop.md) |
| Feature mapping | reviewed links from a feature of the Product Model to code and tests | `feature-mapping-review` | [Feature mapping](feature-mapping.md) |

In the results of the operating loop's commands the field `productGraph` means the part
of the World that shows these records, not the product graph.

## Names that still say `head`

Lode was called HEAD earlier. Some names in results and records were kept so that
older Projects and clients still work: `headActionRequired` (Lode has something to
do, not the user), `nextHeadAction` (what Lode does next), `fresh-logical-head` and
`headSessionBinding`. In all of them `head` means Lode. The `actor` of a
Conformance disposition is `lode`; the older value `head` is still accepted there.
