# Contributing

[한국어](CONTRIBUTING.ko.md)

Keep changes tied to a concrete behavior or counterexample. Preserve existing
work, author credits, source identities and the distinction between evidence,
approval and execution. Avoid broad rewrites or new gates for ordinary work.

## Check a change

Use Node.js 24 or later, as declared in package.json, and a Go toolchain for
the native supervisor. `npm test` builds that verified fixture when
`LODE_AGENT_PROCESS_SUPERVISOR_FIXTURE_ROOT` is unset, then runs the suite.
Start with the affected tests; retain meaningful case names, failure assertions,
skip reasons and per-test temporary roots. Shared helpers must create fresh
mutable state per call. Do not replace process ownership tests with mocks.

The suite runs in one process. A test that leaves a `LODE_AGENT_*` or
`HEAD_AGENT_*` variable changed fails, so put it back in `t.after`. Declare a
test for one operating system with `{ skip: condition && "other-os: reason" }`
and add its name to `test/fixtures/skip-ledger.json` for every system that skips
it; `node --test test/npm-test-entrypoint.test.mjs` checks that on any system.

The existing complete JavaScript regression and documentation checks are:

```text
npm test
npm run verify:docs
```

Select additional native, distribution or runtime checks according to the
affected contract. Preserve failed logs rather than repeating until a pass.
Record the tested source identity, command, actual result and remaining limits.
Clean up owned processes by exact identity, never by a shared process name.

## Describe what was verified

Keep English and Korean documentation aligned. Separate source/unit tests,
synthetic protocol tests, actual browser GUI, live provider behavior, publication,
installation and Host reload. A passing test or review does not imply the others.

A version bump needs an entry for that version in both CHANGELOG.md and
CHANGELOG.ko.md; a test compares the two files with `package.json`.

Publishing a version requires its own authorization and the existing workflow;
do not hand-edit marketplace snapshots. Do not include local development goals,
private test data or credentials in a contribution. See [Security](SECURITY.md)
before reporting a sensitive finding and [the changelog](CHANGELOG.md) for the
publication policy.
