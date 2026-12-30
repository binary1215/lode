# Move a Project and selected history

Ask Lode: “Continue this Project in this folder,” or “Export the work from this
conversation so I can continue on another computer.” Lode carries the agreed
direction, current shared constraints, selected Session records and their exact
supporting originals. It does not require Product onboarding, a World rebuild,
a Run or a new save/approval ceremony.

## A copied folder

Ordinary `resume` verifies the Project's existing location chain: a copy whose
records prove their original location (its Project ID was derived from the
recorded root, or its location history verifies) is adopted as a relocation on
explicit resume, whether or not the original folder still exists. A status read
alone adopts nothing. An older copy without that proof can instead use the explicit
`copied_project: "verified-copy"` initialize/resume choice, after Lode explains
that the first origin remains unverified. This is a choice for that exact copy,
not permission to trust every record carrying its old path or Project ID.

Unchanged admitted originals remain readable. Newly added or changed old-root
records cannot borrow that admission. Old execution authorizations, leases,
provider bindings and current runtime permissions do not transfer. Subsequent
normal checkpoint/Run writes use the current verified owner.

Known text files changed *only* by LF/CRLF conversion may be repaired when the
original recorded digest is reproduced exactly. Lode preserves the observed
before bytes and checks each immediate before/after state. It never removes a
BOM, rewrites historical paths, edits arbitrary JSON or changes hashes to accept
a divergent record. Partial publication is recoverable, not globally atomic.
Only explicit resume repairs. Read-only status and conversation entry for a moved
Project in that state report `relocation_available`
(`PROJECT_RELOCATION_AVAILABLE`) with `projectLocation.byteRepair` and name
resume as the next step; for a Project that did not move, status reports
`core_drifted` with `byteRepair` and the next action `resume_line_ending_repair`.
A repair is reported in the resume result's `byteRepair`, also when the folder
did not move. When a managed file changed beyond line endings or is missing,
nothing is repaired, moved or not: resume refuses with `PROJECT_NOT_READY`
naming those files, and conversation entry for a moved Project answers the same
code.

## A selected portable bundle

The agent supplies arguments; the user does not write JSON or collect IDs.
Advanced CLI equivalents, from the plugin directory:

```sh
node scripts/lode.mjs project-export "<project>" --destination "<new-bundle-folder>" --session "<selected-logical-session>"
node scripts/lode.mjs project-bundle-inspect "<bundle-folder>"
node scripts/lode.mjs project-import "<target-project>" --bundle "<bundle-folder>"
```

Typed equivalents are `lode_project_bundle` (`export`/`read`/`import`). The bundle contains exact common direction
and selected P2/Canon/reference originals and work evidence. Other Session
bodies, caches, root integration settings, credentials, live leases and native
bindings are excluded. The repository worktree and attachments are not copied
by this operation. Keep the original project worktree and attachments, or their separately verified
copies, as well as the bundle when those omissions matter.

Some old copy-admission proofs contain other Sessions' path/ID/hash metadata.
The default `provenance_scope: "project-proof-metadata"` includes only original
common proof metadata required for recovery. Other Session bodies remain
excluded. Lode explains this scope before invoking export; CLI and stdio MCP
also emit a scope notice before creating the destination or copying any file.
The raw JSON result and original manifest/proof bytes keep their own roles.
A scope notice is P4 information, not acknowledgement, approval or authority.
No extra approval token, plan, save or binding step is required.

An explicit `provenance_scope: "selected-only"` (CLI `--provenance selected-only`)
omits cross-session proof inventories. Necessary omitted legacy proof is
reported as partial, never rewritten to fabricate admission. Incomplete
provenance limits dependent admission, not inspection of preserved selected
originals or ordinary independent work. Programmatic callers may supply the
optional synchronous `onExportScope` Host callback; its absence does not block
raw API use. The returned `exportScope` is non-persisted and never becomes a
bundle original or a receipt that someone read the notice.

Import never selects a new default Session. Into an existing same Project it
adds only the absent exact selected Session and preserves newer target shared
direction, knowledge and cancellations. Current installation projections are
generated from the destination installation; user integrations and model or
permission settings are preserved. Resume uses the returned exact Session route.
Equal files are reused, missing owned publication steps may converge, and third
states remain conflicts. Import does not replay completed or uncertain effects.

### A Project without a default Session

The default Session is the one Lode uses when a command names none. A bundle
carries one Session, and an import into an empty folder keeps what it was: the
default Session arrives as the default one, any other Session does not. So after
the bundle of another Session is imported, the Project has no default Session.
The import says so in its field `defaultSession`.

Nothing is broken then, and all imported work is there. Name the Session in each
command, for example:

```sh
lode-agent resume <project> --session <session-id>
```

In a tool call the argument is `session_id`. `session-list` shows the Sessions.
A command that needs a Session and names none stops with `DEFAULT_SESSION_ABSENT`,
lists the Sessions and shows a command to go on with. Lode never chooses one for
you.

- Name the Session when you add a memory item too. Without it, the item is kept
  in a file that belongs to no Session, and the imported Session does not show it.
- `session-create` makes a new Session, but not a default one.
- Product onboarding uses the default Session only, so it cannot be started here,
  even when a Session is named.

To have a default Session in the new folder, export the default Session as well
and import its bundle first, then the other one. Importing it second does not
make it the default.

### Memory in a bundle

A bundle carries the Project's [memory](session-work-context.md) and the
selected Session's memory. Other Sessions' memory stays behind. The export
result names the files it carries, so look at them before you give a bundle to
someone else. A memory file that cannot be used, for example because it is not
UTF-8 text, is left out; the result says why, and the rest is exported.

What import does with memory depends on the target:

| Target | Project memory | Session memory |
| --- | --- | --- |
| A folder without this Project | Written | Written |
| A folder that already holds this Project | The target's stays as it is, even when it has none | Written only when that Session has no memory file there |

If a folder without this Project already has a file in one of these places, that
file stays and the bundle's goes to the archive described next.

Import never merges two memory files and never replaces one. A memory file that
is not written is kept in the import archive, in the imported Session's folder:
`imports/<bundle-id>/memory/project.md` or `session.md`. The result names each
archived file, the file it was meant for and the reason.

To take archived memory back, open the archived file and copy the lines you want
into the target file, or ask Lode to add them. If the target has no memory file,
you can copy the archived file there under the name `memory.md`. Lines you copy
into a file that already has items may repeat a number such as `[m1]`; give the
copied line a number that is not in use, or let Lode add the item.

`LODE_AGENT_MEMORY` applies here too. With `session` the Project's memory is
neither exported nor put in place by an import; with `none` that holds for both
files. Memory that is in the bundle but switched off goes to the archive.

**Older versions leave memory out without saying so.** Lode before 0.3.0-beta.145
imports everything else in the bundle. Import it with a newer version, or copy
the memory files by hand.

### Questions for the user in a bundle

A Project can hold questions that wait for the user's decision. A bundle carries
those the selected Session raised, was asked to coordinate, or cites in its work
records. If one of these was replaced by a newer request, the newer one travels
too, so that an old answer never arrives as if it still stood. A newer request may
come from another Session and hold what it wrote and the user's later words.

Each request travels whole: the question, the user's recorded words and what
other Sessions added to it. The notice before the export names these requests,
so look at them before you give a bundle to someone else. The export result says
how many requests of other Sessions stayed behind and which could not be read.

Import adds what the target does not have and never replaces a record:

| The target's records of the same request | What import does |
| --- | --- |
| None | Writes the request with all its records |
| The same, or the same and newer ones | Nothing |
| The same, but fewer | Adds the missing records |
| Different ones, or records that cannot be read | Leaves them as they are and archives the bundle's |

Archived requests are in the imported Session's folder, under
`imports/<bundle-id>/user-decisions/`. They are not in use: what the target
recorded is what Lode shows. The result names each archived request and the
reason. If both sides recorded the same thing at different times, the bundle's
copy is archived too, and the reason says that both say the same.

A request can also be in conflict in the source: two copies of the Project
recorded different things for it. It arrives in a new folder with both records. A
target that already has the request keeps what it has, and the bundle's copy is
archived.

Two things can look different after an import. A to-do of a Session that was not
imported is shown as not available. A protected question can be answered only in
the Session that raised it, so import that Session too if it is still open.

**Older versions leave these questions out without saying so.** Lode before
0.3.0-beta.146 imports everything else in the bundle. A work record that cites
such a request then shows the reference as unavailable. Import the same bundle
again with a newer version to add the questions.

### The same question in two copies of a repository

Requests are ordinary files under `.lode/user-decisions/`, so git carries them
when you commit that folder. Two copies can each add a record to the same request
before you merge them:

- **They recorded different things.** Git merges without a conflict, because each
  record has a file of its own. Lode then shows the request as in conflict, with
  both records, and picks neither. Raise the question again and name the earlier
  request in `supersedes`.
- **They recorded the same thing.** Both copies made the same file, and only the
  time and a few details of the call differ, so git reports a conflict in that one
  file. Take either side whole; both say the same. If other records follow, take
  the side they came from.

## Retained source originals and exact diffs

Default export includes eligible full-file source originals already retained by Lode
and exactly cited by the selected Session’s work evidence. The agent explains this
scope before export. It copies the existing raw SourceObservation bytes unchanged,
with separate file SHA-256, bundle key and observation identities. This does not
include the current worktree, unrelated Session bodies or a collection from Git.
Known source, outgoing-call and declaration formats receive an additional closed
export check, including duplicate and escaped-equivalent JSON keys at every
object depth and in embedded structural-response frames. Unknown profiles/extra fields stay excluded without changing the
ordinary source reader. A hash identifies bytes; it does not attest producer truth
or the absence of sensitive content in the selected file. Review before sharing.

To carry references without source bodies, ask for references only, or use
`--sources refs-only` / typed `source_mode: "refs-only"`. Missing, unsupported or
unavailable originals remain explicit per-reference coverage in the scope notice,
manifest, Handoff and import result. They do not block ordinary Session recovery.
Source sizes that could not be verified remain unknown. Export does not inspect
local Git to classify missing originals; the existing bounded local Git query
fallback remains available and is reported separately. Git-only source collection
is outside this transfer.

Both a fresh Project and a Session imported into the same existing Project keep
eligible originals in immutable common source storage. Verified admission/Session
receipt mappings let the exact reader find them without scanning unrelated source
bundles. After resume, CLI/MCP/Explorer can compare two retained cited revisions
even when the original PC and worktree are absent. Re-export preserves this link.
Copied and verified originals are reported separately from a successfully queried
diff; missing pairs remain partial rather than an empty successful comparison.

A fixed included-original manifest must import exactly: destination conflicts are
errors/incomplete imports, never successful omission. Existing target work stays
available. Exact interrupted retries reuse equal originals and receipts; divergent
bytes are preserved as conflicts. A references-only alternative is a separate
explicit export and bundle identity.

The source evidence format is unchanged. New portable manifests use schema 2 and
`portable-selected-retained-sources-v1`; admission and historical owner proofs
validate its required capability throughout recovery and re-export. New readers
still accept schema 1 bundles, with source portability marked not recorded/not
certified. Older readers reject schema 2 before import writes. This compatibility
check affects that import, not ordinary work or existing records. No source proof
or coverage view creates P2 direction, approval or execution permission.

## Bundles that carry provider conversation history

Lode versions up to 0.3.0-beta.142 could attach Claude Code, Codex or OpenCode
conversation history to a bundle folder and restore it in the same client. That
feature was removed in 0.3.0-beta.143: it accepted only exact client builds on
Windows x64, and Lode continues work from Project records, not from old
conversations. Nothing replaces it.

A bundle folder that still holds such history (`native-history.json` or
`native/<provider>/history`) inspects and imports as before. Inspection reports
in `nativeHistory` that the history is present and that this version does not
read it; only its existence is checked. `lode_project_bundle` (`read`) with
`include_native_history: true` also says so when there is none. Lode does not
copy, change or delete those files. They may contain private conversation
content, so decide yourself whether to keep them with the bundle.

## Continue from HANDOFF.md alone

New exports include a readable `HANDOFF.md` whose generated digest and exact
source basis are bound in the initial bundle manifest. It explains the selected
purpose, source conditions and cancellations, recorded choices and reasons,
reported results, unknown effects and pending work. It does not infer that a
saved observation proves completion. Long work fields identify their partial
range and link to the exact raw object inside the bundle.

Say “Read this HANDOFF.md and continue the unfinished work under my current
request.” The file can be read without a Project, database, provider, checkpoint
or new setup. The existing inspection command also accepts its explicit path:

```sh
node scripts/lode.mjs project-bundle-inspect "<HANDOFF.md>"
```

The existing `lode_project_bundle` (`read`) accepts `handoff_file` instead of
`bundle_root` for this standalone read. The agent supplies the argument.
Optional byte paging reports partial output and the next offset; remaining
evidence can be read when needed.

Handoff is quoted P4 context, not a new P2 direction or renewed approval.
Current target constraints, settings and cancellations take precedence.
Reading never follows links, executes commands, changes selection or retries
completed/uncertain effects. Display escaping is not raw-byte preservation:
the linked objects retain the original bytes.

A missing, changed or unsafe Handoff is reported separately from verified
common originals and their import. A changed digest establishes only that the
description differs, not who edited it. Reads never repair it and repeated
export preserves an existing changed file. Manifest/source-basis corruption
still fails common verification. Older bundles have no Handoff and are not
silently rewritten.
