# Document change review and application

Protocol version: `0.1.0`

Application receipts are P3 evidence under the
[`AuthorityPlaneContract`](authority-plane-contract.md). The applied Product Canon
child GraphSnapshot is built before its receipt exists, so that named snapshot
must exclude the receipt. Only a later audit child may include it; Core verifies
the changed graph identity, parent SourceSnapshot, same-snapshot exclusion, and
child inclusion and rejects causal self-reference.

## Purpose

Generated Markdown is a deterministic human-facing projection of a verified `GraphSnapshot`. An edited page is therefore evidence of a proposed product change, not a new source of authority. This contract defines the explicit transition:

```text
edited generated Markdown
  -> immutable DocumentChangeCandidateSet
  -> explicit user ReviewDecision
  -> exact complete Product Model revision
  -> verified Product Canon write
  -> child SourceSnapshot and GraphSnapshot
  -> reconciled deterministic Markdown
  -> immutable application receipt
  -> later audit SourceSnapshot and GraphSnapshot
```

No Markdown parser or model is allowed to infer the authoritative Product Model from the edited prose. An accepting review must include the complete structured `resultingProductModel` selected by the user.

## Authority boundary

`DocumentChangeCandidateSet` and each candidate remain immutable evidence with false instruction and promotion authority. They are never relabeled after review.

An accepting `ReviewDecision` has:

- `decisionScope: document-to-product-canon`;
- `authority: explicit-user-document-change-review`;
- `instructionAuthority: true`;
- `promotionAuthority: true`;
- an exact partition of accepted and rejected candidate identities;
- the candidate, DocumentProjection, GraphSnapshot, SourceSnapshot, previous Product Model, and resulting Product Model identities;
- a required user rationale.

A rejection is still an explicit user ReviewDecision, but has `promotionAuthority: false` and no resulting Product Model.

The application receipt is evidence of what happened. It has no independent instruction or promotion authority.

## Review input

The CLI accepts a strict JSON object:

```json
{
  "candidateSetId": "document-change-candidate-set-...",
  "disposition": "accept-all",
  "acceptedCandidateIds": [],
  "resultingProductModel": {
    "schemaVersion": 1,
    "featureGroups": [],
    "capabilities": [],
    "features": [],
    "requirements": [],
    "constraints": [],
    "decisions": []
  },
  "rationale": "Explicit user rationale",
  "apply": true
}
```

The example is a version 1 model. A Project whose Canon has Policies uses `"schemaVersion": 2` and repeats its `policies` array with every Policy it keeps: a Policy that the array does not list is removed from the Canon.

Supported dispositions are `accept-all`, `accept-selection`, and `reject`.

- `accept-all` rejects an explicit `acceptedCandidateIds` list and accepts the complete candidate set;
- `accept-selection` requires a non-empty unique subset and rejects the complement;
- `reject` forbids accepted candidates and a resulting Product Model;
- accepting dispositions require a complete Product Model that differs from current Canon;
- a Product Model of a lower `schemaVersion` than the stored one is refused when the stored one has Policies, because version 1 cannot hold them (`DOCUMENT_CHANGE_PRODUCT_MODEL_VERSION_LOSS`). The refusal says how many Policies would be lost, names the first ten and writes nothing. To remove a Policy on purpose, hand in a model of the stored version without it. When there is no Policy to lose, the lower version is accepted;
- a version 2 Product Model without a `policies` list (the key is missing or `null`) is refused in the same way when the stored one has Policies (`DOCUMENT_CHANGE_POLICY_REMOVAL_NOT_EXPLICIT`). Give the list: with the Policies you keep, without those you want to remove; an empty list removes all of them. When there is no Policy to lose, the model is accepted without the list;
- `apply` defaults to `true`; `false` records a review that must later be applied explicitly.

A waiting review recorded by an earlier Lode can still hold such a lower version. Applying it is refused in the same way and changes nothing; that review stays unapplied. Because the same pages always give the same candidate set, change one of the edited pages again, capture, and review the new candidate set with a model of the stored version. An application that had already written the model before it was interrupted still finishes.

A limit of this release: a review that removes every Policy cannot be recorded with `apply: false` and then applied in one step. The stored review does not record whether the `policies` key was given, so Lode cannot tell a forgotten list from an empty one. `world-docs-apply` therefore refuses such a review, writes nothing and leaves it waiting. To confirm the removal, hand in the same review through `world-docs-review` once more, with `"policies": []` and `apply` set to `true`; this applies the waiting review itself and records no second one. Everything else in the call must match the recorded review, which `world-docs-review-read` shows; otherwise it is refused with `DOCUMENT_CHANGE_ALREADY_REVIEWED`. The same holds for a review handed in with an empty list and `apply: true` whose application stopped before the model was written, for example because the World was out of date (`DOCUMENT_CHANGE_WORLD_MODEL_STALE`): rebuild the World, then hand in the same review again. A waiting review whose list still names a Policy is applied as usual.

The full target model is deliberate. It prevents arbitrary Markdown text, headings, links, or generated layout from becoming an implicit Product Canon patch.

## Validation and failure boundaries

Before recording a review, the implementation verifies:

- project readiness and absence of an active or pending-review Run;
- candidate-set content identity and exact project scope;
- the current published bytes still match the captured proposal;
- the base DocumentProjection and GraphSnapshot remain available and digest-valid;
- accepting reviews still target the same Product Canon used by the candidate projection;
- the complete resulting Product Model passes strict keys, references, hierarchy, and cycle validation;
- one candidate set cannot receive conflicting ReviewDecisions.

Before application, it verifies the durable review and target Product Model revision and distinguishes the reviewed Canon, its exact approved result, and a later unrelated Canon. Non-document source drift still requires reconciliation; drift caused by this exact approved Canon can be rebuilt. Publication accepts only each reviewed preimage or exact target content, so partial publication can resume without overwriting later user edits.

An accepted application writes only the reviewed Product Model, derives revision parents, builds and verifies a child SourceSnapshot and GraphSnapshot, and then replaces the reviewed published drift with deterministic Markdown from that graph. A rejection does not mutate Canon. After either outcome, the immutable receipt is projected into a subsequent audit child GraphSnapshot and the deterministic Markdown view is advanced to that audit graph.

The receipt deliberately names the pre-audit application outcome. It cannot name the same GraphSnapshot that contains it because that would create a content-hash cycle. The later audit graph is derived evidence only; the immutable ReviewDecision and application receipt remain the authoritative transition records.

Failure does not roll back an already applied approved Canon or blanket-restore documents. The same durable decision resumes missing projections, including rejection after partial publication; no second approval is required. Status separates Canon application from projection readiness. A narrow P3 Evidence basis binds the review hash to the before-World identity, without copying approval or document bodies. Older interrupted work without that basis can reconstruct from the verified reviewed graph rather than demand reapproval. The existing candidate and immutable target projection supply preimage/target bytes. Later Canon, document pointers, and third-party edits are preserved; an old receipt is historical success, not a claim that current projections are ready. Canon replacement writes a temporary file with a unique name beside the Canon file and renames it over the Canon. After a failure it removes only the temporary file that this call created and that is unchanged; temporary files of other calls stay.

## Artifacts

```text
.lode/document-changes/
  candidate-sets/<document-change-candidate-set-id>.json
  review-decisions/<document-change-review-decision-id>.json
  product-model-revisions/<product-model-id>.json
  applications/<document-change-application-id>.json
  application-bases/<document-change-review-decision-id>.json
```

The application receipt binds:

- ReviewDecision and CandidateSet identities and hashes;
- previous and resulting Product Model identities and hashes;
- before and after World Model, SourceSnapshot, and GraphSnapshot identities;
- the resulting DocumentProjection identity and hash;
- whether Canon changed;
- `activeRunMutation: none`.

All semantic identities are content-derived. Git commits, branches, GraphDB record IDs, provider sessions, filesystem locations, and timestamps do not participate.

## CLI

```text
lode-agent world-docs-review <project> --input <review.json>
lode-agent world-docs-apply <project> --review <document-change-review-decision-id>
lode-agent world-docs-review-status <project> --candidate-set <document-change-candidate-set-id>
lode-agent world-docs-review-read <project> --review <document-change-review-decision-id>
lode-agent world-docs-application-read <project> --application <document-change-application-id>
```

## Read-only MCP

```text
lode_document_change (candidates)
lode_document_change (review_status)
lode_document_change (review)
lode_document_change (application)
```

These four actions only read. No MCP action records or applies a document-change review. Other MCP tools can change Canon after a separate user decision (`lode_onboarding`, `lode_product`) or publish documents (`lode_projection` with `markdown_projection_build`, `lode_work_document`, `lode_project_document`).

## What Lode does not do

- take structured Product Model changes out of prose;
- approve or apply a change by itself;
- synchronize documents in both directions or resolve conflicts;
- publish this Markdown view of the graph to Obsidian or Notion. Work and Project documents have their own publication; see [work documents](work-document-projection.md).
