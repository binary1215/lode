import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { initializeProject, inspectProject } from "../scripts/lib/session/lode-core.mjs";
import { inspectReleaseObservations, observeReleaseState, loadReleaseObservationProjection } from "../scripts/lib/distribution/release-observation.mjs";
import { buildWorldModel, inspectWorldModel, inspectWorldDomainFreshness } from "../scripts/lib/world/world-model.mjs";
import { dispatch as dispatchMcp } from "../scripts/mcp-server.mjs";
import { runCommand } from "../scripts/lode.mjs";
import { buildTemporalProvenanceGraph, verifyTemporalProvenanceGraph } from "../scripts/lib/world/temporal-provenance.mjs";
import { refreshWorldModel } from "../scripts/lib/world/incremental-refresh.mjs";
import { formatCliResult } from "../scripts/lib/session/cli-presentation.mjs";
import { ConformanceTriggerRegistry } from "../scripts/lib/runtime/conformance-trigger-adapter.mjs";
import { queryProjectGraph } from "../scripts/lib/world/project-graph.mjs";
import { createWholePlanSnapshot } from "../scripts/lib/runtime/execution-lineage.mjs";
import { readChangeSet, readVcsEvidence } from "../scripts/lib/world/change-set.mjs";
import { verifyChangeSet, verifyVcsEvidence } from "../scripts/lib/world/change-set-projection.mjs";
import { formatForVerifiedOwner } from "../scripts/lib/storage/project-storage-format.mjs";

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const testParent = process.env.LODE_AGENT_TEST_TMP || process.env.HEAD_AGENT_TEST_TMP || os.tmpdir();
const sha = (value) => crypto.createHash("sha256").update(value).digest("hex");
const canonical = (value) =>
  Array.isArray(value)
    ? value.map(canonical)
    : value && typeof value === "object"
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, canonical(value[key])]),
        )
      : value;

function reidentifyGraph(graph) {
  const payload = { ...graph };
  delete payload.graphSnapshotId;
  delete payload.graphSnapshotHash;
  const hash = sha(JSON.stringify(canonical(payload)));
  return { ...payload, graphSnapshotId: `graph-snapshot-${hash.slice(0, 24)}`, graphSnapshotHash: hash };
}

function git(root, args) {
  const result = spawnSync("git", ["-C", root, ...args], { encoding: "utf8", windowsHide: true });
  if (result.status !== 0) throw new Error(result.stderr || `git ${args.join(" ")} failed`);
  return result.stdout.trim();
}

function fixture() {
  fs.mkdirSync(testParent, { recursive: true });
  const root = fs.mkdtempSync(path.join(testParent, "head-agent-release-observation-"));
  initializeProject({ root, pluginRoot, runtimes: ["codex"] });
  const storage = inspectProject(root).storage,
    layout = formatForVerifiedOwner(storage);
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  fs.writeFileSync(path.join(root, "src", "feature.mjs"), "export const releaseObservation = true;\n");
  git(root, ["init"]);
  git(root, ["config", "user.name", "HEAD Test"]);
  git(root, ["config", "user.email", "head@example.invalid"]);
  git(root, ["add", "."]);
  git(root, ["commit", "-m", "initial release observation fixture"]);
  return { root, storage, layout };
}

async function cleanupFixture(root) {
  await fs.promises.rm(root, { recursive: true, force: true, maxRetries: process.platform === "win32" ? 20 : 0, retryDelay: 100 });
}

function deployment(commit, suffix, overrides = {}) {
  return {
    environmentKey: "production",
    status: "succeeded",
    commit,
    observedAt: "2026-09-01T00:00:00.000Z",
    sourceEventKeyDigest: sha(`event:${suffix}`),
    deploymentEvidenceDigest: sha(`deployment:${suffix}`),
    approved: true,
    approvalEvidenceDigest: sha(`approval:${suffix}`),
    changeSetId: null,
    vcsEvidenceId: null,
    ...overrides,
  };
}

function identified(payload, prefix, idField, hashField) {
  const hash = sha(JSON.stringify(canonical(payload)));
  return { ...payload, [idField]: `${prefix}-${hash.slice(0, 24)}`, [hashField]: hash };
}

// Synthetic stored evidence, not a Product review or a required ordinary-work flow.
function storedPair(root, commitObservation) {
  const inspected = inspectProject(root);
  const layout = formatForVerifiedOwner(inspected.storage);
  const changePayload = { changeKind: "modified", entityKind: "File", logicalEntityId: "synthetic-file", beforeRevisionId: "before", afterRevisionId: "after" };
  const change = { ...changePayload, changeId: `change-record-${sha(JSON.stringify(canonical(changePayload))).slice(0, 24)}` };
  const changeSet = identified(
    {
      schemaVersion: 1,
      kind: "ChangeSet",
      protocol: { name: layout.protocol("head-agent-core-change-set"), version: "0.2.0" },
      projectId: inspected.project.projectId,
      sessionId: inspected.state.sessionId,
      resultPacketId: `result-packet-${"1".repeat(24)}`,
      reviewDecisionId: `review-decision-${"2".repeat(24)}`,
      reviewDisposition: "accept",
      authority: "reviewed-execution-change-lineage",
      instructionAuthority: false,
      promotionAuthority: false,
      changes: [change],
      parentChangeSetIds: [],
      before: { graphSnapshotId: `graph-snapshot-${"3".repeat(24)}`, sourceSnapshotId: `source-snapshot-${"4".repeat(24)}` },
      after: { graphSnapshotId: `graph-snapshot-${"5".repeat(24)}`, sourceSnapshotId: `source-snapshot-${"6".repeat(24)}` },
    },
    "change-set",
    "changeSetId",
    "changeSetHash",
  );
  const vcs = identified(
    {
      schemaVersion: 1,
      kind: "VcsEvidence",
      protocol: { name: layout.protocol("head-agent-core-vcs-evidence"), version: "0.1.0" },
      projectId: inspected.project.projectId,
      sessionId: inspected.state.sessionId,
      changeSetId: changeSet.changeSetId,
      changeSetHash: changeSet.changeSetHash,
      vcsKind: "git",
      attachmentMethod: "explicit-commit-selection",
      rationale: "Synthetic explicit commit evidence.",
      gitHistory: { historyId: `git-history-${"7".repeat(24)}`, historyHash: "8".repeat(64), coverage: "all-reachable-commits" },
      commitObservations: [commitObservation],
      authority: "optional-derived-vcs-evidence",
      trustBoundary: "evidence-not-instruction",
      instructionAuthority: false,
      promotionAuthority: false,
    },
    "vcs-evidence",
    "vcsEvidenceId",
    "vcsEvidenceHash",
  );
  verifyChangeSet(changeSet, inspected.project.projectId);
  verifyVcsEvidence(vcs, changeSet, inspected.project.projectId);
  for (const [directory, id, document] of [
    ["records", changeSet.changeSetId, changeSet],
    ["vcs-evidence", vcs.vcsEvidenceId, vcs],
  ]) {
    const dir = path.join(root, layout.directory, "change-sets", directory);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${id}.json`), `${JSON.stringify(document, null, 2)}\n`);
  }
  return { changeSetId: changeSet.changeSetId, vcsEvidenceId: vcs.vcsEvidenceId };
}

function diskSnapshot(root) {
  const entries = [];
  function walk(relative) {
    const target = path.join(root, relative),
      stat = fs.lstatSync(target);
    entries.push({
      path: relative,
      mode: stat.mode,
      mtimeMs: stat.mtimeMs,
      type: stat.isDirectory() ? "directory" : "file",
      ...(stat.isFile() ? { bytes: fs.readFileSync(target).toString("base64") } : {}),
    });
    if (stat.isDirectory()) for (const name of fs.readdirSync(target).sort()) walk(path.join(relative, name));
  }
  walk("");
  return entries;
}

async function withoutWrites(root, action) {
  const before = diskSnapshot(root),
    originals = [];
  const within = (value) => {
    const file = value instanceof URL ? fileURLToPath(value) : Buffer.isBuffer(value) ? value.toString() : value;
    return typeof file === "string" && (path.resolve(file) === path.resolve(root) || path.resolve(file).startsWith(`${path.resolve(root)}${path.sep}`));
  };
  const mutators = [
    "writeFile",
    "appendFile",
    "mkdir",
    "rename",
    "unlink",
    "rm",
    "rmdir",
    "truncate",
    "chmod",
    "utimes",
    "copyFile",
    "cp",
    "link",
    "symlink",
    "lchown",
    "chown",
    "lutimes",
    "mkdtemp",
    "write",
    "writev",
    "ftruncate",
    "fchmod",
    "fchown",
    "futimes",
  ];
  const destinations = new Set(["rename", "copyFile", "cp", "link", "symlink"]);
  function install(object, name, isOpen = false) {
    const original = object[name];
    if (typeof original !== "function") return;
    originals.push([object, name, original]);
    object[name] = (...args) => {
      const flags = args[1] ?? "r";
      const writable =
        !isOpen ||
        (typeof flags === "number"
          ? Boolean(flags & (fs.constants.O_WRONLY | fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_TRUNC | fs.constants.O_APPEND))
          : /[wa+]/.test(String(flags)));
      if (writable)
        assert.equal(
          within(args[0]) ||
            (destinations.has(name.replace(/Sync$/, "")) && within(args[1])) ||
            typeof args[0] === "number" ||
            Boolean(args[0] && typeof args[0] === "object" && typeof args[0].fd === "number"),
          false,
          `Unexpected ${name} under read-only fixture`,
        );
      return original.apply(object, args);
    };
  }
  for (const name of mutators) {
    install(fs, name);
    install(fs, `${name}Sync`);
    install(fs.promises, name);
  }
  for (const name of ["open", "openSync", "createWriteStream"]) install(fs, name, name !== "createWriteStream");
  install(fs.promises, "open", true);
  syncBuiltinESMExports();
  try {
    return await action();
  } finally {
    for (const [object, name, original] of originals.reverse()) object[name] = original;
    syncBuiltinESMExports();
    assert.deepEqual(diskSnapshot(root), before);
  }
}

test("records Git refs and an approved successful deployment as P3 release evidence without authority amplification", async (t) => {
  const { root, layout } = fixture();
  t.after(() => cleanupFixture(root));
  const commit = git(root, ["rev-parse", "HEAD"]);
  const productCanonFile = path.join(root, layout.directory, "context", "product-model.json");
  const sessionPointerFile = path.join(root, layout.directory, "sessions", "current.json");
  const canonBefore = fs.readFileSync(productCanonFile, "utf8");
  const sessionBefore = fs.readFileSync(sessionPointerFile, "utf8");

  const gitOnly = await buildWorldModel({ root, persist: true });
  assert.equal(
    gitOnly.snapshot.temporalProvenanceGraph.nodes.some((node) => node.kind === "DeploymentResultObservation" || node.kind === "ReleaseObservation"),
    false,
  );

  const observed = await observeReleaseState({ root, input: deployment(commit, "success") });
  assert.equal(observed.status, "release_observed");
  assert.equal(observed.release.commit, commit);
  assert.equal(
    observed.branchStates.some((item) => item.ref.startsWith("refs/heads/")),
    true,
  );
  assert.equal(observed.authority.productCanonMutated, false);
  assert.equal(fs.readFileSync(productCanonFile, "utf8"), canonBefore);
  assert.equal(fs.readFileSync(sessionPointerFile, "utf8"), sessionBefore);

  const projection = inspectReleaseObservations({ root }).projection;
  assert.equal(projection.commonObservationContract.role, "domain-specialization-with-exact-git-and-approved-deployment-lineage");
  assert.equal(projection.commonObservationContract.genericReplacement, false);
  assert.equal(projection.releases.length, 1);
  assert.equal(projection.deploymentResults.length, 1);
  const graph = (await inspectWorldModel({ root })).snapshot.temporalProvenanceGraph;
  assert.equal(
    graph.nodes.some((node) => node.kind === "ReleaseObservation" && node.nodeId === observed.release.releaseObservationId),
    true,
  );
  assert.equal(
    graph.edges.some((edge) => edge.type === "EVIDENCED_BY" && edge.from === observed.release.releaseObservationId),
    true,
  );
  assert.equal(
    graph.edges.some((edge) => edge.type === "AT_REVISION" && edge.from === observed.release.releaseObservationId),
    true,
  );
  assert.equal(
    graph.edges.some((edge) => edge.type === "OBSERVED_ON" && edge.from === observed.release.releaseObservationId),
    true,
  );
  const tamperedGraph = structuredClone(graph);
  tamperedGraph.nodes.find((node) => node.kind === "DeploymentResultObservation").status = "failed";
  assert.throws(
    () => verifyTemporalProvenanceGraph(reidentifyGraph(tamperedGraph)),
    (error) => error.code === "RELEASE_OBSERVATION_TEMPORAL_RELATION_MISSING",
  );

  const replay = await observeReleaseState({ root, input: deployment(commit, "success") });
  assert.equal(replay.release.releaseObservationId, observed.release.releaseObservationId);
  assert.equal(inspectReleaseObservations({ root }).projection.releases.length, 1);
  assert.equal((await runCommand(["release-status", root])).projection.releases.length, 1);
});

test("fails closed for unapproved, failed, stale-ref, and divergent deployment results", async (t) => {
  const { root } = fixture();
  t.after(() => cleanupFixture(root));
  const firstCommit = git(root, ["rev-parse", "HEAD"]);
  fs.appendFileSync(path.join(root, "src", "feature.mjs"), "export const second = true;\n");
  git(root, ["add", "src/feature.mjs"]);
  git(root, ["commit", "-m", "advance product branch"]);
  const headCommit = git(root, ["rev-parse", "HEAD"]);
  await buildWorldModel({ root, persist: true });

  const stale = await observeReleaseState({ root, input: deployment(firstCommit, "stale") });
  assert.equal(stale.status, "awaiting_matching_product_ref");
  assert.equal(stale.release, null);
  const failed = await observeReleaseState({ root, input: deployment(headCommit, "failed", { status: "failed" }) });
  assert.equal(failed.status, "not_release_eligible");
  assert.equal(failed.release, null);
  const unapproved = await observeReleaseState({ root, input: deployment(headCommit, "unapproved", { approved: false, approvalEvidenceDigest: null }) });
  assert.equal(unapproved.status, "not_release_eligible");
  assert.equal(unapproved.release, null);

  const beforeDivergence = inspectReleaseObservations({ root }).projection;
  await assert.rejects(
    () => observeReleaseState({ root, input: deployment(headCommit, "failed", { status: "cancelled" }) }),
    (error) => {
      assert.equal(error.constructor, Error);
      assert.equal(error.code, "DIVERGENT_DEPLOYMENT_RESULT_REPLAY");
      assert.equal(error.message, "Deployment source event was replayed with divergent content.");
      return true;
    },
  );
  const afterDivergence = inspectReleaseObservations({ root }).projection;
  assert.deepEqual(afterDivergence.deploymentResults, beforeDivergence.deploymentResults);
  assert.deepEqual(afterDivergence.releases, beforeDivergence.releases);
  assert.equal(inspectReleaseObservations({ root }).projection.releases.length, 0);
});

test("release writer checks the optional current-source readers before its first write", async (t) => {
  const { root } = fixture();
  t.after(() => cleanupFixture(root));
  const commit = git(root, ["rev-parse", "HEAD"]);
  const first = await observeReleaseState({ root, input: deployment(commit, "pair-seed") });
  const pair = storedPair(root, first.branchStates[0].commitObservation);
  const paired = await observeReleaseState({ root, input: deployment(commit, "pair-success", pair) });
  assert.equal(paired.status, "release_observed");
  assert.equal(paired.release.changeSetId, pair.changeSetId);
  assert.equal(paired.release.vcsEvidenceId, pair.vcsEvidenceId);
  const graph = (await inspectWorldModel({ root })).snapshot.temporalProvenanceGraph;
  assert.ok(graph.edges.some((edge) => edge.type === "DEPLOYS" && edge.from === paired.release.releaseObservationId));
  const stored = () =>
    diskSnapshot(root)
      .filter((entry) => entry.type === "file")
      .map(({ path, bytes }) => [path, bytes]);
  const before = stored();
  const missing = `change-set-${"a".repeat(24)}`;
  await assert.rejects(
    observeReleaseState({ root, input: deployment(commit, "missing-pair", { changeSetId: missing, vcsEvidenceId: `vcs-evidence-${"b".repeat(24)}` }) }),
    (error) => {
      assert.equal(error.constructor, Error);
      assert.equal(error.code, "CHANGE_SET_NOT_FOUND");
      assert.equal(error.message, `ChangeSet not found: ${missing}`);
      return true;
    },
  );
  fs.appendFileSync(path.join(root, "src", "feature.mjs"), "// not indexed yet\n");
  const unindexed = stored();
  for (const [overrides, code] of [
    [{ changeSetId: missing, vcsEvidenceId: pair.vcsEvidenceId }, "CHANGE_SET_NOT_FOUND"],
    [{ ...pair, vcsEvidenceId: `vcs-evidence-${"b".repeat(24)}` }, "VCS_EVIDENCE_NOT_FOUND"],
    [{ ...pair, commit: "c".repeat(40) }, "RELEASE_VCS_EVIDENCE_MISMATCH"],
    [{ commit: "c".repeat(40) }, "RELEASE_COMMIT_NOT_FOUND"],
    [{ changeSetId: missing, vcsEvidenceId: `vcs-evidence-${"b".repeat(24)}`, status: "failed" }, "CHANGE_SET_NOT_FOUND"],
    [{ sourceEventKeyDigest: sha("event:pair-success") }, "DIVERGENT_DEPLOYMENT_RESULT_REPLAY"],
  ])
    await assert.rejects(observeReleaseState({ root, input: deployment(commit, "refused", overrides) }), { code }, code);
  assert.deepEqual(stored(), unindexed, "a refused call writes nothing, no World either");
  fs.writeFileSync(path.join(root, "src", "feature.mjs"), "export const releaseObservation = true;\n");
  assert.deepEqual(stored(), before);
  const corrected = await observeReleaseState({ root, input: deployment(commit, "missing-pair", pair) });
  assert.equal(corrected.status, "release_observed", "the same event with the link corrected is accepted");
});

test("a result an earlier Lode stored with an unusable link is named, and the corrected event passes once it is gone", async (t) => {
  const { root, layout } = fixture();
  t.after(() => cleanupFixture(root));
  const commit = git(root, ["rev-parse", "HEAD"]);
  const first = await observeReleaseState({ root, input: deployment(commit, "seed") });
  const pair = storedPair(root, first.branchStates[0].commitObservation);
  // The earlier writer stored exactly this record before it looked for the ChangeSet.
  const { deploymentResultObservationId, deploymentResultObservationHash, ...payload } = first.deploymentResult;
  const left = identified(
    { ...payload, ...deployment(commit, "typo", { changeSetId: `change-set-${"a".repeat(24)}`, vcsEvidenceId: pair.vcsEvidenceId }) },
    "deployment-result-observation",
    "deploymentResultObservationId",
    "deploymentResultObservationHash",
  );
  const relative = `${layout.directory}/release-observations/deployment-results/${left.deploymentResultObservationId}.json`;
  fs.writeFileSync(path.join(root, relative), `${JSON.stringify(left, null, 2)}\n`);
  const corrected = () => observeReleaseState({ root, input: deployment(commit, "typo", pair) });
  await assert.rejects(corrected, ({ code, message }) => {
    assert.equal(code, "DIVERGENT_DEPLOYMENT_RESULT_REPLAY");
    assert.match(message, /cannot be used here \(CHANGE_SET_NOT_FOUND\)/);
    assert.ok(message.includes(`remove ${relative}, then send the event again`), message);
    return true;
  });
  assert.ok(fs.existsSync(path.join(root, relative)), "Lode removes no record itself");
  fs.rmSync(path.join(root, relative));
  assert.equal((await corrected()).status, "release_observed");
  await buildWorldModel({ root, persist: true });
});

test("a ChangeSet copied under another id is not that record, and a World build names the release that points to it", async (t) => {
  const { root, layout } = fixture();
  t.after(() => cleanupFixture(root));
  const commit = git(root, ["rev-parse", "HEAD"]);
  const first = await observeReleaseState({ root, input: deployment(commit, "seed") });
  const pair = storedPair(root, first.branchStates[0].commitObservation);
  const alias = { changeSetId: `change-set-${"a".repeat(24)}`, vcsEvidenceId: `vcs-evidence-${"b".repeat(24)}` };
  const folder = path.join(root, layout.directory, "change-sets");
  fs.copyFileSync(path.join(folder, "records", `${pair.changeSetId}.json`), path.join(folder, "records", `${alias.changeSetId}.json`));
  fs.copyFileSync(path.join(folder, "vcs-evidence", `${pair.vcsEvidenceId}.json`), path.join(folder, "vcs-evidence", `${alias.vcsEvidenceId}.json`));
  assert.throws(
    () => readChangeSet({ root, changeSetId: alias.changeSetId }),
    ({ code, message }) => {
      assert.equal(code, "CHANGE_SET_IDENTITY_MISMATCH");
      return message.includes(`${alias.changeSetId}.json holds ${pair.changeSetId}`);
    },
  );
  assert.throws(() => readVcsEvidence({ root, vcsEvidenceId: alias.vcsEvidenceId }), { code: "VCS_EVIDENCE_IDENTITY_MISMATCH" });
  for (const link of [
    { ...pair, changeSetId: alias.changeSetId },
    { ...pair, vcsEvidenceId: alias.vcsEvidenceId },
  ])
    await assert.rejects(observeReleaseState({ root, input: deployment(commit, "alias", link) }), { code: /_IDENTITY_MISMATCH$/ });
  assert.equal(inspectReleaseObservations({ root }).projection.deploymentResults.length, 1, "nothing stored");
  await buildWorldModel({ root, persist: true });

  // What the earlier writer stored for such an alias.
  const paired = await observeReleaseState({ root, input: deployment(commit, "good", pair) });
  const resigned = (record, prefix, idField, hashField, change) => {
    const { [idField]: id, [hashField]: hash, ...payload } = record;
    return identified({ ...payload, ...change }, prefix, idField, hashField);
  };
  const result = resigned(paired.deploymentResult, "deployment-result-observation", "deploymentResultObservationId", "deploymentResultObservationHash", {
    changeSetId: alias.changeSetId,
    sourceEventKeyDigest: sha("event:alias"),
  });
  const release = resigned(paired.release, "release-observation", "releaseObservationId", "releaseObservationHash", {
    changeSetId: alias.changeSetId,
    deploymentResultObservationId: result.deploymentResultObservationId,
  });
  const observations = path.join(root, layout.directory, "release-observations");
  fs.writeFileSync(path.join(observations, "deployment-results", `${result.deploymentResultObservationId}.json`), JSON.stringify(result));
  const releaseFile = path.join(observations, "releases", `${release.releaseObservationId}.json`);
  fs.writeFileSync(releaseFile, JSON.stringify(release));
  await assert.rejects(buildWorldModel({ root, persist: true }), ({ code, message }) => {
    assert.equal(code, "TEMPORAL_DANGLING_ENDPOINT");
    assert.ok(message.includes(`${layout.directory}/release-observations/releases/${release.releaseObservationId}.json names ${alias.changeSetId}`), message);
    return true;
  });
  fs.rmSync(releaseFile);

  // The copied VCS evidence id: the World builds, and a build and a refresh name the release.
  const { snapshot: before, sourceDiagnostics } = await buildWorldModel({ root, persist: true });
  assert.equal(sourceDiagnostics.releaseObservationRecords, undefined, "the release with its own evidence is not named");
  const copied = resigned(paired.release, "release-observation", "releaseObservationId", "releaseObservationHash", { vcsEvidenceId: alias.vcsEvidenceId });
  fs.writeFileSync(path.join(observations, "releases", `${copied.releaseObservationId}.json`), JSON.stringify(copied));
  const named = {
    count: 1,
    withoutVcsEvidence: [
      {
        path: `${layout.directory}/release-observations/releases/${copied.releaseObservationId}.json`,
        changeSetId: pair.changeSetId,
        vcsEvidenceId: alias.vcsEvidenceId,
      },
    ],
  };
  const refreshed = await refreshWorldModel({ root });
  assert.deepEqual(refreshed.diagnostics.releaseObservationRecords, named);
  const built = await buildWorldModel({ root, persist: true });
  assert.notEqual(built.snapshot.worldModelId, before.worldModelId);
  assert.deepEqual(built.sourceDiagnostics.releaseObservationRecords, named);
  assert.ok(!JSON.stringify(built.snapshot).includes("withoutVcsEvidence"), "naming it changes nothing in the World");
  assert.ok(built.snapshot.temporalProvenanceGraph.edges.some((edge) => edge.type === "DEPLOYS" && edge.from.includes(copied.releaseObservationId)));
  for (const [command, value] of [
    ["world-index", built],
    ["world-refresh", refreshed],
  ]) {
    const text = formatCliResult(command, value);
    assert.ok(text.includes(named.withoutVcsEvidence[0].path) && text.includes(alias.vcsEvidenceId), text);
  }

  // The answer counts all of them and names at most 100.
  for (let index = 0; index < 100; index += 1) {
    const more = resigned(paired.release, "release-observation", "releaseObservationId", "releaseObservationHash", {
      vcsEvidenceId: `vcs-evidence-${sha(`copy:${index}`).slice(0, 24)}`,
    });
    fs.writeFileSync(path.join(observations, "releases", `${more.releaseObservationId}.json`), JSON.stringify(more));
  }
  const many = await buildWorldModel({ root, persist: false });
  assert.equal(many.sourceDiagnostics.releaseObservationRecords.count, 101);
  assert.equal(many.sourceDiagnostics.releaseObservationRecords.withoutVcsEvidence.length, 100);
  assert.match(formatCliResult("world-index", many), /in their ChangeSet: 101 \(the first 6; the first 100 in --json\)/);
});

test("a release event that does not fit beside the stored records is refused before its first write", async (t) => {
  const { root, layout } = fixture();
  t.after(() => cleanupFixture(root));
  const commit = git(root, ["rev-parse", "HEAD"]);
  const input = deployment(commit, "seed");
  const first = await observeReleaseState({ root, input });
  const { deploymentResultObservationId, deploymentResultObservationHash, ...payload } = first.deploymentResult;
  const folder = path.join(root, layout.directory, "release-observations", "deployment-results");
  for (let index = 1; index < 1024; index += 1) {
    const record = identified(
      { ...payload, sourceEventKeyDigest: sha(`event:${index}`) },
      "deployment-result-observation",
      "deploymentResultObservationId",
      "deploymentResultObservationHash",
    );
    fs.writeFileSync(path.join(folder, `${record.deploymentResultObservationId}.json`), JSON.stringify(record));
  }
  // The new event would also write a branch state: the ref is new at this commit.
  git(root, ["branch", "another"]);
  const files = () =>
    diskSnapshot(root)
      .filter((entry) => entry.type === "file")
      .map(({ path, bytes }) => [path, bytes]);
  const before = files();
  await assert.rejects(observeReleaseState({ root, input: deployment(commit, "one-more") }), ({ code, message }) => {
    assert.equal(code, "RELEASE_OBSERVATION_LIMIT");
    assert.match(message, /deployment-results cannot take 1 more: the folder holds 1024 files and may hold 1024\. Nothing was written\.$/);
    return true;
  });
  assert.deepEqual(files(), before);
  await buildWorldModel({ root, persist: true });
  assert.equal((await observeReleaseState({ root, input })).status, "release_observed", "an event already stored needs no room");
});

test("a release event is refused before its first write when any of its folders has no bytes left, or holds another record under its name", async (t) => {
  const { root, layout } = fixture();
  t.after(() => cleanupFixture(root));
  const commit = git(root, ["rev-parse", "HEAD"]);
  const observations = path.join(root, layout.directory, "release-observations");
  const first = await observeReleaseState({ root, input: deployment(commit, "seed") });
  const again = (record, prefix, idField, hashField, changes) => {
    const { [idField]: id, [hashField]: hash, ...payload } = record;
    return identified({ ...payload, ...changes }, prefix, idField, hashField);
  };
  const kinds = { "branch-states": "branchStateObservationId", "deployment-results": "deploymentResultObservationId", releases: "releaseObservationId" };
  for (let index = 0; index < 32; index += 1) {
    const branch = again(first.branchStates[0], "branch-state-observation", "branchStateObservationId", "branchStateObservationHash", {
      ref: `refs/heads/filler-${index}`,
    });
    const result = again(first.deploymentResult, "deployment-result-observation", "deploymentResultObservationId", "deploymentResultObservationHash", {
      sourceEventKeyDigest: sha(`filler:${index}`),
    });
    const release = again(first.release, "release-observation", "releaseObservationId", "releaseObservationHash", {
      deploymentResultObservationId: result.deploymentResultObservationId,
    });
    for (const [folder, record] of [
      ["branch-states", branch],
      ["deployment-results", result],
      ["releases", release],
    ])
      fs.writeFileSync(path.join(observations, folder, `${record[kinds[folder]]}.json`), JSON.stringify(record));
  }
  git(root, ["branch", "another"]);
  const files = () =>
    fs
      .readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => path.join(entry.parentPath, entry.name))
      .sort()
      .map((file) => [file, sha(fs.readFileSync(file))]);
  const mebibyte = 1024 ** 2;
  for (const folder of Object.keys(kinds)) {
    const stored = fs.readdirSync(path.join(observations, folder)).map((name) => {
      const file = path.join(observations, folder, name);
      return { file, text: fs.readFileSync(file, "utf8") };
    });
    // Spaces after the JSON fill the folder to exactly 32 MiB, no file above 1 MiB.
    let left = 32 * mebibyte - stored.reduce((sum, { text }) => sum + Buffer.byteLength(text), 0);
    for (const { file, text } of stored) {
      const added = Math.min(left, mebibyte - Buffer.byteLength(text));
      left -= added;
      fs.writeFileSync(file, text + " ".repeat(added));
    }
    assert.equal(left, 0);
    const before = files();
    await assert.rejects(observeReleaseState({ root, input: deployment(commit, "one-more") }), ({ code, message }) => {
      assert.equal(code, "RELEASE_OBSERVATION_LIMIT");
      assert.match(
        message,
        new RegExp(`/${folder} cannot take \\d+ more: they add \\d+ bytes to 33554432 and the folder may hold 33554432\\. Nothing was written\\.$`),
      );
      return true;
    });
    assert.deepEqual(files(), before, folder);
    for (const { file, text } of stored) fs.writeFileSync(file, text);
  }

  // A stored result renamed to the name the next event would get. A failed deployment has no
  // release whose missing result would be refused first.
  const next = again(first.deploymentResult, "deployment-result-observation", "deploymentResultObservationId", "deploymentResultObservationHash", {
    status: "failed",
    sourceEventKeyDigest: sha("event:next"),
    deploymentEvidenceDigest: sha("deployment:next"),
    approvalEvidenceDigest: sha("approval:next"),
  });
  const results = path.join(observations, "deployment-results");
  fs.renameSync(
    path.join(results, `${first.deploymentResult.deploymentResultObservationId}.json`),
    path.join(results, `${next.deploymentResultObservationId}.json`),
  );
  const before = files();
  await assert.rejects(observeReleaseState({ root, input: deployment(commit, "next", { status: "failed" }) }), {
    code: "RELEASE_OBSERVATION_IMMUTABLE_COLLISION",
  });
  assert.deepEqual(files(), before);
});

test("after-World failure propagates its exact error after all three release records without a final describe", async (t) => {
  const { root, layout } = fixture();
  t.after(() => cleanupFixture(root));
  const input = deployment(git(root, ["rev-parse", "HEAD"]), "after-world-failure");
  const sentinel = Object.assign(new Error("Synthetic after-World release read failure."), { code: "TEST_AFTER_WORLD" });
  const original = fs.readFileSync;
  let describes = 0,
    reads = 0,
    caught;
  const adapter = {
    adapterVersion: "0.1.0",
    describe() {
      describes++;
      return { authority: "observed-evidence-only", providerNeutral: true, persistsProviderIdentity: false };
    },
    readResult() {
      reads++;
      return input;
    },
  };
  fs.readFileSync = (file, ...args) => {
    if (typeof file === "string" && file.startsWith(path.join(root, layout.directory, "release-observations/releases")) && file.endsWith(".json"))
      throw sentinel;
    return original(file, ...args);
  };
  try {
    await observeReleaseState({ root, adapter });
  } catch (error) {
    caught = error;
  } finally {
    fs.readFileSync = original;
  }
  assert.equal(caught, sentinel);
  assert.equal(describes, 1);
  assert.equal(reads, 1);
  const projection = inspectReleaseObservations({ root }).projection;
  assert.ok(projection.branchStates.length);
  assert.equal(projection.deploymentResults.length, 1);
  assert.equal(projection.releases.length, 1);
  const again = await observeReleaseState({ root, input });
  assert.equal(again.status, "release_observed", "the same event sent again builds the World");
  assert.deepEqual(inspectReleaseObservations({ root }).projection, projection, "and adds no record");
});

test("stored releases reach World, temporal, exact Conformance and lazy Project Graph consumers without management writes", async (t) => {
  const { root, storage, layout } = fixture();
  t.after(() => cleanupFixture(root));
  const observed = await observeReleaseState({ root, input: deployment(git(root, ["rev-parse", "HEAD"]), "consumers") });
  const projectId = inspectProject(root).project.projectId;
  const projection = loadReleaseObservationProjection({ projectRoot: root, projectId, storage });
  const plan = createWholePlanSnapshot({ root, objective: "Independent ordinary work", plan: ["Read the synthetic source"] }).artifact;
  await withoutWrites(root, async () => {
    const world = await buildWorldModel({ root, persist: false });
    assert.ok(world.snapshot.temporalProvenanceGraph.nodes.some((node) => node.nodeId === observed.release.releaseObservationId));
    const temporal = buildTemporalProvenanceGraph({ projectId, storage, files: [], releaseObservationProjection: projection });
    assert.ok(temporal.edges.some((edge) => edge.type === "AT_REVISION" && edge.from === observed.release.releaseObservationId));
    assert.ok(temporal.edges.some((edge) => edge.type === "EVIDENCED_BY" && edge.from === observed.release.releaseObservationId));
    assert.ok(temporal.edges.some((edge) => edge.type === "OBSERVED_ON" && edge.from === observed.release.releaseObservationId));
    const registry = new ConformanceTriggerRegistry();
    const binding = registry.register({ root, sourceKey: "release-exact", triggerKinds: ["release-observation"], mode: "opportunistic" });
    const trigger = { kind: "release-observation", artifactId: observed.release.releaseObservationId, artifactHash: observed.release.releaseObservationHash };
    assert.equal((await registry.enqueue({ root, sourceId: binding.sourceId, trigger })).status, "queued");
    assert.equal((await registry.enqueue({ root, sourceId: binding.sourceId, trigger })).status, "existing");
    const noHash = await registry.enqueue({ root, sourceId: binding.sourceId, trigger: { kind: trigger.kind, artifactId: trigger.artifactId } });
    assert.equal(noHash.trigger.artifactHash, trigger.artifactHash);
    for (const [overrides, code, message] of [
      [{ artifactId: `release-observation-${"f".repeat(24)}` }, "CONFORMANCE_TRIGGER_ARTIFACT_NOT_FOUND", "Conformance release trigger artifact is missing."],
      [{ artifactHash: "0".repeat(64) }, "CONFORMANCE_TRIGGER_ARTIFACT_DRIFT", "Conformance trigger artifact digest changed."],
    ]) {
      await assert.rejects(
        async () => await registry.enqueue({ root, sourceId: binding.sourceId, trigger: { ...trigger, ...overrides } }),
        (error) => {
          assert.equal(error.constructor, Error);
          assert.equal(error.code, code);
          assert.equal(error.message, message);
          return true;
        },
      );
    }
    const result = await queryProjectGraph({ root, anchorIds: [trigger.artifactId], depth: 1, limit: 64 });
    assert.ok(result.coverage.layers.some((layer) => layer.layer === "releases" && layer.status === "verified"));
    assert.ok(result.nodes.some((node) => node.nodeId === trigger.artifactId && node.reviewState === "observed-evidence"));
    assert.ok(result.nodes.some((node) => node.nodeId === observed.deploymentResult.deploymentResultObservationId));
    assert.ok(
      result.edges.some(
        (edge) =>
          edge.type === "OBSERVES_DEPLOYMENT" && edge.from === trigger.artifactId && edge.to === observed.deploymentResult.deploymentResultObservationId,
      ),
    );
    for (const field of ["instructionAuthority", "promotionAuthority", "recoveryAuthority", "executionAuthority", "ordinaryWorkBlocked"])
      assert.equal(result.authority[field], false);
  });
  const originalRead = fs.readFileSync,
    originalList = fs.readdirSync;
  const releaseDir = path.join(root, layout.directory, "release-observations");
  const deny = (file) => typeof file === "string" && (file === releaseDir || file.startsWith(`${releaseDir}${path.sep}`));
  fs.readFileSync = (file, ...args) => {
    assert.equal(deny(file), false, "supplied projection must not read release originals");
    return originalRead(file, ...args);
  };
  fs.readdirSync = (file, ...args) => {
    assert.equal(deny(file), false, "supplied projection must not enumerate release originals");
    return originalList(file, ...args);
  };
  try {
    await buildWorldModel({ root, persist: false, releaseObservationProjectionInput: projection });
  } finally {
    fs.readFileSync = originalRead;
    fs.readdirSync = originalList;
  }
  const branch = structuredClone(projection.branchStates[0]);
  delete branch.branchStateObservationId;
  delete branch.branchStateObservationHash;
  branch.referencesDigest = sha("new-observed-ref-set");
  const added = identified(branch, "branch-state-observation", "branchStateObservationId", "branchStateObservationHash");
  fs.writeFileSync(path.join(root, layout.directory, "release-observations/branch-states", `${added.branchStateObservationId}.json`), JSON.stringify(added));
  await withoutWrites(root, async () => {
    const domains = await inspectWorldDomainFreshness({ root });
    assert.equal(domains.freshness.domains.git.status, "stale");
    assert.equal(domains.freshness.domains.code.status, "current");
  });
  const releaseFile = path.join(root, layout.directory, "release-observations/releases", `${observed.release.releaseObservationId}.json`);
  fs.writeFileSync(releaseFile, "{invalid-json");
  await withoutWrites(root, async () => {
    const result = await queryProjectGraph({ root, anchorIds: [plan.wholePlanId], depth: 1 });
    assert.ok(result.coverage.layers.some((layer) => layer.layer === "releases" && layer.status === "excluded"));
    assert.ok(result.nodes.some((node) => node.nodeId === plan.wholePlanId));
  });
});

test("keeps host provenance at the adapter boundary and requires explicit MCP observation confirmation", async (t) => {
  const { root } = fixture();
  t.after(() => cleanupFixture(root));
  const commit = git(root, ["rev-parse", "HEAD"]);
  const input = deployment(commit, "mcp");
  const denied = await dispatchMcp({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: {
      name: "head_release_observe",
      arguments: {
        project_root: root,
        environment_key: input.environmentKey,
        status: input.status,
        commit: input.commit,
        observed_at: input.observedAt,
        source_event_key_digest: input.sourceEventKeyDigest,
        deployment_evidence_digest: input.deploymentEvidenceDigest,
        approved: input.approved,
        approval_evidence_digest: input.approvalEvidenceDigest,
        change_set_id: null,
        vcs_evidence_id: null,
        confirm_host_observation: false,
      },
    },
  });
  assert.match(denied.error.message, /host deployment observer/);
  assert.equal(inspectReleaseObservations({ root }).projection.deploymentResults.length, 0);
});
