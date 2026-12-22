# ComputeAdapter and WorkerProtocol baseline

Read [`architecture.md`](architecture.md) and
[`authority-plane-contract.md`](authority-plane-contract.md) before changing
this plane.

## Purpose and current boundary

`ComputeAdapter` separates deterministic heavy computation from the JavaScript control plane without transferring product authority, runtime authority, or semantic identity to an implementation language. Contract version `0.3.0` and WorkerProtocol version `0.2.0` are active.

`JsReferenceComputeAdapter` runs deterministic operations in-process. It is the only backend Lode ships, and `repository.scan.v1` uses it directly: World Model scanning selects no other backend and has no fallback path. An earlier Go worker was measured slower on small and medium inputs and only marginally faster on a large one, never ran a user's scan, and was removed.

## Authority boundary

Every adapter descriptor must declare:

- `authority: computation-only`;
- `instructionAuthority: false`;
- `promotionAuthority: false`;
- `controlAuthority: false`;
- `mutatesProject: false`;
- `mutatesCanon: false`;
- `semanticIdentity: backend-neutral-canonical-output`.

Every request and response records `authorityEffect: none`. Result validation recursively rejects any instruction, promotion, control, canonical, or unique-authority flag unless its value is exactly `false`. This is a defense-in-depth boundary; operation-specific validators must still reject output that falls outside the operation schema.

The JavaScript control plane remains responsible for Product Canon writes, ReviewDecision, candidate promotion, Context policy, CLI/MCP integration, and backend selection.

## Canonical WorkerProtocol

A `ComputeRequest` contains:

```text
schemaVersion, protocol, kind, requestId,
operation, input, inputDigest,
semanticProducer, limits, authorityEffect
```

An operation name is explicitly versioned, for example `repository.scan.v1`. Input must be plain finite JSON. Canonical object-key ordering determines `inputDigest`; protocol version, operation, input digest, semantic producer, and normalized limits determine the content-derived `requestId`.

A `ComputeResponse` echoes the request identity and contains:

```text
status, result, resultDigest,
warnings[], errors[], authorityEffect
```

Successful output must be complete, canonical JSON within `maxOutputBytes`, free of authority escalation, and match its SHA-256 result digest. Failed output has no partial result or digest and requires at least one structured error. Warning and error records are canonically ordered. Request/response mismatch, extra fields, malformed JSON, digest drift, unsupported operations, and partial results fail closed.

## Resource and cancellation contract

Normalized limits record:

- timeout;
- maximum input and output bytes;
- maximum files;
- maximum bytes per file;
- maximum total source bytes.

The default `maxOutputBytes` is **64 MiB (67,108,864 bytes)**. Without an explicit
caller output budget, a validated error containing only `COMPUTE_OUTPUT_LIMIT`
allows **64 → 128 → 256 → 512 MiB**, at most three retries after the first attempt.
A complete UTF-8 JSON response may be at most **512 MiB (536,870,912 bytes)**,
including its envelope, not just `result` or displayed output.
An explicit output budget, including an explicit default, remains exact without
automatic growth. Input, source, artifact, Markdown and MCP limits do not change.
The generic executor shares one deadline and cancellation signal across attempts;
identity, digest, permission, mixed errors, malformed output and adapter failures
are not growth triggers.

JavaScript reference operations retain a private canonical completed result for
the invocation and re-envelope it, without running the handler again. Incremental
repository scans likewise scan once and re-envelope the same captured facts;
this synchronous scan does not acquire a new executor timeout. Initial production
scans use the same retained-result path. No retry
repeats installation, World/document writes or persists an attempt artifact.
Other adapters can re-execute only their computation-only contract with the same
frozen request input; a repeated filesystem observation is not proof of the same
source snapshot. Each result must be complete, validated and freshness-checked by
its consumer.

Every larger budget has a new content-derived `requestId`; input, producer,
non-output limits, and the digest of the same complete result remain unchanged.
Attempt budgets, retry count and ceiling are operational diagnostics, not semantic
or authority state. Exhaustion reports the final budget and original cause;
output is never silently truncated. The 512 MiB byte ceiling is not a memory or
JSON-runtime capacity guarantee: string-capacity failures are reported separately
and never retried as output overflow. Envelope bytes and digest are verified
without building a second giant response string.

The control-plane executor applies timeout and external cancellation to an `AbortSignal`, clears timers and listeners in all outcomes, and returns elapsed time only as operational diagnostics outside the protocol response. JavaScript reference handlers must cooperatively observe that signal; therefore untrusted or non-cooperative work is not eligible for the in-process backend.

## Conformance

`verifyComputeAdapterConformance` sends the exact same immutable request to the JavaScript reference adapter and a candidate adapter. The complete canonical protocol responses must match, not only a selected field. Its content-derived report records fixture names, operations, request IDs, statuses, and result digests.

Conformance proves equivalence only for the supplied fixtures. An operation cannot move to another backend until its operation-specific schema, deterministic JavaScript implementation, failure fixtures, representative benchmark corpus, and semantic identity checks exist.

`worker.health.v1` returns a canonical authority-free readiness result and is the smallest conformance operation.

The tracked `repository.scan.v1` corpus covers JavaScript, Python, Markdown/Unicode, configuration, Dockerfile, test classification, excluded directories, explicit source scope, unsupported files, managed projections, invalid roots, and resource-limit failures. Canonical JSON uses JavaScript UTF-16 key ordering and escaping.

## Recorded diagnostics

Operational diagnostics record the backend, the adapter name and the execution mode. A World Model pointer also keeps the fields `fallbackUsed`, `fallbackReasonCode`, `workerRelativePath` and `workerSha256`, so its shape does not change; new pointers record no fallback and no worker. Pointers written by earlier versions may record `fallbackUsed: true` with a `GO_WORKER_*` reason. That described the backend selection only, and those pointers stay readable. Diagnostics are excluded from semantic output and content-derived identities.

## Repository scan v1

`repository.scan.v1` accepts an absolute project root only as an operational input. Its validated semantic result contains the content-derived `RepositorySourceScope`, normalized relative paths, content digests, sizes, classifications, languages, symbols, dependencies, import bindings, calls, skip counts, and a content-derived `scanId`. The scope has user-selected observation-boundary authority only and explicitly has no instruction or promotion authority. The result contains no absolute root, backend name, PID, timing, GraphDB identifier, Git requirement, source text, instruction authority, or promotion authority.

The World Model consumes only a successfully validated complete result. Any other implementation must use the same source-analysis producer version and canonical ordering. Backend name, execution mode, request ID, result digest, and elapsed time remain pointer or caller diagnostics outside the World Model snapshot identity.

The tracked corpus under `benchmarks/repository-scan-v1/basic` covers file, symbol, dependency, binding, call, Unicode, classification, exclusion, and failure behavior. `npm run benchmark:repository-scan` repeats the reference operation, fails on semantic identity drift, and reports timing only as non-semantic diagnostics.

## Explicitly deferred

- compute-backed graph construction, traversal, or Context selection operations;
- benchmark-based migration of file scanning, parsing, World Model construction, graph traversal, or Context selection;
- native backends.
