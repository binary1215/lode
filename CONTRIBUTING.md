# Contributing

[한국어](CONTRIBUTING.ko.md)

Keep changes tied to a concrete behavior or counterexample. Preserve existing
work, author credits, source identities and the distinction between evidence,
approval and execution. Avoid broad rewrites or new gates for ordinary work.

## Check a change

Use Node.js 24 or later, as declared in package.json, and Go for the native
supervisor, in the version named in `native/lode-agent-worker/go.mod` or later.
The suite needs a built supervisor. `npm test` uses the one in the folder named by
`LODE_AGENT_PROCESS_SUPERVISOR_FIXTURE_ROOT` when both the program and its manifest
are there; otherwise it builds one from the source first.
Start with the affected tests; retain meaningful case names, failure assertions,
skip reasons and per-test temporary roots. Shared helpers must create fresh
mutable state per call. Do not replace process ownership tests with mocks.

The suite runs in one process. A test that leaves a `LODE_AGENT_*` or
`HEAD_AGENT_*` (the older prefix) variable changed fails, so put it back in `t.after`. Declare a
test for one operating system with `{ skip: condition && "other-os: reason" }`
and add its name to `test/fixtures/skip-ledger.json` for every system that skips
it; `node --test test/npm-test-entrypoint.test.mjs` checks that on any system.

Run these before a pull request; CI refuses a change that fails one of them:

```text
npm run format:check
npm run verify:docs
npm test
```

CI runs more than these. The full list is in
`.github/workflows/go-worker-build-release.yml`.

Select additional native, distribution or runtime checks according to the
affected contract. Preserve failed logs rather than repeating until a pass.
Record the tested source identity, command, actual result and remaining limits.
Clean up owned processes by exact identity, never by a shared process name.

## Describe what was verified

Keep English and Korean documentation aligned. Separate source/unit tests,
synthetic protocol tests, actual browser GUI, live provider behavior, publication,
installation and Host reload. A passing test or review does not imply the others.

A version bump sets the same version in `package.json` and
`.codex-plugin/plugin.json` and adds an entry for it to both CHANGELOG.md and
CHANGELOG.ko.md, with the same number of top-level points in each. A test compares
the changelogs with `package.json`; CI compares the two version fields.

Merging a version bump to `main` publishes it: the workflow asks nobody and updates
the marketplace branches once its jobs pass. Get the authorization to publish before
that merge. A GitHub Release is made only for a version tag or a manual run that names
one. Do not hand-edit marketplace snapshots. Do not include local development goals,
private test data or credentials in a contribution. See [Security](SECURITY.md)
before reporting a sensitive finding and [the changelog](CHANGELOG.md) for the
publication policy.
