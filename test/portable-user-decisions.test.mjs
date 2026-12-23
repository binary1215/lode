import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { createLodeSession, withSessionRoute } from "../scripts/lib/session/session-routing.mjs";
import { readSessionWorkContext, recordSessionWorkEvidence } from "../scripts/lib/session/session-work-context.mjs";
import { raiseUserDecisionRequest, readUserDecisionRequests, reviseUserDecisionRequest } from "../scripts/lib/session/user-decision-requests.mjs";
import { exportProjectBundle, importProjectBundle, inspectProjectBundle, projectBundleSummary } from "../scripts/lib/storage/project-portability.mjs";
import { CHAINS, chainProject } from "./helpers/user-decision-chains.mjs";
import { fixture, pluginRoot, snapshot } from "./helpers/session-work-linkage-fixture.mjs";

const STORE = ".lode/user-decisions";
const sha = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");

function project(t) {
  const f = fixture(t),
    member = f.session.sessionId,
    lead = createLodeSession({ root: f.root, purpose: "Coordinates" }).sessionId,
    other = createLodeSession({ root: f.root, purpose: "Something else" }).sessionId;
  let count = 0;
  const raise = (question, { by = member, root = f.root, ...input } = {}) =>
      withSessionRoute(root, by, () => raiseUserDecisionRequest({ root, input: { question, ...input } })).request,
    revise = (request, kind, input = {}, { by = member, root = f.root } = {}) =>
      withSessionRoute(root, by, () => reviseUserDecisionRequest({ root, requestId: request.requestId, follows: request.chainEnd, kind, input })).request,
    bundle = (options = {}, sessionId = member) =>
      withSessionRoute(f.root, sessionId, () =>
        exportProjectBundle({ root: f.root, destination: path.join(f.base, `bundle-${(count += 1)}`), environment: {}, ...options }),
      ),
    load = (bundleRoot, root, options = {}) => importProjectBundle({ root, bundleRoot, pluginRoot, environment: {}, ...options }),
    folder = () => {
      const target = path.join(f.base, `target-${(count += 1)}`);
      fs.mkdirSync(target);
      return target;
    };
  return { ...f, member, lead, other, raise, revise, bundle, load, folder };
}
// Every record of a request, name and bytes.
const records = (root, { requestId }, base = STORE) =>
  Object.fromEntries(
    fs
      .readdirSync(path.join(root, base, requestId))
      .sort()
      .map((name) => [name, fs.readFileSync(path.join(root, base, requestId, name), "utf8")]),
  );
const manifestOf = (bundleRoot) => fs.readFileSync(path.join(bundleRoot, "manifest.json"), "utf8");

// Changes a bundle's manifest and gives it the identity of its new bytes.
function forge(bundleRoot, change) {
  const manifest = JSON.parse(manifestOf(bundleRoot));
  change(manifest);
  const bytes = Buffer.from(JSON.stringify(manifest, null, 2) + "\n"),
    manifestSha256 = sha(bytes),
    intentFile = path.join(bundleRoot, "export-intent.json");
  fs.writeFileSync(path.join(bundleRoot, "manifest.json"), bytes);
  const intent = JSON.parse(fs.readFileSync(intentFile));
  fs.writeFileSync(intentFile, JSON.stringify({ ...intent, bundleId: `project-bundle-${manifestSha256.slice(0, 24)}`, manifestSha256 }, null, 2) + "\n");
}

test("a Session without requests exports the manifest it exported before", (t) => {
  const p = project(t),
    before = p.bundle(),
    foreign = p.raise("Not for this Session", { by: p.other });
  let scope;
  const after = p.bundle({ onExportScope: (notice) => void (scope = notice) }),
    inspected = inspectProjectBundle({ bundleRoot: after.bundleRoot });
  assert.equal(manifestOf(after.bundleRoot), manifestOf(before.bundleRoot));
  for (const value of [before, inspected.manifest, scope, projectBundleSummary(inspected), p.load(after.bundleRoot, p.folder())])
    assert(!Object.keys(value).some((key) => key.startsWith("userDecisions")));
  assert.deepEqual(after.userDecisions, { carried: [], notCarriedOfOtherSessions: 1, unreadable: [] });
  for (const name of fs.readdirSync(path.join(after.bundleRoot, "objects")))
    assert(!fs.readFileSync(path.join(after.bundleRoot, "objects", name), "utf8").includes(foreign.requestId));
});

test("requests raised by, addressed to or cited by the Session arrive byte for byte in a new folder", (t) => {
  const p = project(t),
    words = " yes,\r\n but \u{1F44D} \t",
    raised = p.revise(p.revise(p.raise("Raised here"), "presented"), "answered", { userWords: words }),
    addressed = p.raise("Addressed here", { by: p.other, to: p.member, waitingWork: [{ todoId: "todo-there" }] }),
    cited = p.raise("Only cited here", { by: p.other }),
    foreign = p.raise("Neither", { by: p.other }),
    damaged = p.raise("Damaged");
  fs.writeFileSync(path.join(p.root, STORE, damaged.requestId, "request.json"), "{");
  const { path: citedPath, sha256: digest } = cited.files[0],
    { evidence } = p.route(() =>
      recordSessionWorkEvidence({ root: p.root, input: { summary: "Asked", references: [{ path: citedPath, digest, kind: "artifact" }] } }),
    );
  let scope;
  const exported = p.bundle({ onExportScope: (notice) => void (scope = notice) }),
    carried = [raised, addressed, cited].sort((a, b) => (a.requestId < b.requestId ? -1 : 1)),
    ids = carried.map((request) => request.requestId);
  assert.deepEqual(
    exported.userDecisions.carried,
    carried.map((request) => ({ requestId: request.requestId, state: request.state, records: request.files.length })),
  );
  assert.equal(exported.userDecisions.notCarriedOfOtherSessions, 1);
  assert.deepEqual(
    exported.userDecisions.unreadable.map((entry) => entry.path),
    [`${STORE}/${damaged.requestId}`],
  );
  assert.match(exported.userDecisions.note, /before 0\.3\.0-beta\.146 import everything else in it/);
  assert.deepEqual(scope.userDecisionsIncluded.requestIds, ids);
  const inspected = inspectProjectBundle({ bundleRoot: exported.bundleRoot }),
    text = manifestOf(exported.bundleRoot);
  assert.deepEqual(inspected.manifest.userDecisions, { schemaVersion: 1, files: carried.flatMap((request) => request.files) });
  assert(!inspected.manifest.files.some((file) => file.path.startsWith(STORE)));
  for (const secret of ["Raised here", "Addressed here", "yes,"]) assert(!text.includes(secret), "the manifest holds no authored text");
  assert.deepEqual(
    projectBundleSummary(inspected).userDecisions.requests.map((request) => [request.requestId, request.state]),
    carried.map((request) => [request.requestId, request.state]),
  );

  const target = p.folder(),
    imported = p.load(exported.bundleRoot, target);
  assert.deepEqual(imported.userDecisions, { written: ids, continued: [], alreadyPresent: [], archived: [] });
  assert.deepEqual(fs.readdirSync(path.join(target, STORE)).sort(), ids);
  for (const request of carried) assert.deepEqual(records(target, request), records(p.root, request));
  const read = readUserDecisionRequests({ root: target, includeClosed: true });
  assert.equal(read.requests.find((request) => request.requestId === raised.requestId).answer.userWords, words);
  const waiting = read.requests.find((request) => request.requestId === addressed.requestId).waitingWork[0];
  assert.notEqual(waiting.status, "found");
  assert.equal(waiting.open, null);
  const [reference] = withSessionRoute(target, p.member, () => readSessionWorkContext({ root: target, evidenceId: evidence.evidenceId })).records[0].references;
  assert.equal(reference.status, "intact-retained-original");
  assert.equal(foreign.state, "open");
  // The imported Project is an ordinary one: it takes the next record and exports again.
  assert.equal(p.revise(addressed, "presented", {}, { root: target }).state, "presented");
  const again = withSessionRoute(target, p.member, () => exportProjectBundle({ root: target, destination: path.join(p.base, "again"), environment: {} }));
  assert.equal(again.userDecisions.carried.length, 3);
});

test("an existing Project gets what is missing and never a fork or a replaced record", (t) => {
  const p = project(t),
    ahead = p.raise("Source continues"),
    behind = p.raise("Target continues"),
    apart = p.raise("Both continue"),
    same = p.raise("Same"),
    twice = p.raise("Same answer twice"),
    lost = p.raise("Unreadable there"),
    target = p.folder();
  p.load(p.bundle().bundleRoot, target);
  const fresh = p.raise("Absent there");
  p.revise(p.revise(ahead, "presented"), "answered", { userWords: "go" });
  p.revise(apart, "answered", { userWords: "source" });
  p.revise(twice, "answered", { userWords: "yes" });
  p.revise(twice, "answered", { userWords: "yes" }, { root: target });
  p.revise(behind, "answered", { userWords: "target" }, { root: target });
  p.revise(apart, "answered", { userWords: "target" }, { root: target });
  fs.writeFileSync(path.join(target, STORE, lost.requestId, "notes.txt"), "mine");
  const { bundleRoot, bundleId } = p.bundle(),
    kept = Object.fromEntries([behind, apart, same, lost, twice].map((request) => [request.requestId, records(target, request)])),
    first = p.load(bundleRoot, target).userDecisions;
  assert.deepEqual(first.written, [fresh.requestId]);
  assert.deepEqual(first.continued, [{ requestId: ahead.requestId, added: 2 }]);
  assert.deepEqual(first.alreadyPresent, [behind, same].map((request) => request.requestId).sort());
  const archive = `.lode/sessions/by-id/${p.member}/imports/${bundleId}/user-decisions`;
  assert.deepEqual(
    new Map(first.archived.map((entry) => [entry.requestId, entry.archivedAs])),
    new Map([apart, lost, twice].sort((a, b) => (a.requestId < b.requestId ? -1 : 1)).map(({ requestId }) => [requestId, `${archive}/${requestId}`])),
  );
  assert.match(first.archived.find((entry) => entry.requestId === apart.requestId).reason, /recorded something else/);
  assert.match(first.archived.find((entry) => entry.requestId === twice.requestId).reason, /recorded the same thing at another time; both say the same/);
  assert.match(first.archived.find((entry) => entry.requestId === lost.requestId).reason, /USER_DECISION_FOREIGN_FILE/);
  for (const request of [fresh, ahead]) assert.deepEqual(records(target, request), records(p.root, request));
  for (const [requestId, before] of Object.entries(kept)) assert.deepEqual(records(target, { requestId }), before);
  assert.deepEqual(records(target, apart, archive), records(p.root, apart));
  const shown = readUserDecisionRequests({ root: target, requestId: apart.requestId }).requests[0];
  assert.equal(shown.answer.userWords, "target");

  // Repeating it writes nothing, and an archived copy a person edited stays beside a new one.
  const before = snapshot(target),
    second = p.load(bundleRoot, target).userDecisions;
  assert.deepEqual([second.written, second.continued], [[], []]);
  assert.deepEqual(second.archived, first.archived);
  assert.deepEqual(
    Object.keys(snapshot(target)).filter((name) => name.includes("user-decisions")),
    Object.keys(before).filter((name) => name.includes("user-decisions")),
  );
  const edited = path.join(
    target,
    archive,
    apart.requestId,
    fs.readdirSync(path.join(target, archive, apart.requestId)).find((name) => name !== "request.json"),
  );
  fs.writeFileSync(edited, "annotated");
  const third = p.load(bundleRoot, target).userDecisions.archived.find((entry) => entry.requestId === apart.requestId);
  assert.equal(third.archivedAs, `${archive}/${apart.requestId}-2`);
  assert.equal(fs.readFileSync(edited, "utf8"), "annotated");
});

test("a request travels with the ones that replaced it, whoever raised them", (t) => {
  const p = project(t),
    first = p.revise(p.raise("When do we release?"), "answered", { userWords: "Yes, Friday." }),
    second = p.revise(p.raise("Still Friday?", { by: p.lead, supersedes: first.requestId }), "answered", { userWords: "No, Monday." }, { by: p.lead }),
    third = p.raise("Monday morning?", { by: p.other, supersedes: second.requestId }),
    foreign = p.raise("Unrelated", { by: p.other }),
    all = [first, second, third].map((request) => request.requestId).sort();
  let scope;
  const { bundleRoot, userDecisions } = p.bundle({ onExportScope: (notice) => void (scope = notice) });
  assert.deepEqual(scope.userDecisionsIncluded.requestIds, all);
  assert.match(scope.userDecisionsIncluded.notice, /another Session and hold the user's later words/);
  assert.match(userDecisions.replacements, /another Session wrote and the user's later words/);
  assert.equal(userDecisions.notCarriedOfOtherSessions, 1);
  const states = (list) => Object.fromEntries(list.map((request) => [request.requestId, request.state])),
    expected = { [first.requestId]: "replaced", [second.requestId]: "replaced", [third.requestId]: "open" };
  assert.deepEqual(states(userDecisions.carried), expected);
  assert.deepEqual(states(projectBundleSummary(inspectProjectBundle({ bundleRoot })).userDecisions.requests), expected);
  const target = p.folder();
  assert.deepEqual(p.load(bundleRoot, target).userDecisions.written, all);
  assert.deepEqual(states(readUserDecisionRequests({ root: target, includeClosed: true }).requests), expected);
  assert(!fs.existsSync(path.join(target, STORE, foreign.requestId)));
  // Without the request that links them, the last one does not belong to the Session.
  const broken = p.folder();
  fs.cpSync(bundleRoot, broken, { recursive: true });
  forge(broken, ({ userDecisions: entry }) => void (entry.files = entry.files.filter((file) => !file.path.includes(second.requestId))));
  assert.throws(() => p.load(broken, p.folder()), /does not concern its Session/);
});

test("an import that stops between two requests is finished by the next one", (t) => {
  const p = project(t),
    requests = ["One", "Two", "Three"].map((question) => p.revise(p.raise(question), "presented")),
    { bundleRoot } = p.bundle(),
    target = p.folder();
  assert.throws(
    () =>
      p.load(bundleRoot, target, {
        onPublication(kind) {
          if (kind === "user-decision") throw new Error("stopped here");
        },
      }),
    /stopped here/,
  );
  assert.equal(fs.readdirSync(path.join(target, STORE)).length, 1);
  // A stop inside a request leaves its first records, which are a valid shorter chain.
  const [begun] = fs.readdirSync(path.join(target, STORE)),
    last = requests.find((request) => request.requestId === begun).chainEnd;
  fs.rmSync(path.join(target, STORE, begun, `${last}.json`));
  const { userDecisions } = p.load(bundleRoot, target);
  assert.deepEqual([userDecisions.written.length, userDecisions.continued, userDecisions.archived], [2, [{ requestId: begun, added: 1 }], []]);
  for (const request of requests) assert.deepEqual(records(target, request), records(p.root, request));
});

test("a bundle with requests that do not belong or do not verify is refused before anything is written", (t) => {
  const p = project(t);
  p.revise(p.raise("First"), "presented");
  p.raise("Second");
  const foreign = p.raise("Foreign", { by: p.other });
  const cases = {
    "newer schema": (entry) => void (entry.schemaVersion = 2),
    "unknown field": (entry) => void (entry.note = "x"),
    empty: (entry) => void (entry.files = []),
    "file with an unknown field": (entry) => void (entry.files[0].note = "x"),
    "path outside the store": (entry) => void (entry.files[0].path = ".lode/project.json"),
    "path that climbs": (entry) => void (entry.files[0].path = `${STORE}/../../${path.basename(entry.files[0].path)}`),
    "missing request": (entry) => void (entry.files = entry.files.filter((file) => !file.path.endsWith("/request.json"))),
    "revision under another name": (entry) => {
      const file = entry.files.find((item) => !item.path.endsWith("/request.json"));
      file.path = file.path.replace(/[a-f0-9]{24}\.json$/, `${"0".repeat(24)}.json`);
    },
    "revision before its request": (entry) => void entry.files.reverse(),
    "too large": (entry) => void (entry.files[0].bytes = 64 * 1024 + 1),
    "one file twice": (entry) => void entry.files.push(entry.files[0]),
    "another Session's request": (entry, bundleRoot) => {
      const bytes = fs.readFileSync(path.join(p.root, foreign.files[0].path));
      fs.writeFileSync(path.join(bundleRoot, "objects", `${sha(bytes)}.bin`), bytes);
      entry.files.push(foreign.files[0]);
    },
    "changed record": (entry, bundleRoot) => {
      const file = entry.files[0],
        bytes = Buffer.from(fs.readFileSync(path.join(p.root, file.path), "utf8").replace(/First|Second/, "Other"));
      Object.assign(file, { bytes: bytes.length, sha256: sha(bytes) });
      fs.writeFileSync(path.join(bundleRoot, "objects", `${file.sha256}.bin`), bytes);
    },
  };
  const source = p.bundle().bundleRoot,
    target = p.folder();
  for (const [name, change] of Object.entries(cases)) {
    const bundleRoot = p.folder();
    fs.cpSync(source, bundleRoot, { recursive: true });
    forge(bundleRoot, (manifest) => change(manifest.userDecisions, bundleRoot));
    assert.throws(
      () => p.load(bundleRoot, target),
      (error) => error.code === "PROJECT_BUNDLE_MANIFEST_INVALID" && /Nothing was imported/.test(error.message),
      name,
    );
    assert.deepEqual(fs.readdirSync(target), [], name);
  }
});

test("a request in conflict arrives whole in a new folder and never turns a stored one into a conflict", (t) => {
  const p = chainProject(
      t,
      CHAINS.find((item) => item.name.startsWith("two copies merged: presented")),
    ),
    requestId = p.ids.get("q"),
    environment = {},
    { bundleRoot } = withSessionRoute(p.root, p.raiser, () => exportProjectBundle({ root: p.root, destination: path.join(p.base, "bundle"), environment })),
    load = (root) => importProjectBundle({ root, bundleRoot, pluginRoot, environment }).userDecisions,
    folder = (name) => {
      fs.mkdirSync(path.join(p.base, name));
      return path.join(p.base, name);
    },
    one = (root) => readUserDecisionRequests({ root, requestId }).requests[0],
    target = folder("new");
  assert.deepEqual(load(target).written, [requestId]);
  assert.deepEqual(records(target, { requestId }), records(p.root, { requestId }));
  assert.deepEqual([one(target).state, one(target).ends.length], ["conflict", 2]);
  assert.deepEqual(load(target).alreadyPresent, [requestId]);
  // A stop before the last file leaves no end looking like the answer, and the next import finishes it.
  fs.rmSync(path.join(target, STORE, requestId, "request.json"));
  assert.equal(readUserDecisionRequests({ root: target, requestId }).unreadable.length, 1);
  assert.deepEqual(load(target).continued, [{ requestId, added: 1 }]);
  assert.equal(one(target).state, "conflict");
  // A Project that holds one of the two lines keeps it.
  const [end] = one(target).ends;
  fs.rmSync(path.join(target, STORE, requestId, `${end.recordId}.json`));
  const before = records(target, { requestId }),
    { archived } = load(target);
  assert.match(archived[0].reason, /in conflict/);
  assert.deepEqual(records(target, { requestId }), before);
  assert.equal(Object.keys(records(target, { requestId }, path.posix.dirname(archived[0].archivedAs))).length, 3);
});
