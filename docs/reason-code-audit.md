# Reason code audit

Surveyed: 2026-11-12, on 0.3.0-beta.115 (`main` b466613). All counts and
the list of documented codes were taken again for 0.3.0-beta.148, which adds
six codes: four for ChangeSet and VCS evidence records, one for a document change
that would remove stored Policies unseen, and one for a storage cleanup whose
question about the drive was answered too late. They were taken once more for the
change after it, which adds a code for a watched Project folder that is gone and
removes the code for the deleted ArcadeDB retry option. The script does not count
this report itself.

This audit counts, for every reason code in `REASON_CODES`
(`scripts/lib/core/errors.mjs`), what uses the code itself rather than its
message. It changes no code. It is the survey step of design item 4.6. A later
merge step may group codes nothing uses; this audit only gives the numbers and
the candidates for that decision.

Regenerate the numbers with `node scripts/audit-reason-codes.mjs`. Add `--json`
for every row.

## Method

The script reads every tracked file once and classifies each occurrence of a
listed code:

| Category | Where | Counts as |
| --- | --- | --- |
| prefix branch | shipped `code.startsWith("PREFIX")` | consumed |
| branch | shipped line that compares it (`===`, `!==`, `case`, `includes`, `has`, `test`) | consumed |
| keyed | shipped object key (`CODE: …`) | consumed |
| listed | shipped array or `Set` literal entry | consumed (usually a branch set) |
| Go | `native/**/*.go` | consumed (the native supervisor or ArcadeDB bridge emits or reads it) |
| documented | English `docs/`, `README.md` or `skills/` | documented |
| tested | `test/`, `scripts/verify-*`, codemods | tested |
| emit | any other shipped occurrence (`fail(…)`, a `code` field) | neither |

A **quiet** code is neither consumed nor documented. Nothing outside its own
`throw` reads it, so an agent or a user learns only from the message. The counts
are line-based and heuristic. A comparison split over several lines can be
missed, and so can a code passed through a variable. A quiet code is therefore a
candidate to check, not a proven unused one.

## Summary

| Measure | Codes |
| --- | --- |
| Listed in `REASON_CODES` | 2,616 |
| Consumed in shipped code or Go | 391 |
| — compared directly | 174 |
| — covered by a prefix branch | 20 |
| — only keyed in a map | 25 |
| — only listed in an array or `Set` | 182 |
| — named in Go sources | 5 |
| Documented in English docs or skills | 71 (10 in skills) |
| Asserted by tests or verifiers | 914 |
| **Quiet** | **2,197** (84%) |
| — quiet but asserted by a test | 634 |
| — quiet and never asserted | 1,563 |
| With a legacy `HEAD_*` spelling still carried | 121 |

**Prefix branches.** Four prefixes branch on a group of codes:
- `CONVERSATION_PATH` (4 sites, `conversation-messaging.mjs`);
- `SOURCE_EXPORT_` (`portable-source-originals.mjs`);
- `SESSION_RESTORE_` and `SESSION_RUN_` (`recovery-checkpoint-diagnosis.mjs`).

Merging codes inside those groups changes behaviour unless the prefix is kept.

**Not emitted by shipped JavaScript:** seven codes appear only in verifiers:
- `LIVE_CODEX_E2E_*` (3);
- `LIVE_RUNTIME_E2E_OPT_IN_REQUIRED` and `LIVE_RUNTIME_E2E_SETTING_CONFLICT`;
- `PROCESS_SUPERVISOR_VERIFY_ERROR`;
- `RUNTIME_LIFECYCLE_VERIFY_ERROR`.

## By area

The area is the code's first word. Areas with at least 20 codes:

| Area | Codes | Consumed | Documented | Quiet | Quiet, tested |
| --- | --- | --- | --- | --- | --- |
| `INVALID_*` | 574 | 59 | 5 | 513 | 100 |
| `CODEX_*` | 180 | 13 | 0 | 167 | 71 |
| `PROJECT_*` | 127 | 41 | 5 | 83 | 25 |
| `PRODUCT_*` | 123 | 20 | 12 | 98 | 25 |
| `RUNTIME_*` | 92 | 11 | 1 | 81 | 29 |
| `ARCADEDB_*` | 82 | 12 | 0 | 70 | 16 |
| `DOCUMENT_*` | 79 | 7 | 3 | 71 | 11 |
| `ONBOARDING_*` | 75 | 8 | 3 | 67 | 11 |
| `WORKER_*` | 61 | 18 | 0 | 43 | 24 |
| `SESSION_*` | 48 | 18 | 2 | 30 | 15 |
| `SNAPSHOT_*` | 46 | 13 | 3 | 31 | 16 |
| `SOURCE_*` | 45 | 23 | 0 | 22 | 7 |
| `REFRESH_*` | 42 | 2 | 3 | 39 | 3 |
| `UNSUPPORTED_*` | 42 | 6 | 0 | 36 | 8 |
| `CLAUDE_*` | 41 | 1 | 0 | 40 | 10 |
| `CHANGE_*` | 37 | 3 | 1 | 34 | 5 |
| `GRAPH_*` | 34 | 2 | 2 | 30 | 12 |
| `WORK_*` | 34 | 7 | 3 | 26 | 6 |
| `CONVERSATION_*` | 33 | 8 | 2 | 23 | 7 |
| `FEATURE_*` | 33 | 4 | 0 | 29 | 7 |
| `DISTRIBUTION_*` | 31 | 0 | 0 | 31 | 10 |
| `DUPLICATE_*` | 30 | 3 | 0 | 27 | 7 |
| `HISTORICAL_*` | 30 | 1 | 0 | 29 | 2 |
| `RUN_*` | 30 | 3 | 1 | 27 | 13 |
| `CONFORMANCE_*` | 27 | 5 | 1 | 22 | 8 |
| `PREPARED_*` | 27 | 3 | 0 | 24 | 8 |
| `TEMPORAL_*` | 27 | 3 | 0 | 24 | 7 |
| `BOUNDED_*` | 26 | 6 | 0 | 20 | 8 |
| `COMPACTION_*` | 25 | 6 | 0 | 19 | 8 |
| `NATIVE_*` | 25 | 2 | 2 | 21 | 8 |
| `USER_*` | 25 | 10 | 0 | 15 | 13 |
| `WORLD_*` | 24 | 6 | 4 | 18 | 5 |
| `GC_*` | 23 | 0 | 1 | 22 | 4 |
| `OBSERVATION_*` | 21 | 7 | 0 | 14 | 2 |
| `UNKNOWN_*` | 21 | 2 | 0 | 19 | 2 |
| `POST_*` | 20 | 0 | 0 | 20 | 1 |

Quiet codes by last word:

| Last word | Quiet codes |
| --- | --- |
| (`INVALID_*` prefix) | 513 |
| `MISMATCH` | 389 |
| `CONFLICT` | 103 |
| `INVALID` | 90 |
| `REQUIRED` | 85 |
| `ERROR` | 85 |
| `MISSING` | 65 |
| `UNAVAILABLE` | 62 |
| `DRIFT` | 57 |
| `FOUND` | 51 |
| `LIMIT` | 40 |

## Documented codes

These 71 codes are named in English docs or skills (10 in skills), so an agent
may branch on them:
- `CHAIN_BUILD_CHANGED`, `CHAIN_TOOL_NOT_CHAINABLE`,
  `CHAIN_TOOL_REFUSED`, `CHANGE_SET_BASE_SNAPSHOT_MISMATCH`
- `COMPUTE_OUTPUT_LIMIT`, `CONFORMANCE_RESOLUTION_STALE`,
  `CONVERSATION_ENTRY_BASIS_CHANGED`, `CONVERSATION_NOT_SENT`
- `DIVERGENT_DEPLOYMENT_RESULT_REPLAY`, `DOCUMENT_CHANGE_PRODUCT_MODEL_VERSION_LOSS`,
  `DOCUMENT_CHANGE_PROJECTION_LIMIT`, `DOCUMENT_PROJECTION_UNREVIEWED_DRIFT`
- `GC_FILESYSTEM_ANSWER_LATE`, `GRAPH_PROJECTION_STALE`,
  `GRAPH_SNAPSHOT_RECEIPT_SELF_REFERENCE`, `INVALID_SESSION_INPUT`
- `INVALID_SESSION_WORK_EVIDENCE`, `INVALID_SNAPSHOT_COMPOSITION`,
  `INVALID_TOOL_ARGUMENTS`, `INVALID_WORLD_MODEL_STORE_DOCUMENT`
- `LOCAL_MUTATION_CLEANUP_FAILED`, `LOCAL_WORKER_BACKEND_UNAVAILABLE`,
  `LOCAL_WORKER_EFFORT_UNAVAILABLE`, `LOCAL_WORKER_RUNTIME_MODEL_MISMATCH`
- `LOCAL_WORKER_RUNTIME_UNRESOLVED`, `MANAGED_OPERATION_NOT_ON_DEFAULT_SURFACE`,
  `NATIVE_HOOK_DIRECT_INGRESS_REQUIRED`, `NATIVE_HOOK_INGRESS_REQUIRED`
- `NOT_INITIALIZED`, `NO_PENDING_REVIEW`,
  `ONBOARDING_PRODUCT_CANON_CONFLICT`, `ONBOARDING_PRODUCT_CANON_DRIFT`
- `ONBOARDING_PRODUCT_SUCCESSOR_UNVERIFIABLE`, `OPERATION_REMOVED`,
  `PRODUCT_GRAPH_BUILD_STALE`, `PRODUCT_GRAPH_CHECK_FOLDER_INVALID`
- `PRODUCT_GRAPH_CHECK_LIMIT`, `PRODUCT_GRAPH_CHECK_TARGET_MISSING`,
  `PRODUCT_GRAPH_CHECK_WRITE_FAILED`, `PRODUCT_GRAPH_NODE_NOT_FOUND`
- `PRODUCT_GRAPH_NOT_BUILT`, `PRODUCT_GRAPH_NOT_REPRODUCIBLE`,
  `PRODUCT_GRAPH_QUERY_BASIS_CHANGED`, `PRODUCT_GRAPH_RUN_LIMIT`
- `PRODUCT_GRAPH_RUN_TARGET_MISSING`, `PRODUCT_GRAPH_SOURCE_TOO_LARGE`,
  `PROJECT_DOCUMENT_TARGET_NOT_PREPARED`, `PROJECT_GRAPH_RECORD_LIMIT`
- `PROJECT_NOT_READY`, `PROJECT_RELOCATION_AVAILABLE`,
  `PROJECT_RELOCATION_PENDING`, `RECOVERY_BASIS_NOT_HELD`
- `REFRESH_POINTER_CONFLICT`, `REFRESH_WATCHED_FOLDER_GONE`,
  `REFRESH_WRITER_BUSY`, `RUNTIME_ADAPTER_CONTROL_NOT_ENABLED`
- `RUN_RESULT_LEGACY_INTEGRATION_PENDING`, `SESSION_PATH_ESCAPE`,
  `SESSION_SELECTION_LOST`, `SINGLE_SESSION_ENTRY_AVAILABLE`
- `SNAPSHOT_GIT_EXECUTABLE_UNAVAILABLE`, `SNAPSHOT_POINTER_TARGET_MISSING`,
  `SNAPSHOT_STORAGE_DRIFT`, `STORAGE_VERSION_MISMATCH`
- `WORK_DOCUMENT_CONFIGURATION_CHANGED`, `WORK_DOCUMENT_NAME_OCCUPIED`,
  `WORK_DOCUMENT_RECORD_TAMPER`, `WORLD_MODEL_CANON_BASIS_CONFLICT`
- `WORLD_MODEL_NOT_BUILT`, `WORLD_MODEL_SNAPSHOT_MISSING`,
  `WORLD_MODEL_SNAPSHOT_RELEASED`

## Merge candidates

These are proposals for the merge decision, not changes. Every candidate keeps
the human-readable message. Under design 4.6, the old code is still returned in
a separate response field for two minor versions.

1. **Keep as is.** Keep all 391 consumed codes and the 71 documented ones. Inside
   the four prefix-branch groups, keep at least the prefix.
2. **First candidates.** These are the 1,563 quiet codes that no test asserts.
   Group each area's codes by their last word into one area code, for example
   `PRODUCT_*_MISMATCH` → `PRODUCT_MISMATCH` and `CODEX_*_INVALID` →
   `CODEX_INVALID`. No test needs to change; only the registry list and the emit
   sites do.
3. **Second candidates.** These are the 634 quiet codes that tests assert. They
   are the same kind of grouping, but each test assertion has to move to the area
   code or the old-code field.
4. **`INVALID_*` (574).** This is the largest family and mostly input or record
   shape checks. One `INVALID_INPUT` (caller input) and one `INVALID_RECORD`
   (stored record) would cover most of it. Only 59 are consumed and 5
   documented.
5. **Out of scope for merging.** The 121 codes that still carry a `HEAD_*`
   legacy spelling follow the 3.6 alias period first.

**Not decided here:**
- whether to merge at all;
- the area code names;
- whether a merged code also returns the old code;
- external consumers outside this repository (Host integrations, user scripts),
  which this audit cannot see.
