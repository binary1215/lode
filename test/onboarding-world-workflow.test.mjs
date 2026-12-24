import { worldSnapshotFile, graphSnapshotFile, readFixtureSnapshot, writeFixtureSnapshot } from "./helpers/snapshot-storage-fixture.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { runCommand } from "../scripts/head.mjs";
import { dispatch } from "../scripts/mcp-server.mjs";
import { initializeProject, inspectProject } from "../scripts/lib/head-core.mjs";
import { formatForVerifiedOwner } from "../scripts/lib/storage/project-storage-format.mjs";
import { inspectOnboarding, reviewOnboarding, startOnboarding } from "../scripts/lib/session/onboarding.mjs";
import { inspectConversationalOnboarding } from "../scripts/lib/session/onboarding-conversation.mjs";
import { initializeOrResumeProject, inspectProjectExperience } from "../scripts/lib/session/project-bootstrap.mjs";
import { refreshWorldModel } from "../scripts/lib/world/incremental-refresh.mjs";
import { inspectFeatureMapping, startFeatureMapping, reviewFeatureMapping } from "../scripts/lib/world/feature-mapping.mjs";
import { inspectWorldModel } from "../scripts/lib/world/world-model.mjs";
import { compileContext } from "../scripts/lib/session/context-compiler.mjs";
import { runnableCommand } from "../scripts/lib/core/cli-launcher.mjs";

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function bytes(root) {
  const result = {};
  const visit = (directory) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const file = path.join(directory, entry.name);
      if (entry.isDirectory()) visit(file);
      else result[path.relative(root, file).replaceAll("\\", "/")] = fs.readFileSync(file).toString("base64");
    }
  };
  visit(root);
  return result;
}

function authority(root, layout) {
  return Object.fromEntries(
    Object.entries(bytes(root)).filter(
      ([name]) =>
        name === `${layout.directory}/project.json` ||
        name.startsWith(`${layout.directory}/sessions/`) ||
        name === `${layout.directory}/context/product-model.json` ||
        name.startsWith(`${layout.directory}/onboarding/`),
    ),
  );
}

async function approvedFixture(t, prepare = () => {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(pluginRoot, ".qa-onboarding-world-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  prepare(root);
  fs.mkdirSync(path.join(root, "src"));
  fs.writeFileSync(path.join(root, "README.md"), "# Delivery service\n");
  fs.writeFileSync(path.join(root, "src/delivery.mjs"), "export function deliver(message) { return { delivered: message }; }\n");
  initializeProject({ root, pluginRoot, runtimes: ["codex"] });
  const storage = inspectProject(root).storage;
  const layout = formatForVerifiedOwner(storage);
  const started = await startOnboarding({
    root,
    mode: "new",
    brief: {
      schemaVersion: 1,
      name: "Delivery",
      summary: "Deliver one message.",
      capabilities: [{ key: "delivery", name: "Delivery", description: "Deliver a message." }],
    },
  });
  const request = { root, candidateSetId: started.candidateSet.candidateSetId, disposition: "accept-all", rationale: "Approve the exact delivery concept." };
  const accepted = await reviewOnboarding(request);
  assert.equal(accepted.status, "onboarding_ready", JSON.stringify(accepted.projection));
  return { root, storage, layout, request, accepted };
}

// What a graph search for the one function answers, for the status sentence about it.
async function callTool(name, args) {
  const { result, error } = await dispatch({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
  assert.equal(error, undefined);
  return result.structuredContent;
}
async function search(root, query) {
  const { result, error } = await dispatch({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name: "lode_project_graph", arguments: { project_root: root, query } },
  });
  assert.equal(error, undefined);
  return JSON.stringify(result.structuredContent);
}

async function statusParity(root) {
  const expected = await inspectProjectExperience({ root });
  const cli = await runCommand(["status", root]);
  const mcp = await dispatch({
    jsonrpc: "2.0",
    id: "workflow-status",
    method: "tools/call",
    params: { name: "head_project_status", arguments: { project_root: root } },
  });
  assert.equal(mcp.error, undefined);
  for (const result of [cli, mcp.result.structuredContent]) {
    assert.equal(result.status, expected.status);
    assert.deepEqual(result.readiness, expected.readiness);
    assert.deepEqual(result.nextAction, expected.nextAction);
  }
  return expected;
}

async function proposal(root) {
  const current = await inspectWorldModel({ root });
  assert.equal(current.status, "current");
  const graph = current.snapshot.temporalProvenanceGraph;
  return {
    schemaVersion: 1,
    sourceSnapshotId: graph.sourceSnapshotId,
    productModelId: current.snapshot.productModel.productModelId,
    candidates: [
      {
        relationshipType: "IMPLEMENTS",
        sourceNodeId: graph.nodes.find((node) => node.kind === "File" && node.path === "src/delivery.mjs").nodeId,
        productNodeId: graph.nodes.find((node) => node.kind === "Capability" && node.key === "delivery").nodeId,
        explanation: "HEAD cites the deliver implementation for the reviewed delivery capability.",
        confidence: 0.9,
      },
    ],
  };
}

test("a commit alone makes the World stale, and a graph search still answers it in full", async (t) => {
  const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args], { cwd, stdio: "pipe" });
  const { root } = await approvedFixture(t, (cwd) => {
    git(cwd, "init", "-q");
    git(cwd, "commit", "-q", "--allow-empty", "-m", "first");
  });
  const before = await search(root, "deliver");
  assert(before.includes("src/delivery.mjs") && !before.includes("domain-not-current"));
  git(root, "commit", "-q", "--allow-empty", "-m", "second");
  const status = await statusParity(root);
  assert.equal(status.nextAction.entrypoint.worldOperation, "incremental-refresh");
  const after = await search(root, "deliver");
  assert(after.includes("src/delivery.mjs") && !after.includes("domain-not-current"), "no file changed, so nothing is marked");
});

test("accepted and refreshed Worlds support mapping and exact Context without changing approval history", async (t) => {
  for (const changeSource of [false, true]) {
    const { root, layout, request, accepted } = await approvedFixture(t);
    const protectedBytes = authority(root, layout);
    if (changeSource) {
      fs.appendFileSync(path.join(root, "README.md"), "\nCurrent delivery documentation.\n");
      const stale = await statusParity(root);
      assert.equal(stale.nextAction.entrypoint.worldOperation, "incremental-refresh");
      assert.match(
        stale.nextAction.summary,
        /Until then lode_project_graph still answers from the last World\. If a file changed since, it marks all code as not current/,
      );
      assert.deepEqual([stale.nextAction.entrypoint.mcpTool, stale.nextAction.entrypoint.mcpArguments], ["lode_world", { action: "refresh" }]);
      fs.writeFileSync(path.join(root, "src/added.mjs"), "export function addedLater() {}\n");
      const found = await search(root, "deliver");
      assert(found.includes("src/delivery.mjs") && found.includes("domain-not-current"), "a file that did not change is found and marked");
      assert(!(await search(root, "addedLater")).includes("src/added.mjs"));
      fs.rmSync(path.join(root, "src/added.mjs"));
      // The call that status names, as it stands, makes the World current.
      const { mcpTool, mcpArguments, note } = stale.nextAction.entrypoint;
      assert.match(note, /^It can take minutes in a large repository\. .*if it answers "running", lode_projection .* says later how it ended\.$/);
      assert.equal((await callTool(mcpTool, { project_root: root, ...mcpArguments })).status, "refreshed");
    }
    const current = await inspectWorldModel({ root });
    const beforeRead = bytes(root);
    const status = await statusParity(root);
    assert.equal(status.status, "product_ready");
    assert.equal(status.readiness.context.worldModelId, current.snapshot.worldModelId);
    assert.equal((await initializeOrResumeProject({ root, pluginRoot, profile: "product" })).status, "product_ready");
    assert.notEqual((await inspectConversationalOnboarding({ root })).nextAction, "refresh_or_reconcile_world");
    const replay = await reviewOnboarding(request);
    assert.equal(replay.status, "onboarding_ready");
    assert.equal(replay.worldModel.worldModelId, current.snapshot.worldModelId);
    assert.equal(replay.productCanonChanged, false);
    assert.deepEqual(bytes(root), beforeRead, "readiness, resume and completed replay are pure");
    assert.equal((await inspectOnboarding({ root })).state.worldModelId, accepted.worldModel.worldModelId, "historical approval reference is retained");

    const input = await proposal(root);
    const inputBytes = JSON.stringify(input);
    const started = await startFeatureMapping({ root, semanticProposal: input });
    assert.equal(started.status, "awaiting_feature_mapping_review");
    assert.equal(JSON.stringify(input), inputBytes);
    const mappingWorld = (await inspectWorldModel({ root })).snapshot;
    assert.equal(mappingWorld.temporalProvenanceGraph.sourceSnapshotId, input.sourceSnapshotId);
    assert.deepEqual(mappingWorld.temporalProvenanceGraph.parentSourceSnapshotIds, current.snapshot.temporalProvenanceGraph.parentSourceSnapshotIds);
    assert.deepEqual(mappingWorld.temporalProvenanceGraph.revisionParentIds, current.snapshot.temporalProvenanceGraph.revisionParentIds);
    assert.deepEqual(mappingWorld.files, current.snapshot.files);
    assert.equal(mappingWorld.productModel.productModelHash, current.snapshot.productModel.productModelHash);
    assert.deepEqual(authority(root, layout), protectedBytes);
    const reviewed = await reviewFeatureMapping({
      root,
      candidateSetId: started.candidateSet.candidateSetId,
      disposition: "accept-all",
      rationale: "Approve the exact implementation relationship.",
    });
    assert.equal(reviewed.status, "feature_mappings_reviewed");
    const reviewedWorld = await inspectWorldModel({ root });
    assert.equal(reviewedWorld.status, "current");
    assert.equal(reviewedWorld.snapshot.temporalProvenanceGraph.sourceSnapshotId, input.sourceSnapshotId);
    assert.deepEqual(reviewedWorld.snapshot.temporalProvenanceGraph.parentSourceSnapshotIds, current.snapshot.temporalProvenanceGraph.parentSourceSnapshotIds);
    assert.deepEqual(reviewedWorld.snapshot.temporalProvenanceGraph.revisionParentIds, current.snapshot.temporalProvenanceGraph.revisionParentIds);
    const capsule = (
      await compileContext({
        root,
        task: "Explain the reviewed delivery implementation.",
        persist: false,
        evidenceNeeds: [
          { id: "delivery-product", kind: "product-context", entityKeys: ["delivery"], minimumItems: 1 },
          { id: "delivery-source", kind: "repository-source", paths: ["src/delivery.mjs"], minimumItems: 1 },
        ],
      })
    ).capsule;
    assert.deepEqual(capsule.evidenceGaps, []);
    assert.equal(Object.hasOwn(capsule, "coverageAssessment"), false, "context selection does not grant semantic approval");
    assert.equal((await statusParity(root)).status, "product_ready");
    assert.deepEqual(authority(root, layout), protectedBytes);
    assert.equal((await refreshWorldModel({ root })).status, "unchanged");
    const stable = bytes(root);
    assert.equal((await refreshWorldModel({ root })).status, "unchanged");
    assert.deepEqual(bytes(root), stable, "repeated unchanged refresh reuses its exact records");
  }
});

test("missing World guidance executes a rebuild and converges without reapproval", async (t) => {
  for (const missing of ["directory", "snapshot"]) {
    const { root, layout, request, accepted } = await approvedFixture(t);
    const protectedBytes = authority(root, layout);
    if (missing === "directory") fs.rmSync(path.join(root, layout.directory, "world-model"), { recursive: true, force: true });
    else fs.unlinkSync(worldSnapshotFile(root, accepted.worldModel.worldModelId));
    const beforeRead = bytes(root);
    const status = await statusParity(root);
    assert.equal(status.readiness.core.state, "ready");
    assert.equal(status.readiness.context.worldModelId, null);
    assert.equal(status.nextAction.entrypoint.worldOperation, "rebuild");
    assert.match(status.nextAction.summary, /Until then lode_project_graph answers from the Project's records .* and finds nothing about code/);
    assert(!(await search(root, "deliver")).includes("src/delivery.mjs"));
    assert.equal(status.nextAction.entrypoint.cli, runnableCommand("world-index <project>"));
    assert.equal((await inspectConversationalOnboarding({ root })).nextAction, "refresh_or_reconcile_world");
    assert.deepEqual(bytes(root), beforeRead);
    const { cli, mcpTool, mcpArguments } = status.nextAction.entrypoint;
    // Either way named by status does it: the command, or the tool in a conversation.
    if (missing === "directory") await runCommand([cli.split(" ").at(-2), root]);
    else {
      const call = { name: mcpTool, arguments: { ...mcpArguments, project_root: root } };
      const { result, error } = await dispatch({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "lode_tools_call", arguments: call } });
      assert.equal(error, undefined);
      assert.equal(result.structuredContent.status, "rebuilt");
    }
    assert.equal((await statusParity(root)).status, "product_ready");
    assert.equal((await initializeOrResumeProject({ root, pluginRoot, profile: "product" })).status, "product_ready");
    assert.equal((await reviewOnboarding(request)).status, "onboarding_ready");
    assert.deepEqual(authority(root, layout), protectedBytes);
    assert.equal((await refreshWorldModel({ root })).status, "unchanged");
    assert.equal((await statusParity(root)).status, "product_ready");
  }
});

test("an imported Project that came with a Product model says that Product governance was left out", async (t) => {
  const { root } = await approvedFixture(t),
    target = fs.realpathSync(fs.mkdtempSync(path.join(pluginRoot, ".qa-onboarding-import-")));
  t.after(() => fs.rmSync(target, { recursive: true, force: true }));
  const { bundleRoot } = await runCommand(["project-export", root, "--destination", path.join(target, "bundle")]),
    imported = path.join(target, "imported");
  fs.mkdirSync(imported);
  await runCommand(["project-import", imported, "--bundle", bundleRoot]);
  for (const { status, readiness, nextAction } of [
    await statusParity(imported),
    await runCommand(["resume", imported]),
    await callTool("lode_project_initialize_or_resume", { project_root: imported, add_runtime: "claude" }),
  ]) {
    assert.deepEqual([status, readiness.product.onboardingStatus, readiness.product.governanceActivated], ["core_ready", "not_transferred", false]);
    assert.match(nextAction.summary, /Optional Product governance and World data were outside this bundle/);
  }
  const conversation = await inspectConversationalOnboarding({ root: imported });
  assert.deepEqual([conversation.status, conversation.nextAction, conversation.storage.mode], ["not_transferred", "initialize_or_resume", "not-transferred"]);
  assert.notEqual((await runCommand(["resume", imported, "--profile", "product"])).status, "core_ready", "Product work can start here");
});

test("mapping preserves real source drift and digest failures without preliminary indexing", async (t) => {
  const { root, layout } = await approvedFixture(t);
  const input = await proposal(root);
  const source = path.join(root, "src/delivery.mjs");
  const originalSource = fs.readFileSync(source);
  fs.appendFileSync(source, "\nexport const changed = true;\n");
  let before = bytes(root);
  await assert.rejects(() => startFeatureMapping({ root, semanticProposal: input }), { code: "FEATURE_MAPPING_SOURCE_DRIFT" });
  assert.deepEqual(bytes(root), before);
  fs.writeFileSync(source, originalSource);
  before = bytes(root);
  await assert.rejects(() => startFeatureMapping({ root, semanticProposal: { ...input, sourceSnapshotId: `source-snapshot-${"0".repeat(24)}` } }), {
    code: "FEATURE_MAPPING_PROPOSAL_DRIFT",
  });
  assert.deepEqual(bytes(root), before);
  const canonFile = path.join(root, layout.directory, "context/product-model.json");
  const canonBytes = fs.readFileSync(canonFile);
  const changedCanon = JSON.parse(canonBytes);
  changedCanon.capabilities[0].description = "A different product contract.";
  fs.writeFileSync(canonFile, JSON.stringify(changedCanon));
  before = bytes(root);
  await assert.rejects(() => startFeatureMapping({ root, semanticProposal: input }), { code: "FEATURE_MAPPING_SOURCE_DRIFT" });
  assert.equal((await statusParity(root)).readiness.product.state, "integrity_attention");
  assert.deepEqual(bytes(root), before);
  fs.writeFileSync(canonFile, canonBytes);
  const pointer = JSON.parse(fs.readFileSync(path.join(root, layout.directory, "world-model/current.json"), "utf8"));
  const filename = worldSnapshotFile(root, pointer.worldModelId);
  const world = readFixtureSnapshot(filename);
  world.worldModelHash = "0".repeat(64);
  writeFixtureSnapshot(filename, world);
  before = bytes(root);
  await assert.rejects(async () => await inspectWorldModel({ root }));
  await assert.rejects(() => startFeatureMapping({ root, semanticProposal: input }));
  assert.equal((await statusParity(root)).readiness.product.state, "integrity_attention");
  assert.deepEqual(bytes(root), before);
});

test("explicit mapping setup without a pinned proposal refreshes stale evidence in one operation", async (t) => {
  const { root, layout } = await approvedFixture(t);
  const previous = (await inspectWorldModel({ root })).snapshot.temporalProvenanceGraph;
  const previousRevision = previous.nodes.find((node) => node.kind === "FileRevision" && node.path === "src/delivery.mjs");
  const protectedBytes = authority(root, layout);
  fs.appendFileSync(path.join(root, "src/delivery.mjs"), "\nexport const deliveryFormat = 'message';\n");
  const setup = await startFeatureMapping({ root });
  assert.equal(setup.status, "awaiting_feature_mapping_evidence");
  assert.equal(setup.candidateSet.candidates.length, 0);
  assert.ok(setup.candidateSet.unknowns.length > 0);
  assert.equal(fs.existsSync(path.join(root, layout.directory, "feature-mappings/review-decisions")), false, "setup does not manufacture a mapping decision");
  const current = await inspectWorldModel({ root });
  assert.equal(current.status, "current");
  assert.ok(current.snapshot.temporalProvenanceGraph.parentSourceSnapshotIds.includes(previous.sourceSnapshotId));
  assert.ok(Object.values(current.snapshot.temporalProvenanceGraph.revisionParentIds).flat().includes(previousRevision.nodeId));
  assert.deepEqual(authority(root, layout), protectedBytes);
  const started = await startFeatureMapping({ root, semanticProposal: await proposal(root) });
  assert.equal(started.status, "awaiting_feature_mapping_review");
  assert.deepEqual(authority(root, layout), protectedBytes);
});

test("explicit stale mapping rejection unblocks a fresh reviewed proposal and Context without revoking prior review", async (t) => {
  for (const refreshFirst of [true, false]) {
    const { root, layout } = await approvedFixture(t);
    const protectedBytes = authority(root, layout);
    const first = await startFeatureMapping({ root, semanticProposal: await proposal(root) });
    const prior = await reviewFeatureMapping({
      root,
      candidateSetId: first.candidateSet.candidateSetId,
      disposition: "accept-all",
      rationale: "Approve the first exact implementation relationship.",
    });
    const priorFile = path.join(root, layout.directory, "feature-mappings/review-decisions", `${prior.reviewDecision.reviewDecisionId}.json`);
    const priorBytes = fs.readFileSync(priorFile);
    const nextInput = await proposal(root);
    nextInput.candidates[0].explanation += " A separate proposed evidence review.";
    const pending = await startFeatureMapping({ root, semanticProposal: nextInput });
    const historicalGraph = (await inspectWorldModel({ root })).snapshot.temporalProvenanceGraph;
    const previousRevision = historicalGraph.nodes.find((node) => node.kind === "FileRevision" && node.path === "src/delivery.mjs");
    fs.appendFileSync(path.join(root, "src/delivery.mjs"), "\nexport const deliveryFormat = 'updated-message';\n");
    if (refreshFirst) assert.equal((await runCommand(["world-refresh", root])).status, "refreshed");
    const before = bytes(root);
    const staleStatus = await inspectFeatureMapping({ root });
    assert.equal(staleStatus.reviewReadiness.evidenceStatus, "stale");
    assert.equal(staleStatus.reviewReadiness.acceptanceAvailable, false);
    assert.equal(staleStatus.reviewReadiness.explicitRejectionAvailable, true);
    assert.match(staleStatus.reviewReadiness.nextAction, /reject.*exact outdated/i);
    assert.deepEqual(await runCommand(["feature-mapping-status", root]), staleStatus);
    const staleMcp = await dispatch({
      jsonrpc: "2.0",
      id: "stale-mapping-status",
      method: "tools/call",
      params: { name: "head_feature_mapping_status", arguments: { project_root: root } },
    });
    assert.deepEqual(staleMcp.result.structuredContent, staleStatus);
    assert.match(staleMcp.result.content[0].text, /Acceptance is unavailable/u);
    assert.match(staleMcp.result.content[0].text, /reject this exact outdated set/u);
    assert.doesNotMatch(staleMcp.result.content[0].text, /Options: accept/u);
    await assert.rejects(() => startFeatureMapping({ root, semanticProposal: nextInput }), { code: "FEATURE_MAPPING_REVIEW_REQUIRED" });
    for (const disposition of ["accept-all", "accept-selection"]) {
      await assert.rejects(
        () =>
          reviewFeatureMapping({
            root,
            candidateSetId: pending.candidateSet.candidateSetId,
            disposition,
            acceptedCandidateIds: [pending.candidateSet.candidates[0].candidateId],
            rationale: "Cannot approve changed evidence.",
          }),
        { code: "FEATURE_MAPPING_SOURCE_DRIFT" },
      );
    }
    assert.deepEqual(bytes(root), before, "stale acceptance and replacement proposal cannot write");
    const request = {
      candidateSetId: pending.candidateSet.candidateSetId,
      disposition: "reject",
      rationale: "Explicitly reject the exact outdated proposal; keep prior approved relationships.",
    };
    const denied = await dispatch({
      jsonrpc: "2.0",
      id: "unconfirmed-stale-reject",
      method: "tools/call",
      params: {
        name: "head_feature_mapping_review",
        arguments: {
          project_root: root,
          candidate_set_id: request.candidateSetId,
          disposition: request.disposition,
          rationale: request.rationale,
          confirm_user_review: false,
        },
      },
    });
    assert.match(denied.error.message, /explicit user confirmation/i);
    assert.deepEqual(bytes(root), before, "read-only guidance and unconfirmed rejection cannot write");
    let rejected;
    if (refreshFirst) {
      const inputFile = path.join(root, layout.directory, "feature-mappings/reject-input.json");
      fs.writeFileSync(inputFile, JSON.stringify(request));
      rejected = await runCommand(["feature-mapping-review", root, "--input", inputFile]);
      fs.unlinkSync(inputFile);
    } else {
      const response = await dispatch({
        jsonrpc: "2.0",
        id: "stale-mapping-reject",
        method: "tools/call",
        params: {
          name: "head_feature_mapping_review",
          arguments: {
            project_root: root,
            candidate_set_id: request.candidateSetId,
            disposition: request.disposition,
            rationale: request.rationale,
            confirm_user_review: true,
          },
        },
      });
      assert.equal(response.error, undefined, JSON.stringify(response.error));
      rejected = response.result.structuredContent;
    }
    assert.equal(rejected.status, "feature_mappings_rejected");
    assert.equal(rejected.reviewDecision.promotionAuthority, false);
    assert.deepEqual(rejected.reviewDecision.acceptedCandidateIds, []);
    assert.equal(rejected.reviewDecision.sourceSnapshotId, pending.candidateSet.sourceSnapshotId, "decision retains historical evidence identity");
    assert.equal(rejected.reviewDecision.productModelId, pending.candidateSet.productModelId);
    const current = await inspectWorldModel({ root });
    assert.equal(current.status, "current");
    const graph = current.snapshot.temporalProvenanceGraph;
    assert.ok(graph.parentSourceSnapshotIds.includes(historicalGraph.sourceSnapshotId));
    assert.ok(Object.values(graph.revisionParentIds).flat().includes(previousRevision.nodeId));
    assert.deepEqual(fs.readFileSync(priorFile), priorBytes);
    assert.deepEqual(
      graph.nodes.filter((node) => node.kind === "ReviewedRelationship").map((node) => node.reviewDecisionId),
      [prior.reviewDecision.reviewDecisionId],
    );
    const historicalRelationship = graph.nodes.find(
      (node) => node.kind === "ReviewedRelationship" && node.reviewDecisionId === prior.reviewDecision.reviewDecisionId,
    );
    assert.equal(historicalRelationship.approvalStatus, "approved", "the immutable review remains preserved");
    assert.equal(historicalRelationship.evidenceStatus, "changed", "changed source is not projected as current evidence");
    assert.equal(historicalRelationship.projectionCurrent, false);
    assert.equal(
      graph.edges.some((edge) => edge.type === "IMPLEMENTS" && edge.authorityClass === "reviewed"),
      false,
      "historical approval cannot masquerade as a current implementation relation",
    );
    assert.ok(graph.edges.some((edge) => edge.type === "REJECTED_BY" && edge.to === rejected.reviewDecision.reviewDecisionId));
    const direct = await inspectFeatureMapping({ root });
    const cli = await runCommand(["feature-mapping-status", root]);
    const mcp = await dispatch({
      jsonrpc: "2.0",
      id: "mapping-status",
      method: "tools/call",
      params: { name: "head_feature_mapping_status", arguments: { project_root: root } },
    });
    assert.equal(mcp.error, undefined);
    assert.deepEqual(cli, direct);
    assert.deepEqual(mcp.result.structuredContent, direct);
    const fresh = await startFeatureMapping({ root, semanticProposal: await proposal(root) });
    assert.equal(fresh.status, "awaiting_feature_mapping_review");
    const approved = await reviewFeatureMapping({
      root,
      candidateSetId: fresh.candidateSet.candidateSetId,
      disposition: "accept-all",
      rationale: "Approve the fresh exact evidence after rejecting the obsolete proposal.",
    });
    assert.equal(approved.status, "feature_mappings_reviewed");
    const refreshedWorld = await inspectWorldModel({ root });
    assert.equal(refreshedWorld.status, "current");
    assert.ok(
      refreshedWorld.snapshot.temporalProvenanceGraph.edges.some((edge) => edge.type === "IMPLEMENTS" && edge.authorityClass === "reviewed"),
      "only the fresh review restores a current implementation relation",
    );
    const capsule = (
      await compileContext({
        root,
        task: "Explain current delivery implementation.",
        persist: false,
        evidenceNeeds: [
          { id: "delivery-product", kind: "product-context", entityKeys: ["delivery"], minimumItems: 1 },
          { id: "delivery-source", kind: "repository-source", paths: ["src/delivery.mjs"], minimumItems: 1 },
        ],
      })
    ).capsule;
    assert.deepEqual(capsule.evidenceGaps, []);
    assert.equal(Object.hasOwn(capsule, "coverageAssessment"), false);
    assert.deepEqual(authority(root, layout), protectedBytes);
    assert.deepEqual(fs.readFileSync(priorFile), priorBytes);
  }
});
