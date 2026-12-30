# Original HEAD Core comparison

Compared: 2026-12-22.

- Lode: version 0.3.0-beta.149. The Lode values were measured on 2026-12-24, on
  the code of this version before it was released.
- Original: [`Won6314/head-agent-core`](https://github.com/Won6314/head-agent-core),
  branch `context-0.11.0` at commit
  [`b9d604a7ead3`](https://github.com/Won6314/head-agent-core/tree/b9d604a7ead3)
  (`head-context` 0.11.0, 2026-12-22). Its `main` was still at `5a204a5`
  (0.9.26, 2026-12-09). It was read as text. Nothing from it was installed or
  run.

HEAD (old name) is what Lode was called before the rename. This document uses
HEAD only for the original.

Lode is not bound to the original. Its goal is to be easier to use. This
document records what Lode added and why, and where the two take different
routes to the same outcome. A difference is a design choice on one side, not a
defect of either side. If you are choosing between the two, start with the
sections "Where the original is ahead" and "What Lode added and why".

"Own record" below means that the original's package README states the value and
Lode did not measure it.

## The original today

The original centers on one plugin, `head-context`, for Claude Code, Codex and
Antigravity (own record). OpenCode support was removed in 0.9.23. It keeps work
in the project as plain files. The repository has no licence file and no CI
workflow.

By its own record, this is new since the last comparison (0.9.7):

- **One history per work session.** Each work session has one `history.md` with
  its work branches inside it, and a migrator converts older stores (0.11.0).
- **Bounded memory.** A work session keeps up to 12 items in 2,500 characters and
  a project up to 8 items in 1,200. Adding an item needs text and evidence, and a
  full store refuses. The memory is delivered at the start, after compaction and
  after `/clear` (0.10.13).
- **Managed task force.** One manager conversation works with member
  conversations, gathers their questions and keeps a board the user reads (from
  0.10.0).
- **Waking an ended conversation.** A message to a terminal conversation that has
  ended runs one command-line turn in it, under a lock for that conversation
  (0.10.x).
- **Status footer.** The agent reports its own status each turn (0.10.10).
- **Real-app checks.** Written procedures judge by the text that actually reached
  the model.

`packages/context` holds 91 source files (about 12,400 lines), 36 test files
(about 310 cases) and five real-app check folders, counted from the file listing.

## Principles both keep

These were read in the original's 0.9.7 text and were not checked again for 0.11.0.

- The lead agent owns the whole outcome; the user owns choices that change the
  result.
- Agree on the problem before detailed work.
- Keep detailed work in separate contexts and take back packaged results.
- A summary or report is evidence, not a new agreement.
- Run the main flow for real before adding checks around it.
- Keep always-loaded instructions broad and put procedure detail where the work
  needs it.

## Measured side by side

Lode values come from `node scripts/audit-metrics.mjs` (see the
[rule surface audit](rule-surface-audit.md)). The last column says where each
original value comes from.

| Measure | Original | Lode | Source of the original value |
| --- | --- | --- | --- |
| Core text read every session | 7,858 characters, in English since 0.10.9 | 822-character entry paragraph; 2,301-character project instructions only when root files are written or linked | counted: characters of the committed `packages/context/instructions/HEAD_CORE.md`, LF line endings |
| MCP server instructions | 3,627 characters for Claude Code, 3,342 for Codex, 3,718 for Antigravity; a test fails above 3,800 | 822 characters; a test fails above 3,800 | own record (0.11.0 notes) |
| Skill descriptions in the Skill list | 3 Skills (`research`, `start-job`, `tf-manager`), 765 characters | 3 Skills, 969 characters | counted: first line of each committed `description` value |
| Tools listed by default | 10 (11 on Codex) | 23 | tool table of the package README |
| Calls to save | 1 (`save`; `branch` and `files` are required) | 1 for a verified Host caller, 2 otherwise | tool table of the package README |

Calls to resume, calls to delegate and prohibition phrases were in the last
comparison. The original's values for them were not taken again, so they are left
out here; Lode's are in the rule surface audit.

## Where the original is ahead

- **Checks in the real app.** The original has written real-app check procedures
  and runs them. Lode's tests run almost entirely without a provider, and only a
  few paths have a recorded live run.
- **Waking an ended terminal conversation.** A message to one starts a turn there.
  In Lode the message waits until that conversation is used again, or is reported
  as `unreachable`.
- **Decisions gathered for the user.** The original's manager conversation gathers
  questions and shows them on a live board. Lode has
  [written guidance](role-coordination.md#several-conversations-for-one-outcome)
  for a coordinating conversation and keeps the open questions as
  [records](user-decision-requests.md), but it has no live board.
- **Antigravity.** The original supports it. Lode does not.

## What Lode added and why

| Addition | Why |
| --- | --- |
| One provider-neutral core with Claude Code, Codex and OpenCode adapters and the same CLI and MCP surface | The same project and records work from any of the three hosts, and a host can be replaced without losing project meaning. See [runtime adapters](runtime-adapters.md). |
| Content-addressed Project, Session, Run and checkpoint records with a recovery basis check on save | Recovery after compaction, `/clear` or a host change can verify what it restores, and two writers cannot silently overwrite each other's direction. See [session recovery](session-recovery.md). |
| A one-call save for a caller the Host verified | Keeps the conflict check without asking the model for an extra read. |
| An embedded, rebuildable project graph with optional GraphDB and document projections | Code and record discovery without making a database or a document host the source of truth. |
| Managed execution: authorizations, at-most-once leases, a native process supervisor, bounded workers and one integration flow | Work that needs durable ownership, recovery after interruption or tracking of unknown effects has a contract. Ordinary delegation stays with the Host. |
| Optional Product onboarding with evidence-linked candidates and an explicit review | Product meaning changes only by the user's decision, never from model inference. |
| Same-Project conversation listing and messaging with explicit delivery outcomes | A sender learns whether a message was delivered, queued, unknown or refused, and an unknown handoff is not replayed. See [conversation messaging](conversation-messaging.md). |
| Marketplace packages, installers for Windows, macOS and Linux, and native programs for process supervision and the ArcadeDB bridge | Installation and updates work the same way on each platform. |

## Where the two take different routes

- **Work units.** The original keeps one history per work session, with named
  work branches inside it. Lode uses logical Sessions with recorded work evidence
  and checkpoints, and opens a Run only for persistent ownership, recovery after
  interruption, unknown effects or duplicate integration.
- **Always-loaded text.** The original loads a longer core text and server
  instructions close to the length a Host shows. Lode loads a short entry
  paragraph and moves procedure detail into Skills and references that are read
  on demand.
- **Tool surface.** The original lists ten tools. Lode lists 23 by default;
  discovery lists a catalog of 54, 19 of which are also in the default list.
- **Hosts.** The original dropped OpenCode and added Antigravity. Lode supports
  Claude Code, Codex and OpenCode.
- **Memory.** Both keep a small, bounded memory for a work session and for the
  project, with the same number of items and characters. Both refuse an item when
  it is full, and hand it over when a conversation starts, after compaction and
  after `/clear`. Lode took this over from the original in 0.3.0-beta.145, with
  its own file format and code. In Lode the delivery has been tested only with
  synthetic Host events, not in the real apps. See [Session work context](session-work-context.md).
- **Recent conversation.** After `/clear` or compaction, the original put the last
  five exchanges back into the conversation (read in 0.9.7, not checked again) and
  now also delivers its memory. Lode restores recorded direction and a bounded
  reference to at most three of the user's last prompts, and delivers its memory.
- **First run.** The original asked the user once and then wrote project settings,
  including the default-fork setting for Claude Code (read in 0.9.7, not checked
  again). Lode initializes without writing root instruction files unless asked.

## Earlier comparisons

Earlier versions of this document compared Lode with older shapes of the
original. On 2026-08-20 the original author audited Lode source `fd9ad3b` and,
after several rounds, found no blocking correction. On 2026-10-20 the original
paths were checked again at
[`ba220c55c14b8af947bf6d1fb9d27a620a2cf2aa`](https://github.com/Won6314/head-agent-core/tree/ba220c55c14b8af947bf6d1fb9d27a620a2cf2aa).
On 2026-11-12 Lode `b85e14b` (0.3.0-beta.116) was compared with
[`33d8614`](https://github.com/Won6314/head-agent-core/tree/33d861458ab099dbcc22e49f329b628fbbba872b)
(`head-context` 0.9.7). Each result applies only to the commits it names. This
document makes no overall verdict.
