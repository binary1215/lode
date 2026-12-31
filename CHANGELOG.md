# Changelog

[한국어](CHANGELOG.ko.md)

## Publication policy

Intermediate beta versions are distributed through the Codex and Claude
marketplace branches after successful CI and publication checks. A source commit
or version number alone does not prove publication. Git tags and GitHub Releases
are made only for separately designated releases; missing intermediate tags are
not backfilled. Marketplace publication does not prove local installation or
Host/MCP reload.

## 0.3.0-beta.150 — publication tracked separately

- Fixed: in a Project with an activated ArcadeDB database, `world-index` could
  fail with `ARCADEDB_INCREMENTAL_SYNC_REQUIRED` although nothing was wrong, and
  it failed again every time until the sources changed. This happened when you
  built the World without a source change right after activating the database
  (since 0.3.0-beta.75) or after upgrading Lode (since 0.3.0-beta.80), and when
  the sources went back to an earlier content and gave the same graph as before
  (since 0.3.0-alpha.54). Such a build now brings the database up to date and
  succeeds. `onboarding-start` right after an activation failed in the same way,
  and so did `delivery-observe` and `release-observe` when they got the same
  record again.
- Changed: when two versions of Lode work on one database, a World build without
  a source change now writes its own version's pointer where it used to fail.
  This also replaces a pointer with a field that this Lode does not know, as
  long as this Lode meets the reader declaration in it. After a source change it
  did so before.
- Changed: two working copies of one Project with different sources now move the
  pointer in their shared database with every build, also with a build that has
  nothing new. Such a build used to be refused.
- Changed: a World build without a new graph can now move the pointer while an
  activation is running. The activation then ends with
  `ARCADEDB_INCREMENTAL_SYNC_POINTER_CONFLICT`; run it again. Before, only a
  build with a new graph could do this.
- Changed: each build that brings the database pointer up to date in this way
  writes one more synchronization receipt under
  `graph-projection/arcadedb/sync/receipts`.
- Fixed: when the pointer record in the database is damaged, a World build
  without a new graph now says what is wrong with the record, and it no longer
  rewrites the local pointer files first. The same holds for a record that names
  a graph the database does not have: the build is refused with
  `ARCADEDB_INCREMENTAL_SYNC_BASE_MISSING`.
- Fixed: on Windows, `world-refresh-watch` no longer starts itself again and
  again through the files its own refresh writes. When Windows names no changed
  file, a refresh starts only if a source file has changed since the watcher
  last looked.
- Fixed: `world-refresh-watch` goes on after a failed refresh and says so in one
  line at once. It always ends with its summary, and with exit code 1 if a
  refresh failed, a waiting change could not be delivered, the Project folder is
  gone or the file watcher broke.
- Fixed: a removed Project folder ends `world-refresh-watch` at once. A moved
  one ends it at the next change there that would start a refresh; a folder put
  in its place is not refreshed.
- Fixed: in a Project without a World, `world-refresh-watch` says so at the
  start and names the next step. Once `world-index` has built the World, the
  next changed source file refreshes it.
- Fixed: the watcher compares the names of ignored folders without case, as the
  scan does.
- Fixed: when a process start time could not be read in time, which happens on a
  busy Windows PC, a message that was being handed over could be recorded as
  `unknown` although it was delivered, and its sender could be told so. The
  record now stays in flight while the delivering process appears to be running,
  for at most a day. The message is not handed over a second time.
- Fixed: on such a PC a Stop with four or more queued messages could hand over
  none of them, turn after turn. The start time is now asked once for all of
  them.
- Fixed: on Windows, deleting the Project's mailbox folder while OpenCode ran
  kept most of a processor core busy. The plugin now ends its folder watch.
- Changed: the first message in a Project reaches an idle OpenCode conversation
  within a few seconds instead of at its next session event or request. The
  plugin looks for the mailbox every 5 seconds until it exists, and the
  conversation list shows `within-seconds` until then. Restart OpenCode after
  the update: until then the first message still waits, although the list may
  say `within-seconds`.
- Fixed: `release-observe` could store a record that no longer fitted its
  folder, and every World build failed from then on. An event whose records
  would not fit is now refused with `RELEASE_OBSERVATION_LIMIT` before anything
  is written, and the refusal names the folder and the limit that was hit (a
  folder holds at most 1,024 files, 1 MiB each, 32 MiB together). Lode still has
  no step that removes old release records.
- Changed: a release that an earlier Lode stored with a VCS evidence id that
  does not show its commit in its ChangeSet is now named by a World build
  (`world-index`, or a `world-refresh` that rebuilds). The World still builds
  and still shows `DEPLOYS` for it; do not rely on that link.
- Fixed: a file that holds no record in one of the four ChangeSet record folders
  ended a World build with a message that named no file: `{}` with
  `UNKNOWN_CHANGE_SET`, `UNKNOWN_CHANGE_IMPACT_CANDIDATE_SET` or a program
  error, an empty id with `CHANGE_SET_DIGEST_MISMATCH`, an empty file with a
  bare JSON error. The build still ends, always with
  `INVALID_CHANGE_SET_ARTIFACT`, and names the file.
- Fixed: refusals that list unsupported field names repeated all of them at full
  length. They now name at most ten, each on one line and cut to 64 characters,
  and say how many more there are.
- Changed: the World summary now says who refuses a ChangeSet record stored
  under another name: the project graph and the ChangeSet commands. The World
  holds the record all the same.
- Removed: the unused option `maxRetries` of the remote graph update
  (`executeArcadeDbIncrementalSync`) and its reason code
  `ARCADEDB_INCREMENTAL_SYNC_RETRY_INVALID` are gone; the option never had an
  effect. A caller that still passes it is told that it was removed, with
  `ARCADEDB_INCREMENTAL_SYNC_ERROR`, before the remote store is touched. Any
  other unknown option is refused with the same code; before, it was ignored.
- Known and not repaired in this release: some unusual texts still take time
  that grows with the square of their length, as before: Python with many `def`
  or `class` lines that lack their colon, or many import lists whose brackets do
  not close; JavaScript or TypeScript with one unbroken word of tens of
  thousands of characters directly in a class or object body, or the word
  `function` repeated thousands of times; a Markdown heading with tens of
  thousands of blanks. On one PC, 64,000 characters of such text took from about
  1 to 14 seconds. On a Windows PC so busy that a process start time cannot be
  read in time, the first prompt in a new Project can still leave messages
  queued. A hand-over that takes longer than a day is recorded as `unknown`,
  also when it succeeds later. If the delivering process has ended, another
  process has taken over its id and the start times cannot be compared, the
  message stays in flight until that process ends too or a day has passed, and
  is then recorded as `unknown`. When the pointer record in the database asks
  for another version of Lode, or its reader declaration is damaged, a World
  build without a new graph still fails with
  `ARCADEDB_INCREMENTAL_SYNC_REQUIRED` after rewriting the local pointer files,
  and leaves the record as it is. After a source change the build replaces the
  record, as before. A record that asks for another version of Lode and is
  damaged as well is refused for the damage, before a local pointer file
  changes. A record that is stored with other spacing than Lode writes is not
  replaced either; every build that has to change it fails with
  `ARCADEDB_INCREMENTAL_SYNC_POINTER_CONFLICT`, where a build without a new
  graph used to say `ARCADEDB_INCREMENTAL_SYNC_REQUIRED`.
- Not verified: the repairs above were run by hand on Windows only; Linux and
  macOS are covered by the test run. No real ArcadeDB, OpenCode, Claude Code or
  Codex was used. The database repairs ran against the test code that stands in
  for ArcadeDB; two working copies on one database and a build that crosses an
  activation are described from the code and were not run as two processes. On a
  busy Windows PC, `test/user-prompt-reference.test.mjs` fails under load on
  this release's messaging change and on 0.3.0-beta.149 alike, and
  `test/snapshot-gc.test.mjs` failed on its git time budget in local runs of the
  database repair and of 0.3.0-beta.149 alike, so the Windows result of those
  two files is the test run's, not a local one.

## 0.3.0-beta.149 — publication tracked separately

- Changed: a document-change review never removes Policies without an explicit
  list. A Product Model of schema version 2 without a `policies` list (the key
  is missing or `null`) over a stored one with Policies is refused with
  `DOCUMENT_CHANGE_POLICY_REMOVAL_NOT_EXPLICIT`; before, it removed every Policy
  and answered "applied". The refusal gives the number of Policies, names the
  first ten, says how to remove them on purpose, and nothing is written. A model
  that gives the list is accepted as before; an empty list removes every Policy.
  A stored model without Policies needs no list.
- Changed: a review that was recorded with `apply: false`, by this version or an
  earlier one, and that would leave no Policy is no longer applied by
  `world-docs-apply`. The stored review does not show whether the list was left
  out or emptied on purpose, so the command refuses it, writes nothing and
  leaves the review waiting. To remove every Policy, hand in the same review
  once more through `world-docs-review` with `"policies": []` and `apply` set to
  `true`; that applies the waiting review. Everything else must match the
  recorded review, which `world-docs-review-read` shows. The same step finishes
  a review with an empty list whose application stopped before the model was
  written, for example because the World was out of date. To keep Policies,
  change one of the edited pages again, run `world-docs-capture` and review the
  new candidate set with a model that lists them. A waiting review that still
  lists a Policy is applied as before. See `docs/document-change-review.md`.
- Fixed: `lode_conversation_list` called from OpenCode writes nothing. The tool
  is read-only, but the plugin registered the asking conversation for it, made
  `.lode/messaging/` and the Host-private key when they were missing, and left a
  ticket file for every call. A list now carries a signed mark that is valid for
  at most a minute and is stored nowhere; a send keeps its ticket. Restart
  OpenCode after the update. While the earlier plugin is still loaded, a list
  from the updated tools cannot tell which OpenCode conversation asks.
- Changed: when the Host does not name the conversation that asks for the list,
  `self` is `null` and `callerNotice` says that Lode cannot tell who asks; if
  conversations are listed, it may be one of them. In OpenCode this happens
  while the conversation is not registered and when the Host-private key is
  missing or cannot be read. A Host-private key file that cannot be opened no
  longer makes the list fail.
- Changed: an OpenCode conversation is listed before anyone has sent a message.
  The plugin registers it in the Host-private registry when OpenCode reports
  that its session was created, changed status, became idle or had an error.
  Until the Project has a mailbox this happens at most once a minute for each
  conversation. None of it writes into the Project.
- Fixed: the plain notice that `project-export` prints before it copies anything
  now says what travels and what stays behind: the cited originals that are left
  out, each with its reason code, the memory files that travel, and the requests
  for your decision that travel, answered or not. With `--sources refs-only` it
  gives only the number of references that travel. Before, the plain notice had
  only its first two paragraphs, and only the `--json` form of the notice named
  the rest. A list of originals or requests is cut after 20 entries and says how
  many more there are; `--json` names them all.
- Fixed: a memory item written into the file by hand that is longer than one
  item may be was left out of the memory a conversation receives, without a
  word. The memory text now says how many items of which file are not shown and
  gives the limit, which counts the item's number, date and basis. A layer that
  holds only such items is now named too.
- Fixed: imports in Python, JavaScript and TypeScript files are now read in time
  that grows with the length of the file, also where they hold very long runs of
  blanks or blank lines, or, in JavaScript and TypeScript, many `import` words
  on one line. Before, that time grew with the square of the length or faster:
  on one PC, 65,000 blanks in a one-line import list took about 7 seconds, 4,000
  blanks behind a JavaScript `import` about half a minute, and 32,000 blank
  lines in a Python file about 5 seconds. What is read, its order and its line
  numbers are unchanged, so no source-analysis or product-graph version moves.
- Known and not repaired in this release: some unusual texts still take time
  that grows with the square of their length, as before: Python with many `def`
  or `class` lines that lack their colon, or many import lists whose brackets do
  not close; JavaScript or TypeScript with one unbroken word of tens of
  thousands of characters directly in a class or object body, or the word
  `function` repeated thousands of times; a Markdown heading with tens of
  thousands of blanks. On one PC, 64,000 characters of such text took from about
  1 to 14 seconds. `world-refresh-watch` still ends at its first failed refresh,
  and on Windows it can start a refresh again through the files its own refresh
  wrote. On a Windows PC that is busy enough for the question about a process's
  start time to take longer than 1.5 seconds, a message that was handed over can
  be recorded as `unknown` and its sender can be told so, and a Stop, or the
  first prompt in a Project, with four or more queued messages can hand over
  none of them; they stay queued. On Windows, deleting the Project's mailbox
  folder while OpenCode runs keeps most of a processor core busy for as long as
  OpenCode runs (measured for four seconds; nothing in the code ends it). The
  first message queued in a Project for an idle OpenCode conversation waits for
  that conversation's next session event or request, although the list shows it
  as reachable. A release that an earlier version stored with a copied VCS
  evidence id is not noticed.
- Not verified: the repairs above were run by hand on Windows only; Linux and
  macOS are covered by the test run. No real OpenCode, Claude Code or Codex was
  used. A review whose application is killed half way was not tried with a real
  kill. On a Windows PC under the load named above, three tests of
  `test/conversation-messaging.test.mjs` fail on this release and on
  0.3.0-beta.148 alike, so the Windows result of that file is the one of the
  test run, not a local one.

## 0.3.0-beta.148 — publication tracked separately

- Fixed: a file with a class or an interface and a long string, template or
  comment could keep the source scan from finishing, and with it a World build,
  a refresh or a product graph build. The scan now takes time by the length of
  the file.
- Fixed: the product graph build no longer takes time by the square of a long
  string's length when it looks for a script path in it.
- Fixed: the product graph check again lists a UI file under "screen code
  without a rule" when its only match was discarded as no wiring.
- Changed: two of the reading limits the product graph prints now name the field
  and member forms it does not read as declarations today.
- Changed: a World refresh verifies a stored World once and then only compares
  the digests of its files, instead of reading it in full at up to eight steps.
  On a Project of 1,020 files a refresh after one edited file took 100 s of
  processor time instead of 177 s, and a status read 17 s instead of 33 s (one
  Windows PC, measured before the repairs below were added). What is stored does
  not change.
- Fixed: a refresh no longer reports success when the current World was
  replaced, or the World it started from was damaged or removed, while it ran.
  It ends with the reason and moves no pointer. A very short moment at the end
  remains; `docs/incremental-refresh.md` describes it.
- Fixed: a refresh gives up after three comparisons with
  `SNAPSHOT_STORAGE_DRIFT` when the stored files of the World before keep
  changing.
- Fixed: an explicit World build (`world-index`) checks the stored files its new
  pointer names before it moves any pointer. Before, a damaged or missing file
  was found only after the Graph pointer had moved. A file that holds only
  `null` is refused with `SNAPSHOT_POINTER_TARGET_MISMATCH`.
- Fixed: on Windows, `storage-gc` waits up to 30 seconds for the answer about
  the drive instead of three. Without an answer it deletes nothing and says so
  with `GC_FILESYSTEM_ANSWER_LATE`; before, it called the file system
  unsupported.
- Fixed: the project graph cites a ChangeSet record only from the file stored
  under the record's own id. Before, it could cite a copy under another name, or
  the state file `current.json`. A file under another name is listed among the
  excluded inputs.
- Added: `world-index`, and a `world-refresh` that rebuilds, name each ChangeSet
  file whose name is not the id of the record in it.
- Fixed: accepting a Product Model of schema version 1 over a stored one with
  Policies removed the Policies and answered "applied". It is now refused with
  `DOCUMENT_CHANGE_PRODUCT_MODEL_VERSION_LOSS`. The refusal gives the number of
  Policies, names the first ten, says how to remove a Policy on purpose, and
  nothing is written. When there is no Policy to lose, a version 1 model is
  accepted as before. A review that an earlier Lode recorded and that still
  waits to be applied is refused in the same way and stays unapplied;
  `docs/document-change-review.md` says how to go on.
- Fixed: a generated page that was emptied to 0 bytes could not be captured,
  although Lode asked for the capture. It is now captured as a change to review,
  like any other edit.
- Fixed: after a decision on a conformance Finding was recorded, the project
  graph showed the decision in place of the Finding. It now shows both, with a
  link from the decision to the Finding.
- Fixed: `feature-mapping-start` accepted a proposal made for another source
  snapshot or Product Model, or one with malformed entries, when the Project had
  no Feature or Capability yet. It is now refused as in any other Project.
- Fixed: in a `.lode` Project, `observation-sources` listed the older adapter
  names (`head.…`), and the schema of the tool `lode_observation_ingest` allowed
  only `head.structured-host-observation`. The Project refused that name with
  `INVALID_OBSERVATION_ADAPTER_AUTHORITY`; it accepted only
  `lode.structured-host-observation`, which neither of them showed. The list now
  shows the names the Project accepts, and the schema allows both names. In a
  Project that still uses `.head`, the older name stays the right one.
- Fixed: an observation sent through the tool with a part missing ended in a raw
  program error. It is now refused with `INVALID_OBSERVATION_INPUT`, and the
  refusal names the missing fields in the command line's spelling and in the
  tool's, and the fields that are not supported.
- Fixed: `release-observe` stored records before it had checked the event, and
  the corrected event was then refused for good. The event, its commit and its
  ChangeSet link are now checked first; an event refused there leaves no record
  and no new World. If an earlier Lode left such a result, the refusal
  (`DIVERGENT_DEPLOYMENT_RESULT_REPLAY`) names the file to remove. Lode does not
  remove it.
- Changed: `release-observe` also refuses a missing or mismatched ChangeSet when
  the deployment failed or was not approved. Before, such an event was stored
  without a word about the link. An accepted event now stores one World, the one
  built after its records, instead of two.
- Fixed: a ChangeSet, impact candidate set or VCS evidence file copied under
  another valid id was read as "verified". It is now refused, and the refusal
  names both ids. The same check now also applies in `change-set-status`, in
  conformance work that cites a ChangeSet, and in `storage-gc`: while such a
  ChangeSet, candidate set or VCS evidence copy lies in the record folders,
  `storage-gc --apply` deletes nothing. The last point follows from the code and
  was not run on its own.
- Fixed: when a stored release names a ChangeSet that is not in the Project, a
  World build still fails, but it now names the release file and says what to
  do.
- Fixed: `change-set-record` accepted a `beforeWorldModelId` that named any
  stored World. It now has to be the World the Run was pinned to; another one is
  refused with `CHANGE_SET_BASE_SNAPSHOT_MISMATCH` and nothing is recorded.
  Leaving the field out works as before.
- Fixed: the text after a saved work record now says where it was published: one
  "Published" line for each destination, with the page address or the file's
  path inside the vault. Before, only `--json` had it. A destination that keeps
  its old layout gets the line too, with the address of the page that is already
  there. Run with test destinations only, not with a real Notion or Obsidian.
- Fixed: when another writer moved the pointer in ArcadeDB during an activation
  or sync, Lode reported a failed verification
  (`GRAPH_PROJECTION_WRITE_MISMATCH`). It now waits for the database's answer
  and reports the conflict (`ARCADEDB_INCREMENTAL_SYNC_POINTER_CONFLICT`).
  Tested with a stand-in for the database, not with a real ArcadeDB.
- Changed: the core contract and two documents listed this pointer swap
  (`arcadedb-compare-and-swap-publication`) as not built yet. The contract now
  lists it among the capabilities.
- Fixed: for onboarding recorded in state protocol 0.1.0, the refusal pointed to
  a migrator that does not take that state either. The refusal, `status` and
  `docs/onboarding.md` now say that no migration exists: the record and the
  Product Model stay as they are, Product and World work is not available there,
  and other work goes on. The reason code keeps its name.
- Documentation: `docs/onboarding.md` said that the GraphDB status never shows
  target values. It now says what is true: the projection status shows the
  selected endpoint, the database name and the names of the secret references.
  The status itself shows the same as before.
- Fixed: the database status never shows the password Lode holds for the call,
  plain or in the encoded form it sends with the user name, also when the server
  repeats it in another field. A password shorter than four characters is
  replaced only where it is the whole reported value. The user name is shown.
- Changed: a database audit shows types as the server spells them. Before, Lode
  changed their case. For a server that reports another case than Lode's, the
  audit's hash differs from one taken before the update.
- Fixed: an onboarding record of the current protocol that holds a retired field
  is reported as damaged, not as an old record that needs a migrator.
- Fixed: the short answer of `status` now says when Codex has no trust record
  for Lode's hooks, or when that cannot be confirmed. Before, only `doctor`,
  `--json` and the longer answer said so.
- Changed: when hooks are disabled in the Codex user config, `doctor` names the
  setting that keeps them off and the file it is in.
- Known and not repaired in this release: `world-refresh-watch` still ends at
  its first failed refresh. A Product Model of schema version 2 that has no
  `policies` list at all is accepted and removes every stored Policy without
  saying so; give the list, also when it is empty. A release that an earlier
  version stored with a copied VCS evidence id is not noticed.
- Not verified: the repairs above were run by hand on Windows only; Linux and
  macOS are covered by the test run. No real ArcadeDB server, Notion or Obsidian
  vault was used; the database lines rest on a stand-in for the server. No real
  Claude Code, Codex or OpenCode was used. The refresh times come from one PC.

## 0.3.0-beta.147 — publication tracked separately

- Added: a Host can be added to an existing Project. `resume --add-runtime
  <host>` (tool `lode_project_initialize_or_resume`, `add_runtime`) adds one
  Host to the list the Project was set up for and creates only files that are
  missing. It changes no root file that is there and no settings outside the
  Project. Run it as its own step: with `--profile product` or
  `--instruction-integration` it is refused and nothing is changed. If something
  cannot be read after the Host was added, the answer still says "added" and
  names what was not read. Lode has no step that removes a Host.
- Added: when Claude Code or Codex asks for status in a Project that was not set
  up for it, the answer says in one sentence (`hostSetup`) what is different,
  that work is not blocked and how to add the Host. OpenCode and the command
  line get no such sentence, because Lode cannot tell which Host is asking.
- Added: a conversation can refresh the World itself with `lode_world`
  (`refresh`), which does what `world-refresh` does, with the same rules,
  refusals and receipt, and builds the World as `world-index` does when there is
  none. The refresh runs in a process of its own, so the other Lode tools stay
  usable. The call waits up to 45 seconds and then answers `running`; the status
  (`lode_projection`, `incremental_refresh_status`) says later how it ended. A
  sub-agent cannot call it. On Windows the refresh ends when the conversation's
  server ends, for example when the application is closed; the next refresh on
  the same computer works. Project status names a refresh only in a Project
  whose Product onboarding is ready; elsewhere it still says nothing about a
  missing or outdated World. See `docs/incremental-refresh.md`.
- Added: status shows for each observed Host event when it last reached Lode
  (`lastSeenAt`) and how often (`seenCount`), counted from the first time this
  version records it. Until now a repeated event kept only its first date. Both
  are in a file of their own, `last-seen.json`, so older versions still read the
  observations. If that file is damaged, its times and counts are lost.
  Recording a repeated event took 31 to 35 ms instead of 14 to 16 ms on one busy
  Windows PC, and the file was about 9 KB.
- Added: `status` and `doctor` show the folder of the plugin that answers, in
  the text and in `--json`. When the Project records another folder, they show
  that one too: after a plugin update until you resume the Project, or when two
  Hosts each have their own copy of the plugin. In the second case nothing needs
  to be done, and the follow-up now says so.
- Added: when an automatic Project connection leaves a work record out, the
  answer to the save says so in `notPublishedBy`, with the connection and the
  to-dos not chosen for it. The work record itself is saved all the same. The
  field can name a connection whose vault has the record nevertheless, because
  another connection to that vault published it.
- Added: Lode refuses to publish what a save prepared to a connection it was not
  prepared for, or from another Session
  (`PROJECT_DOCUMENT_TARGET_NOT_PREPARED`). To publish to that connection, ask
  Lode to prepare the Project documents for it. When a connection's list or
  place changes while a publication is under way, the rest is refused and the
  answer says what to do.
- Changed: a conversation that starts with nothing saved gets one plain sentence
  instead of a block of JSON, on Claude Code, Codex and OpenCode. As soon as
  anything is saved or needs attention, the start is what it was.
- Changed: the reference to recent prompts no longer keeps deliveries whose own
  envelope says that nobody typed them: Lode's messages between conversations,
  and in Claude Code messages of other sessions and agents, reminders and task
  notifications. Each excerpt shows when it was captured, or "time unknown" if
  it was stored before this version. The mark of a task notification is
  observed, not documented. What a Host delivers without such a mark, for
  example a scheduled task, is still kept with an unverified origin.
- Changed: the refresh status, also `world-refresh-status` on the command line,
  now says when a refresh is `running`, and how the last run ended when that is
  known: finished, failed, or interrupted before it was done. This is known only
  on the computer where it ran. The trigger status no longer calls a lock
  `active` when it carries another computer's name. Lode knows a computer by its
  name alone; while such a lock is there a refresh is refused, as before, and
  Lode has no operation that removes it. The document says when you can delete
  it yourself.
- Changed: an answer of the refresh or its status that would be longer than 64
  Ki characters leaves out the changed paths, and only those. `leftOut` gives
  their number and how to read them. The stored receipt is whole;
  `world-refresh-read` and the receipt operation return it without a limit, and
  a Host may not take a very long one.
- Changed: if `LODE_AGENT_OPERATIONAL_STATE_ROOT` and
  `HEAD_AGENT_OPERATIONAL_STATE_ROOT` name different folders, the start says so
  in one sentence and names the older variable to remove. Until then memory and
  Lode's state for the conversation are not read.
- Changed: an automatic Project connection with a to-do list publishes only what
  its list admits. A connection saved earlier with `projectDocuments: true` and
  a list that is not empty published every work record; from this version it
  narrows to the list. A record is published when it names to-dos and all of
  them are on the list. A record that also names another to-do, or names none,
  is left out. To publish everything again, empty the list. Nothing already
  published is removed. Each connection goes by its own list, also when several
  publish to one vault: a record that no list there takes whole does not appear
  in it. The work list, Lode's explanations and the page "질문과 답" stay within
  the lists as well. The Product model's documents are always published. Project
  documents that you ask Lode to prepare and publish still hold all the selected
  work.
- Changed: after a connection's list grows, saving a record on the new to-do
  again publishes it, and the next publication through that connection also
  lists earlier work on the to-do that another connection has published.
  Changing a list publishes nothing by itself. At the first publication after
  the update, the page "질문과 답" of a connection with a list loses questions
  it showed before that its list does not admit; older versions did not record
  which questions a page showed.
- Fixed: a Project that was moved, copied or imported could no longer be read
  once Lode had added a root file to it. It now takes root files and a Host, and
  a Project already left unreadable this way reads again. 0.3.0-beta.146 and
  older versions refuse to read a Project changed like this, and change nothing.
  When two Hosts on one PC run different plugin versions, update both first.
- Fixed: `resume` failed on an imported Project, after its files were already
  written, and status asked for a Product migration the Project did not need. An
  imported Project without a Product model now reads like any Project without
  Product. That includes one whose source had started Product onboarding with
  nothing approved. For one with a Product model, status says that the bundle
  left the onboarding records out.
- Fixed: a save could hide damage in another work record from the record index
  until the index was built in full again. Before a save updates the index, it
  now looks at every work record. Damage that keeps the file's size is still
  missed when the file's time is older than the index; that includes damage an
  earlier version's save has already hidden. `graph-index` builds the index in
  full and finds it. One index update takes longer: 46 to 63 ms with 200 work
  records, 52 to 146 ms with 2,000 and 63 to 263 ms with 5,000 (medians on one
  busy Windows PC, against 0.3.0-beta.146).
- Fixed: after `/clear`, a new conversation no longer gets the Session of an
  earlier conversation of the same window when a Hook in between could not
  identify its process. A wrong link is still possible within ten minutes if
  every Hook in between is stopped or late before that step, for example the
  start Hook of the next conversation is stopped and its end Hook is late. In
  turn a `/clear` can lose its link: when another window ends a conversation in
  the same Project at the same moment, when the new conversation is itself
  cleared or closed before its start Hook has finished, and for ten minutes when
  two conversations are cleared in one process with no start recorded between
  them. If a `/clear` was recorded in the last ten minutes, a Claude session end
  takes roughly 15 to 30 ms more processor time. `docs/session-recovery.md`
  lists the cases.
- Fixed: the start after `/clear` is recorded even if the process query uses up
  its second. The link to the earlier Session is still lost on a busy Windows PC
  when the end Hook does not finish in its one second; the new conversation then
  has no Session until one is selected.
- Fixed: a value in a Project file, such as a recorded version or file path, can
  no longer add lines of its own to the text people read from `status`,
  `doctor`, `init` and `resume`. `--json` and the data that tools return keep
  these values as they are recorded; only a plugin folder that cannot be shown
  is left out there.
- Fixed: the full help (`help-all`) left out four product graph commands:
  `product-graph-sample`, `product-graph-coverage`, `product-graph-confirm` and
  `product-graph-runs-add`.
- Fixed: on Windows, status and resume no longer take the same plugin folder for
  another one because of the case of the drive letter.
- Fixed: links in the packaged documents. The `head-agent-core` compatibility
  packages rename the Skill folders, but links from the documents into those
  folders kept the old names; 14 of them led nowhere. They now follow the
  renamed folders. Only link targets change: wording and code blocks in those
  documents stay as they are.
- Fixed: the packages again contain the English GraphDB brief beside the Korean
  one, so the links to it work. This is an interim state: both are to be removed
  when the documents are reorganised.
- Fixed: a push to `main` that changed only `hooks/`, `legacy/`, `CONTRIBUTING`,
  `SECURITY` or one of the format settings did not start the workflow that
  checks and publishes. It is now set to start for these too.
- Tests: five waits in the two-worker tests of `test/local-worker-host.test.mjs`
  no longer end after a fixed 15 or 30 seconds; each waits for what it checks
  and fails with its own sentence when the job ended first or the job's own
  limit has passed. What the tests assert is unchanged. Still on the wall clock:
  the 12-second deadline of one test in `test/runtime-codex-proposal.test.mjs`,
  which failed once on a slow runner in the publish run of 0.3.0-beta.146, and
  four single status reads in the worker tests.
- Going back to an earlier version: it refuses an unfinished automatic
  publication made by this one as a damaged record
  (`WORK_DOCUMENT_RECORD_TAMPER`), though nothing is damaged. Save the record
  again there; that version publishes without regard to the list.
- Note on the 0.3.0-beta.146 entry, which is left as published: it named one
  limit of the record index for the state of a to-do that waits for an answer,
  and there were two more. A damaged work record was also not seen once another
  work record had been saved after the damage; the save in this release repairs
  that, as described above. And a work record that was already damaged when the
  index was built is never covered, so in a Session with more than 200 work
  records a closed question that names a to-do stays "not read" at every start
  until that record is repaired; that is still so. Two wordings there were also
  too wide: "the full run" that fails a test for a changed variable is the test
  runner, and the page for people leaves out every question beyond its 256 KiB,
  not only closed ones.
- Not verified: all Host behaviour above is shown with synthetic events only. No
  real Claude Code, Codex or OpenCode was used, so neither the order of the end
  and start Hooks at a real `/clear` nor the real form of the deliveries is
  established. That a refresh goes on after the conversation's server ends on
  Linux and macOS rests on the test run, not on a run by hand. The push filter
  is checked against the tracked files, not by a real push. Automatic
  connections were tested on Windows with temporary folders in place of a vault,
  not with a real Obsidian or Notion; the rule is under "Which work an automatic
  connection publishes" in `docs/work-document-projection.md`.

## 0.3.0-beta.146 — publication tracked separately

- Added: user decision requests. A conversation can write down a question that
  you, the user, have to decide, so that it is not lost when the conversation is
  compacted, ends or hands its work on: the question, why it comes up now, the
  options, an advisory recommendation, what waits for the answer and what can
  go on meanwhile. Your answer is stored in your own words, byte for byte.
  `lode_user_decision_list` and `lode_user_decision_update` read and record
  them (CLI `decision list`, `raise`, `presented`, `answered`,
  `coordinator-answered`, `withdrawn`, `waiting-work`); both are reached through
  the tool router, so the ordinary tool list still has 23 tools. Recording a
  request does not ask you: you see the question when a conversation puts it to
  you or when you open one of the views below. See
  `docs/user-decision-requests.md`.
- A request marked `protected` can be answered only by the conversation's
  Session that raised it, and a coordinating conversation's own answer is
  refused for it. The record of such an answer decides nothing: the protected
  decision is still made through its own operation, in the conversation that
  applies it. The record keeps how the recording Session was resolved.
- Where requests show: a conversation's start context says how many questions
  concern it and since when, only when there are any (without requests the
  start output is byte for byte what it was); each row of
  `lode_conversation_list` has a `session` field naming the Session that
  conversation works in; the project graph has a layer for them; the Graph
  Explorer's status tab lists open and closed ones, 50 closed at a time; and
  published documents get a page "질문과 답" for people. That page goes to
  Obsidian targets only for now, because how Notion rewrites escaped text has
  not been checked against a real page.
- Each record is its own file named by its content, so two copies of a
  repository that record different things for one question merge in git without
  a conflict and Lode then shows the question as in conflict, with both ends.
  The way out is a new request that replaces the old one; a replaced request
  counts as closed and shows what replaced it. A damaged or incomplete chain is
  shown as unreadable and counted apart, never as open.
- An export carries the questions a Session raised, coordinates or cites, and
  the requests that replaced them, and names them before it writes. Import
  never overwrites a stored request. Versions before 0.3.0-beta.146 import such
  a bundle without the questions and without saying so.
- One tool answer carries at most 64 Ki characters of request records; the
  first record is always whole, the others are whole or left out and named with
  the way to read them alone. A Host may hand a long answer to the model as a
  file. A refusal quotes at most the first 500 characters of an earlier answer.
- The state of a to-do that waits for an answer is taken from the Session's
  work records, through the record index when it covers them. A start reads at
  most 200 work records for this; beyond that it says the state was not read
  and does not count the request as open work. A work record damaged while
  keeping its size and file time is not seen on the index path.
- Fixed: an MCP request that held U+2028 or U+2029 was answered twice without
  an id; it now gets one answer, and answers escape those characters. A lone
  carriage return no longer ends an MCP request.
- Changed: `docs/runtime-adapters.md` no longer says that the Codex proposal
  recipe disables model-callable tools. It says what the recipe turns off and
  that this does not establish which tools the provider offers the model.
- Tests: the full run now fails a test that leaves a `LODE_AGENT_*` or
  `HEAD_AGENT_*` variable changed for the tests after it, naming the test and
  the variable, never a value; a test that runs on any system compares every
  declared skip with the skip ledger. Worker and Codex proposal tests put the
  environment back, and one retry test no longer depends on the wall clock.
- Not verified: that the start part reaches the model in a real Host (synthetic
  events only); how Obsidian shows the page; anything on Notion; sub-agent
  refusal of the update operation on Codex and OpenCode.
- Not in this release: a closed request in the Graph Explorer does not show the
  to-dos that waited for it, and its search and Session page do not list
  requests; the page for people holds at most 256 KiB, leaves closed questions
  beyond that out whole and counts them.

## 0.3.0-beta.145 — publication tracked separately

- Added: a small bounded memory in two text files, one for the Project
  (`.lode/memory.md`: 8 items, 1,200 characters, 250 per item) and one for each
  Session (`memory.md` in the Session's folder: 12 items, 2,500 characters, 300
  per item). It is for what a later conversation would otherwise get wrong:
  corrections, settled preferences, rejected options with their reason,
  pitfalls the code does not show. `lode_memory_list` and `lode_memory_update`
  read and change it (CLI `memory list`, `memory add`, `memory remove`). A full
  layer refuses a new item; nothing is dropped or shortened to make room. A
  subagent can read memory but not change it. The files can be edited by hand,
  and Lode keeps every line it did not write.
- The current request, constraints and cancellations come before memory, and
  memory never replaces a protected decision. The Skill says when to add an
  item and when to remove one.
- A Claude Code or Codex conversation is given the memory as plain text when it
  starts, is cleared or is compacted; a resumed or forked conversation already
  holds it and gets nothing again. OpenCode has no such moments and receives
  the memory with every request. A subagent gets none on any Host. Without
  memory items the start output is what it was before. When no Session is
  selected and the Project has exactly one Session, that Session's items are
  delivered too, under a heading that names it; this selects nothing. With two
  or more Sessions only the Project items are delivered. The delivery only
  reads: if anything fails, the conversation starts without memory and without
  an error.
- An export carries the Project's memory and the selected Session's, and its
  result names the files. Import never merges two memory files and never
  replaces one: into a Project that already exists, the Project's memory stays
  as it is and a Session's is written only when that Session has none there.
  What is not written is kept in the import archive, and the result names each
  archived file and the reason. A Project without memory exports the same
  bundle as before.
- Lode versions before 0.3.0-beta.145 import such a bundle without the memory
  and without saying so. Import it with this version or a later one, or copy
  the memory files by hand.
- Memory files are ordinary text that travels with the Project folder and with
  exports, so they must not hold secrets. `LODE_AGENT_MEMORY` set to `session`
  leaves the Project layer out and `none` turns memory off, for the tools, the
  delivery, exports and imports alike.
- What was and was not exercised: the delivery was tested with synthetic Host
  events only. No real Claude Code, Codex or OpenCode was started, so whether a
  Host passes the text on to its model is not verified.
- The comparison with the original now lists bounded memory under the
  different routes instead of as something only the original has. The
  reason-code audit is recounted: 2,584 codes, sixteen more, all for memory.

## 0.3.0-beta.144 — publication tracked separately

- Guidance for several conversations of one Project that work for one outcome
  while the user talks to only one of them, the coordinating conversation
  (`skills/lode-agent-core/references/runtime-composition.md`,
  `docs/role-coordination.md`, `docs/conversation-messaging.md`). The user's
  instruction that set this up authorizes the messages the work needs between
  the named conversations and nothing else. A member sends a question the user
  owns to the coordinating conversation in the shape of a decision card and goes
  on with what does not depend on it. The coordinating conversation decides
  choices of method itself and says so; it brings to the user what changes the
  result or direction, is hard to undo, or leaves the machine, and relays the
  answer in the user's own words. A protected decision is never taken from a
  relayed answer. The arrangement itself is never taken from what another
  conversation says: a member that has only heard of it asks the user once. This
  is text only; no record, operation or Session field was added.
- Managed workers take an optional effort (`effort`, `--effort`). Lode checks
  only its shape and passes it on: to Claude Code as `--effort` when the
  installed help shows the option, to Codex as `model_reasoning_effort` when the
  build shows it in its effective config; otherwise preparation is refused with
  `LOCAL_WORKER_EFFORT_UNAVAILABLE` instead of dropping it. The effort is
  recorded next to the model, and a different effort is a different task. A
  request without an effort is unchanged.
- What was and was not exercised for the effort: no worker ran against a real
  provider with an effort. The Codex key was observed on an installed 0.160.0
  build, with a thread started but without a login or a turn, and without that
  build's network traffic being observed, and in protocol-fixture runs. It was
  not observed on the audited 0.153.4 build, which remains the only build
  Lode's Codex workers accept.
- The live runtime verifier (`scripts/verify-live-codex-runtime.mjs`) now reads
  the `LODE_AGENT_LIVE_…` names its documentation gives. Before, it read only
  the old `HEAD_AGENT_LIVE_…` names, so the documented command stopped at the
  opt-in check. The old names still work; when both spellings of one setting
  are given with different values the verifier refuses with
  `LIVE_RUNTIME_E2E_SETTING_CONFLICT`.
- Three new tests guard things that were only conventions: the text the MCP
  server sends as its instructions must stay within 3,800 UTF-16 units (822
  today), because a Host is reported to cut longer text; the English and Korean
  changelogs must list the same versions with the same number of entries, and
  the newest must be the version in `package.json`, so a version bump without
  both entries fails; and the CI workflow must still produce the ten status
  check names that the rule on `main` requires, so a renamed job fails before a
  pull request is blocked. The last one holds a copy of the names and cannot see
  the rule itself.
- The comparison with the original is rewritten against its `head-context`
  0.11.0, with Lode's values measured on this tree and a section on where the
  original is ahead. The reason-code audit is recounted: 2,568 codes.

## 0.3.0-beta.143 — publication tracked separately

- This version removes features that no released command could reach, or that
  were retired. The removals follow one rule: nothing stored is deleted or
  rewritten, and everything an earlier version wrote still opens.
- Removed: conversation history transfer between clients (operation
  `lode_project_native_history`, CLI `project-native-history`, with 243 reason
  codes). An export bundle that carries such history still inspects and
  imports, and nothing in the bundle folder changes. Inspection reports the
  history as present and not read (`native-companion-present-not-read`), also
  when `include_native_history` is not given and in the CLI inspection.
- Removed: the Go repository scan and the Go worker. Repository scans run in
  JavaScript directly; the unused Go scan path, its selection and its fallback
  bookkeeping are gone. World Models built by earlier versions stay current and
  are not rewritten.
- Changed: native packages no longer contain the Go worker. From this version
  each platform archive holds the process supervisor and the read-only ArcadeDB
  bridge with their manifests, the build metadata and the Go notices. Archive
  names are unchanged.
- Snapshots and archives of earlier versions are still verified in full, worker
  included. The snapshot's version decides which file set is required, and the
  other shape is refused.
- Removed: writing of the private Git, `domain-bundles-v1` and zstd snapshot
  layouts, which no command could select. Snapshots stored that way are still
  read and collected.
- Removed: the LSP host bridge and the Codex installed-policy developer
  diagnostic, with the settings only their tests read
  (`LODE_AGENT_CODEX_INSTALLED_POLICY_EXECUTABLE`, `_EXEC_HELP`,
  `_SCHEMA_DIRECTORY` and their `HEAD_AGENT_` spellings). No product module
  used either.
- Changed: `lode_core_contract` no longer lists the Go worker and Go repository
  scan capabilities (six implemented, one deferred).
- Removed: the retired `createCheckpoint` function, which only threw
  `LEGACY_CHECKPOINT_API_RETIRED`, and that reason code. The `checkpoint`
  command, checkpoint sync, restore and stored records are unchanged.
- Changed: a removed operation or command now answers with the version that
  removed it and why (`OPERATION_REMOVED`), instead of "unknown". Two unused
  one-shot codemods are removed.

## 0.3.0-beta.142 — publication tracked separately

- Changed on Windows: while a worker's operational folders are being created,
  an `EPERM` or `EBUSY` from `mkdir` of a shared folder (every level but the
  worker's own) is retried within the same 2 seconds whether or not that folder
  exists at that moment, and reported when they end. Before, it was retried only
  while the folder or a folder above it was missing at the next look, and
  reported at once otherwise. CI met that once on main: in the test where two
  workers of one Project create and remove their folders at the same moment, one
  `mkdir` of `runtime-fresh-proposals` answered `EPERM` and the folder was there
  at the next look (one of 900 rounds of one worker), so the creation was
  reported as failed; in the product that stops the worker before its provider
  starts. Why `mkdir` answered `EPERM` there is not known, and it is not shown
  that this retry closes it: the answer was seen once on the CI runner and not
  in the runs on the development PC, and an `EBUSY` from `mkdir` was never
  observed. Removing folders, the worker's own folder, other systems and the
  safety check of each level before the next is created are unchanged. What this
  costs: a real permission error from `mkdir` of a shared folder on Windows is
  reported about 2 seconds later.
- Corrected: 0.3.0-beta.141 said that creating these folders "waits up to 2
  seconds before a Windows permission error is reported". In that version the
  wait applied only while the folder or a folder above it was missing at that
  moment. From this version the sentence holds for `mkdir` of the shared
  folders; the worker's own folder keeps the earlier rule.

## 0.3.0-beta.141 — publication tracked separately

- Added: a Claude Code backend for managed patch-proposal workers.
  `lode_bounded_worker` prepare and start (CLI `worker-prepare`, `worker-start`)
  take runtime `claude` with an exact `claude-...` model. The worker is one
  tool-less one-shot run in the copied workspace, with the selected-only
  instruction scope and a fresh context (`native-prefix` stays Codex only). The
  installed Claude Code is accepted by the options its help shows; its identity
  is bound at preparation and a change before start is refused. A failed Claude
  job's status lists the provider's diagnostic codes.
- Changed: the runtime when the caller names none. Before, it was `codex`. Now
  it is the calling Host's runtime when Lode knows it, otherwise the runtime the
  model id belongs to. A Host and a model of different runtimes are refused,
  naming both; when nothing settles it, preparation is refused
  (`LOCAL_WORKER_RUNTIME_UNRESOLVED`).
- Claude Code is found on `PATH` first, when the first candidate there is safe
  to spawn directly; otherwise through `CLAUDE_CODE_EXECPATH` in Lode's own
  environment, with the same checks. Only the first `PATH` candidate is looked
  at. The plan records which source was used and why `PATH` was passed over, a
  refusal names both sources, and no tool input can set either.
- Login: only the login that the standalone Claude Code CLI keeps in its own
  profile works. A login of the desktop app or of the calling session does not
  carry over, and authentication or proxy environment variables are not passed
  on. A worker that finds no login ends failed, with a recorded receipt and a
  released lease; its status and the patch refusal say to log in and to prepare
  a new member with a new task key, since the failed member is not started
  again. That text appears when the provider says "Not logged in" (diagnostic
  `claude.not-logged-in`); a refusal worded differently still fails, without it.
- The provider keeps its own records in its profile. Lode and its tests neither
  copy nor edit that profile.
- Changed on Windows, correcting the rule stated under 0.3.0-beta.139 ("`EPERM`
  and `EBUSY` only when the folder is gone afterwards"): for the shared
  operational parent folders only (the per-Project folder and the root of
  `runtime-claude-proposals`, `runtime-fresh-proposals` and
  `runtime-execution-leases`, lease release included), and only past the
  folder-safety check, `EPERM` or `EBUSY` from listing or removing means that
  another worker is using the folder; it is left as it is, whether or not it
  exists afterwards. Before, a worker could lose its finished result when a
  sibling had re-created or was using the folder at that moment. A worker's own
  folders keep the strict rule. What this costs: a real permission failure when
  removing an empty shared parent is no longer reported on Windows (the empty
  folder stays and the next release tries again), and creating these folders
  waits up to 2 seconds before a Windows permission error is reported. The Codex
  backend's folder code goes through the same helper; its tests are unchanged.
- Changed on macOS: while a worker's operational folders are being created, an
  `EINVAL` from `mkdir` is retried the way `ENOENT` is on every system, within
  the same 2 seconds, and reported when they end. In CI, macOS answered `EINVAL`
  to that `mkdir` in the test where two workers of one Project create and remove
  their folders at the same moment; on Linux and Windows the same test passes
  with the existing rule. Removing folders is unchanged, and so are Linux and
  Windows. What this costs: a real `EINVAL` from `mkdir` on macOS is reported up
  to 2 seconds later.
- Verification: fixtures in CI, and one live run on 2026-12-02 on Windows with
  Claude Code 2.1.330 and `claude-haiku-4-5`: two starts one after the other,
  one through the CLI and one through stdio MCP; both completed with a receipt
  and a readable patch, and one patch was applied. The provider reported two
  turns per start and its records show one model response per start; this is
  read from the provider's records, not from network evidence. The supervisor
  was a local build. Not shown against the real provider: two workers at the
  same moment, rate limit, timeout, cancel, discovery on `PATH`, the Host-known
  step of the runtime rule, macOS and Linux.
- Limits: a Claude process that lingers after a complete result holds its lease
  until the job's timeout, and its proposal is not kept; detached start is
  Windows only, as for Codex; three plugins built into Claude Code load in the
  run.

## 0.3.0-beta.140 — publication tracked separately

- Changed: product graph version 4 reads names in scope. A bare name called
  inside a method is no longer taken as a member of its own class or object
  literal (`run()` in a method is the imported `run`, not the class's own), and
  a Python `import` or a `require` written inside a function is seen only in
  that function and the functions inside it. Wrong call edges go, some calls get
  their right target, and some become unresolved under the existing reasons.
  What you see after updating: every `graph.json` carries version 4. Against a
  baseline taken by an earlier version a build says "읽는 방식 바뀜", on every
  build until the baseline is taken again with `product-graph-baseline`. Reach
  that differs only in files whose text is unchanged is counted as the
  reading's ("읽는 방식이 달라져 닿는 범위가 달라진 기능"), not under 닿는 코드가
  바뀜 or 다시 볼 것, and unchanged source is not compared against that
  baseline. Confirmation records show "다른 방식으로 읽은 때 확인함" until they
  are confirmed again. The baseline stays until you take it again; records and
  documents are not rewritten.
- Added: the build and check output, `gaps --list startedDirectly` and the
  viewer list code files that carry a 실행 표시 (a sign that the file is started
  directly) and that no 기능 reaches. Each entry gives the file, its signs with
  their positions, and how many of today's unreached declarations a start at
  that file would reach; the heading gives the total, counted once where files
  overlap. The list is a report: it does not claim that a listed file is a 기능,
  nor that it is unused. Five signs for JavaScript, TypeScript and Python: the
  Python `__main__` guard, a top-level "this module is the program" comparison
  in JavaScript or TypeScript, a Python `__main__.py`, a first line that starts
  with `#!`, and a `package.json` script that names the file. A manifest
  command counts when it names the file, whatever the command does; words after
  `cd` or `pushd` are not read. A file or folder name by convention (`main.py`,
  `bin/`) is not a sign. Lode still runs nothing of the product.
- Added: an opt-in entry rule, `{ "종류": "cli", "판단": true, "실행 표시": true }`
  with an optional `폴더` list (kind `cli` or `tool`). Every file with a sign in
  those folders becomes one 기능, `<종류>:<path>`, with the whole file as its 처리
  코드. A file that is already a 기능's 처리 코드 gets no second 기능; an id that
  another rule already uses is listed as a rule issue and nothing is merged.
  Without the rule nothing becomes a 기능.
- Added: a list of 기능 whose pattern rules matched the same name in more than
  one file. Before, such matches became one 기능 without any notice.
- Added: resolved calls are counted per resolving rule (21 rules, each listed
  even at zero) next to the reasons for unresolved calls. Every resolved call
  counts under exactly one rule. No field is added to a call edge.
- Changed: "코드로 읽지 않은 파일" names code in languages Lode does not read
  apart from documents, images and data. It counts by a fixed list of
  extensions, so zero does not mean there is none.
- Compatibility: the new lists and counts live in `check.json` only. Apart from
  the version, `graph.json` is unchanged for a project without the two call
  shapes above and without the new rule. An older Lode reads a version 4 build,
  ignores the new lists, and refuses a rules file that has `실행 표시`.
- Limits, as before and now stated in the documents: several imports of one
  name in the same scope (a fallback in `try`/`except`) resolve to the last
  one; a Python import written in a class body is still seen by that class's
  methods. Not verified for this version: the viewer in a real browser.

## 0.3.0-beta.139 — publication tracked separately

- Fixed: releasing a worker's execution lease no longer fails when another
  worker of the same Project removes the shared, already empty parent folders
  at the same moment. Before, that worker's result was lost and the job read
  `incomplete`. The folder-safety check is unchanged. `ENOENT`, `ENOTEMPTY` and
  `EEXIST` count as a lost race on every operating system; `EPERM` and `EBUSY`
  only on Windows, and only when the folder is gone afterwards.
- Fixed: a Codex app-server run that finished is no longer failed because
  Lode's stop request reached a provider process that had already ended by
  itself. Before, when Lode had not seen the process end within a third of the
  termination grace after closing its input (333 ms by default, for example on
  a busy machine), it sent a stop and treated the close as unclean; for a worker
  proposal the finished proposal was discarded and the job read `failed`. The
  stop counts as "without effect" only when both hold: the observed close has
  exit code 0 and no signal, and the supervisor's own record says the provider
  exited with code 0. This applies to every use of that close: worker proposal
  runs (fresh and native prefix), the worker host connection, the host
  inventory check and the read-only probe. The `process-closed` journal event
  still shows that a stop was sent and when, and a new field says it had no
  effect. A provider that is still running at that moment is stopped and the
  run fails as before; no wait became longer, and every cleanup-uncertain
  condition is unchanged.
- Changed: the job owner no longer forces every chunk of provider output to
  disk as it arrives. Both output files are still forced to disk before the
  terminal record. This removes the known cause of a finished job reported as
  failed with "provider output remained open after exit; output is incomplete"
  when disk flushes were slow. The only difference: after a power loss or an
  operating-system crash while a job is still running, the output files may
  lack the most recent chunks. Such a job has no terminal record, and Lode never
  read its output in that state.
- Changed: tests that were skipped on every CI operating system now run. The
  worker tests behind a native fixture waited for a location under a name that
  neither `npm test` nor CI set; one test helper now reads every fixture
  location under both the `LODE_AGENT_` and the `HEAD_AGENT_` name, and the
  runner supplies the supervisor, file-effect, owner-crash and terminal-hold
  fixtures (the last two on Windows). The tests that had rotted while they
  never ran were repaired.
- Changed: CI runs `go mod verify`, `go vet ./...` and `go test ./...` on
  Windows and macOS as well, before the JavaScript suite. The Windows-only Go
  tests had never run, and no Go test had run on macOS. The Linux Go job prints
  every test.
- Changed: a skipped test must say why. Every skip carries a reason of a
  declared class (`other-os`, `filesystem`, `native-fixture`, `ci-step`,
  `no-source`, `opt-in`, `host-limit`), and a run fails on a skip without one,
  on a `todo` test, and on a `native-fixture` skip on Windows. A full `npm test`
  compares the skipped tests with `test/fixtures/skip-ledger.json` per operating
  system and prints the tests that moved; in CI a `host-limit` skip fails too.
- Changed: `npm test` runs the suite in a temporary profile (`HOME`,
  `USERPROFILE`, `APPDATA`, `LOCALAPPDATA`, the `XDG_*` folders,
  `CLAUDE_CONFIG_DIR`, `CODEX_HOME`) and does not pass on an inherited
  operational state root or a Claude session's messaging endpoint, so the
  result no longer depends on the caller's shell, and the suite is no longer
  handed the caller's running Claude session. Each test has a time limit (10
  minutes, `LODE_AGENT_TEST_TIMEOUT_MS` sets it) and a timed-out test fails
  with its name; every CI job has a time limit.
- Changed: `.gitignore` no longer ignores `test/` with a list of exceptions, so
  a new test file is tracked without `git add -f`. The 76 test files that
  formatting had never checked were formatted in one commit, listed in
  `.git-blame-ignore-revs`.
- Documented: `LODE_AGENT_OPERATIONAL_STATE_ROOT` does not move conversation
  tickets; they follow the home folder and use the operational root only when
  no home folder is set (`docs/runtime-adapters.md`).

## 0.3.0-beta.138 — publication tracked separately

- Fixed: capturing edits of published Markdown a second time broke every later
  World build. A page that did not change between two captures of the same
  document projection has the same candidate id in both sets; the temporal
  graph keeps one node for it, but its summary added up the sets' lengths, so
  `world-index`, `world-docs-review` and `world-docs-apply` all stopped with
  `TEMPORAL_SUMMARY_MISMATCH`, with or without a review. The summary now counts
  distinct document-change candidates. A World that could be built before has
  the same summary as before.
- Fixed: a Project left in "Canon applied, projection pending" by that failure
  completes with `world-docs-apply --review <id>` alone; no record file has to
  be moved. Review after several captures (accept-all, accept-selection, reject)
  and the status reads are covered by tests on the latest set.
- Changed: the refusal for an onboarding candidate set of a protocol the
  current Core does not read says so. It names the version found and the
  version read (`0.4.0`), and for an older one `docs/onboarding-migrator.md`;
  for a newer one it says a newer Lode reads it. A missing or malformed version
  is reported as the invalid field `protocol.version`. The plugin still neither
  ships nor runs the migrator. The reason code is unchanged
  (`INVALID_ONBOARDING_PROJECTION_CANDIDATE_SET`).
- Changed: `ONBOARDING_PRODUCT_CANON_CONFLICT` names the Canon entry (kind and
  key) and says that changing an existing entry goes through document change
  review (`world-docs-capture`, then `world-docs-review`), not through
  onboarding review. The onboarding skill and `docs/onboarding.md` say the same.

## 0.3.0-beta.137 — publication tracked separately

- Fixed: a Project whose folder was moved or copied was told to initialize.
  Conversation entry (`conversation-enter`, `lode_conversation_enter`) now
  names one next step, resume, at every depth of its result: no
  `initialize_core`, no `core-initialization` attention item, and the CLI text
  carries the sentence `status` prints. Operations called before that resume
  (`session-list`, `project-direction-read` and the rest) answer
  `PROJECT_RELOCATION_AVAILABLE` or `PROJECT_RELOCATION_PENDING` with the
  Project id, the recorded folder and the resume step, instead of `ENOENT` on a
  `.head\project.json` path. A folder with no Project answers
  `NOT_INITIALIZED` with a sentence, and a folder that does not exist answers
  `PROJECT_NOT_FOUND`.
- Fixed: a moved or copied Project with a managed file missing failed with a
  raw `ENOENT`, and conversation entry said `NOT_INITIALIZED`. `status`,
  `resume`, conversation entry and the session-start hook now answer
  `PROJECT_NOT_READY` naming the file, as the portability document says, for a
  missing file as well as a changed one. On a Project that was not moved,
  `resume` names the files that differ. Lode has no step that regenerates a
  missing or changed managed file; the refusal says so instead of suggesting a
  repair.
- Changed: refusals that carried only their reason code now say what is wrong
  and what to do. `PROJECT_RUNTIME_MISMATCH` has one wording everywhere (the
  recorded runtimes, the requested ones, and that the set of an existing
  Project cannot be changed). Text was added for the copy, relocation and
  line-ending-repair codes on the init, resume, status and conversation-entry
  paths and for twenty graph, product-graph, bundle and messaging codes a user
  is likely to meet. Code-only failure sites went from 964 to 879; the codes
  themselves and `--json` fields are unchanged.
- Changed: saving direction and work explains its refusals. A direction key
  that is not accepted is named together with the accepted keys (`goal`,
  `constraints`, `decisions`, `cancelledActions`); an update without the
  expected id is told apart from a real conflict and both give the current id;
  `lode_checkpoint_sync` without a basis id says where the id comes from; a
  Todo with a bad id, status or origin names the field and the accepted
  values; `lode_session` (`work_record`) names its `evidence` argument. The
  skill text now lists the Todo fields and tells `evidence` from
  `work_evidence`.
- Changed: CLI `resume` no longer creates a Project. On a folder that holds no
  Project it refuses, points to `init` and creates nothing. `init` and the MCP
  tool `lode_project_initialize_or_resume` still create one.
- Changed: an option a CLI command does not read, and an MCP argument outside
  the tool's schema, are refused with the name and, when one is close, the
  valid spelling (`CLI_UNKNOWN_OPTION`, `INVALID_TOOL_ARGUMENTS`). Before,
  they were dropped silently and the command ran without them. An argument
  that belongs inside a declared object is pointed there. The MCP metadata key
  `_meta` is ignored. The `session-continue` help no longer shows
  `--binding-env`, which nothing read.
- Changed: `project-direction-read`, `project-direction-update`,
  `session-create` and `checkpoint` print text without `--json` (what
  happened, the ids a person needs, the next step); `session-list` prints one
  line per Session. `--json` output is unchanged.
- Changed: init and resume say when they write or keep the project-root
  `.mcp.json` for the claude runtime, and the README lists the file.
- Documents: `status` is described as it prints (one line plus one per
  notice), and the trust check is written as
  `node <plugin-root>/scripts/lode.mjs doctor <project>` because a marketplace
  install has no `lode` launcher.

## 0.3.0-beta.136 — publication tracked separately

- Fixed: a product graph build of a large tree failed with the bare code
  `PRODUCT_GRAPH_SOURCE_TOO_LARGE`, because the source walk counted every
  file. The limit (50,000, a judgement) now counts the files Lode would read:
  code, UI-binding candidates and entry configuration. The walk has its own
  safety stop (2,000,000 entries). The failure text gives the numbers and the
  heaviest top-level folders.
- Changed: a folder that holds at least 2,000 files of which under 10% would
  be read (test code counts as code; both numbers are judgement) is taken as
  data and is left out of the build, whatever the size of the rest. Each such
  folder is reported in the limits block, `check.json`, `check.txt`, the query
  overview and `gaps`, with its file counts, the code and configuration files
  inside it that were therefore not read, and what it holds by kind (문서 /
  데이터 / 이미지 / 코드 / 그 밖, from file extensions only; nothing is
  opened). A new optional key `"포함"` beside `"제외"` in the table's `source`
  rule names folders that are never left out; `제외` still wins for the same
  path. Only a path a project rule names protects a folder; a configuration
  file a built-in rule would find by its name does not. A project that built
  before and has such a folder loses the code inside it from the graph once;
  the comparison names the folders on its own line ("읽는 범위가 달라짐") and
  counts nodes that come or go only for that reason there, not as 신규 or
  사라짐.
- Fixed: the UI-binding stage kept the text, a per-character mask and a masked
  copy of every candidate file until the stage ended, which exhausted memory
  on a tree with thousands of such files. A file's text, mask and view are
  now dropped when the file is done; results are the same.
- Added: Python calls through a module imported by name resolve
  (`from pkg import mod`, `from pkg import mod as x`, `from . import mod`,
  `from .sub import mod`, then `x.f()`, `x.Store()`, `v = x.Store()` followed
  by `v.add()`, `x.f` used as a value), and so do longer names that walk
  modules one segment at a time (`pkg.mod.f()`, `sub.mod.f()`). A declaration
  or re-export in the package wins over a module of the same name. An import
  with an alias inside a function resolves like one at module level. A name
  that can only be a submodule that was not read ends with the new reason
  "들여온 모듈이 읽은 파일에 없음" instead of "그 밖".
- Added: a method call on an instance attribute resolves —
  `self.attr.method()` in Python, `this.attr.method()` in JavaScript and
  TypeScript — when the class's own code says which class the attribute
  holds: every assignment constructs the same class, a declared type on the
  attribute, or an assignment from a parameter with a declared type. `None`,
  `null` and `undefined` assignments are skipped. The evidence must name one
  class and be complete: a construction followed by anything else, two
  classes, or an assignment the reader cannot classify leaves the call
  unresolved. Only assignments inside the class are seen; a declared base
  class or protocol is followed to its own method, not to implementations.
- Fixed: a callee that follows another expression (`obj.mod.f()`, a line that
  starts with `.mod.f(`) was resolved through an import named `mod`. It is a
  method call on a receiver of unknown type.
- Added: answers say where a call path was lost. A code node carries an
  optional `unresolvedCalls` field in `graph.json` (outside the content and
  reach hashes). `reach` and the 기능 node answer give the unresolved calls in
  the reached code that could be product code, in two kinds kept apart: calls
  by name, with the nodes that hold most, and method calls on a receiver of
  unknown type, by method name with the rarest in the build first (a name the
  product defines makes every call of that name on an unknown receiver count
  here, built-in types included). `tree` shows them under each code row. A
  declaration with no resolved caller says which unresolved calls may be it
  ("이 선언일 수 있는 못 푼 호출"); this is a possibility and creates no
  edge.
- Changed: product graph version 3. A comparison against a baseline of
  version 2 attributes reach differences in unchanged files to the reader,
  never to "닿는 코드가 바뀜" or "다시 볼 것". Confirmation records made under
  version 2 are shown as "다른 방식으로 읽은 때 확인함"; nothing is
  rewritten. Source analysis stays 0.3.4.
- Limits: on a very large tree the walk itself still takes its time before
  data folders are left out. Runnable scripts are not 기능 yet, so a project
  that is mostly scripts still shows most of its code as unreached.

## 0.3.0-beta.135 — publication tracked separately

- Fixed: the shared source scan took the first `{` after a JavaScript or
  TypeScript function's name as its body. A `{` in the parameter list (a
  default `= {}`, a destructured parameter) ended the function on its first
  line: the range was one line, the signature was cut there, and the calls in
  the real body belonged to no function. On Lode's own source this was 1,325
  of 5,065 function declarations. Source analysis 0.3.4 (JavaScript and the
  Go worker alike) closes the parameter list by its matching bracket and
  takes the `{` after it. A TypeScript return type is read past its type
  literals, conditional types and `import("…")` types; a declaration without
  a body (an overload, `declare function`) is one statement and no longer
  borrows a later `{`. Arrow bindings are read with nested parentheses in
  their parameters, a type annotation on the binding and a return type. A
  method whose return type holds a type literal is a method with its real
  body. A call in a ternary (`cond ? pick(a) : other`) that 0.3.3 could
  mistake for a method definition is a call.
- Changed: because bodies are now read, a function nested in a function that
  used to be misread gets its container's name in front
  (`file#inner` becomes `file#outer.inner`), signatures are whole, and more
  calls have a caller. This reaches everything built on the scan:
  - Stored repository scans written by 0.3.3 are still read and are scanned
    again; nothing is migrated in place.
  - World model: some Symbol identities change with the next scan. An
    approved feature mapping or impact whose endpoint is gone is kept and
    reported as `stale-endpoint` with its endpoint `missing`; proposals and
    candidate sets taken before the update are refused as drifted, as after
    any source change.
  - Context source delta: an edit inside the body of such a function is now
    attributed to that function.
  - Product graph: reach grows. On Lode's own source the declarations no 기능
    reaches go from 5,897 to 1,576 and the files where nothing is reached from
    285 to 104. A 기능 that enters through a shared dispatcher now reaches what
    the dispatcher calls, so reach per 기능 is much larger than before where
    the rules cannot tell the handlers apart.
- Added: the first product graph build after the update, compared with a
  baseline taken by the old reading, tells apart what only the reading
  changed. Renamed code is counted in its own line ("읽는 방식이 달라져 이름이
  바뀐 코드 N개": same file, same first line, same last name) and is neither
  신규 nor 사라짐; `changes.readerChanged.renamed` holds the pairs. Code the
  new reading finds in a file whose text is the baseline's is counted with
  "읽는 방식이 달라져 새로 생긴 노드", which now names only the node types that
  really have such a node. As before, 기능 whose reach differs only by the
  reading stay out of "닿는 코드가 바뀜" and "다시 볼 것".
- Added: a rule (`입구`, `대상`, `선언`) or a 화면→코드 row that names code by
  an ID that no longer exists is never resolved silently. Its issue line now
  also names the declarations in that file with the same last name
  ("같은 이름의 선언: … — 이름이 바뀌었을 수 있음"). Lode cannot tell a renamed
  function from a mistyped ID, so it is stated as a possibility.
- Added: a 화면→코드 row edited to the new ID has no confirmation record under
  its key. When exactly one record of the old reading names, for the same
  document and screen, an ID that no longer exists in the same file with the
  same last name, the row shows as "다른 방식으로 읽은 때 확인함" with the old
  ID and a note that it was matched by name (`matchedByName`). With several
  such records it stays "확인한 적 없음" and lists them (`renamedCandidates`).
  A match by name never counts as confirmed, and nothing is written.
- Added: the limits block states how function ranges are read and counts the
  declarations whose parameter list does not close, which keep the old
  reading. The line appears with zero as well.
- Changed: Lode's own rule fixture names the real dispatcher alone as 입구
  (`dispatch`, `runCommand`); the extra entries were a workaround for the
  misread ranges.

## 0.3.0-beta.134 — publication tracked separately

- Changed: the product graph reads code in more ways, so its reader version
  goes from 1 to 2. The first build after the update compares against a
  baseline taken by the old reader. That build tells apart what only the
  reading changed: such 기능 are counted in one line ("읽는 방식이 달라져 닿는
  범위가 달라진 기능 N개") and stay out of "닿는 코드가 바뀜" and "다시 볼 것";
  nodes of the new types are counted as "읽는 방식이 달라져 새로 생긴 노드", not
  as new. A 기능 that reaches code in a file that really changed is listed as
  before. Confirmation records taken under the old reader read "다른 방식으로
  읽은 때 확인함", as before. Take a new baseline with `product-graph-baseline`
  when you have looked at the result. 0.3.0-beta.133 does not read a baseline
  written by this version when it holds the new reach data; it says so and
  leaves the file alone.
- Added: entry code (`입구`). A rule in `호출 방식 표.json` may name code every
  기능 of that rule passes through before its handler (a dispatcher, a request
  loop). `기능→코드` edges carry a role, `처리` or `입구`; reach starts from
  both. From 입구 the walk does not enter a node that is another 기능's 처리
  코드, so a shared dispatcher does not make every 기능 reach every handler;
  each stop is counted and named in the answer. Adding 입구 to a rule changes
  the stated content of its 기능, so they show as 변경 once.
- Added: two more reference kinds that reach follows.
  - `framework-invoked`: a string that ends with the path of exactly one code
    file and is handed to a call that runs or loads it (a dynamic import, a
    process start, a worker, a call that also passes the language's own
    executable), and a JavaScript or TypeScript `import "<relative path>"`
    without bindings. Every site is listed under "경로로 실행으로 읽은 곳".
  - `callback` for a function or class used as a value (passed, stored, given
    as a default), resolved by the rules calls use. A name held in a parameter
    or local is not resolved.
- Added: connections written by hand, for what no scan sees. `"손으로 적는
  연결"` in `호출 방식 표.json` takes judged rules: a `framework-invoked`
  reference from the code line that holds a given text to named code, or a
  `경계` (boundary) reach does not cross. A rule whose text, file or target is
  no longer there is listed as "규칙이 낡음"; it never fails a build.
- Added: `"분기": true` on a pattern rule. 기능 that share one function and
  differ by a branch each pass only the function's lines outside the other
  기능's branch blocks.
- Added: 데이터, 외부 연결 and DB nodes.
  - Environment reads and writes give `data:env:<NAME>`.
  - Calls on outside modules (file system, network, child processes and the
    like) are facts; they become edges only where a judged `"바깥"` rule names
    what is on the other side (`data:<이름>`, `ext:<이름>`). Unnamed calls are
    counted by module and file; nothing is guessed.
  - `CREATE TABLE` in a code string or a `.sql` file gives `db:<table>` and its
    columns. SQL gives a read or a write only where the table stands in the
    verb's own position; every SQL site is listed, also when its table is not
    known.
- Added: run records (`실행 기록/`). Lode still runs nothing. A project hands
  Lode what it ran and what came back with `product-graph-runs-add` (MCP:
  `lode_product_graph` action `runs_add`); Lode stores it with the 기능's
  content and reach hashes, so a run made on older code is never evidence for
  today's code. The output text is stored as given and travels with a portable
  export; Lode does not inspect it for secrets.
- Added: the machine finds `기능→화면요소` edges from evidence. A phrase quoted
  with backticks in a 화면요소 row is looked for in the output of current runs
  and in code strings; an edge states its evidence ("실행 R…", "코드
  file:line", "문서") wherever it is shown, and a machine-found edge says it
  was found by the machine. These edges are evidence, not approval: they change
  no document, approval or confirmation record. A wrong one is removed with a
  judged `"빼는 연결"` rule. New lists: "문서에만 있음", "실행·코드에만 있음",
  "이어지지 않은 화면요소".
- Added: `product-graph-coverage <project> --feature <기능> --v8 <folder>` (MCP
  action `coverage`), read-only. It compares one 기능's reach with a V8
  coverage folder the project made (`NODE_V8_COVERAGE`) and lists what ran
  outside the reach and what the reach says that did not run. Nothing is
  stored.
- Added: `product-graph-sample` (MCP action `sample`), a seeded, read-only
  sample of edges for a person to check against the source, and two query
  questions: `tree <기능>` (one indented tree per role, with what each code
  reads and writes) and `user <유저 활동>` (the steps with their 화면요소, 기능
  and handlers).
- Not seen, as before: there is still no syntax tree and no type information;
  injection, decorators and routes by file name are not read; 계측 이벤트,
  navigate and C4 grouping are not extracted.

## 0.3.0-beta.133 — publication tracked separately

- Added: `lode_tools_read_chain` (CLI: `tools-read-chain <project> --input
  chain.json`), a declarative list of read-only calls run inside the server, so
  several product graph or project graph questions cost one call and only the
  rows asked for come back.
  - Steps: `read` (one call, optionally following the tool's own pages),
    `each` with `read` (one call per earlier row), `where`, `pick`, `sort`,
    `limit`, `unique`, `count`. No expressions, no code, nothing stored.
  - Inner calls can be `lode_product_graph_query` (also as `lode_product_graph`
    with action `query`) and `lode_project_graph` only. Every other tool, every
    write and every router is refused before any call. Each inner call takes
    the `lode_tools_read` route with the caller's own checks, and a chain
    changes nothing a later call may do or is given.
  - The answer counts what it holds (`total`, `returned`, `cut`, and `notSeen`
    for pages, items and calls that were not reached) and lists in
    `knownMissing` every reason something is known to be missing, including
    what the tool itself said (a list cut in the text, a check that was not
    made, a comparison that does not exist). An empty `knownMissing` means
    nothing Lode can detect was missing; it does not prove completeness.
  - A chain never returns rows from two product graph builds: every query
    answer carries `buildSha256`, and a rebuild or a baseline move between two
    inner calls stops the chain with `CHAIN_BUILD_CHANGED` and no rows. This is
    detected after the call, not prevented.
  - Bounds: 12 steps, 40 inner calls, 20 calls of one `each`, 10 pages of one
    `read`, answers from 4 KiB to 64 KiB (16 KiB by default). The answer as
    sent is never over `max_bytes`.
- Changed: product graph answers over MCP are smaller and carry data next to
  their text. Text answers, `graph.json`, `check.json` and `check.txt` are
  unchanged.
  - The structured part of an answer no longer repeats the whole text when its
    rows, header and title give it back exactly; the content text still has
    it.
  - Rows that stand for a node carry `nodeType`, `changedSinceBaseline` and,
    from the four lists the build keeps, `confirmation`. The answer says
    whether the build holds a baseline comparison and a confirmation
    comparison, also when only the first confirmation records were read
    (`partial`) or the baseline was moved after the build (`baseline-moved`),
    so an absent field is not read as "current".
  - Where the text says rows were cut, a list was shortened, or something was
    not checked, compared or read, the row or the answer carries a structured
    mark (`missing`, `continues`). A row a later page repeats from an earlier
    page carries `repeats`, so following pages gives the rows one large call
    gives.
  - `lode_tools_discover` by exact name returns a `resultShape` for
    `lode_product_graph_query` and `lode_project_graph`.
- Fixed: a `down` or `up` answer that reached the 2000-row bound exactly at the
  end of a sub-list ended without saying rows were hidden. It now ends with a
  line saying so.

## 0.3.0-beta.132 — publication tracked separately

- Added: confirmation records for the product graph (확인 기록), which say what
  was actually checked against the code, apart from the baseline.
  - `product-graph-confirm` (MCP: `lode_product_graph` action `confirm`)
    records an agent's check of 뜻 lines or of a document's code-linked rows
    as `agent-checked`; `product-graph-approve` also records the code the
    approved document described as `user-approved`. A record is written once
    under `.lode/context/product-graph/확인/`, is never rewritten or removed
    by Lode, travels with export, import and folder copies like approval
    records, and grants nothing.
  - The build adds a 확인 기록 block after the comparison with the baseline:
    확인한 적 없음, 확인 뒤 코드가 바뀜 (with the nodes and who checked when),
    확인 뒤 글이 바뀜, 다른 방식으로 읽은 때 확인함. Moving the baseline does not
    clear it. `product-graph-query changes --list <status>` pages each list,
    and the Gaps view shows the block.
  - A new record names the records it replaces for its items, so the record
    a confirm or an approval just wrote is the one that counts whatever the
    clocks say. A confirm or approval whose items are already current writes
    nothing and says so.
  - A 기능 line carries a `{뜻: …}` mark only when a check exists and no longer
    holds. With no record, every existing answer is unchanged.
  - Nothing in `확인/` can stop a build, a check, a query, a baseline move or
    an approval: an oversized, unreadable, surplus or non-verifying record is
    an issue that names it and excuses nothing. More than 2000 records are
    read in file-name order up to 2000, and the output says so. Export,
    import, folder-copy adoption and GC still refuse such a store.
  - A query reads no record body (2000 records: about 0.1 s per query). A
    record changed in place without a size change is noticed at the next
    build.
- Added: the Status view shows multi-line reasons, Session purposes, pending
  work and unknowns as headings, lists, code blocks and paragraphs (inline
  Markdown stays as written), opens referred files in a reader with line
  numbers, 80 lines a page, and shows control characters and bidirectional
  marks as `\uXXXX`.
- Fixed: approving a document when the `승인` folder name is stored decomposed
  (as macOS stores it) no longer creates a second folder.
- Fixed: lock cleanup failures (follow-up to 0.3.0-beta.131).
  - When the cleanup of the snapshot reference admission lock failed before
    the caller's operation ran, the caller was told the operation had
    returned and must not be repeated. It is now told the operation did not
    run and is safe to retry, and its registration is withdrawn.
  - A lock entry left by a failed cleanup was held until the process ended.
    The process that made it now removes it at its next attempt on that lock
    (and after 1 and 10 seconds); a retained entry never counts as the
    operation still running.
  - A mail pick-up (prompt or Stop Hook, the OpenCode plugin) whose claim
    step completed but whose lock removal failed hands the claimed mail over
    instead of dropping it; it counts as handed over only after that was
    recorded, so nothing is handed over twice.
  - A snapshot GC attempt or a participant registration left by such a
    failure is cleared by the same process at its next admission or at exit,
    instead of making every later GC yield.

## 0.3.0-beta.131 — publication tracked separately

- Fixed: a lock entry that cannot be removed no longer replaces what the
  operation did.
  - The local lock coordinators keep the operation's own result or its own
    thrown value (frozen errors and non-error throws included). When the
    entry cannot be removed after three attempts (pauses of 10 and 30 ms),
    a completed operation fails with `LOCAL_MUTATION_CLEANUP_FAILED`, which
    says not to repeat it. An empty lock folder left after the entry is
    gone (`EPERM`, `EACCES` or `EBUSY`) is not a failure.
  - Conversation send answers such a failure from the mailbox instead of a
    bare file-system error: `delivered`/`sent` only when the archive holds
    exactly one record handed over under this send's claim and attempt;
    `queued` when the message is back in the queue (a claim never offered
    to the Host is put back when the lock can be taken); otherwise
    `unknown` with the message ID. Nothing is ever handed over again.
  - Before the message is written, the send fails with the step's own error,
    or `CONVERSATION_NOT_SENT` when the step completed; nothing was sent and
    sending again is safe.
  - The pass that hands older queued mail over first stops at such a
    failure and reports it in `earlier`; the new message is not handed over
    in that send.

## 0.3.0-beta.130 — publication tracked separately

- Added: the product graph query finds by relevance, shows what changed in
  the text, and previews a proposal.
  - `find` ranks by matching words (BM25) and still puts exact ID and path
    matches first; everything the old substring search found is still found.
    New filters: `--node-types`, `--related-to <ID>`, `--edge-types`,
    `--basis-states`. Each hit shows the words that matched and the recorded
    edges next to it. The score is lexical: it is not approval, currency or
    cause. The page's search runs when typing pauses.
  - `changes --list content` shows the text before and after for the nodes
    that changed since the baseline. The "before" text is kept at baseline
    time in `build/baseline-content.json`: generated, local, git-ignored, at
    most 2 MiB, whole contents only (up to 16 KiB each) so every text shown
    is checked against the baseline's content hash. It is bound to its
    baseline: after a baseline move the question refuses until the next
    build, and a build writes the file again when it is missing or belongs
    to another baseline.
  - That text goes nowhere else. `check.json`, `check.txt`, the build and
    check replies and the exported Graph Explorer file hold none of it; they
    say how many nodes changed in content and how to ask.
  - `impact` compares three existing builds, read-only: where a proposal
    started, the current state, and the proposal applied to its start. It
    tells equal edits from divergent ones, reports delete-versus-update
    conflicts and references left to deleted UI or code, and says whether
    its basis is verified or partial. No conflict is not approval, and a
    static preview is not runtime evidence.
  - A printed next-page hint repeats the whole question with its filters,
    build folders and a hash of what the page was answered from; a later
    page is refused when that changed (`PRODUCT_GRAPH_QUERY_BASIS_CHANGED`).
    Replies carry the same as arguments in CLI names and, for a Project, in
    MCP names. A content page holds whole items only and the next page
    starts at the first one left out.
- Limits: search is by words, not by meaning; nothing is executed. Builds
  write two more generated files (`baseline-content.json`,
  `build-context.json`) and take about a tenth longer on Lode itself (5.3 s
  against 4.9 s). A baseline taken by an earlier version has no "before"
  text for nodes that already changed; move the baseline to keep it from
  then on, and a baseline read by another analysis version says so. A
  "verified" impact preview needs the three builds made in the same Project,
  which means building at the proposal's starting commit and with the
  proposal applied; the docs give the steps. The persistent parse cache the
  original proposal contained is not included: a cached build could keep a
  call edge a full build drops.

## 0.3.0-beta.129 — publication tracked separately

- Added: snapshot retention for storage GC, off unless you turn it on.
  - With no policy, `storage-gc` keeps exactly what it kept before: every
    World that refresh history names stays. Nothing changes for a project
    that sets nothing.
  - A policy file `<store>/refresh/snapshot-retention.json`
    (`schemaVersion`, `keepCount`, `keepDays`) or `--keep-count` /
    `--keep-days` for one run turns it on. Refresh history then stops
    pinning old Worlds, and a window keeps the newest `keepCount` Worlds by
    write time and everything newer than `keepDays`, whichever keeps more.
    A value that is not a usable number is a usage error; a policy file that
    cannot be used keeps everything and the output says the file is
    unusable.
  - Always kept, window or not: the current World and Graph, the World the
    pointer names as previous, the Worlds of the current refresh receipt,
    every snapshot a Capsule, ChangeSet, lineage record, checkpoint, Session
    record, knowledge decision or product-graph document names, including
    the parents such a record lists, anything named only by a hash, and any
    snapshot without a trustworthy write time (the Git object store).
  - The dry run reports what the apply would delete, under which rule, and
    which checks only the apply makes. The output says whether retention is
    off, from the project file or from this run's options.
  - A windowed apply writes a release record before it deletes anything:
    `<store>/refresh/retention-releases/retention-release-<id>.json` with
    the policy in force, the time, and the released World and Graph ids and
    hashes. Records are never rewritten or reclaimed, and a default apply or
    a dry run writes none.
  - A record that names a snapshot retention released is reported as
    "released by retention on <date>" and does not block storage GC,
    whether it is old refresh history or a record written later. A snapshot
    that is gone and that no valid release record names is still reported as
    missing, and so is the current World whatever a record says. A release
    record that cannot be read excuses nothing and is named in the output.
  - Reading an old refresh receipt whose World was released answers
    `WORLD_MODEL_SNAPSHOT_RELEASED` with the date instead of "missing".
- Limits: the release records live under `refresh/` next to the two
  rebuildable caches; the caches may be deleted, the records may not
  (without them old history looks damaged again, nothing else). An older
  Lode does not know the records and reports released history as missing. A
  copied project folder carries the policy file and the records; its write
  times are the copy's, so the window there is ordered by copy time until
  new Worlds are written. "Newest" is by the snapshot file's first write. A
  moved or re-published World keeps its old time. Not included from the
  original proposal: retention by default, a new chunked write format, and
  predicted revision parents; the first two would change what is stored or
  deleted without anyone choosing it, the third was not proven equal.
  macOS and Linux behaviour is covered by CI only.

## 0.3.0-beta.128 — publication tracked separately

- Fixed: a store whose pointer was written before `minimumReader` existed
  (the beta.80 shape: a layout this reader understands, no `minimumReader`
  or `writer`) is read again instead of `STORAGE_VERSION_MISMATCH`. Refresh
  records `minimumReader` and `writer` on the pointer only, under its writer
  lease, and keeps the World pointer's link to the Graph pointer in step.
  Storage GC reads such a pointer and leaves it as it is. Snapshot files,
  record ids, hashes and source text are not rewritten. The first refresh
  of such a store answers from a shorter comparison (sources, git head,
  product canon) and does not rebuild; the next one compares everything. An
  explicit null, an unusable or a higher `minimumReader` is still a
  mismatch, and the message says it is a version mismatch and not corrupted
  storage, also for a downgrade, and how to recover. Tested against a store
  written by the beta.80 commit.
- Fixed: snapshot GC no longer gives up when walking a large store takes
  more than 30 seconds in total. Each plain Git command keeps its own limit;
  the pack step has none and stops on cancellation. macOS APFS and HFS
  volumes qualify for collection; FAT, network and unknown volumes stay
  preserved. A dry run says when it did not open the typed backends, and it
  still reports a retained World or Graph snapshot that is neither a file
  nor a ref of the Git store. A watcher probe file left behind is not in
  its way.
- Changed: refresh does less for inputs that did not change.
  - When everything a refresh reads is as the published World recorded it,
    refresh answers `unchanged` without rebuilding the World and Graph and
    without writing a snapshot. After an edit, an untouched file keeps its
    verified digest and analysis and is not read again.
  - A file counts as untouched only by a stat (size, modification and change
    time, inode, device) taken before the read that produced its digest and
    confirmed after it. A file saved while a refresh runs is read again by
    the next refresh. A modification time without a sub-second part is not
    trusted until two seconds have passed.
  - The other inputs are recorded as they were before the scan and the build
    read anything: the project store outside snapshots, the local git head
    and refs (also in a linked worktree), the files of the snapshot stores,
    the number of files the scan skips per reason, the selected Session, and
    the analysis and plugin versions. A record saved or a commit made while
    a refresh runs, a new binary or over-size file, a lost snapshot file or
    a plugin upgrade each send the next refresh down the full path.
  - A full refresh that finds nothing changed renews that record. A build
    given its own store, projection, history, runtime state, scan or
    in-memory projection writes none and always takes the full path.
  - A refresh that would publish a World other than the previewed one is
    still refused before any pointer moves (`REFRESH_PREVIEW_DRIFT`).
- Fixed: the filesystem refresh watcher reports `ready` once the operating
  system has delivered an event for its own probe file, because macOS drops
  changes made before the stream listens. The probe has a bounded number of
  attempts and reports `not-armed` when no event arrives.
- Changed: a worker job file whose timestamps move while it is read is
  accepted only when a second read gives the same bytes and the timestamps
  have stopped moving. Changed bytes are still a conflict.
- Limits: the two files under `refresh/` are caches. Deleting them costs one
  full refresh and nothing else. A real edit still builds and stores a new
  snapshot. An unchanged answer now also stats every file of the snapshot
  stores, which costs more on a large store than the first measurements of
  this change. macOS and Linux behaviour is covered by CI only. Several
  states of this change before merge answered `unchanged` for a changed
  input (a file saved during a refresh, a commit in a linked worktree, a
  record saved during a build); they were found in review and fixed.

## 0.3.0-beta.127 — publication tracked separately

- Added: the Graph Explorer opens on where the work stands, shows the
  product graph, and an agent can ask the product graph.
  - One exported file, four views. Status comes first: what the project is
    for (marked as set by the user), Sessions with something to look at
    first, and pending work and unknowns collected across Sessions. Then the
    product graph, its gaps, and the existing map, unchanged, behind its tab
    and a link.
  - Pending work is shown as finished only when a later record of the same
    Session says so for the same item. A Session that ended, a later record
    with nothing pending, or a pass never closes it. A cancelled item has
    its own state. A record whose text arrived only in part says so.
  - The product graph is an indented tree walked one step at a time with
    the path shown: 유저 활동 → 화면요소 → 기능 → 코드 with documents, 기능 by
    kind without them. Estimates are marked on every node and edge they
    touch and never look approved. With no build the view says "없음, 빌드
    필요" and shows no sample.
  - The gaps view shows what `check.txt` says, in its order and numbers.
    "검사 못 함" never looks like "0건".
  - New options: `--view status|product|gaps|map` and `--lang en|ko`
    (default `en`). The product graph words are shown as they are in both
    languages; the map view stays English. A plain click now selects one
    record, Ctrl/Cmd or Shift adds. Light and dark follow the device.
  - `product-graph-query` (CLI) and `lode_product_graph_query` (through
    `lode_tools_call`) answer from the existing build without building:
    overview, one node, one step down or up, the code a 기능, 화면요소, 유저
    활동 or 화면 reaches or the 기능 that reach a file, find, gaps, and
    changes. Every answer starts with whether the build is still the source
    as it is now, how much of the calls resolved, and what changed since the
    baseline. Output is paged and says how much remains. The text is also
    the text board of the page.
- Added: the product graph build compares with a baseline instead of only
  replacing its output.
  - Every node carries a content hash (a declaration by the text of its
    lines, a 기능 by its kind, handling and handlers plus a second hash over
    all code it reaches). Hashes are attributes; IDs do not change. Line
    endings and moving a declaration inside its file change no hash.
  - `build/baseline.json` is taken by the first build. Later builds compare
    with it and do not move it, so building again keeps showing everything
    that changed. Only `product-graph-baseline` moves it; it refuses a build
    that is not the current source and says what the move drops.
  - The comparison uses the original's four words per node, 변화 없음 / 변경
    / 신규 / 사라짐, adds 닿는 코드가 바뀜 for a 기능 whose reached code
    changed, pairs a vanished and a new node with the same content as
    "옮겨졌을 수 있음", and names a changed rules file or reader first.
  - "다시 볼 것" lists the 뜻 lines and document rows that hang on what
    changed. It reports only: no document, 뜻 line or approval is changed,
    and an approved document keeps its approval with a mark.
  - The build still reads all source every time. What is new is the
    comparison, its result and the baseline. All new values live in the
    generated `build/` folder; builds made by 0.3.0-beta.124–126 stay
    readable, and an unknown build shape is answered with
    `PRODUCT_GRAPH_BUILD_UNREADABLE`.
- Limits: a moved or renamed file is 사라짐 plus 신규 with a hint, not one
  identity. A 뜻 line or an approval does not record what it was written
  from, so "look again" is relative to the baseline. A newly added non-code
  entry file is not seen as a stale build until the next build. On Lode
  itself the build takes about 5 seconds and the baseline is 1.7 MB; the
  exported file grows by the size of the product graph (the author measured
  20.7 MB to 23.1 MB). Not checked with a screen reader, and the light
  theme was checked by token contrast, not by eye.

## 0.3.0-beta.126 — publication tracked separately

- Changed: the product graph says what a call is, and resolves the calls a
  scan can resolve without type information. The source scan it shares
  with the World model and the project graph reads imports and members it
  missed before.
  - Imports are read whatever their layout. A JavaScript `import { … }`
    list spread over several lines was not read as bindings at all, and
    neither was a Python `from x import ( … )` list or a backslash
    continuation. On Lode itself that was about 1,500 import names.
  - Members are declarations: methods of a JavaScript or TypeScript class
    (including static, async, generator, getter, setter and `#private`),
    class fields that hold a function, classes written as expressions, an
    anonymous default class, and the function members of an object
    literal bound to a module-level name. A method definition is no longer
    counted as a call, and neither is a TypeScript signature without a
    body.
  - Calls resolved from the text alone: `this.x()` and `self.x()` inside
    the class, a static method on the class, a member of a module-level
    object, and `v.x()` where `v` is a constant created once by `new C()`.
    `new C()` reaches the class and its constructor. A name hidden by a
    parameter or a local variable is not resolved, inheritance is not
    followed, and nothing is resolved because a method name happens to be
    unique.
  - A module-level value that is called, such as
    `const fail = failWith("X")`, is a 코드 node of kind 값, and it refers
    to the calls in its initialiser.
  - Re-exports are followed to the declaration: `export { a, b as c }
    from`, `export * from`, `export { default } from`, and an export list
    that names an import.
  - Calls that cannot be product code are counted apart: members of
    built-in namespaces (`JSON.x`), built-in functions and constructors
    (`String`, `new Map`), and method names that nothing in the product
    defines. The names are a table per language that a project rule can
    extend. A call is counted as built-in only when no spelling in the
    product could define that member; otherwise it stays under "받는 쪽
    타입을 모름".
  - A call to a function held in a parameter or a local variable has a
    reason of its own, and so does a member that may be inherited.
  - The limits block gives three numbers: all calls; calls that cannot be
    product code and calls into modules outside the product; and how many
    of the calls that can be product code resolved. On Lode itself: 65,108
    calls, 20,196 that cannot be product code, 5,753 into outside modules,
    and 27,689 of the remaining 39,159 resolved. Before, the text said
    21,963 of 62,294.
  - With `"처리 코드": "항목"`, the call that performs a registration
    (`registry.register("x", run)`) is not read as the handler; its
    arguments are.
  - The Go worker's copy of the scan has the same import and member rules.
    Source analysis version 0.3.3: stored scans of earlier versions stay
    readable and are analysed again, so the next World build scans every
    file once. No stored format changes.
- Limits: there is still no type information, so 10,413 calls on Lode stay
  under "받는 쪽 타입을 모름" because their method name also exists in the
  product. Not read: members of nested or unbound object literals,
  computed and quoted member names, names created at run time, and a
  TypeScript call with explicit type arguments. Three rare inputs give
  different results in the Go and JavaScript scans and are listed in the
  pull request: a file with more than 10,000 declarations, two same-named
  members on one line, and nested declarations on one line. The shared
  scan takes about 1.5 times as long as before on Lode's repository and
  the product graph build about 1.4 times. Measured on Lode and on
  synthetic class-based code only, not on a real class-based product.

## 0.3.0-beta.125 — publication tracked separately

- Fix: the source scan no longer loses declarations and calls after text it
  misread. It is the scan behind the World model, the project graph and the
  product graph's 코드 layer.
  - Before, a template literal inside another template's `${…}`, or a
    regular expression containing a quote or a backtick, flipped the scan's
    idea of what is a string. Everything up to the next matching quote,
    sometimes hundreds of lines, was skipped. In Lode's own `scripts/`, 207
    of 3,619 top-level functions were not found, in 27 files; now 6 are not,
    and those 6 really are inside strings.
  - JavaScript and TypeScript are now read by one lexer that follows nested
    `${…}`, regular-expression literals and comments. The product graph
    already used it, so the two no longer disagree. Code inside a
    template's `${…}` is read as code. Python is read as before.
  - Generator declarations (`function* name`) are found.
  - Text inside a string, a regular expression or a template that only
    looked like a declaration is no longer reported as one.
  - When the lexer cannot trust its reading of a file (the file ends inside
    a template, a block comment or `${…}`), a character counts as code if
    either the lexer or the earlier quote scan says so, so the rest of the
    file is not dropped.
  - The Go worker's copy of the scan has the same change, and the shared
    corpus has a parity file with CRLF line ends, a non-BMP character and a
    no-break space.
  - Source analysis version 0.3.2. Stored scans of 0.3.1 stay readable and
    are analysed again instead of being reused, so the next World build
    scans every file once. No stored format changes.
- Fix (product graph, since 0.3.0-beta.124): with `"처리 코드": "항목"`, a
  table row containing a template literal with `${…}` made every 기능 of
  that table take the handlers of the whole table. The `${` that opens a
  template expression is no longer counted as a bracket.
- Limits: scanning Lode's own repository takes about 1.2 times as long as
  before. A file read with reduced confidence is listed by the product
  graph but is not marked in the World model's stored scan. On Lode itself
  the product graph now resolves 21,963 of 62,294 calls. The Go change was
  not compiled or run locally; CI builds and tests it and compares its
  output with the JavaScript scan.

## 0.3.0-beta.124 — publication tracked separately

- New: 제품 그래프 (product graph), a second description of a product next to
  the existing Product Model, which is unchanged. It starts from the
  product's user and goes down to the code: 제품코어 → 유저 활동 → 화면 →
  기능 → 코드. Definitions are in `docs/product-graph.md`, use in
  `docs/product-graph-usage.md`.
  - Store: `.lode/context/product-graph/` holds the documents people write
    (제품 정의서, 유저 저니맵, 화면설계서, 유저플로우 기획서, `정책.md`,
    `기능 뜻.md`, `호출 방식 표.json`) and approval records under `승인/`.
    Generated output goes to `build/` and is rebuilt, never carried.
  - 기능 and 코드 are read from the code by script. A 기능 is one entry
    point: a hook, a command, an MCP tool, a CLI command, or a place where
    a UI wires a user's signal to code. UI toolkits are entries of one
    pattern table, so a project adds a toolkit, a tool table or a command
    table with a rule and no change to Lode's code.
  - A tool or CLI rule can take a 기능's 처리 코드 from its own table row
    (`"처리 코드": "항목"`): a function named as a value, a call inside an
    inline function, or a member taken from a dynamic import with a literal
    path. That form of dynamic import is now followed everywhere calls are
    read.
  - The user-side nodes come only from documents. A document counts as 승인
    only while an approval record exists for its current text; a document
    changed after approval is shown as 승인 뒤 바뀜 and is not used as
    approved. The approval digest is taken over the text (one leading BOM
    dropped, line endings as LF, NFC), so another machine's line endings do
    not drop approvals; any visible change does. An approval record is the
    record of the user's word, not a security boundary.
  - `product-graph-check` prints the six consistency checks. Each ends in
    findings, `0건`, or `검사 못 함: <이유>`; a check that could not run
    never prints `0건`. With inputs missing, a short guide says what to
    write and what each input unlocks.
  - Build and check start with one block that says what the graph cannot
    answer: how the code was read, how many calls were resolved, what is
    not extracted, and how many documents are approved. They also list the
    code no 기능 reaches, unresolved calls by reason, 기능 whose 처리 코드
    was not found (with the reason), and wiring that was not taken as a
    기능.
  - Node IDs are name structure and never contain a line number. A build
    never rewrites `기능 뜻.md` or `정책.md`; a line whose 기능 disappeared
    is listed, not removed. Two builds of the same input are byte-identical.
  - Commands: `product-graph-build`, `product-graph-check`,
    `product-graph-approve`; through MCP, the grouped tool
    `lode_product_graph` via `lode_tools_call`. Build and check also work
    on a folder that is not a Lode project and then write only to the given
    output folder.
  - Portable export, import and folder-copy adoption say what they carried
    of this folder and name what they left out. Snapshot GC keeps files it
    does not recognise in this folder and names them; a broken approval
    record or a link there still stops the collection.
- Limits: the code is read by a regex scan with no syntax tree and no type
  information. On Lode itself 19,530 of 55,626 calls resolve to one
  declaration, and the list of unreached code is bounded by that. 데이터,
  외부 연결, DB, 계측 이벤트, navigate and the C4 grouping are not
  extracted. The Graph Explorer does not show this graph yet. JS/TS
  decorators above class methods are not read. The source scan shared with
  the World model misses some declarations after a nested template string
  or a regular expression containing a quote (207 of 3,613 top-level
  functions in Lode's own scripts); that is not fixed here. Not verified on
  macOS or Linux; file symbolic links were not exercised on Windows.

## 0.3.0-beta.123 — publication tracked separately

- Windows: every Hook that touches the private prompt reference
  (UserPromptSubmit, Stop, PreCompact) takes about 0.25 to 0.3 seconds less.
  - The permission helper now starts with a short command line that never
    changes. Its request and its script arrive on standard input instead of
    on the command line. On the measured machine the first child a process
    starts with a long command line takes about 0.25 to 0.3 seconds longer,
    and every Hook is a new process, so every such Hook paid that.
  - Every permission check is the same as before, nothing is remembered from
    one Hook to the next, and a failed check still stores nothing.
  - The helper runs its script only when the text it received ends with the
    script's fixed end marker. A script that arrives cut off is refused
    before any of it is parsed or run, and the operation stores nothing.
    Cutting the shipped script at each of its 7,889 incomplete lengths gave
    the same refusal every time, with no output and nothing created.
  - Measured with the real Hook process on Windows 11, before and after, on
    a quiet machine: Claude Code prompt 0.85-1.17 s to 0.63-0.68 s; Codex
    prompt 0.81-0.94 s to 0.57-0.62 s; Stop with new assistant text
    0.80-1.15 s to 0.56-0.66 s; Stop with unchanged text 0.76-1.06 s to
    0.48-0.50 s; PreCompact 0.78-0.92 s to 0.53-0.57 s. A second set on a
    busier machine was slower on both sides and showed the same difference.
    The number of helper starts per Hook is unchanged, and so is what is
    stored.
  - The Hook times with queued mail in the conversation-messaging document
    were measured again.
- Limits: measured on one Windows 11 machine. Why a long command line costs
  that time there was not established; a machine without that cost is
  expected to gain nothing and lose nothing, which was not measured. macOS
  and Linux do not use the helper. Only the Korean console code page was
  used.

## 0.3.0-beta.122 — publication tracked separately

- Windows: the UserPromptSubmit, Stop and PreCompact Hooks take about half
  as long.
  - Each prompt-reference operation (capturing a prompt, capturing the
    visible assistant text, freezing before compaction) starts the
    permission helper once instead of twice: the store directory, the
    existing file and the new temporary file are checked or created in one
    request. Every check is the same as before, nothing is remembered from
    one Hook to the next, and a failed check still stores nothing.
  - A Claude Code prompt no longer waits for its process lookup before the
    capture starts; the two run at the same time and the stored observation
    is unchanged.
  - Measured with the real Hook process on Windows 11, before and after:
    Claude Code prompt 1.7-2.3 s to 0.9-1.1 s; Codex prompt 1.3-1.7 s to
    0.8-1.1 s; Stop with new assistant text and PreCompact 1.3-1.7 s to
    0.8-1.0 s. Stop with unchanged text stays at about 0.8 s. SubagentStop
    and folders without Lode still start no helper (about 0.15 s). The very
    first operation in a new state folder needs one extra helper call.
- Windows: the private prompt reference now works when the state folder
  path contains non-ASCII characters, for example an account whose profile
  folder has a Hangul or accented name. Before, the permission helper
  received a damaged path, refused it, and no prompt reference was ever
  stored, without any message.
- Correction to 0.3.0-beta.121: the "2.3 to 2.5 seconds" given there for the
  Windows prompt Hook with no mail was measured with a substitute user
  profile, which makes PowerShell start slower. With the real profile it
  was 1.7 to 2.1 seconds.
- Limits: timings were measured on one Windows 11 machine. macOS and Linux
  do not use the helper and were not timed. The non-ASCII fix was checked
  with a state folder under Hangul, accented and emoji directory names on a
  Korean-locale console, not with a real non-ASCII account or another
  console code page.

## 0.3.0-beta.121 — publication tracked separately

- Queued conversation mail no longer waits for the recipient's next prompt.
  - Claude Code and Codex: when the recipient's main session ends a turn, its
    Stop Hook hands over mail queued for its own address and the Host
    continues the same turn with it. `SubagentStop` and subagent Stops never
    take the parent's mail. Claude Code needs version 2.1.163 or later for
    the turn to continue; on an older version the mail is recorded as handed
    over but the turn ends.
  - Lode sets no limit on how many times in a row a turn continues this way.
    Two sessions that keep answering each other keep running until a person
    interrupts them or the Host stops them (Claude Code ends the turn after
    eight Stop-hook continuations in a row).
  - A send that finds the recipient's live channel first hands over that
    recipient's older queued mail, oldest first, then its own message (at
    most 10 older messages and 3 seconds per send). The result reports
    `earlier` with `handed`, `unknown` and `queued` counts.
  - A resumed Claude Code or Codex session registers its own running process,
    so a live send reaches it instead of the process it replaced.
  - OpenCode: the plugin scans the inbox once when its watcher starts and
    delivers a session's queued mail when that session reports idle.
- One hand-over carries only as many messages, oldest first, as fit the
  Host's hook text limit (Claude Code 10,000 characters; Codex 10,000 UTF-8
  bytes, which is about 3,300 Hangul characters). The rest stays queued for
  the next Stop or prompt, and the last line says how many remain. A single
  longer message is still handed over, and the Host then shows a preview and
  a file path.
- The Stop and UserPromptSubmit Hook timeout is 15 seconds instead of 3. Mail
  is claimed only within 6 seconds of the Hook process start; later than
  that it stays queued. On Windows the prompt Hook itself already took 2.3 to
  2.5 seconds with no mail, which the old timeout barely covered.
- A mailbox lock left behind by a stopped Hook no longer makes the next
  pick-up skip its mail once.
- Limits: a live Host continuing a turn from the Stop Hook was checked
  against the Hosts' documentation and source and with the real Hook process,
  not in a live Claude Code or Codex session. Timings were measured on
  Windows only.

## 0.3.0-beta.120 — publication tracked separately

- Published work documents (Obsidian vault, Notion) are laid out for the person
  who reads them.
  - Documents sit in a tree, `Lode/<product>/<feature group>/<feature>/`, with
    one new file per result inside the feature folder. Folder and file names
    are readable titles instead of hashes. Product, group and feature folder
    documents carry the lists; there are no per-task start or notes documents.
  - Human documents no longer contain management lines (identity lines,
    markers, basis hashes, internal ids). That information is in a separate
    evidence document an agent can open, and the human document links to it.
  - `lode_work_document_prepare` accepts `feature_keys`. A feature the user
    named wins; otherwise the agent picks among the Product model's features.
    A result with no known feature goes to `소속 미확인/` and the rejected
    keys are reported.
  - Publications made with the earlier layout are not rewritten or moved. The
    old start document receives one link to the new tree. Renaming or moving a
    feature in the Product model never moves existing folders.
  - A document a person edited is not overwritten: only Lode's own lists in it
    are updated and the edit is reported. A document brought back to exactly
    Lode's text is Lode's again.
- A failed write no longer stops later publications.
  - Obsidian files: a create or update whose outcome is unknown is settled by
    looking at the file. Absent or still the old text: written again. Lode's
    text: adopted. Any other content: treated as the person's file or edit
    and left alone. This replaces "never write again" for vault files only.
  - Notion keeps the rule that the same unverified change is not sent again.
    A page update whose outcome is unknown now holds back only its own
    document, reported as `update-unconfirmed`, while the rest of the
    publication goes on; the next publication that wants a different text for
    that document sends a new change made from the page as it is.
  - Limits: a Notion document whose wanted text never changes again stays
    `update-unconfirmed` and is reported on every publication. A Notion create
    whose outcome cannot be confirmed is reported with its recovery limit and
    has no way out yet. Notion behaviour was exercised against a synthetic
    server only, not against the live service.

## 0.3.0-beta.119 — publication tracked separately

- Managed files whose only difference from the recorded bytes is their line
  endings (for example after a checkout that converted LF to CRLF) are restored
  by explicit resume, also for a Project whose folder moved. Before, such a
  Project read as drifted and a moved one could not be relocated.
  - Read-only status names the step: `core_drifted` with `byteRepair` and the
    next action `resume_line_ending_repair` for a Project that did not move;
    `relocation_available` (`PROJECT_RELOCATION_AVAILABLE`) with
    `projectLocation.byteRepair` for a moved one. Status and conversation
    entry write nothing. The resume result reports what it restored in
    `byteRepair`.
  - When a managed file changed beyond line endings or is missing, nothing is
    repaired, moved or not: resume refuses with `PROJECT_NOT_READY` naming
    those files, and conversation entry for a moved Project answers the same
    code with the next action `review_managed_projection_drift`.
  - Status and conversation entry for a moved Project now answer
    `relocation_available` for every caller, including a Claude Code call that
    no hook prepared. Before, entry answered `NOT_INITIALIZED` there. Mutating
    tools still answer `NOT_INITIALIZED` until resume adopts the new location.
- After onboarding is `ready`, Product Canon changed by a reviewed and applied
  document change or by an accepted Product Policy review keeps the ready
  family in status and conversation entry. Before, any Canon other than the
  onboarding base read as `ONBOARDING_PRODUCT_CANON_DRIFT`.
  - The reviewed changes recorded after the onboarding base must lead, one
    after another, from the base to the Canon on disk, each used exactly once.
    `productCanonLineage` lists the steps; the onboarding pointer is not
    rewritten and no stored record format changed. Reviewed reverts
    (A→B→C→B, A→B→A→B) are recognised.
  - Still drift: a Canon edited by hand (including one restored by hand to an
    earlier reviewed result, or to the base while the reviewed changes end
    elsewhere), a change reviewed but not applied, an accepted Product Policy
    review whose Canon write did not complete, and changes that do not start
    from the base. Records that cannot be read or verified report
    `ONBOARDING_PRODUCT_SUCCESSOR_UNVERIFIABLE`.
  - Limits: a hand edit that writes exactly the latest reviewed result cannot
    be told from the reviewed change. World snapshots are local and untracked,
    so on a fresh clone it is unknown which changes precede the base: Canon
    equal to the base then reads ready as before, and a Project with changes
    recorded before its base whose Canon differs from the base reads as drift.

## 0.3.0-beta.118 — publication tracked separately

- On a case-insensitive filesystem, a root whose directory names differ from
  the recorded Project root only in letter case now reaches that Project (MCP
  `project_root`, CLI root, the `cwd` a Host passes to hooks, the OpenCode
  plugin directory). Before, status offered relocation and other operations
  answered `NOT_INITIALIZED`.
  - The on-disk spelling is looked up only after the Project was not found as
    given, and the request then runs once more with the recorded spelling. A
    Project found as given costs no extra read. Nothing stored is rewritten.
  - A moved Project, and a folder renamed to another letter case after it was
    recorded, are still reported as relocated.
- A new Claude Code conversation in a Project with exactly one Session gets
  that Session's saved direction from one `lode_conversation_enter` call
  (two calls before). No binding is written.
  - The SessionStart Hook still selects nothing; it reports
    `reasonCode: SINGLE_SESSION_ENTRY_AVAILABLE` and names
    `lode_conversation_enter` as the next call. The Skill entry table has a
    row for it. The start context is 52 characters longer.
  - The same applies to a Claude Code call that the PreToolUse hook did not
    prepare.
  - With two or more Sessions, or a binding that is lost, pending, corrupt or
    locally unconfirmed, the result is unchanged: the user chooses. A
    conversation answered without a binding must choose a Session once a
    second Session exists.
- `scripts/audit-metrics.mjs` follows the state each step returns when it
  counts resume calls; `docs/rule-surface-audit.md` is re-measured.

## 0.3.0-beta.117 — publication tracked separately

- On Windows, a Host that hands Lode a project folder with a lower-case drive
  letter now reaches the Project recorded with the upper-case one. This covers
  the Claude Code and Codex hook `cwd` (session start context, prompt, stop and
  compaction observations, Codex fork links), OpenCode's `directory` (context,
  observations, conversation messaging) and the `native_project_root` the
  Claude Code tool hook passes. Nothing stored is rewritten, and a moved
  Project is still reported as relocated.
  - Directory-name case is unchanged, and a folder that is not a Project yet is
    still compared by the spelling it was given.
- New `scripts/audit-metrics.mjs` prints the rule-surface numbers: always-read
  instruction size, prohibition phrases, tool counts, `tools/list` size, and
  the calls for save, resume and delegation. It prints only and sets no limits.
- `docs/rule-surface-audit.md` and `docs/original-head-core-comparison.md` are
  rewritten for the current state. The comparison is against the current
  original repository and records what Lode added and why.

## 0.3.0-beta.116 — publication tracked separately

- On Windows, an MCP `project_root` or CLI root whose drive letter is
  lower-case is the same Project as its upper-case recorded spelling. Before,
  status offered relocation and other operations answered `NOT_INITIALIZED`.
  Nothing stored is rewritten, and a moved Project is still reported as
  relocated.
  - A Project recorded with a lower-case drive letter is still reached only by
    its recorded spelling. Directory-name case and the `cwd` a Host passes to
    hooks are unchanged.
- Added a read-only reason-code audit (`scripts/audit-reason-codes.mjs`,
  `docs/reason-code-audit.md`) with merge candidates for a later decision. No
  behaviour change.
- `scripts/lib` modules now live in layer directories (`core`, `storage`,
  `world`, `session`, `runtime`, `worker`, `distribution`) listed in
  `scripts/lib-layers.json`. `scripts/lib/head-core.mjs` and
  `scripts/lib/lode-artifact-composition.mjs` keep their paths.
  - A test keeps imports from gaining a higher layer or a static cycle, with a
    shrink-only list of today's exceptions (147 static, 30 dynamic). Strict
    layering is not reached yet.
- The Conformance disposition MCP schema accepts `actor: "lode"` (`"head"`
  remains an alias).

## 0.3.0-beta.115 — publication tracked separately

- On MCP, a caller the Host has verified may omit `expected_direction_id` on
  `lode_project_direction_update` once one of its results has shown it the
  current common direction: `lode_project_status`, `lode_conversation_enter`,
  `lode_project_initialize_or_resume`, or its own direction update. The server
  holds that direction id per caller and Project, in memory only.
  - `lode_checkpoint_basis` and a created save show only the direction id, not
    the direction, so they do not set it. A direction conflict drops it, and
    with nothing held an omitted id still means no current direction.
  - Explicit values (including `null`), unverified callers and the CLI are
    unchanged.
- A verified caller's own direction update no longer makes its next id-less
  `lode_checkpoint_sync` conflict, which replaces the 0.3.0-beta.114 behaviour.
  When that update is the only change since a held basis, the server re-arms
  the held basis of each of that caller's Sessions in the Project, in memory
  only. Any other change in between is still a conflict.
- In Claude Code, the `PreToolUse` helper now also prepares caller
  verification for `lode_project_direction_update`. It is best-effort: when
  preparation fails, the call behaves as in earlier versions.

## 0.3.0-beta.114 — publication tracked separately

- On MCP, a caller the Host has verified that enters through
  `lode_conversation_enter` (ready) or `lode_project_initialize_or_resume`
  saves recovery direction with one `lode_checkpoint_sync` and no
  `expected_recovery_basis_id`: the first save after entry no longer needs
  `lode_checkpoint_basis`. The server holds the basis it read for that entry,
  in memory only and never in the result.
  - A `conflict` or `deferred` outcome drops it. The caller's own direction
    update, or a Run or review change, makes the next id-less save conflict;
    read `lode_checkpoint_basis` (or enter again) and derive afresh.
- The held recovery basis no longer expires after one hour; only the size
  bound (1024 entries) remains. A held basis that is no longer current
  conflicts on use.
- Only the native bridge can supply a held basis, one request at a time. A
  `recoveryBasisMemory` option that an embedder passes to `dispatch()` is
  ignored with or without a bridge.

## 0.3.0-beta.113 — publication tracked separately

- On MCP, a caller the Host has verified can save recovery direction with one
  `lode_checkpoint_sync` and no `expected_recovery_basis_id`, after
  `lode_checkpoint_basis` or a `created` sync. The server keeps the basis it
  last handed that caller for the same Project and Session and uses it exactly
  as if it were passed, so the conflict check is unchanged.
  - The held basis is in memory only (up to 1024 entries, one hour each). A
    `conflict` or `deferred` outcome drops it.
  - With nothing held, the call is refused with the new reason code
    `RECOVERY_BASIS_NOT_HELD`, which names `lode_checkpoint_basis`. Nothing is
    written.
- Explicit ids, unverified callers and the CLI behave as before.

## 0.3.0-beta.112 — publication tracked separately

- `docs/mcp-surface.md` now says that a field only another action uses is not
  used by the selected action: most operations ignore it and some refuse it
  (for example `lode_project_bundle`). It also says that the `PreToolUse`
  matchers cover the deprecated names of effectful or Session-bound operations
  only.
- `verify-conversational-onboarding` reports the grouped tool and action it
  called, for example `lode_context (action: prepare)`.
- Tests: a missing Hook correlation now fails with a readable assertion, and
  discovery asserts that `lode_projection` is the only tool listed under more
  than one prefix.

## 0.3.0-beta.111 — publication tracked separately

- Hints in tool results name the grouped tool and its action instead of a
  deprecated name. Structured hints are callable as returned
  (`mcpTool: "lode_onboarding"` with `mcpArguments: { action: "guide" }`;
  `{ tool: "lode_session", arguments: { action: "work_read", … } }`), and prose
  hints read `lode_session (action: work_read)`.
- The doctor `MCP:` line shows the action.
- World status `boundedDetailTools` is now a list of `{ tool, arguments }`
  entries instead of tool-name strings. They name the tool and action; the
  caller still adds `project_root` and the query.
- The deprecated names still work until 0.5.0. Only what hints say changes.
- The `recovery-workflow` Skill reference names the routed
  `lode_project_native_history` operation and its actions, and states that
  Codex takes `runtime_root` only for register. It also restates that
  `lode_checkpoint_diagnose` makes no model call, writes no lock or cache and
  is not a per-turn check.

## 0.3.0-beta.110 — publication tracked separately

- The `conversation-ux` Skill reference is rewritten as procedures: when to
  read it, numbered steps, and what to do on failure. It shrinks from 23,729 to
  11,972 characters, and strong prohibitions ("never", "do not", "must not",
  "cannot") go from 50 to 6. Tool order and arguments are unchanged.
- Product-evidence detail now links to the docs that define it, and silence is
  named as a non-answer for protected decisions.
- The `recovery-workflow` Skill reference is rewritten as procedures. It shrinks
  from 13,014 to 8,907 characters, and strong prohibitions go from 36 to 4. The
  checkpoint, compaction, native-history and handoff procedures are unchanged.
- Detail now links to the Project portability and Session restore docs.
- The `runtime-composition` Skill reference is rewritten as procedures. It
  shrinks from 19,581 to 13,539 characters, and strong prohibitions go from 31
  to 8. Tool order and arguments of the delegation, plan-preservation,
  `wait_threads`, handoff, messaging and managed-execution procedures are
  unchanged. Some examples and "no new ritual" sentences are removed or
  softened.
- The adapter architecture now links to the runtime adapters and architecture
  docs.
- The `project-discovery` Skill reference is rewritten as procedures. It shrinks
  from 12,511 to 10,487 characters, and strong prohibitions go from 21 to 4.
  API detail now links to the graph discovery doc.
- Across these four core Skill references, the text goes from 68,835 to 44,905
  characters and strong prohibitions from 138 to 22.

## 0.3.0-beta.109 — publication tracked separately

- The always-loaded Lode guidance is rewritten as an entry paragraph and six
  behavior statements. This is the text in the generated `lode-instructions.md`
  and in a project's managed `AGENTS.md` / `CLAUDE.md`. It shrinks from 8,381 to
  2,301 characters, and "never" / "do not" go from 13 to 1. Existing Projects
  receive the new text when they converge to this version.
- The entry paragraph is also the MCP server `instructions` and the startup
  `coreGuidance`. It grows from 749 to 822 characters.
- The guidance now says when to open a Run: only for persistent ownership,
  recovery after interruption, tracking effects with unknown outcomes, or
  preventing duplicate integration. Run behavior is unchanged.
- Instructions that apply to one procedure are no longer always loaded. They
  remain in the Skill and its references.

## 0.3.0-beta.108 — publication tracked separately

- MCP discovery and the managed tool list now group the remaining routed
  operations per resource behind an `action`. There are 21 new grouped tools,
  among them `lode_product`, `lode_metric`, `lode_projection`, `lode_compact`
  and `lode_observation`. The listed catalog shrinks from 130 to 50 tools and
  the managed tool list from 133 to 53. The default tool list of 22 is
  unchanged.
- The 101 replaced operation names (and their `head_*` spellings) remain
  callable directly and through the routers until 0.5.0. `docs/mcp-surface.md`
  maps every action to its deprecated name. Some operation results still name
  the next tool by its deprecated name.
- Discovery prefix counts are now the number of tools each prefix returns.
- Docs and Skills name the grouped tool and action.

## 0.3.0-beta.107 — publication tracked separately

- Tests and verification scripts no longer pin the wording of instructions,
  documentation, Skills and tool descriptions. Structural checks remain:
  generated output equals the committed files, links and anchors resolve,
  English and Korean documents have the same structure, and tool names and
  schemas match the operation contract.
- The documentation link and English/Korean structure check now runs in CI.

## 0.3.0-beta.106 — publication tracked separately

- The native Claude Hook helper `lode_session_host_request_prepare` is no longer
  listed in `tools/list` or the catalog, and discovery and the routers do not
  reach it. The default tool list has 22 tools (was 23) and the listed catalog
  130 (was 131). The bundled PreToolUse Hook still calls the helper, and a
  model's direct call is still refused with `NATIVE_HOOK_INGRESS_REQUIRED` or
  `NATIVE_HOOK_DIRECT_INGRESS_REQUIRED`.
- Claude Code calling an unlisted tool from a Hook was confirmed only for
  `UserPromptSubmit` on Claude Code 2.1.317, not for `PreToolUse` or other
  versions. If a Host refuses it, native Session linkage falls back to the
  caller-unavailable path, as on a client without Hooks.

## 0.3.0-beta.105 — publication tracked separately

- MCP discovery groups operations per resource behind an `action` enum, starting
  with `lode_bounded_worker`, `lode_bounded_worker_job` and
  `lode_bounded_worker_wave`. A grouped call is rewritten to its member
  operation before any check, so results, errors and effects are unchanged. The
  default tool list of 23 is unchanged; the listed catalog shrinks from 144 to
  131 tools.
- The replaced names (`lode_bounded_worker_prepare` …
  `lode_bounded_worker_wave_abandon`, and their `head_*` spellings) remain
  callable directly and through the routers until 0.5.0. Discovery lists them as
  `deprecatedAliases` and no longer shows them as tools.
- New `docs/mcp-surface.md` maps every grouped action to its deprecated name;
  `node scripts/generate-mcp-surface-docs.mjs --check` keeps it current.
- The `lode_tools_call` description points to `lode_tools_read`.

## 0.3.0-beta.104 — publication tracked separately

- `.lode` projects head the derived knowledge-graph index "LODE Agent derived
  knowledge graph", the same string `.head` projects write since 0.3.0-beta.102.
- A Markdown projection stored with the earlier heading of its dialect ("Lode
  Agent derived knowledge graph" for `.lode`, "HEAD Agent derived knowledge
  graph" for `.head`) is reported `stale` with `staleReason:
  "earlier-index-heading"` while its graph is unchanged, instead of failing as
  semantically divergent. The next `world-docs-build` rewrites it; stored
  records are not migrated.

## 0.3.0-beta.103 — publication tracked separately

- The detached worker owner's failure line in `stderr.bin` names the failing
  file operation (`syscall`, `path`, `dest`, `errno`) and its stack, so an
  intermittent filesystem error can be located.
- The concurrent presence-rewrite test is bounded to 40 rewrites per process so
  it checks the rename race rather than lock starvation on a slow runner.

## 0.3.0-beta.102 — publication tracked separately

- Source code names wire protocols, record kinds and stored values by their Lode
  spelling; the legacy `head-*` spellings come from inverse tables in
  `compat/head/format.mjs`. Bytes written to disk are unchanged for both the
  `.lode` and the `.head` dialect, and either spelling is accepted when a record
  is read.
- The stored review field `freshHeadReviewRequired`, the canon coverage values
  `curated-head-canon(-only)` and the Todo origin `head-proposed` gain Lode
  spellings (`freshLodeReviewRequired`, `curated-lode-canon(-only)`,
  `lode-proposed`). `.lode` projects write the new spelling, `.head` projects keep
  the old one, and readers accept both. `lode-proposed` is added to the Todo
  origin input enum. Forward compatibility is not kept: a `.lode` project written
  by this version is not fully readable by 0.3.0-beta.101 or older, which rejects
  the new execution-authorization field and reports `lode-proposed` Todos as
  unavailable. `.head` projects are unaffected.
- The derived knowledge-graph document written by `.head` projects is headed
  "LODE Agent derived knowledge graph".

## 0.3.0-beta.101 — publication tracked separately

- Runtime error and guidance messages call the agent Lode instead of HEAD. The
  `.head` project heading "HEAD Agent derived knowledge graph" and the fixed
  Codex proposal instructions are unchanged.
- Reported statuses, actions and guidance values use the Lode name (for example
  `lode-selection-required`, `refresh-lode-assessment` and `Lode-owned`). The
  CLI presentation still accepts the old status spellings.
- The CLI command is `lode-continuity`; `head-continuity` remains an alias.

## 0.3.0-beta.100 — publication tracked separately

- Reason codes no longer spell the old product name: `HEAD_X` is now `X`, and
  the inner `_HEAD_` segment is dropped from nine more codes. For one version,
  MCP `error.data` and CLI JSON failures also carry the old code as
  `legacyReasonCode`. `UNSUPPORTED_GC_GIT_HEAD` (Git HEAD) and the `HEAD_*`
  environment variables are unchanged.
- These values now use the Lode name: compaction status `lode_direction_required`,
  context-workflow next action `lode_assess_semantic_sufficiency`, and context
  workflow and preparation status `ready_for_lode_semantic_assessment`.
- Docs and Skills use the Lode names; the historical comparison marks HEAD as the
  old name. Hook matchers still cover the legacy `head_*` aliases.

## 0.3.0-beta.99 — publication tracked separately

- Make the canonical `lode_*` name the internal operation name. The 147
  operation descriptors live in `scripts/lib/lode-operation-contract.mjs`; tool
  descriptions say "Lode" in the source instead of being rewritten when listed.
  `head_*` names are still accepted as one-way aliases on MCP and the router, and
  `tools/list`, discovery, hooks and the CLI output are unchanged.
- Reduce `compat/head/public-names.mjs` to the one-way legacy alias rule plus the
  environment and discovery-prefix tables. `.head/` project readers are unchanged.

## 0.3.0-beta.98 — publication tracked separately

- Dispatch every CLI command through the operation registry. `scripts/lode.mjs`
  no longer has per-command branches; CLI-only commands are registry entries
  without an MCP tool, and multi-name commands use registry aliases. Help,
  version and error output are unchanged, and no call changes.
- Record the `caller` stand-in and the document prepare/publish commands in the
  dispatch recordings; refuse an implementation call on a handle-only entry
  explicitly.

## 0.3.0-beta.97 — publication tracked separately

- Dispatch every MCP tool through the operation registry, which is now also the
  MCP tool list. The ternary dispatch chain in `mcp-server.mjs` is gone; the
  last 32 MCP operations moved with their adapters, `project_status` and the
  conformance trigger tools as explicit handlers, and the 4 MiB `world_model`
  response cap as a registry field checked at the same point. No behavior change.
- Generate the Claude hook matcher from the operation registry and read the
  declared `project_root` schema from it. CLI command branches remain until the
  next release.

## 0.3.0-beta.96 — publication tracked separately

- Dispatch 44 more operations through the operation registry (111 of 144):
  project direction, onboarding, product policy and operating loop, conformance
  reads, source and context, session recovery reads, world and GraphDB status,
  document change reads, conversation entry, the compaction lifecycle step and
  observation prepare/collect. Host values reach them through the call context
  on the same surface as before; no behavior change.
- Record the host values, the `=== "true"` option branches and the option-built
  CLI inputs in the dispatch recordings with identifiable stand-ins.

## 0.3.0-beta.95 — publication tracked separately

- Let operation registry entries declare per-surface `before`/`after` adapters.
  The explicit MCP confirmations, the compact MCP results and the prepared-input
  view now run through them, in the same order as before, with no behavior change.
- Dispatch run start, release observation, feature mapping, onboarding review,
  Markdown projection build, bounded-worker status/prepare/start, runtime
  authorization read, product initiatives, observation ingest/derive and
  conformance proposals through the registry (67 of 144). The shared adapter
  helpers live in `scripts/lib/dispatch-adapters.mjs`.
- Record each refused MCP confirmation in the dispatch recordings and assert the
  derived-Observation confirmation refusal directly.

## 0.3.0-beta.94 — publication tracked separately

- Dispatch the measurement, delivery, release status, refresh receipt/status and
  observation read/query/sources operations through the operation registry (50
  of 144), with no behavior change on either surface.
- Record numeric edge limits and the `--include-execution false` case in the
  dispatch recordings, and match entry states in the documented-flow check as
  whole tokens of the core Skill's entry table.

## 0.3.0-beta.93 — publication tracked separately

- Dispatch the checkpoint, compaction, graph-lineage, change-set and
  lineage-read operations through the operation registry (32 of 144), with no
  behavior change on either surface.
- Keep the shared session work evidence schema fragments in
  `scripts/lib/tool-schemas.mjs`, used by both the MCP server and the registry.
- Record numeric wait timeouts and an unsupported JSON input field in the
  dispatch recordings, drop the CLI imports the registry made unused, and match
  entry states against the core Skill's entry table in the documented-flow check.

## 0.3.0-beta.92 — publication tracked separately

- Add `scripts/lib/operation-registry.mjs`, one registry that the MCP server and
  the CLI both dispatch through. The bounded-worker job, dispatch and wave
  operations are the first fifteen to use it; every other operation keeps its
  existing branch, and no call or tool definition changes.
- Pin which library call every MCP tool and CLI command makes in
  `test/fixtures/dispatch-recordings.json`, checked by
  `test/dispatch-recordings.test.mjs`.
- Add `scripts/verify-documented-flow.mjs`, which runs the README first-request
  flow through the CLI and MCP on synthetic projects and requires the same
  `status`, `reasonCode` and `nextAction` on both; the docs now name the flow's
  result statuses. CI runs it.

## 0.3.0-beta.91 — publication tracked separately

- Add shared `scripts/lib/core/` helpers for SHA-256 digests, canonical JSON,
  errors and reason codes, atomic writes and path-escape checks, and move the
  duplicated local helpers in `scripts/lib` onto them. Digest bytes, messages,
  codes and file effects are unchanged; a lint test keeps raw `createHash`,
  `renameSync` and local digest helpers out of the library.
- `REASON_CODES` in `scripts/lib/core/errors.mjs` lists the reason codes used as
  `code`/`reasonCode` values or fail/error call arguments; a test keeps it in
  sync with the code.

## 0.3.0-beta.90 — publication tracked separately

- Format every JavaScript source once with Prettier 3.9.10 (`printWidth` 160,
  otherwise defaults). JSON, Markdown, text and test fixtures keep their bytes.
  `.prettierrc`, `.prettierignore` and `.editorconfig` record the style,
  `npm run format` / `format:check` pin the version through npx without a
  dependency, the JavaScript CI job checks formatting, and
  `.git-blame-ignore-revs` hides the formatting commit from blame.
- Add `scripts/compare-test-baseline.mjs`, which diffs the failing-test sets of
  two TAP runs so a branch is judged by new failures against its base rather than
  by the absolute count on machines where some suites always fail.

## 0.3.0-beta.89 — publication tracked separately

- Turn the Lode Skills into an entry procedure. The core Skill opens with a
  table from the entry state (`conversation_ready`, `session_selection_unresolved`,
  `conversation_recovery_unavailable` with `NOT_INITIALIZED` or
  `PROJECT_RELOCATION_*`, MCP `error.data.reasonCode`) to the call to make and
  how to use its result; authority doctrine becomes one-line rules that link
  `docs/lode-constitution.md`. The conversation Skill maps result fields to the
  sentences they produce, and the onboarding Skill lists every `nextAction` value.
- Emit `node <plugin-root>/scripts/lode.mjs …`, the entry point every install
  has, as `nextAction.entrypoint.cli` and in readiness hints; CLI help explains
  the optional `lode-agent` launcher spelling.
- Generate the PreToolUse matchers in `hooks/claude.json` from the tool catalog
  (`scripts/generate-claude-hooks.mjs`, `--check`), verified byte-for-byte by a
  test. The matcher is built from the full catalog, so the Hook now also runs on
  `lode_tools_read` / `lode_tools_call` and the other router and discovery tools.
- Add `docs/glossary.md` (and Korean), open the README with what/why, the two
  installs, the first request and the glossary, and document the required keys
  and formats for `session-create --new-session`, `checkpoint-sync` and
  `session-work-record --input`. Their validation errors name the offending key
  or expected format; reason codes are unchanged.

## 0.3.0-beta.88 — publication tracked separately

- Enforce the declared `project_root` argument of every MCP tool before dispatch.
  A missing, empty or non-string root is refused as `INVALID_TOOL_ARGUMENTS`
  instead of silently meaning the server's current directory or surfacing a Node
  `TypeError`; routed calls are checked after the router's own shape and
  read-only checks. Every other argument rule keeps the operation's own refusal,
  identical on the CLI and MCP paths.
- Keep library reason codes on MCP errors as `error.data.reasonCode`, so an
  agent can branch on the documented code rather than on message text.
- Report a folder holding a Lode Project recorded for another root as an
  existing Project in conversation entry and the SessionStart Hook
  (`PROJECT_RELOCATION_AVAILABLE`/`PROJECT_RELOCATION_PENDING` with the explicit
  resume as next action), matching `status`. Implicit readers still adopt
  nothing. Session work reads on an uninitialized folder fail as
  `NOT_INITIALIZED` rather than a raw legacy-path `ENOENT`.
- Make `lode_session_list` directly callable from the default catalog (23
  tools), since unresolved entry names it as the discovery call. The onboarding
  guide answers `provide_product_evidence` on an initialized Core project
  instead of repeating `initialize_or_resume`. Withheld root-instruction notices
  no longer print `undefined`.
- Document that instruction linking creates a missing CLAUDE.md/AGENTS.md with
  only the link block, and that a copy whose records prove their origin is
  adopted as a relocation on explicit resume.
## 0.3.0-beta.87 — publication tracked separately

- Apply the existing controlled cleanup clock to the two remaining semantic
  clean-close fixture tests. Preserve the real native EOF/exit/tree/PID proof,
  production grace policy and forced/uncertain/nonzero negative tests.
- Add bounded test-only filesystem event and delivery diagnostics without changing
  the actual write, five-second bound, production watcher or success assertions.
  Repeated macOS timeout cause remains unestablished.
- Add Project documentation with linked human and agent views of actual Product,
  nested feature groups and multi-parent feature membership. Keep shared work and
  decisions linked once, unknown membership explicit, and narrative bound to its
  original sources.
- Share destination identity and bounded publication progress across Sessions;
  preserve existing task documents, personal notes, stable pages and reading history.
  Project scope is opt-in and meaningful analysis needs no Todo.
- Continue large hierarchies beyond 65 pages without restarting completed prefixes.
  Retain unknown effects and exact rejected-write retry boundaries. Multi-call lost-
  create searches report candidates, never current global uniqueness or auto-binding.
- Expose the same Project document Core through typed MCP, CLI and Skill.
  Synthetic vault/HTTP tests do not qualify live Notion or local app loading.

- Reuse exact unchanged reading views and their existing history links across
  unrelated publications. Preserve source, direction and pending-repair identity;
  real source changes still create history and user edits remain drift.

- Stabilize the existing post-clean-close cancellation test with its controlled
  cleanup clock, preserving real EOF, exact exit, PID absence and forced-close
  rejection. Production grace policies and failure predicates are unchanged.

## 0.3.0-beta.82 — publication tracked separately

- Prepare human explanations and agent Markdown from the same exact selected work
  originals, preserving reasons, conditions, actual changes and unknowns. Existing
  work needs no Product onboarding, World rebuild, Run or Todo adoption.
- Connect user-selected Notion and Obsidian destinations to scoped task results.
  Keep stable start links, separate personal notes and immutable reading revisions;
  current links describe the last verified publication, not task or deployment success.
- Preserve HEAD's rich evidence, comparison, quotation and related-record selection
  on exact retries. Keep successful original work saves independent of publication
  failures and continue missing selection through the existing CLI/MCP conversation.
- Recover verified synchronous Notion 403 restricted-resource rejections through an
  explicit identical-request successor, retaining prior attempts and causes. Unknown
  effects, lost responses, async failures and failed rejection saves never authorize
  another write. Preserve user edits and keep publication evidence outside P2 direction.
- Validate 206 affected regression tests, nine independent synthetic review groups
  and four documentation/distribution validators. Live Notion and Obsidian GUI
  qualification remain unperformed; the earlier full-suite local timeout remains
  incomplete. CI and marketplace publication results must be checked separately.

## 0.3.0-beta.81 — publication tracked separately

- Quarantine malformed conversation records without rewriting their original
  bytes or blocking neighboring messages. Revalidate and consume each caller
  ticket before enqueue; uncertain sends cannot reuse that consumption.
- Preserve the selected standalone Claude launcher across upgrade/rollback,
  without a new environment-variable setup step. Keep root instruction/config
  creation explicitly optional across CLI, MCP and distribution setup, including
  later opt-in, while retaining independent file-ownership choices.
- Bind hook trust observations to the same exact state entry; unsupported plugin
  identities remain unverified and never block ordinary work. Project-local
  distrust does not imply user/system hooks are disabled.
- Keep readable graph summaries while restoring complete exact raw diff paging.
  Respect explicit storage-tracking choices and declared minimum reader versions.
- Reduce duplicate GC reference calculations and share its existing deadline.
  Referenced history remains retained; zero reclaimed bytes can be successful.
  macOS physical GC remains unsupported, with explicit zero-effect coverage.
- Run the full JavaScript suite on all three CI hosts, isolate synthetic paths
  and Git configuration, and rebuild automatic Go fixtures from current sources.
  Keep externally prepared CI fixtures caller-owned. No live Host/MCP reload is implied.
- These changes correct the audit paths; they do not claim a complete live-app
  review of historical merge 404d662 or general repository-speed improvement.

## 0.3.0-beta.80 — publication tracked separately

- Include eligible exact retained source originals cited by the selected Session
  in the default portable export, with a references-only alternative and explicit
  per-reference omissions. Preserve raw bytes, identities and current target direction.
- Connect fresh and existing same-Project import, resume and re-export to exact
  CLI/MCP/Explorer historical diffs through verified admission/Session receipts.
  Unrelated source-bundle inventory limits do not hide imported exact originals.
- Reject duplicate and escaped-equivalent JSON keys at every raw object depth,
  including structural response frames. Keep normal BOM/whitespace/CRLF/Unicode
  bytes unchanged; fixed included-original conflicts cannot become omission success.
- Validate manifest capabilities through historical ownership proofs. Keep older
  bundles readable with honest source coverage and ordinary source/Git query behavior.
- Targeted synthetic and independent review passed. Physical symlink escape,
  exhaustive filesystem races, actual GUI/native-app continuation and performance
  remain unqualified. Git-only source collection remains separate; no new Git fetch
  or execution/recovery authority is introduced by this transfer.

## 0.3.0-beta.79 — publication tracked separately

- Publish all selected OpenCode sessions, messages and parts in one transaction
  through the qualified offline adapter. Preserve originals and reject global ID
  collisions without upsert, partial publication or automatic uncertain replay.
- Bind the official Windows x64 baseline 1.19.5 binary and the observed isolated
  schema/migration set; preserve existing Project mappings and target settings.
  Validate known message/part fields, existing ancestry and actual SQL ordering.
- Fix independent-review counterexamples for cross-Project parents, existing
  cycles, ordering-key drift, unrepresentable nested Session fields and hidden
  schema objects. Keep read-only clients usable and report writer contention.
- Relevant local tests passed 106/106. A separate independent CLI/MCP test and
  official isolated SQL reads checked 2 sessions, 63 messages and 63 parts; these
  are distinct evidence. Claude version/SDK synthetic reads were also exercised.
  GUI picker, native continuation, real user databases and model calls remain
  unqualified. No ordinary-profile fallback or default CLI bootstrap is enabled.

## 0.3.0-beta.78 — publication tracked separately

- Add a readable, digest-bound HANDOFF to selected Project/Session bundles and
  standalone inspection without provider startup or recovery-authority promotion.
- Connect same-platform Claude raw-history capture/restoration and optional SDK
  reading, with preflight conflicts, exact readback and no replay of uncertain effects.
- Add OpenCode Host-export and isolated import/readback interfaces. Keep the
  default CLI bootstrap unavailable until qualified; no ordinary-profile DB writer.
- Preserve source originals, current target authority and existing Codex behavior.
  Cover companion aliases, whitespace JSONL, exact-case IDs and partial failures.
  Local implementation and independent integration review passed; actual official
  client/SDK app tests, picker visibility and model continuation were excluded.

## 0.3.0-beta.77 — publication tracked separately

- Integrate same-project conversation messaging with read-only discovery,
  Host-registered destination binding and exclusive caller-ticket consumption.
- Keep unconfirmed handoffs unknown without automatic redelivery; reuse the
  existing Go supervisor for owned Codex proxy cleanup. Preserve ordinary
  work, current P1–P5 authority and Project/native-history portability boundaries.
- Preserve user ignore policies and actual pre-beta75 generated history rules.
  Provider protocol fixtures do not claim three-client live acceptance.

## 0.3.0-beta.76 — publication tracked separately

- Move a Project and selected Session using exact original records and reference
  closure. Preserve current destination settings, default selection and newer
  common direction; recover known copy/newline transitions without inventing origin.
- Include recovery-required common proof path/ID/hash metadata by default after
  a pre-export scope notice. Other Session bodies remain excluded; explicit
  `selected-only` retains partial provenance where proof is omitted.
- Add an optional exact-version Codex native-history Host adapter with local
  before-backups, current-policy metadata verification, bounded owned-process
  cleanup and at-most-once partial-group recovery. This is experimental, not a
  stable import API or proof of model continuation/current instruction binding.
- Keep Core P1–P5 and P2 recovery boundaries. Native registration evidence never
  grants a ReviewDecision, Canon promotion, Session ownership or execution permission.

## 0.3.0-beta.75 — publication tracked separately

- Default complete new local World/Graph writes to coalesced `chunked-code-v3`
  (physical schema 3). Retain old whole/v1/v2 originals and reuse unchanged IDs
  without conversion. Index, history, Compiler, Explorer, CLI/MCP and typed GC
  reconstruct and verify the same exact semantic evidence.
- Prioritize storage over latency by explicit user choice: a paired 48-file
  synthetic case cut one-line new bytes by 75.7%, with first generation 28% slower.
  A four-file case used 28% more first-write bytes, took 22% longer initially
  and 23% longer for code refresh. No universal speed or Host/model claim.
- Separate Core readiness from bounded advisory storage-reader requirements and
  distinguish observed physical file bytes from snapshot-only or reclaimable bytes.
  Preserve typed verification, permission failures, cancellation and GC deadlines.
- Upgrade only exact known generated ignore files, preserve user edits and relevant
  exceptions, and add separately labelled retained-history rules without untracking.
  Bound descriptor reads during file growth and reduce temporary relation-hash
  allocations without changing their canonical output.

## 0.3.0-beta.74 — publication tracked separately

- Use the existing controlled cleanup clock for the native queued-write/EOF
  regression. Preserve exact write order, EOF completion, clean native exit and
  process-tree proof without assuming an OS close event arrives within 66 ms.
- Keep production transport/native code and configured cleanup budgets unchanged
  (default 1,000 ms; this fixture uses 200 ms), together with strict forced-exit
  failure classification. Real escalation and EOF-resistant tests retain their
  clocks and assertions.

## 0.3.0-beta.73 — publication tracked separately

- Reorganize the English and Korean READMEs around installation, the first task,
  remaining work, plan updates and recorded before/after evidence. Move advanced
  commands and contracts to their existing specialist documents, preserving links.
- Correct Product-profile examples, Node requirements, Claude plugin/standalone
  launch conditions and current versus historical World/Graph protocol descriptions.
- Clarify shared schema-2 reader compatibility, explicit GC behavior, bounded Host
  references and the limits of synthetic performance evidence.
- Keep runtime behavior and execution fixtures unchanged; verify the relocated
  documentation contracts and translated README destinations.

## 0.3.0-beta.72 — publication tracked separately

- Let native GC termination finish and record its cleanup proof within the
  original collection deadline. Request graceful termination once; the existing
  deadline remains the hard-stop boundary for a stuck supervisor.
- Preserve byte caps, the first failure, post-stop write suppression, and explicit
  cleanup uncertainty. A stalled native process can use the remaining operation
  deadline; missing POSIX cleanup evidence still fails closed.
- Add controlled delayed-proof, stuck-process and ordinary-cancellation regression
  cases, while retaining the strict real native cleanup checks.

## 0.3.0-beta.71 — publication tracked separately

- Reuse exact selected-fragment field/index buckets when calculating partial
  work-context coverage, reducing repeated scans within each render.
- Preserve original content, selected IDs and order, partial ranges, omission
  warnings, and existing presentation/fit callback behavior without new reads,
  persistent caches, runtime artifacts or user workflow gates.
- Focused synthetic comparisons retain identical complete startup output and
  reduce partial-render computation cost. This does not establish improved
  retrieval quality, semantic sufficiency or actual Host/model utilization.

## 0.3.0-beta.70 — publication tracked separately

- Use flat shared code-domain parts for new complete World/Graph snapshots under
  selected Project ownership, preserving semantic IDs and existing whole/Git/v1
  history. Pure lower adapters retain whole-document storage without new setup.
- Report malformed optional World/Graph data as Product integrity attention while
  keeping Core ready. Explicit Product operations retain exact errors and leave
  damaged originals unchanged.
- Separate unchanged file membership from content changes in CLI/MCP/Explorer,
  retaining raw endpoints, counts/pages and visible omitted-example counts.
- Generate only ignore rules disjoint from existing exceptions, preserving user
  files and tracked policy. Batch private Git reads and reuse verified
  request-owned endpoints without a persistent cache or weaker owner checks.
- Balanced local synthetic measurements show smaller decision-only growth and
  faster first queries, with some repeated and small operations remaining slower.
  This is not a universal speedup; P2b and Rust prototypes are not adopted.

Composition schema 2 needs a supporting reader: beta.69 and earlier reject it.
Update every client sharing a store before writing v2. Publication, installation
and active Host/MCP loading remain separate.

## 0.3.0-beta.69 — publication tracked separately

- Explain new World/Graph lineage as content changes and snapshot membership while
  retaining exact raw evidence. Reuse analysis only after source and basis validation;
  unchanged verified World/Graph content can retain its immutable identity.
- Preserve project ignore exceptions and unrelated OpenCode configuration. Show
  local connection readiness without claiming the running Host has loaded it;
  describe existing cleanup outcomes without changing exit codes or policy.
- Connect exact requested Git/LFS assets to source comparisons, terminal output and
  Graph Explorer even when no graph node exists. Keep pointer identity, local cache
  presence and payload verification separate, with no implicit remote fetch.
- Read verified linked worktrees, including external common directories, through
  reciprocal metadata checks. Keep private snapshot storage independent.
- Independent source, synthetic consumer and browser evidence covers this scope.
  Later batch/scoped performance experiments are excluded. Marketplace publication,
  installation and Host/MCP loading remain separate checks.

## 0.3.0-beta.68 — publication tracked separately

- Connect substantial staged work to a completed preserved plan source, useful
  implementation/review contributions, and judgment integration through existing
  ordinary Host tools. Keep small direct work and current authority unchanged.
- Evolve the next plan from integrated results and learned facts instead of
  resetting to the initial plan or inheriting detailed review as the next planner.
- Keep native history observations, reconstructed context, actual Host behavior
  and model-quality evidence distinct. Preserve existing recovery and managed
  execution contracts without new APIs, records or user approval rituals.

## 0.3.0-beta.67 — publication tracked separately

- Add explicit, reference-verified local cleanup for orphan World/Graph files,
  private Git refs and objects, and domain bundles. Retain current/history, exact
  byte pins, recovery records, and successful or failed source originals.
- Keep pure reads zero-write and pointer APIs synchronous. Ordinary publication
  invalidates remaining cleanup effects without adding a user approval ritual.
- Bound replacement packs in isolated storage and recover valid unindexed packs
  only during a new explicit cleanup. Preserve unknown owners, damaged content,
  partial results, and incomplete retention evidence.
- Fix rooted pack-read races and Windows scratch paths; bind ref locks to the
  verified Project, attempt, host and runtime process origin.
- Verified frozen v8 with 84 GC regressions and independent Windows synthetic
  storage/CLI review. Marketplace publication and Host loading remain separate.

## 0.3.0-beta.66 — publication tracked separately

- Preserve revision-anchored Git/World evidence with immutable snapshot storage,
  domain freshness and exact temporal lineage. Keep whole-gzip storage as the default.
- Bound move matching and expose exact path-scoped, paged lineage queries across
  Core, CLI and MCP without turning partial coverage into semantic sufficiency.
- Count completed/cancelled Todo details separately from unresolved work; retain
  branch conflicts, unknown coverage and existing conversation/startup behavior.
- Exclude actual `.lode` directories at every distribution depth while preserving
  local records and ordinary `.lode` names in support code and documents.
- No tag or GitHub Release is created for this intermediate beta. Marketplace
  publication, disk installation and current Host loading are verified separately.

## 0.3.0-beta.65 — publication tracked separately

- Explore one exact Feature through structure, recorded work, and changes/related
  impact views. Preserve selection, pinned positions, camera, independent readers
  and exact source comparisons while paging large evidence inventories.
- Keep historical state, cancellation, uncertainty and partial/omitted Todo
  coverage visible on collapsed cards. Unfamiliar currentness stays readable;
  display grouping cannot create causality, approval or current permission.
- Join Product, World, reviewed code mappings and work citations by exact source
  identity. Symbol-only mappings follow their declaring file revision without
  claiming that the entire file implements a Feature.
- Reuse request-owned verified original bytes and digests across read consumers,
  retaining ownership, freshness and integrity checks. Separate static MCP
  contract metadata from effect orchestration without changing public behavior.
- Focused synthetic tests and independent actual-browser review cover this local
  implementation. Whole-project speed, live Host/model behavior, installation
  and publication remain separate claims. No intermediate release tag is implied.

## 0.3.0-beta.64 — publication tracked separately

- Restore useful work reasons, results and remaining tasks with exact original
  references and bounded excerpts. Current direction, cancellation and uncertainty
  remain distinct from historical evidence; routine entry does not require a save.
- Continue exact graph and historical-record reads without a whole inventory scan.
  Optional raw artifact inventory has explicit byte/entry limits and coverage;
  discovery never promotes evidence into approval or recovery direction.
- Reuse minimal entry guidance and preserve user-owned installation files. Protect
  supported Claude/OpenCode child state writes only with verified call provenance;
  explicit policy settings and ordinary direct work keep their existing semantics.
- Add exact process-witnessed Claude clear continuity and request-scoped packaged
  MCP composition. Missing proof keeps normal explicit recovery and project setup
  available. Owned installed MCP launchers follow verified upgrade/rollback pointers.
- Distinguish ordinary native recovery from the optional managed compaction
  lifecycle. Offer existing Session discovery only when dependent context is
  missing; current common direction keeps its original-read expansion priority.
- Local synthetic consumer and independent source checks are recorded separately
  from actual installed Host/model behavior, CI, marketplace publication and local
  reload. Preserve beta.63 payloads; intermediate release tags are not backfilled.

## 0.3.0-beta.63 — publication tracked separately

- Run the existing checks for every pull request targeting main, regardless of
  changed paths. Preserve push filters, required checks, permissions and
  publication conditions; runtime behavior is unchanged.
- Use a new beta version because publication integrity includes the workflow
  recipe. Preserve existing beta.62 packages and publication safeguards.
  Marketplace publication and local installation remain separately verified.

## 0.3.0-beta.62 — publication tracked separately

- Restore selected Session work and Todo context with exact original references.
  Preserve historical branches, conflicting observations, uncertainty and current
  cancellation without requiring a Run or promoting work evidence to direction.
- Reuse original-file bytes within a read request and use bounded recent-work
  navigation. Keep reference digests, Project ownership and freshness checks;
  missing or changed originals remain visible.
- Present work and Todo fields concisely in CLI, MCP and Graph Explorer, with
  exact source expansion and explicit partial coverage rather than repeated bodies.
- Make new onboarding and policy Product revisions directly citable from
  SessionWork. Verify each revision family and keep identical model contents in
  different Projects separate. Preserve ownerless historical bytes and retries;
  do not infer ownership for direct citation.
- Independent source and focused synthetic consumer checks cover these changes.
  Actual Host/model/GUI behavior, marketplace publication and local installation
  remain separate verification scopes. No release tag is implied.

## 0.3.0-beta.61 — publication tracked separately

- Protect optional prompt-reference storage with Windows owner/SYSTEM-only
  DACLs and a shared, bounded helper budget. Preserve masking, Project scoping,
  POSIX permissions and ordinary work when optional capture is unavailable.
- Keep the child-write guard off by default, apply enabled checks to the exact
  call, select the installed Claude package exactly, and avoid implicit default
  routing when native binding is missing. Portable OpenCode configuration stays
  unchanged; explicit logical Session routing remains available.
- Show supported work observations, follow-ups and exact partial excerpts in
  Graph Explorer cards. Preserve exact lineage endpoints, source comparisons,
  file/hunk navigation and honest missing-original or exhausted-budget notices.
- Keep large maps responsive with cooperative placement and the existing Canvas
  overview of explored evidence. Preserve all exported records/relationships,
  search, pins and explicit Focus back to cards; do not invent graph membership.
- Validate the scoped changes with independent source/browser review and focused
  synthetic checks. Correct obsolete all-SVG assertions and use controlled clocks
  for the cleanup phase boundary without changing runtime grace periods.
  Actual Host/provider behavior, Claude `/clear`, other-PC card causes and
  real-project performance remain unverified. Marketplace publication and local
  installation still require separate confirmation; no release tag is implied.

## 0.3.0-beta.60 — publication tracked separately

- Make Graph Explorer maps title-first, with per-card details and independently
  folded reading cards. Preserve intentional expansion, scroll, selection,
  camera and pins; measure changed card bounds without rearranging the graph.
- Show evidence-backed direct groups without inventing membership or edges.
  Keep source freshness, missing originals and recorded conditions available
  when expanded, including unfamiliar states.
- Connect Source-layer imports/calls to existing exact source comparisons by
  path and digest. Open code context explicitly and retain added/removed lines,
  file/hunk navigation and conservative missing-path/rename explanations.
- Verify the requested UI in a real localhost browser on synthetic reader
  output, alongside focused source tests. This is not proof of actual Host
  use, large-graph browser performance, 200% text or all long-body scrolling.
  Source/PR readiness is not marketplace publication or local installation.

## 0.3.0-beta.59 — publication tracked separately

- Write portable Claude Code, Codex, and OpenCode MCP launch lines. Shared
  `.mcp.json` and `opencode.json` use `node` plus a project-relative script or
  the client placeholder (`${CLAUDE_PLUGIN_ROOT}`, `${PLUGIN_ROOT}`,
  `{env:LODE_PLUGIN_ROOT}`). Absolute Node and install paths stay out of those
  files. Scan tracked files and three-client init output for concrete personal
  home paths, with the marketplace negative fixture allowlisted. Replace the
  personal Windows LSP fixture path. Default graph-explorer HTML remains a
  local report; `--share` still omits generated machine paths.
- Add an optional MCP subagent state-write guard. It is off unless
  `LODE_SUBAGENT_WRITE_GUARD=enforce`. Enforcement rejects non-read-only Lode
  tools from a subagent caller with `SUBAGENT_STATE_WRITE_REJECTED`. Claude
  uses the existing child `agent_id`, Codex uses `_meta.agent_id`,
  `_meta.subagent`, or a `SubagentStart` observation, and OpenCode uses a
  child session `parentID` in the exact pre-execution hook. OpenCode applies the
  same catalog read-only hint and shared policy without cross-call tickets. The
  default stays off, so a subagent can still record canon and checkpoints.
- Restore a bounded, redacted, local user-prompt reference after compaction
  or clear. Claude Code and Codex capture `prompt` on `UserPromptSubmit`,
  freeze it on `PreCompact`, and append it from `SessionStart` `compact` or
  `clear` when it fits. OpenCode captures `message.part.updated`, freezes it
  in `experimental.session.compacting`, and appends it once on the next system
  transform after `session.compacted` or a `clear` `command.executed` event.
  References are scoped by verified Project identity and caller, preserving
  explicit same-Project relocation without leaking between Projects. The text
  is non-authoritative. The checkpoint remains the recovery source.
- Resolve OpenCode's empty env-expanded launch path only from a hash-verified
  managed original bound to the current package. Keep user-owned, edited and
  unrelated commands unchanged. Verify actual selected installation paths
  after synthetic distribution upgrade and rollback, not a releaseId substring.
- This source entry is not publication proof. No intermediate tag or GitHub
  Release is created for this beta.

## 0.3.0-beta.58 — publication tracked separately

- Collapse selection tools on narrow screens and fit graph labels using measured
  extents; retain selection actions, pinned positions and graph authority limits.
- Prefer exact declaration identifiers in graph queries without turning ordinary
  words into semantic intent or excluding documents. Request-local lookup reuse
  preserves freshness and integrity checks; no material speedup was measured.
- Show exact cited historical text when a current file is missing. Display only
  bounded, byte-verified historical rename candidates, never inferred identity,
  causality or a replacement current path. Preserve UTF-8 BOM evidence.
- Correct remaining CLI display labels, add English/Korean security and
  contribution guidance, and include those documents in distribution payloads.
- Consolidate duplicate storage test files and legacy fixture setup, and remove
  redundant discovery-only subprocesses without weakening real process tests.
- Enable GitHub private vulnerability reporting and link its reporting form in
  both security documents; no response SLA or support window is promised.
- Actual browser GUI acceptance and the reported 7.3-second query remain
  unverified.
  Local and synthetic checks do not prove GUI, Host loading or provider behavior.

This source entry is not publication proof. Verify the exact source commit's CI
and each canonical/compatibility marketplace marker separately. No intermediate
tag/GitHub Release, local installation or MCP reload is included.

## 0.3.0-beta.57 — published to Codex and Claude marketplaces

Source: `e77c8e84ba82bbc70764110087d8485b2dbd7973`.
CI [39610882032](https://github.com/binary1215/lode/actions/runs/39610882032)
completed successfully. Canonical and compatibility Codex/Claude marketplace
branches were verified against this source. No GitHub Release or tag was made
for this intermediate beta, under the publication policy above. These are
publication records, not proof that a particular Host has reloaded the package.

- Use the existing controlled cleanup clock before invalid-transport requests
  start automatic shutdown. Keep all named cases and require exact native exit,
  verified tree cleanup and PID absence; do not change production grace periods
  or reinterpret uncertain cleanup as success.
- Carry forward beta.56's graph multi-selection UX. Actual browser GUI acceptance
  remains pending; a successful CI run is not GUI or Host reload evidence.

## 0.3.0-beta.56 — not published

Source: `be9bcacae377babe3aa425172661b5b9d9820847`.
CI [39602422243](https://github.com/binary1215/lode/actions/runs/39602422243)
failed two invalid-transport cleanup tests; marketplace publication was skipped.
The original failure remains recorded separately from the beta.57 repair.

- Keep multiple selected records and exact-linked file comparisons open together.
- Separate reading focus from exposure and camera; add rectangle selection,
  repeatable boundary expansion, contribution folding and real view history.
- Highlight selected connection branches with fixed component references, all
  equal shortest predecessors and original directions; do not infer causality.
- Keep large selections accessible through paging and cancellable calculations.
  These are local read-only presentation changes, not new authority or gates.
- Synthetic UI regressions are not actual browser/GUI acceptance.

## 0.3.0-beta.55 — published

Source: `fe731c88183f021e05c9a1a6e8bb7ac34890cd9c`.
CI [39581040674](https://github.com/binary1215/lode/actions/runs/39581040674)
succeeded; Lode and compatibility Codex/Claude marketplace branches were verified.

- Preserve selected graph context during search while retaining explicit scope.
- Explain verified copied/pending Project locations without adopting them in status.
- Omit generated local metadata with `graph-explorer --share`; retain original
  evidence and disclose exact HTML size without a size gate.
- Correct relocation/CLI guidance, human-facing Lode labels and missing-source
  explanations. These changes do not add a new MCP tool or recovery authority.

## 0.3.0-beta.54 — published

Source: `d0c12fe20ad0759efedb096542ecd7ccf47af2a3`.
CI [39562855184](https://github.com/binary1215/lode/actions/runs/39562855184)
succeeded; Lode and compatibility Codex/Claude marketplace branches were verified.
Preserved immediate Session-loss diagnostics and aligned the explicit-relocation
regression fixture with supported resume behavior.

## 0.3.0-beta.53 — not published

Source: `22d471e18e0ebbe82b8ea07612cc749598ae20c4`.
Added scalable graph navigation, exact context detail and explicit Project-folder
relocation. CI failed two regression tests; marketplace publishers were skipped.
The corrected successor is beta.54, not a replacement of this source history.

## 0.3.0-beta.52

Source: `4883322`. Retained recorded context provenance in shared graph views.

## 0.3.0-beta.51 — not published

Source: `465120c`. Aligned graph presentation and scan signatures. CI failed;
do not interpret this version as a successfully published marketplace release.

## 0.3.0-beta.50 / beta.49

Sources: `3327dfc` / `a2a9b08`. Added compute-output retries up to 512 MiB and
raised the default compute-output budget to 64 MiB, respectively. These entries
describe source changes, not an independent assertion of publication status.
