# Graph Explorer

Graph Explorer makes a local, read-only picture of existing Lode evidence. Use it
to follow a purpose or recorded judgment to sources, relationships, results and
remaining questions. It is optional: ordinary work and recovery do not depend on it.

## Four views

The file opens on **Status**. Tabs next to it switch, without loading anything, to
**Product graph**, **Gaps** and **Map** (the evidence map described below).

- **Status** answers "where does the work stand". It shows the user's current
  direction (goal, conditions to keep, things decided not to do), marked as set by
  the user; counts of work sessions, saved work records, pending work, unknowns and files;
  one row per Session, those with pending work first, then those with only unknowns
  or with a record that is only partly in the copy, the rest folded; and the pending
  work and unknowns of every record, each linking to the record it comes from. Only
  what the records say is shown: a todo counts as finished or cancelled only when a
  later record of the same Session has a completed or cancelled todo with the same
  `todoId` whose `prior` or `resolves` names it, directly or through revisions in
  between. An open todo written in several records is listed once, at its latest
  revision; pending work written as plain text stays open. A Session
  ending, a later record with no pending work, a passing check or similar words never
  finish an item. A Session page lists its records newest first; a record page shows
  what came before and after, the agent's judgments with their reasons (marked as
  written by the agent), the files it refers to (their retained text opens in place
  when the copy has it) and, folded, the record ID and digest. A folder that is not a
  Lode Project, or a Project without work records, says what is missing.
  Multi-line reasons, Session purposes, pending work and unknowns are shown as
  headings, lists, code blocks and paragraphs; inline Markdown (emphasis, links,
  code spans) stays as written. A referred file opens in a reader with line
  numbers, 80 lines a page. Session work references carry no line range, so the
  reader says so and opens at the first page. Control characters and bidirectional
  marks in shown text appear as `\uXXXX` instead of taking effect, except in the
  project name at the top, "Show as text", and the first line and the "Snapshot basis"
  block of the map.
  When the copy holds requests for the user's decision, a section **Waiting for the
  user's decision** stands before the Session list. For each open request it shows the
  question, whether it was put to the user, whether it is an ordinary or a protected
  decision, why it matters now, the options, the recommendation (marked as advice), the
  session that raised it and the one it was raised to, how long it has waited as of the
  copy, the tasks that wait for it and what goes on meanwhile. When its records disagree,
  as after merging two copies of a Project, all of them are shown and none is taken as
  the answer.
  Closed requests are in a folded list below it: the user's words in full as the
  recording conversation wrote them down, an answer of the coordinating conversation
  marked as not the user's, the reason a request was withdrawn, or the newer request that
  replaced it. A closed protected request says that the record decides nothing. Requests
  that could not be read are counted, and no state is guessed for them. When a work
  record of a session could not be read, its tasks are marked as possibly older. None of this
  changes the counts or a pending item. Without a request neither part is there, unless
  the folder that holds the requests could not be read; the first section then says so.
- **Product graph** reads the existing [product graph](product-graph-usage.md)
  build; the export never builds it. The first block says when `graph.json` was
  written (the file's time), whether the build is still the source as it is now, the
  limits, the node counts and the document states; the comparison with the baseline
  is a separate statement. Pick a start (with documents: 제품코어, 유저저니, 유저 활동;
  without: 기능 by 호출 방식 under the guide; in both cases also 화면, 기능, 파일 and
  바뀐 것), then open one level at a time. The
  path from the start to the current row stays on top, a node already on that path is
  marked "위에 있음", levels are paged 50 rows at a time, and only opened levels are in
  the page. Each node row offers what points to it; a 기능, 화면요소, 유저 활동 or 화면
  also offers the code it reaches, and code the 기능 that reach it. "Show as text" shows
  the first page of what `product-graph-query` prints for the same question, as of the
  export; only the command's own next-page line carries more options. With no build the
  view says "None, build needed" ("없음, 빌드 필요" with `--lang ko`) and the command.
- **Gaps** shows `check.json` in the order of `check.txt`: what the graph cannot
  answer, the comparison with the baseline and 다시 볼 것, the confirmation records
  (확인 기록: counts, then each status as a folded list), the first-run guide, the six
  정합성 검사 lines (each ends in findings, 0건 or 검사 못 함 with its reason, marked
  differently) and every list with its count. The 제품코어 and 정책 texts that the first
  check sets side by side are only in `check.txt` and `check.json`. In the confirmation
  records, the checks and the lists, an item that names a node of the graph opens it in
  the product graph view; the comparison, 다시 볼 것 and the guide are text only.

Options: `--view status|product|gaps|map` picks the first view; without it,
`--query`, `--anchors`, `--paths` or `--layer code` open the map. `--lang ko`
gives Korean frame and view text (default `en`); the product graph's own words are
shown as the build wrote them in both, and the map stays English in this version.
Light and dark follow the device setting. Times are shown in the viewer's time zone,
except the map's "Generated" line and the times inside the product graph's own lines,
which stay in UTC. At phone width the parts of a view stand under each other; only the
count tiles on Status stay side by side. Tabs and tree rows work from the keyboard
(Enter or Right opens a row, Left folds it).

## Open a snapshot

Ask Lode: “Create a local graph snapshot for this project.” The agent can run this
(see [Running the command line](README.md#running-the-command-line)):

```powershell
lode-agent graph-explorer "<project-directory>"
lode-agent graph-explorer "<project-directory>" --query relay --history
lode-agent graph-explorer "<project-directory>" --share
```

Open the returned HTML file in a browser. No server, account, database setup or
Session binding is required. The default output is a newly created operating-system
temporary directory. An optional `--output` selects a new report file; existing
files and canonical/runtime directories cannot be overwritten. Each explicit
generation makes one report, not an automatic stream of artifacts.

With `--history`, the retained comparison separates changed record content from
snapshot membership changes. Producer or analysis-basis transitions remain visible.
Open **Exact graph comparison** for the original ID diff and its bounded examples;
the explanation neither rewrites historical evidence nor establishes semantic
continuity. The read-only `graph-lineage-diff` CLI shows the same counts, with the
original structured result available through `--json`.

History shows actual content changes first and a separate **Snapshot/context
observations** count. A membership pair requires the same exact FileRevision,
unchanged metadata and continuity, and unique matching relations. Changed status,
unknown JSON extensions, digest/producer differences and ambiguity are not hidden
as unchanged content. Both source endpoints and raw edge IDs remain available in
**Exact graph comparison**. The selected retained pair is not a chronological or
causal inference; omission and producer transitions remain visible before expansion.

The executable belongs to the plugin, but `<project-directory>` is the project
you are working on. Always pass it explicitly. Missing Project, World or source
evidence is disclosed; the exporter does not substitute Lode's code or a demo.

## Follow a recorded decision

Ask for the work or review you want to follow. The same exporter accepts exact
record IDs and source paths, without requiring a Run or another approval:

```powershell
lode-agent graph-explorer "<project-directory>" --anchors "<exact-work-or-review-id>" --paths "src/service.mjs"
lode-agent graph-explorer "<project-directory>" --layer code --anchors "<exact-structural-node-id>"
```

The explicit anchors choose the detail bundle; selected work also supplies its
recorded source citations. All verified available navigation metadata remains
searchable within the current filters. A comparison lists work citing each exact
before/after path and digest, including unselected work. Read citing work returns to that record
without claiming it caused the change. A document citation links to its verified
original container, not every decision or candidate contained in those bytes.
Source-layer anchors stay in the structural namespace and reopen that layer.
Only verified same-snapshot path+digest bindings select corresponding source
details; no new Project node or cross-layer edge is created. An unavailable
explicit anchor never falls back to selecting an unrelated first record.
Stored parent/revision-producing and review relationships retain their distinct
directions; a producer's revise decision is not the successor's acceptance.

When a detail is absent, Exact detail options shows an exact-anchor regeneration
request, not a command executed by the HTML. The new report re-observes evidence
at a new basis; it is never silently merged into the old snapshot. Missing detail
does not mean no recorded work or no change. Result verification/evidence/impact
and review next actions are readable from included exact originals; they are
recorded claims, not checks re-run by this view or fresh effect permission.
Navigation excerpts and structured originals disclose truncation; raw originals
remain separately bounded and can themselves be omitted.

## Explore the evidence

The Project layer shows recorded purposes, decisions, work and retained lineage.
The Source layer shows the existing code graph’s imports and calls. They retain
their separate original identifiers and basis; matching paths do not create new
relationships. Product and Work are filters over shared evidence, not two databases.

Start with records from search, the map or the list. A plain click or Enter selects
only that record and changes reading focus; it does not move the camera or unfold
neighbors. Ctrl/Cmd-click, Shift-click, a checkbox or Space adds or removes one record.
Read focus on a reading card moves focus without changing the selection. Use Clear
selection or Select only focus explicitly. Shift-drag the map background, or turn
on Rectangle select, to add visible records; the list and keyboard can select the
same set. Escape cancels a gesture/calculation without clearing prior selection.

Open direct connections, a double-click on a map card outside its text and controls,
or Shift+Enter on the card opens exactly that record's one-hop adjacency. It does not advance to the
next unseen layer on repeat. Large neighborhoods yield and can be cancelled;
only first-screen positions are prepared, with all other records and relationship
pages still accessible. Pins and prior coordinates remain. The button and Shift+Enter
also keep the selection; a double-click first selects only that record, as a plain
click does. This explicit action may center a readable card; ordinary Read keeps the camera.
Newer user pan/zoom input during calculation is preserved on completion.

Expand next boundary adds the next unseen layer from the selected set. Repeating
it advances through the already exposed boundary, rather than repeatedly opening
the same one-hop neighborhood. Optional relationship/kind filters disclose the
scope. New records get positions, up to one readable screen of cards, without moving
earlier records, pins, camera or map mode. Off-screen additions stay accessible
through the lists and explicit center/fit controls. Fold last addition removes only
that operation's contribution; shared, selected, pinned and pre-existing records
remain. Back/forward restores recorded selection, scope, mode and camera stages
instead of visiting and expanding an ID again. Manual pin positions stay stable.

Code neighbors expand horizontally; purpose, product and operational records expand vertically.
These axes are layout guidance, not a new hierarchy or invented relationship.
Previously explored nodes
keep their positions. Drag a card header to pin its position on the map, or use `Shift` and
arrow keys on a focused node. Back, forward and the exploration path return to
earlier view stages. These are temporary display choices, not saved product knowledge.
New automatic placements reserve the card rectangle, including
when starting from a disconnected record. Manual dragging can intentionally place
nodes together; expanding another node does not undo your positioning.
The initial record and a starting neighborhood open automatically. Focus selection
explicitly centers the reading focus; off-screen connections remain in the complete
paged list. A direct relationship's **Show on map: endpoint** action moves to that
record at readable card scale, retaining other selections and pinned coordinates.
Back/forward restores the camera step. This explicit action does not expand filters;
an endpoint outside the current scope retains the existing restore guidance.
Explored map explicitly fits exposed records. All evidence shows every exported
record of the chosen layer that the filters let through in a Canvas overview,
without creating an SVG
element for every record. Select a point or search any exact ID to focus it.
Search and the list cover the same records; historical and non-current ones are
found only after Include historical / non-current evidence is ticked. List and
connection pages are display
batches, not export limits. Filtered neighbors, off-screen neighbors and missing
endpoints have separate counts. Start here begins again from the current record: only
that record stays selected, and the opened records, card positions, pins and the
connection result are cleared. Back still returns to the earlier view.
Search highlights matches and narrows the result list; hiding nonmatches is a
separate checkbox. Explicit history, axis and view filters still apply; an
out-of-scope selection is retained and labelled. Show selected scope, which reads
"Show N hidden selections" while a selection is out of scope, is an explicit way
back, not a silent opt-in to historical evidence. SVG and Canvas share the same
camera transform for drawing, pointer hits and rectangle selection, including resized
viewports; choosing a Canvas point does not exit the overview. Node distance is not a
relevance score.

When the explored set exceeds readable screen capacity, Explored map uses the
existing Canvas overview for that explored subset instead of creating thousands
of tiny card elements. The status distinguishes it from All evidence, which still
shows every record the filters let through. Prior card coordinates and pins are untouched; select
a record and use Focus selection to return to readable cards. This is display
detail, not a record/relationship cap. Bulk placement also yields during crowded
candidate searches, and a cancelled/superseded fit cannot later replace your view.

Current evidence is the default. Include historical / non-current evidence
reveals retained records and exact relationships with their original state.
This switch cannot make them current or authorize an effect.

Expanded cards read recorded observations and suggested follow-ups even when a
work record has no summary. Map cards show an excerpt; reading cards retain the
exported structured content and exact partial-excerpt field/range labels. These
are agent-authored records, not captured user speech or permission. Reference-only
evidence and metadata-only projections have distinct notices. Exact-original
omission or read-failure codes remain separate; a missing summary does not prove
that the original is absent. Snapshot lookup notices match both the lookup method
and the complete recorded World/Source/Graph endpoint, not World ID alone.

Selected records stay together in individually folded reading cards. Open the
record you want to read; selecting another does not open every body or replace
the others. Adding or removing another selection, changing focus/filters,
Back/Forward, and paging away and back preserve unaffected cards' expansion and
scroll state within this HTML. State is isolated by Project, layer and revision;
an item without enough identity starts its own reading state afresh, without
blocking reading. Widen reading area opens a broader reading flow; narrow screens
stack it vertically. Card/record/reference pages are display batches, never a
selection or evidence cap. Read actual directed relationships in each card or the
focused connection list. Exact originals, unknown fields and IDs remain optional
details. Partial/missing/cancelled and unreviewed conditions are retained next to
the expanded content, not discarded when its card is folded. Selecting a historical
Session changes this picture only; the exporter does not infer a native Host
selection or change the Session used for work.

## Follow one Feature across perspectives

Select a verified Feature, FeatureGroup or Capability. The same-Feature panel
switches between **Structure**, **Recorded work**, and **Changes & related impact**
without changing the selection set, focused record, camera, pin coordinates,
independent body disclosures, or file/changed-region navigation. Reading related
work keeps the Feature anchor. These are display perspectives over the same
exported evidence, not new graph edges or another Product model.

Structure uses exact Project/model/kind/key identities, declared memberships,
policies, reviewed IMPLEMENTS mappings and VERIFIED_BY mappings. A test mapping
is not a passing test. A symbol mapping follows its exact declaring-file revision
for related source context; it does not claim the whole file implements the Feature. World projections join a Feature only through their
verified SourceSnapshot's exact Product Model identity; titles and paths do not
join models. Work follows exact mapped-source path+digest citations and declared
work-root/predecessor relationships, retaining branches, parallel edges and
cycles. Shared source citation is related evidence, not implementation cause.
A citation of an entire model does not assert fulfillment of every contained Feature.
Historical pending/unknowns stay distinct from current direction and current Todo.

Changes lists the recorded review's exact before/after model pairs separately.
Choose a pair to read only this entity's changed fields and recorded review reason.
The compared after endpoint is not necessarily today's Canon. The existing code
comparison panel also accepts the Feature's exact mapped-source bindings; a path
without the right digest cannot supply a before/after pair. Pair selection and
reading a perspective do not approve, write or execute anything.

Recorded-work traversal yields between batches and uses the existing Cancel calculation control. Cancelled work is not shown as complete; Read recorded work retries the same evidence without setup or approval.
Relationship lists render 20 rows per page and reach every included relationship; First evidence / Last evidence avoid repeated next-page clicks.
The complete metadata inventory remains searchable within the current filters.
Missing pair/original detail means the export lacks that detail; it does not prove
that the original or change is absent. Use the existing exact reader/detail options
or explicitly regenerate a focused report. The offline HTML never fetches extra data
automatically.

## Content cards and recorded groups

The focus/explored map starts with recorded titles, types, short source excerpts
and compact, wrapping status badges. Historical/no-live-permission, cancellation,
unreviewed, partial and unknown conditions are never hidden by the title/excerpt
line limits; the measured card footprint includes every badge. Selected reading cards show the same compact
evidence before opening their longer bodies. + opens source details and known
memberships; − folds that body without hiding the compact evidence. Map and reading-card disclosure are independent
display preferences, not evidence or authority changes. Read full record opens
that independent reading card. This is existing text, not a generated summary.
Expanded work is labelled as
agent-authored evidence, not a captured user utterance or live completion. Known
pending questions, cancellations, constraints, unreviewed and partial/historical
conditions stay separate from the shortened excerpt. A qualifier anywhere else
in free text may fall outside it: read the selected record and exact original for
the full wording. Missing bodies are disclosed, never invented. Raw metadata
remains an optional detail rather than the required way to understand a card.

Cards group only by verified declared work roots or exact Product/world
FeatureGroup membership in the same source/model basis. Shared Sessions, names,
paths, times and generic containment do not imply membership. Each exact node
has one card even when it belongs to several groups; the reading card lists all
known memberships and their directly recorded members. There is no inferred
transitive membership, new graph edge, primary group or group-editing operation.
The number of members shown and the number exported are given separately. Group
backgrounds appear for expanded members only; a background surrounds only actual
visible member rectangles. If a shared member or unrelated card would make an
enclosure misleading, the map uses a title/count and the membership list instead.
Groups are optional layout hints, not hierarchy or authority.

Expanded body text can be selected and scrolled without dragging or zooming the
map. The disclosure button does not select/pin the node; Enter/Space on it retain
native button behavior. Header drag, background
pan, Shift-drag rectangle selection and keyboard controls remain distinct.
Rectangle selection picks a card even when only its corner intersects by a
positive area; the Canvas whole-inventory overview keeps point selection.
Edges retain their real direction, parallel/self relationships and typed lists;
arrows end outside opaque card bounds. Only viewport-relevant cards/edges have
map DOM; off-screen evidence remains reachable in complete paged lists.

Ordinary expansion places new records only. No force simulation or rearrangement
button moves earlier cards. Visible cards use measurements of their displayed
HTML before first placement, including cards placed off-screen. Starting cards
appear first; high-degree direct neighborhoods are measured/placed in yielding,
cancellable batches. The complete inventory/search and ordinary reading remain
available during preparation; a new explicit operation supersedes that work.
Unprepared positions are counted separately from off-screen positions, not
presented as a completed layout. Untouched inventory bodies are not measured.
Pan, focus, normal map zoom and first viewport entry reuse committed geometry.
Opening/folding a map card measures its new bounds and adjusts only that
unpinned card when required, preferring free space within the current view.
Other coordinates, pins and camera remain unchanged; pinned overlap is not
silently undone. The expanded body has an internal scroll area and a full-record
reading action. A cancelled disclosure keeps the prior committed display.
Font/available-width changes update affected measurements and, if needed,
adjust only affected unpinned coordinates in a temporary calculation. Completion
applies the layout together; cancellation preserves its previous geometry and
does not immediately replay the same size calculation. A later actual metric
change can retry. Cancelled sizing or deliberately overlapping pins can leave
overlapping content; the independent reading cards remain available. Camera,
pins and unaffected reading state are retained. Ctrl/Cmd-wheel stays available
to native browser accessibility zoom. The page does not create saved UI state,
fetch fonts or add a server.

Show selected connections searches the current export/layer and explicit filters
using bidirectional adjacency. In each connected component it fixes one selected
reference: the current selected focus in that component, otherwise its first
selected record. It shows the union of shortest connection branches from that
reference to every other selected record in the component, retaining all equal
predecessors and the original edge directions/types. It does not enumerate every
path, find a globally minimal network, or prove cause, directed execution, approval
or completion. Disconnected components remain separate. Longer branches remain
available through normal expansion. Reading focus alone cannot recompute the
reference/result; changed selection or filters label the previous result until
an explicit new calculation. Large calculations yield and can be cancelled; an
unfinished calculation is not a completed result.

Retained history is different from the temporary exploration path and is optional.
The history view contains a bounded retained page and an
exact snapshot comparison when available. A pair of retained IDs is not evidence
of chronological order or causality. Missing history is shown as unavailable;
opening the view never refreshes or creates it.

## What the picture knows

The generation time, snapshot basis, coverage and omissions remain visible. This
is not a live view. Empty results do not prove that no other evidence exists.
Old revisions are not replaced with current files: if the expected digest differs,
the original panel says that the exact revision is unavailable. Stale code keeps
the original-source fallback while other verified records remain available.
The common code-comparison reader can separately recover exact historical bytes
from a verified retained source observation before trying local Git. Project,
path, digest and UTF-8 checks still apply; bounded or missing lookups remain
explicit. Retained before-only text with a missing current file does not prove
deletion, a Run's actions or the cause of a change.

Ordinary graph queries observe current source bytes for returned records and
relationship endpoints; the Explorer inventory observes its complete returned
inventory. Repeated graph verification is reused only for a request-owned,
verified immutable copy, not by trusting file mtimes or a caller's graph hash.
Current source bytes are checked again on subsequent requests.

There is no fixed node/edge count cutoff or arbitrary HTML-size cutoff for the
viewer inventory. The same typed readers verify the available layers; damaged
layers or source-reader resource bounds remain disclosed as incomplete coverage.
Ordinary conversational graph queries keep their existing limits.

The offline HTML stores repeated metadata in a lossless table encoding and
reconstructs the same JSON records when opened. This changes transport size,
not evidence identity, fields, multiplicity or authority. Large reports still
need memory to reconstruct their inventory; an export is not a browser-speed guarantee.
The HTML and export result disclose the exact UTF-8 file size with a nonblocking
resource notice. This warning does not trim records or impose a size gate.

Exact original text remains bounded to 64 KiB per file and 256 KiB in total.
The exporter includes a focused detail bundle for its query, not all original
bodies or every historical comparison. A metadata-only selection says so nearby
and provides a safely quoted command for another create-only report. Missing
detail does not mean no change. Show recorded code changes opens the existing
exact comparison, with added/removed excerpt lines and optional before/after
text. Partial excerpts and recorded-after versus current remain distinct; this
is not a complete file diff or a semantic verdict. Query, original-read and
rendering costs are separate measurements.

The Source layer shares already exported exact comparisons from the same Project.
A code record reaches a comparison only with matching source path and digest,
not a same-path guess or coincident IDs from another graph layer. When included,
Recorded code context in the expanded reading card opens the Source context panel at
its file; Show recorded code changes opens the same shared panel. Selection alone
leaves it folded, except in a report made with `--paths`, where it opens by itself
while the selected records do not cite a requested file; an intentionally opened panel
stays open. File/hunk navigation opens
the requested comparison explicitly. Missing bounded detail remains unavailable
and can require a new query-focused export, never a runtime read from this HTML.

Selected changes and their files can be read together. Only existing, exact-linked
comparison pairs are displayed: recorded snapshot before/after, cited A/B, or a
cited revision versus export-observed current. Selection/click order, matching
paths and timestamps do not create a pair or a request boundary. Each comparison
retains its version/provenance and missing-time, partial or unavailable conditions.
Files without comparisons remain visible. Previous/next file and changed-region
controls move among open comparisons without closing the others or inventing
missing regions. No live file/Git/network reads are made by the HTML.

## Local data and authority

The HTML contains real source snippets and recorded decisions. Treat it like
repository data when sharing it. It uses no runtime fetch, CDN, telemetry, external
image or local server. Untrusted repository text is displayed as text under a
restrictive content security policy. Explicit local read-only adapters avoid a
configured remote graph store.

`--share` omits generated `project.root`, local regeneration executable/Project
arguments, generated original-expansion `project_root` hints and the folder path in the
product graph build command. The page title is then the Project ID instead of the
folder name. Exact IDs,
digests, original bodies, historical references and evidence are not redacted.
Those originals may themselves contain absolute paths or confidential content:
review the report before sharing. This option is not anonymization. The ordinary
export retains local metadata and its safely quoted regeneration command.

The picture is only a view made from the records. It cannot approve an action,
promote a candidate, write a checkpoint, restore a Session, replay an effect or
change original records. Recorded completion and historical reviews retain their original meaning.

See [graph-first discovery](graph-discovery.md) and
[temporal provenance](temporal-provenance.md) for the underlying readers.

The [recorded context view](context-lineage.md) also follows selected work records
to cited code/documents and shows bounded exact version comparisons, recorded
reasons and missing evidence. Known original bodies are readable; raw JSON and
unknown fields remain optional diagnostics. This does not make a citation proof
of fulfillment or turn Lode-authored work into a verbatim user message.

## Compact controls and unavailable current paths

On a narrow screen, the folded selection tools stand just above the map drawing;
search and the folded evidence-display options come after the map. Their controls and
all exported metadata remain available.

Additional selection retains an exact comparison pair's open diff, file, changed
region and scroll state; another pair does not inherit them. Layer navigation
uses exact source identity rather than selecting an unrelated first record.
Hidden selections remain named with a restore action. Reading/diff/map jumps
reduce narrow-screen travel without expanding all cards by default.

Initial placement prioritizes the current viewport. The complete metadata and
direct-neighbor inventory remain accessible. Expansion and Explored map place cards up
to one readable screen; above that, Explored map draws the overview, and a further
record gets its card position when you select it on the card map or use Focus selection.
Initial and resized batches yield before atomic
commit, so cancellation or changed font metrics cannot publish partial geometry.
Overview geometry caching and offscreen-edge culling change drawing cost, not
which relationships exist.

When the current path is not found, an exact cited digest can still locate
bounded historical raw Git bytes locally. The excerpt is separate from an
after-version: it does not manufacture an empty diff or establish a deletion.
Permission and unsafe-path failures never trigger a different read path. Opaque
or byte-bounded current files can still resolve an explicitly cited historical
version within the existing independent byte bound; unavailable bytes are not text.
Existing source and Git-command bounds still apply; missing local objects do not
cause a network fetch.

An exact asset path supplied through existing `--paths` appears as a **Requested
source** card even without a graph node. No node or relationship is invented.
Source context separates complete LFS pointer-format bytes, their raw digest and
computed Git blob identity from the declared payload hash/size. A default local
LFS cache path is checked for presence and size only; present is **unverified**.
Only exact working-file bytes already read for the request can verify a matching
declared payload, separately from cache or historical evidence. Large files stay
metadata-only at the existing byte bound. Payloads are not downloaded, remote
retention remains unchecked, and binary comparisons never become empty text diffs.
The cited digest always identifies the supplied source bytes, not the declared
payload. This is exact-path/citation support, not automatic asset inventory.

Normal linked worktrees, including external common directories and `../..`, use
reciprocal gitfile/admin/backpointer checks plus local Git discovery. Their shared
refs and per-worktree HEAD remain distinct. No prior binding, new setup approval,
Git/LFS installation, filter execution or submodule recursion is required.

An optional rename candidate uses the most recent recorded path change, Git's
exact-byte move observation and the cited digest. It is historical evidence, not
verified logical continuity, current-path availability, fulfillment or cause.
Content-changing or unrecorded moves are not guessed. Candidate lookup follows
primary source reads and cannot consume their remaining command budget first.

### Follow explicit document links

An exact cited Markdown design document can expose its explicit local inline
links in the recorded-context panel. Read the cited document revision, then a
linked implementation/test excerpt or another included document's references.
Panels keep their open/reading state and navigation does not move the map camera.
Existing exported target records remain selectable; no invented graph edge or
node is added to make a link look like implementation or approval.

Links are extracted only from the exact cited digest through the common source
reader. An unavailable old document stays unavailable instead of using today's
text. Links without a target digest name a **current file at that path**, even if
the source document came from Git; the target's historical version is not proven.
Each reference retains its document digest and line/column. Duplicate versions
share reading but retain each source location; different digests remain distinct.

Navigation is bounded to 32 source reads, 64 links, depth 2, 256 KiB of delivered
source text and 512-character target excerpts. These are optional report resource
bounds, not semantic sufficiency or permission gates. Counts, pending paths,
depth/byte limits and excerpt omissions remain visible. Explicit inline Markdown
links are supported; fenced/indented/inline code, images and ambiguous paths are
not guessed. Resolve links from the document directory inside verified Project
source; root escapes, external/drive/UNC/stream paths, unsafe links and managed
namespaces are rejected locally. No external URL is downloaded, no World refresh
or canonical write is performed, and unrelated work stays available.

### Compact cards and independent comparisons

Cards start with the recorded title. A preview identical to that title is omitted; ordinary current-snapshot labels do not consume a status badge. Necessary historical, partial, unknown and non-current conditions remain visible before opening the body. Expanded empty cards explain the export's missing display text once without claiming the original does not exist.

Select several records to read their cards together. Full bodies and exact comparison pairs are independently collapsed by default; opening one does not close another. Partial-excerpt omissions stay outside the collapsed diff. Changed-region navigation opens the containing comparison before moving focus. Selection, expanded-card state and exact comparison reading state remain display-only and scoped to the same exported identities.

The history page and its selected diff reuse only fully verified, request-owned
endpoint copies inside this export. A first distinct pair still reads both whole
snapshots. There is no cross-request cache, caller-supplied verification bypass,
new state artifact or freshness/approval gate. Ordinary separate history/diff
operations keep full verification; unsupported copy extensions use that existing
path. This does not establish physical selective IO or an atomic live view.

## What Lode does not do

- The page is a snapshot. It does not follow the Project, and nothing in it changes a
  record, approves anything or restores a Session.
- The map is in English only.
- An export carries no promise about how fast a browser opens it or how much memory
  it needs.
- The layout is not proven on real devices. The page's tests run its code without a
  browser. The page was looked at in a desktop browser, also narrowed to phone width
  (375 px). Not looked at: a phone or tablet with touch gestures, text at 200%, a
  screen reader, and a very large graph.
