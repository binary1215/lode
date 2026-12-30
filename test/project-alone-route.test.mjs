import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import { fixture, pluginRoot, snapshot } from "./helpers/session-work-linkage-fixture.mjs";
import { runCommand } from "../scripts/lode.mjs";
import { exportProjectBundle, importProjectBundle } from "../scripts/lib/storage/project-portability.mjs";
import { inspectProject } from "../scripts/lib/session/lode-core.mjs";
import {
  assertRunSession,
  routedSessionId,
  routesProjectAlone,
  sessionDataPath,
  sessionStatePath,
  withProjectAlone,
  withSessionRoute,
} from "../scripts/lib/session/session-routing.mjs";
import { compileContext, readContextCapsule } from "../scripts/lib/session/context-compiler.mjs";
import { createExecutionContract, createWholePlanSnapshot, readLineageArtifact } from "../scripts/lib/runtime/execution-lineage.mjs";
import { finishRun, getPendingReviewContext, reviewRun, startRun } from "../scripts/lib/runtime/run-lineage.mjs";
import { readRecoveryCheckpoint } from "../scripts/lib/session/compaction-recovery.mjs";
import { recordChangeSet, readChangeSet } from "../scripts/lib/world/change-set.mjs";
import { readWorldModelSnapshot } from "../scripts/lib/world/world-model.mjs";

// The route "Project alone" (session-routing.mjs) is for the storage cleanup: it
// reads the records of a Project without asking for a Session.

const refused = { code: "SESSION_NOT_SELECTED" };

test("the Project alone: ready or drifted without a Session, and every question for the Session is refused", (t) => {
  const f = fixture(t),
    { root } = f,
    full = inspectProject(root);
  assert.equal(routesProjectAlone(root), false);
  withProjectAlone(root, () => {
    assert.equal(routesProjectAlone(root), true);
    assert.deepEqual(inspectProject(root), { ...full, state: null });
    assert.throws(() => sessionStatePath(root), refused);
    assert.throws(() => sessionDataPath(root, "compaction"), refused);
    assert.throws(() => routedSessionId(root), refused);
    // The default Session, asked for as such, and a named one stay as they are.
    assert.deepEqual(inspectProject(root, { sessionScope: "default" }), full);
    f.route(() => {
      assert.equal(routesProjectAlone(root), false);
      assert.equal(inspectProject(root).state.sessionId, f.session.sessionId);
      assert.equal(routedSessionId(root), f.session.sessionId);
      assert.doesNotThrow(() => assertRunSession(root, { sessionId: f.session.sessionId }, { sessionId: f.session.sessionId }));
    });
    assert.equal(inspectProject(root).state, null);
  });
  assert.deepEqual(inspectProject(root), full);

  const role = path.join(root, ".lode/roles/lode.md");
  fs.appendFileSync(role, "changed\n");
  const drifted = withProjectAlone(root, () => inspectProject(root));
  assert.deepEqual([drifted.status, drifted.drift, drifted.state], ["drifted", [{ path: ".lode/roles/lode.md", reason: "modified" }], null]);

  const empty = path.join(f.base, "empty");
  fs.mkdirSync(empty);
  assert.deepEqual(
    withProjectAlone(empty, () => inspectProject(empty)),
    { status: "not_initialized", projectRoot: fs.realpathSync(empty) },
  );
  // The route holds for one Project.
  withProjectAlone(empty, () => assert.equal(inspectProject(root).state.sessionId, full.state.sessionId));
});

test("the Project alone: every record the cleanup reads without a Session is read, and nothing is written", async (t) => {
  const f = fixture(t, "The exported Session");
  fs.writeFileSync(path.join(f.root, "a.js"), "export const a = () => 1;\n");
  const root = path.join(f.base, "imported"),
    bundle = f.route(() => exportProjectBundle({ root: f.root, destination: path.join(f.base, "bundle") }));
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, "a.js"), "export const a = () => 1;\n");
  importProjectBundle({ root, bundleRoot: bundle.bundleRoot, pluginRoot });
  const named = ["--session", f.session.sessionId];
  await runCommand(["world-index", root, ...named]);
  const made = await withSessionRoute(root, f.session.sessionId, async () => {
    const before = inspectProject(root);
    assert.equal(before.status, "ready");
    const { capsule } = await compileContext({ root, task: "Read a.js", persist: true });
    const plan = createWholePlanSnapshot({ root, objective: "Read a.js", plan: [{ id: "read", outcome: "Read" }] }).artifact;
    const contract = createExecutionContract({
      root,
      wholePlanId: plan.wholePlanId,
      capsuleId: capsule.capsuleId,
      scope: "Read a.js",
      acceptanceCriteria: ["Read"],
    }).artifact;
    startRun({ root, executionContractId: contract.executionContractId });
    fs.writeFileSync(path.join(root, "a.js"), "export const a = () => 2;\n");
    const { resultPacket } = finishRun({
      root,
      outcome: "Read",
      evidence: [{ uri: "synthetic-only", digest: "synthetic-only" }],
      verification: [{ check: "fixture", status: "passed" }],
    });
    const { reviewContextId } = getPendingReviewContext({ root }).review;
    const { reviewDecision } = reviewRun({ root, reviewContextId, disposition: "accept", rationale: "Synthetic" });
    await runCommand(["world-index", root]);
    const { changeSet } = await recordChangeSet({ root, resultPacketId: resultPacket.resultPacketId, reviewDecisionId: reviewDecision.reviewDecisionId });
    const { basis } = await runCommand(["checkpoint-basis", root]),
      input = path.join(f.base, "direction.json");
    fs.writeFileSync(
      input,
      JSON.stringify({ expectedRecoveryBasisId: basis.basisId, purpose: "Synthetic work", currentPosition: "Half done", nextExpectedResult: "The rest" }),
    );
    const checkpoint = await runCommand(["checkpoint-sync", root, "--input", input]);
    const lineage = [plan.wholePlanId, contract.executionContractId, resultPacket.resultPacketId, reviewDecision.reviewDecisionId];
    return { capsule, lineage, changeSet, checkpointId: checkpoint.checkpoint.checkpointId };
  });
  assert.equal(fs.existsSync(path.join(root, ".lode/sessions/current.json")), false);

  const everything = () => ({ files: snapshot(root), entries: fs.readdirSync(root, { recursive: true }).sort() }),
    before = everything(),
    worlds = fs.readdirSync(path.join(root, ".lode/world-model/snapshots")).map((name) => name.replace(/\.json(\.gz)?$/, ""));
  assert.equal(worlds.length, 3);
  assert.throws(() => readContextCapsule({ root, capsuleId: made.capsule.capsuleId }), { code: "DEFAULT_SESSION_ABSENT" });
  await withProjectAlone(root, async () => {
    assert.equal(readContextCapsule({ root, capsuleId: made.capsule.capsuleId }).capsule.capsuleId, made.capsule.capsuleId);
    for (const artifactId of made.lineage) assert.ok(readLineageArtifact({ root, artifactId }).artifact);
    assert.equal(readChangeSet({ root, changeSetId: made.changeSet.changeSetId }).changeSet.changeSetId, made.changeSet.changeSetId);
    const { storage } = inspectProject(root);
    assert.equal(readRecoveryCheckpoint({ root, checkpointId: made.checkpointId, historical: true, storage }).status, "verified");
    for (const worldModelId of worlds) assert.equal((await readWorldModelSnapshot({ root, worldModelId })).snapshot.worldModelId, worldModelId);
  });
  assert.deepEqual(everything(), before);

  // Both looks at the storage, and an apply that deletes nothing, read only too.
  for (const args of [[], ["--keep-count", "1"], ["--keep-count", "5", "--apply"]]) {
    try {
      await runCommand(["storage-gc", root, ...args]);
    } catch (error) {
      assert.equal(error.code, "DEFAULT_SESSION_ABSENT");
    }
    assert.deepEqual(everything().files, before.files, `storage-gc ${args.join(" ")}`);
  }
});

test("only the storage cleanup opens the route to the Project alone", () => {
  // A command without a Session says so (requireDefaultSession); it does not go on
  // without one. Give a new caller of this route a reason that stands up to that.
  const allowed = new Set([
    "scripts/lib/session/session-routing.mjs", // defines it
    "scripts/lib/world/snapshot-deletion-closure.mjs",
    "scripts/lib/world/snapshot-preservation-closure.mjs",
  ]);
  const naming = fs
    .readdirSync(path.join(pluginRoot, "scripts"), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.[cm]?js$/.test(entry.name))
    .map((entry) => path.join(entry.parentPath, entry.name))
    .filter((file) => /ProjectAlone\b|projectAlone\b/.test(fs.readFileSync(file, "utf8")))
    .map((file) => path.relative(pluginRoot, file).replaceAll("\\", "/"));
  assert.ok(naming.includes("scripts/lib/session/session-routing.mjs"));
  // lode-core only asks whether the route is open.
  assert.doesNotMatch(fs.readFileSync(path.join(pluginRoot, "scripts/lib/session/lode-core.mjs"), "utf8"), /withProjectAlone/);
  assert.deepEqual(
    naming.filter((file) => !allowed.has(file) && file !== "scripts/lib/session/lode-core.mjs"),
    [],
  );
});
