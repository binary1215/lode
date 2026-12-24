# Work documents in Notion and Obsidian

Ask Lode to document a selected piece of work. A human explanation and an agent
Markdown view share the same exact originals: reasons, alternatives, conditions,
results, unfinished work and unknowns. Neither view becomes user approval,
Product Canon, a checkpoint or a completion decision.

A local preview needs no Product onboarding, World rebuild, export, Run or Todo
adoption. Existing work without Todos can use its exact work original and
explicit work links. Lode supplies structured arguments; users need not write JSON.

Connecting a vault or Notion parent records only the destinations and automatic
task scope the user selected. Connection performs no publication. Notion stores
an explicitly chosen Host environment-variable reference, never a token or ambient
credential discovery. Missing connections never block ordinary work. Real posting
requires current user authorization for the destination and content scope.

## Where documents go

Every publication goes into one readable tree per product, inside `Lode/` in the
vault or under the configured Notion parent:

```
Lode/
└─ <product>/
   ├─ <product>.md
   ├─ 질문과 답.md
   ├─ 근거/
   ├─ <feature group>/
   │  ├─ <feature group>.md
   │  ├─ 근거/
   │  └─ <feature>/
   │     ├─ <feature>.md
   │     ├─ <task title> 결과 1.md
   │     ├─ <task title> 결과 2.md
   │     └─ 근거/
   ├─ 소속 미확인/
   ├─ 결정과 조건/
   └─ 작업 기록/
```

Each folder has a document named like the folder: the product, feature group or
feature document. Each published result is a new file, `<task title> 결과 N.md`,
written once and never rewritten; a later result links back with 이전 결과. The
agent counterpart of every document sits in the same folder's `근거/` as
`<document name> 근거.md`.

Names: the product is the Project title chosen for Project documentation,
otherwise the Project folder name; groups and features use Product model names.
Characters a file name cannot hold become spaces, names stop at 40 characters, and a
short suffix such as `(d403)` is added when the name is already taken in
that folder, by another Lode document or by a file a person made there, and when a
group or feature directly under the product is named like one of Lode's fixed
folders. The product page also gets one when the configured Notion parent holds
too much (over 300 blocks) for Lode to see every title. Page
titles already used under the configured Notion parent are never reused either;
inside Lode's own pages only Lode's own names are checked. Vault paths
stay within 180 characters: deeper groups and features are placed higher, if need
be directly under the product, and links keep the hierarchy. Notion pages use the
same places.

Placement:
- A feature in several groups (or a group with several parents) gets one folder,
  under the parent listed first in the Product model file; the others link to it.
- A result for several features is a file in the first feature's folder and is
  listed in the others.
- A result with no feature, or with no key that is a Product feature, goes to
  `소속 미확인/`; otherwise the first accepted key decides the folder. Prepare and
  publish report the keys that were not accepted.
- A feature without a group gets a folder directly under the product. Without a
  Product model a result publication creates only the product folder and
  `소속 미확인/`; a Project publication with selected work adds `작업 기록/`.

Lode chooses the features while preparing: `feature_keys` on
`lode_work_document` (`prepare`) (or `featureKeys` in `document_selection`), picked
from the Product model's features; a feature the user named wins. This is a
reading link only: the Product model is never changed.

A folder's place is fixed when it is first created and recorded per destination
(a feature-to-folder table). When the Product model renames or moves a feature,
its folder and files stay; titles and link text follow the new name, and new
results keep landing in the existing folder. A result publication brings the
feature's own document, its current parents and the parent whose folder holds it
along; another parent it left and the decision documents that list it are
refreshed by the next Project publication.

### What a person reads

A result document has a title, the status and recorded time (UTC), 한 일, 판단과
이유, 남은 일, 확인하지 못한 것 and one closing link line (이전 결과, the feature,
the 근거 document). Human documents carry no identity lines, markers, hashes, IDs,
internal codes, repeated notices or comments. The 근거 document starts with a
`관리 정보` section: the read-only notice, both document identities, Project,
Session and task, result number, evidence, basis digest, previous result and the
renderer and layout versions. Exact sources, comparisons, quotes and graph
evidence follow. Lode never reads `관리 정보` back to decide anything: its own
records stay the source, and readback compares whole documents.

Lists such as a feature's 이 기능의 결과 need no markers. Lode records the last
list text it wrote and replaces it only where that text occurs exactly once. If a
person changed the list, it is kept and reported as `personEdited`, and the
result still publishes. A document still exactly as Lode last wrote it may be
rewritten whole (title, description). Documents are judged by their text, not by
the file: an editor or sync tool that saves through a temporary file changes
nothing. A folder document a person deleted or renamed is reported as
`document-missing-not-recreated` and results still publish; Lode does not
recreate it. Restoring the file (from the vault's trash or by undoing the rename)
brings it back, and Lode updates its lists again once their last text is found.
Files people create inside Lode folders are never touched, and a person's file
at a name Lode was about to create is reported (`WORK_DOCUMENT_NAME_OCCUPIED`
with `occupiedPath`), not overwritten; it clears when the person moves or renames
that file. Until then that document cannot be written: for the product document
this holds back every publication to that vault. A change that cannot be confirmed
on a vault file is settled by its text: old text still there means it is written
now, Lode's new text means it happened, anything else is a person's edit (kept and
reported). There are no per-task Start or Notes documents.

### Project documentation

Ask: “Organize this Project's documentation by product, feature group and
feature.” With the optional `projectDocuments` scope, Project publication fills
the product, group and feature documents (descriptions, related decisions,
source-linked narrative), `결정과 조건/` (one document per decision, requirement,
constraint, capability and policy) and `작업 기록/` (the selected work records,
newest first). Product here is a reading root for the existing Project, not an
invented Canon entity. Shared decisions and work link one original from several
features. Explanations keep their source bindings: after a Model change they are
marked as about an earlier original until Lode updates them.

Task readings selected for Project documentation are linked to their published
results. Lode publishes results with `lode_work_document` (`publish`); automatic
publication does both. Enable `projectDocuments` through the existing connection
conversation; upgrading does not widen a task-only connection. No user JSON, Todo
or onboarding step is added. A rich prior selection is kept or deliberately
revised by Lode, never silently shrunk to the last note.

#### Which work an automatic connection publishes

An automatic connection with `projectDocuments` can have a list of to-dos
(`todoIds`).

- Without a list it publishes every work record when it is saved.
- With a list it publishes a record only when the record names to-dos and all of
  them are on the list. A record that also names another to-do, or names none, is
  left out.
- The list names to-dos of the Session that made the connection. Work that another
  connection or Session publishes elsewhere does not come along: `작업 기록/`,
  Lode's explanations that cite such work, and `질문과 답` stay within the list. A
  question is on the page when it waits on to-dos and all of them are on the list;
  the page says how many it leaves out. The Product model's documents are not work
  and are always there.
- Connections to the same place share its documents. Each still goes by its own
  list, so a record that no list there takes whole is left out. A document shows
  what any of them published.
- When a connection leaves a record out, the answer to the save names the
  connection and the to-dos that were not chosen (`notPublishedBy`). Another
  connection may have published the record, also to the same place.
- The list is read at each save. Changing it publishes nothing by itself. After a
  to-do is added, saving its record again publishes it, and the next publication
  also lists earlier work on it that another connection has published. Taking a
  to-do off the list stops new publication and removes no document: what a
  destination already lists stays there.
- What a save prepares goes only to the connections that take its record, and only
  the same Session can continue it. For another connection it is refused
  (`PROJECT_DOCUMENT_TARGET_NOT_PREPARED`). To publish there, ask Lode to prepare
  the Project documents for it.
- If a list or the place of a connection changes between two calls of a
  publication, or another automatic connection to the same place is turned off or
  removed, the rest is refused for that place alone
  (`WORK_DOCUMENT_CONFIGURATION_CHANGED`), and what was already written stays. Save
  the same work record again with exactly the same content (other wording makes a
  second record): Lode then publishes within the present list, or names the to-dos
  that are not chosen. A place the connection has left keeps its half-written
  documents, with the line that they are being updated, until Project documents are
  published there again.
- If any connection of the Session changes during a call, even only their order,
  that call stops for every destination it has not finished, with the same code.
  Lode publishes the same preparation again; finished steps are kept.
- The list bounds automatic publication only. When Lode prepares and publishes
  Project documents because you asked for it, they hold all the selected work, and
  it stays at that destination afterwards.

Earlier versions published every record even when the connection had a list. After
the update such a connection publishes only what its list names; to publish
everything again, empty the list. Work already published stays listed, but the
page of questions is narrowed to the list at the next publication, because older
versions did not record which questions it showed. A publication that an older
version left unfinished still completes with everything, and a version from before
this rule refuses an unfinished automatic publication made by this one as a damaged
record (`WORK_DOCUMENT_RECORD_TAMPER`), though nothing is damaged: save the record
again there.

One tree is shared across Sessions and aliases for the same actual Notion parent
or physical vault. Different Projects with the same title get separate folders.
Large products continue in bounded calls: `continuation-required` is Lode's to
follow, never a user task. While a publication spans several calls, the product
document says that it is being updated. The line goes at the last call of
that publication, when it is refused because its source, the selection or a
connection's list changed, or when a later Project publication to the same place
takes over; a task-result publication leaves it. When a connection changes during a call, or the
destination is no longer connected, Lode writes nothing there, and the next
Project publication allowed to write there replaces the line. The line is
part of a Lode list region, so it is removed from an edited product document too. Documents are
otherwise updated in place without history copies, since results are never
rewritten. Completion requires observing every selected document.
This is **not simultaneous remote CAS**: receipts state the last verified scope.
A stale source or configuration is refused, and Canon read failures keep their
primary failure. Unreadable or unselected Sessions never silently delete their
contributions.

### Questions for the user

When the Project holds questions a conversation recorded for the user,
Project publication adds one page, `질문과 답.md`, beside the product document, and
the product document links to it. A Project without such records gets no page and
its documents stay as they are. The page is made by Project publication only; a
task result does not update it.

- Questions still waiting come first, the longest waiting at the top: the question,
  who asked and which conversation collects the questions, since when it has
  waited, why it is asked now, the choices, the asking conversation's advice, the
  tasks that wait with their current state, and what goes on without an answer.
- Then the closed ones: the user's words in full, in a text block so that no
  character is taken for formatting; a decision the collecting conversation made,
  marked as not the user's answer; a withdrawal with its reason; and a question
  that a newer question replaced.
- A question whose record split in two (two copies of the Project were merged)
  shows both ends and picks none.
- Beside a question and an answer the page says when it was recorded only through a named or the
  default Session. For a protected decision it says that the record decides nothing.

The page is a copy. An answer written into it is not read: answer in a
conversation. The waiting time is counted to the day the publication was prepared,
and the page names that day. A question or a waiting task that changes between
preparing and publishing makes the publication stale, like any other changed
source. Records that cannot be read are counted on the page and named in its 근거
document. When a work record of a conversation cannot be read, its waiting tasks
keep the state the other records show, with a note that it may be older. A page holds at most 256 KiB; a question that does not fit is left out
whole and counted, never shortened. Identities and digests are in the 근거
document only.

For now the page is published to Obsidian targets only. A Notion publication gets
neither the page nor the link to it, and its result says so in one sentence; its
other pages stay as they are. The questions can also be seen in the Graph Explorer.
The reason: a Notion update finds its old text by exact match, and this page puts a
backslash before many ordinary signs, such as a leading dash or a dollar sign, so
that text shows as it was typed. Nobody has yet checked whether Notion gives such
text back unchanged. If it does not, publications there would stop, and the page
would be taken for one a person edited.

### Notion

Notion gets the same tree as pages under the configured parent: product, group,
feature and result pages. Each folder page (product, group, feature, `소속 미확인` and
the like) has one `근거` page below it, which holds the 근거 pages of that page and of
the results and other documents placed under it. Page titles are the vault file names
without `.md`, and human pages carry no identity line. When the outcome of a page
creation is unknown, Lode binds a page only if exactly one page under the exact parent
matches both title and body and is not recorded for another document; otherwise it
stops and reports. It never creates a duplicate. A page update whose outcome is
unknown is not sent again either: that document is reported as `update-unconfirmed`
while the rest of the publication goes on, and the next publication that wants a
different text for it sends a new change made from the page as it is, which carries
the earlier text too. The first publication of a new tree can exceed one call's
request budget: the result is `continuation-required`, and publishing the same
projection again continues with completed steps kept. Recovery of an unknown page
creation must list and read the parent within one call's request budget; when that is
not possible (a large parent, or a budget or deadline already spent in that call) it
is reported with `recoveryLimit` instead of a repeat that would restart the listing.

### Earlier publications

Documents published before this layout (`Lode/<Project>/<Session>/<task-key>/` and
`Lode/<Project>/ProjectDocuments/`) are never moved, renamed, deleted or
re-recorded; their records read as published in the old layout. The next result
of such a task goes into the new tree with 이전 결과 pointing at the old human
document, and the old Start document's Lode list region is replaced once with a
link to the new location. If a person edited that region it is skipped and
reported.

### Meaning

“Current” means the last basis whose documents and required links were read back.
It does not mean all unpublished local changes, task completion, deployment or
every source. Typed MCP: lode_project_document (prepare, publish, status). CLI:
project-document-prepare, project-document-publish, project-document-status.
Delivery records are P5 under document-projection/project/<Project>/; they never
combine Session P2 direction.

Both documents keep the task's cancelled or conflicting state and its recorded
unknowns, such as missing tests; the Project's common conditions and cancelled
actions are in the 근거 document.
An author's agreement summary is not an original user utterance. A matching hash
is not semantic freshness; old test success is not a test of today's revision.
Exact before/after bytes permit a bounded comparison in the 근거 document; missing
bytes are disclosed, never replaced by an invented diff. Graph relationships
support navigation, not approval, implementation fulfillment or causality. Local
paths identify evidence without promising remote access. No full transcript,
provider session identity or absolute local root is copied, and a Session
checkpoint is not automatically exported.

## Updates and retries

The async CLI/MCP `session-work-record` composition first saves the existing
create-only P3 original. An explicitly connected task's uniquely scoped result
then prepares related documents. Later partial, waiting, cancelled and corrected
revisions are published as the task's next results. Native termination, idle, checkpoint save, empty
pending and a bare `completed` label never establish completion. Mixed tasks and
incomplete/conflicting revisions leave publication unconfirmed, preserving the
saved work. No-change retries create no duplicate documents. This holds for a
connection to single tasks; a connection with `projectDocuments` follows
its own rule, described above under “Which work an automatic connection publishes”.

The synchronous `recordSessionWorkEvidence` API stays synchronous. Checkpoint sync and
unrelated saves gain no external posting effect. On a connection to single tasks, work
without a unique Todo result can use explicit preparation; Todo adoption is not a new
paperwork gate.

An exact result retry reuses its verified evidence/diff/quotation/related/graph
selection. It never silently substitutes a smaller recent-only view. For a new
revision, Lode may supply optional `document_selection` in the same async record
call (CLI `--document-selection`). Its local `recorded` alias resolves to that
saved original; it does not change P3 schema or grant authority. If an existing
rich selection cannot be carried safely without Lode judgment, the response
reports `lode-selection-required`, the recorded reopen/cancellation and remote
not-updated state. Lode continues explicit preparation and publication in the same
turn, using the supplied exact prior scope, without asking the user for a form or
re-saving work. Old before/after pairs remain historical unless explicitly
selected for the new record; they are not automatically relabelled as a new change.

A substantive written analysis can publish from its valid P3 result body without an
external-file attachment. A `completed` label without result content remains
unconfirmed. This is a content-availability check, not semantic sufficiency, execution
success or approval. Missing source files remain disclosed in both documents, with the
exact failure codes in the 근거 document only; available retained bytes are
distinguished from current files. Failed comparisons or quotations stay unknown.
Original P3 identity/digest failure rejects the basis, and a source permission denial
is not retried through another reader. Text-only CLI/MCP results preserve publication
status and Lode's bounded preparation/publishing follow-up as well as structured
responses. Document effects are distinguished from original task effects.

Every external effect has a prior durable attempt. Lost creates use the trusted
attempt and bounded selected-parent enumeration with exact body/parent checks.
Missing mappings, copied pages, duplicates, expired tasks and empty/partial
listings do not permit blind POST replay; a vault file is settled by its exact
name instead (absent: created; Lode's text: bound; other text: kept). A matching content copy is not proof of
the original creation event or authorship. Old exact references never bind to a
new same-title page. Known async tasks require terminal success and readback;
missing warnings alone is not success. One destination failure does not erase
another's receipt. Retry posting, never the original task effect.

A normal, matching Notion `403` / `restricted_resource` error on page creation or
exact Markdown update records a rejected write separately from unknown effects.
Its cause is retained: this code can mean a workspace block limit as well as
missing permission. Repair alone does not retry. Within current authorization,
Lode uses the returned exact attempt reference in `retry_rejected_writes`
(CLI input `retryRejectedWrites`) for one explicit same-request successor attempt.
Prior attempts and outcomes remain create-only. Repeated refusal needs its new
reference; repeated clicks cannot launch another successor. Parent, method,
content, configuration, source basis and current managed text must still match.
When sources change, Lode prepares a fresh pair. An identical creation of a tree
document can retain its rejected-attempt reference under that verified new basis;
this does not reuse an old view, changed write body or stale prepared source.
Users need not write JSON or re-run the original task. This never bypasses a Host
denial, switches accounts or silently retries from the automatic record hook.

HTTP numbers, error wording and caller flags alone prove nothing. Malformed or
mismatched errors, response loss, 5xx, async failure, deadline/size limits and a
failure to persist rejection evidence remain unknown; they cannot authorize a
new write. A retry whose response is lost follows the same readback-only recovery.
The rejection is P5 operational evidence, not permission or a recovery decision.

Each Notion publication/recovery shares 30 seconds and 64 requests; responses are
bounded to 4 MiB during streaming. These are optional transport budgets, not
semantic context limits or ordinary-work gates. Exhaustion preserves unknown
effects. There is no daemon; a subsequent request can continue known pending work.

## Ownership and concurrency

Obsidian writes only inside `Lode/` of the selected vault. New documents use
exclusive create. A Lode document changes only while the text Lode recorded is
still there: the whole document, or exactly one list region. Notion uses one `update_content`
exact-text edit rather than full-page replacement. Unmanaged content is preserved;
edits to generated views produce drift, not silent overwrite or Canon ingestion.

Destination-local coordination holds no Project mutation lock during HTTP.
Read-before/write-after and exact text edits are **not remote CAS**. Arbitrary
concurrent editing is not guaranteed lossless; two destinations are not an atomic
transaction. Receipts state the verified scope and preserve partial/unknown results.

## APIs and evidence

Typed MCP: `lode_work_document` (`configure`/`prepare`/`publish`/`status`), discoverable under
`lode_work_`. CLI: matching `work-document-*` commands with request-local Session
routing. Status reads local receipts; it is not a live network freshness probe.

Common basis/views are P4. Configuration, prepared pairs, selections, task-result
receipts and replaceable current pointers are P5 in existing
`document-projection/work/<Session>/` storage. Write attempts, their outcomes and
async progress are P5 under document-projection/project/<Project>/, beside the
tree record. Logical key, basis, rendered view,
resolved payload and readback digests are distinct. The tree record (layout version,
feature-to-folder table, file names, last written list text) is P5 under
document-projection/project/<Project>/. The existing synchronous
GraphSnapshot Markdown adapter and byte-equality contract remain unchanged.

Validation uses synthetic vaults and fake HTTP. Actual Notion normalization,
permissions and service concurrency still require live qualification. Strict
readback differences remain unconfirmed; fake tests do not qualify the live service.

[Existing document adapter](document-projection-adapter.md)
