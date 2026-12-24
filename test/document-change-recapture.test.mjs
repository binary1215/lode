import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { initializeProject, inspectProject } from "../scripts/lib/head-core.mjs";
import { buildWorldModel, captureWorldMarkdownChanges, inspectWorldModel, materializeWorldMarkdownProjection } from "../scripts/lib/world/world-model.mjs";
import {
  applyDocumentChangeReview,
  documentChangeReviewCanonicalJson,
  inspectDocumentChangeReviewStatus,
  reviewDocumentChanges,
} from "../scripts/lib/world/document-change-review.mjs";
import { normalizeProductModelDocument, productModelDocument, readProductModelCanon } from "../scripts/lib/world/product-model.mjs";
import { artifactAuthorityBoundary } from "../scripts/lib/core/authority-plane-contract.mjs";
import { printedCommand } from "./helpers/printed-command.mjs";

// Capturing edits of the same published Markdown more than once is ordinary use. A page that did not
// change between two captures gets the same candidate id in both sets. Every later step works on the
// latest set; earlier unreviewed sets stay as they are.

const pluginRoot = path.resolve(import.meta.dirname, "..");
const asJson = (text) => JSON.stringify(text).slice(1, -1);
const model = (description) => ({
  schemaVersion: 1,
  featureGroups: [],
  capabilities: [{ key: "delivery", name: "Delivery", description }],
  features: [],
  requirements: [],
  constraints: [],
  decisions: [],
});

async function recaptured(t, captures) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "lode-document-recapture-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, "service.mjs"), "export function deliver() { return true; }\n");
  initializeProject({ root, pluginRoot, runtimes: ["codex"] });
  const layout = inspectProject(root).storage;
  await buildWorldModel({ root });
  await materializeWorldMarkdownProjection({ root });
  const knowledge = path.join(root, layout.directory, "generated", "knowledge");
  const pageA = path.join(knowledge, "index.md");
  const pageB = path.join(
    knowledge,
    "nodes",
    fs.readdirSync(path.join(knowledge, "nodes")).find((name) => name.startsWith("file-")),
  );
  fs.appendFileSync(pageA, "\nEdit of page A, once.\n");
  const sets = [];
  for (let index = 1; index <= captures; index++) {
    fs.appendFileSync(pageB, `\nEdit ${index} of page B.\n`);
    sets.push((await captureWorldMarkdownChanges({ root, persist: true })).candidateSet);
  }
  const shared = sets[0].candidates.find((candidate) => candidate.relativePath === "index.md");
  assert.ok(shared, "page A candidate");
  for (const set of sets) {
    assert.equal(set.candidates.length, 2);
    assert.ok(
      set.candidates.some((candidate) => candidate.candidateId === shared.candidateId),
      "unchanged page A keeps one candidate id in every set",
    );
  }
  assert.equal(new Set(sets.map((set) => set.candidateSetId)).size, captures);
  return { root, layout, sets, latest: sets.at(-1), shared, pageB };
}

function cli(...args) {
  const result = spawnSync(process.execPath, [path.join(pluginRoot, "scripts", "lode.mjs"), ...args], { encoding: "utf8", windowsHide: true });
  const text = `${result.stdout}${result.stderr}`;
  let json = null;
  if (args.includes("--json")) json = JSON.parse(result.stdout);
  return { status: result.status, text, json };
}

async function assertWorldBuilds(root) {
  const index = cli("world-index", root, "--json");
  assert.equal(index.status, 0, index.text);
  await buildWorldModel({ root });
  assert.equal((await inspectWorldModel({ root })).status, "current");
}

async function assertEarlierSetsStayUnreviewable(root, sets) {
  for (const earlier of sets.slice(0, -1)) {
    assert.equal((await inspectDocumentChangeReviewStatus({ root, candidateSetId: earlier.candidateSetId })).status, "awaiting-review");
    assert.equal(cli("world-docs-candidates", root, "--candidate-set", earlier.candidateSetId, "--json").status, 0);
    for (const request of [{ disposition: "reject" }, { disposition: "accept-all", resultingProductModel: model("Late.") }]) {
      await assert.rejects(reviewDocumentChanges({ root, candidateSetId: earlier.candidateSetId, rationale: "Late.", ...request }), {
        code: "DOCUMENT_CHANGE_CANDIDATE_BASE_DRIFT",
      });
    }
  }
}

test("two captures without any review keep the World buildable", async (t) => {
  const { root, sets } = await recaptured(t, 2);
  await assertWorldBuilds(root);
  for (const set of sets) assert.equal((await inspectDocumentChangeReviewStatus({ root, candidateSetId: set.candidateSetId })).status, "awaiting-review");
  const status = cli("status", root);
  assert.equal(status.status, 0, status.text);
});

for (const captures of [2, 3]) {
  test(`${captures} captures: accept-all on the latest set applies, and the status reads follow it`, async (t) => {
    const { root, sets, latest } = await recaptured(t, captures);
    await assertWorldBuilds(root);
    const applied = await reviewDocumentChanges({
      root,
      candidateSetId: latest.candidateSetId,
      disposition: "accept-all",
      rationale: "Adopt.",
      resultingProductModel: model("Deliver a message."),
    });
    assert.equal(applied.status, "applied");
    const status = await inspectDocumentChangeReviewStatus({ root, candidateSetId: latest.candidateSetId });
    assert.equal(status.status, "applied");
    assert.equal(status.projectionsReady, true);
    const viaCli = cli("world-docs-review-status", root, "--candidate-set", latest.candidateSetId, "--json");
    assert.equal(viaCli.status, 0, viaCli.text);
    assert.equal(viaCli.json.status, "applied");
    assert.equal(cli("world-docs-review-read", root, "--review", status.reviewDecisionId, "--json").status, 0);
    assert.equal(cli("world-docs-application-read", root, "--application", status.applicationReceiptId, "--json").status, 0);
    assert.equal(cli("world-docs-status", root, "--json").json.status, "current");
    await assertWorldBuilds(root);
    assert.equal(
      (
        await reviewDocumentChanges({
          root,
          candidateSetId: latest.candidateSetId,
          disposition: "accept-all",
          rationale: "Adopt.",
          resultingProductModel: model("Deliver a message."),
        })
      ).status,
      "already-applied",
    );
    await assertEarlierSetsStayUnreviewable(root, sets);
    await assertWorldBuilds(root);
  });
}

test("accept-selection naming only the shared candidate applies on the latest of three captures", async (t) => {
  const { root, sets, latest, shared } = await recaptured(t, 3);
  const result = await reviewDocumentChanges({
    root,
    candidateSetId: latest.candidateSetId,
    disposition: "accept-selection",
    acceptedCandidateIds: [shared.candidateId],
    rationale: "Adopt page A only.",
    resultingProductModel: model("Deliver a message."),
  });
  assert.equal(result.status, "applied");
  assert.deepEqual(result.reviewDecision.acceptedCandidateIds, [shared.candidateId]);
  assert.equal(result.reviewDecision.rejectedCandidateIds.length, 1);
  assert.equal((await inspectDocumentChangeReviewStatus({ root, candidateSetId: latest.candidateSetId })).status, "applied");
  await assertWorldBuilds(root);
  await assertEarlierSetsStayUnreviewable(root, sets);
});

for (const [name, content] of [
  ["0 bytes", ""],
  ["one space", " "],
  ["one newline", "\n"],
]) {
  test(`a page emptied to ${name} is captured and reviewed like any other edit`, async (t) => {
    for (const disposition of ["reject", "accept-all"]) {
      const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "lode-document-emptied-")));
      t.after(() => fs.rmSync(root, { recursive: true, force: true }));
      fs.writeFileSync(path.join(root, "service.mjs"), "export function deliver() { return true; }\n");
      initializeProject({ root, pluginRoot, runtimes: ["codex"] });
      const page = path.join(root, inspectProject(root).storage.directory, "generated", "knowledge", "index.md");
      await buildWorldModel({ root });
      await materializeWorldMarkdownProjection({ root });
      const built = fs.readFileSync(page, "utf8");
      fs.writeFileSync(page, content);
      assert.equal(cli("world-docs-status", root, "--json").json.status, "modified");
      await assert.rejects(materializeWorldMarkdownProjection({ root }), { code: "DOCUMENT_PROJECTION_UNREVIEWED_DRIFT" });

      const { candidateSet } = await captureWorldMarkdownChanges({ root, persist: true });
      assert.deepEqual(
        candidateSet.candidates.map((candidate) => [candidate.relativePath, candidate.changeType, candidate.baseContent, candidate.proposedContent]),
        [["index.md", "modified", built, content]],
      );
      await assertWorldBuilds(root);
      const reviewed = await reviewDocumentChanges({
        root,
        candidateSetId: candidateSet.candidateSetId,
        disposition,
        rationale: "Reviewed.",
        ...(disposition === "reject" ? {} : { resultingProductModel: model("Deliver a message.") }),
      });
      assert.equal(reviewed.status, disposition === "reject" ? "rejected-and-reconciled" : "applied");
      assert.match(fs.readFileSync(page, "utf8"), /derived knowledge graph/);
      assert.equal(cli("world-docs-status", root, "--json").json.status, "current");
      await assertWorldBuilds(root);
    }
  });
}

test("a lower model version or a missing Policy list is refused only when it would drop stored Policies", async (t) => {
  const { schemaVersion, ...content } = model("Deliver a message."),
    stored = {
      schemaVersion: 2,
      ...content,
      capabilities: model("Deliver.").capabilities,
      features: [{ key: "send", name: "Send", capabilityKeys: ["delivery"] }],
      policies: Array.from({ length: 12 }, (_, index) => ({
        key: `rule-${String(index + 1).padStart(2, "0")}`,
        name: "Rule",
        statement: "Receipts are kept.",
        appliesTo: [{ kind: "Feature", key: "send" }],
        governedBy: [],
      })),
    },
    next = { ...stored, capabilities: content.capabilities },
    { policies, ...withoutPolicies } = next;
  const lowerVersion = /DOCUMENT_CHANGE_PRODUCT_MODEL_VERSION_LOSS/,
    noList = /DOCUMENT_CHANGE_POLICY_REMOVAL_NOT_EXPLICIT/;
  for (const [name, product, resulting, refused] of [
    ["lower version with a stored Policy", stored, { ...withoutPolicies, schemaVersion }, lowerVersion],
    ["lower version with nothing to lose", { ...stored, policies: [] }, { ...withoutPolicies, schemaVersion }, null],
    ["the stored version with an empty list", stored, { ...next, policies: [] }, null],
    ["the stored version without a list", stored, withoutPolicies, noList],
    ["the stored version without a list and with nothing to lose", { ...stored, policies: [] }, withoutPolicies, null],
  ]) {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "lode-document-version-")));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    t.after(() => fs.rmSync(`${root}-review.json`, { force: true }));
    initializeProject({ root, pluginRoot, runtimes: ["codex"] });
    const layout = path.join(root, inspectProject(root).storage.directory),
      canon = path.join(layout, "context", "product-model.json");
    fs.writeFileSync(canon, `${JSON.stringify(product, null, 2)}\n`);
    await buildWorldModel({ root });
    await materializeWorldMarkdownProjection({ root });
    fs.appendFileSync(path.join(layout, "generated", "knowledge", "index.md"), "\nDeliver a message.\n");
    const { candidateSetId, candidates } = (await captureWorldMarkdownChanges({ root, persist: true })).candidateSet,
      input = `${root}-review.json`,
      files = () =>
        fs
          .readdirSync(layout, { recursive: true, withFileTypes: true })
          .filter((entry) => entry.isFile())
          .map((entry) => path.join(entry.parentPath, entry.name))
          .sort()
          .map((file) => [file, crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex")]),
      review = (resultingProductModel, selection = { disposition: "accept-all" }) => {
        fs.writeFileSync(input, JSON.stringify({ candidateSetId, ...selection, rationale: "Adopt.", apply: true, resultingProductModel }));
        return cli("world-docs-review", root, "--input", input, "--json");
      };
    const before = files(),
      answer = review(resulting);
    if (refused) {
      const answers = [answer, review(resulting, { disposition: "accept-selection", acceptedCandidateIds: [candidates[0].candidateId] })];
      if (refused === noList) answers.push(review({ ...resulting, policies: null }));
      assert.deepEqual(files(), before, "a refusal writes, changes and removes no file");
      for (const { status, text } of answers) {
        assert.notEqual(status, 0, name);
        assert.match(text, refused);
        assert.match(text, /remove 12 stored Policies: rule-01, .*, rule-10 and 2 more\. Nothing was written\. Hand in (a|the) Product Model/);
        assert.match(text, refused === noList ? /with the list: .*removes all/ : /of schemaVersion 2: .*on purpose/);
      }
      assert.equal((await inspectDocumentChangeReviewStatus({ root, candidateSetId })).status, "awaiting-review");
    }
    const kept = refused === noList ? policies.slice(0, 1) : policies,
      applied = refused ? review({ ...next, policies: kept }) : answer;
    assert.equal(applied.json.status, "applied", name + applied.text);
    const { model: result } = readProductModelCanon({ projectRoot: root, storage: inspectProject(root).storage });
    assert.equal(result.capabilities[0].description, "Deliver a message.");
    assert.deepEqual(
      [result.schemaVersion, result.policies?.map((policy) => policy.key)],
      refused
        ? [2, kept.map((policy) => policy.key)]
        : [resulting.schemaVersion, resulting.schemaVersion === 1 ? undefined : (resulting.policies ?? []).map((policy) => policy.key)],
      name,
    );
  }
});

// A model without the list is stored like one with an empty list, so the record of a waiting
// review does not show which of the two was handed in. The same review handed in again does.
test("a waiting review that leaves no Policy is applied only after the empty list is given again", async (t) => {
  const { root, layout, changes, canon, next, request } = await waitingVersionLoss(t, { lowerReview: false }),
    { policies, ...unlisted } = next,
    input = `${root}-review.json`,
    review = (resultingProductModel) => {
      fs.writeFileSync(input, JSON.stringify({ ...request, root: undefined, apply: true, resultingProductModel }));
      return cli("world-docs-review", root, "--input", input, "--json");
    },
    reviews = () => fs.readdirSync(path.join(changes, "review-decisions")),
    status = async () => (await inspectDocumentChangeReviewStatus({ root, candidateSetId: request.candidateSetId })).status;
  const { reviewDecisionId } = (await reviewDocumentChanges({ ...request, resultingProductModel: { ...unlisted, policies: [] } })).reviewDecision,
    apply = () => cli("world-docs-apply", root, "--review", reviewDecisionId, "--json"),
    before = contents(layout);
  for (const [refused, cause] of [
    [apply(), /Applying this review would .* Its record does not show whether .* was left out or emptied on purpose\./],
    [review(unlisted), /The resulting Product Model has no .* list; accepting it would /],
  ]) {
    assert.notEqual(refused.status, 0);
    assert.match(refused.text, /DOCUMENT_CHANGE_POLICY_REMOVAL_NOT_EXPLICIT/);
    assert.match(refused.text, cause);
    assert.match(
      refused.text,
      /remove 1 stored Policy: rule-01\. Nothing was written\. This review stays unapplied\..* with \\"policies\\": \[\] and \\"apply\\": true; .* shows\. To keep any, change/,
    );
    for (const command of [
      "world-docs-review <project> --input <review.json>",
      `world-docs-review-read <project> --review ${reviewDecisionId}`,
      "world-docs-capture <project>",
    ])
      assert.ok(refused.text.includes(asJson(printedCommand(command))), command + refused.text);
    assert.deepEqual(contents(layout), before, "a refusal writes, changes and removes no file");
    assert.equal(await status(), "reviewed-awaiting-application");
  }

  const applied = review({ ...unlisted, policies: [] });
  assert.equal(applied.json?.status, "applied", applied.text);
  assert.equal(applied.json.reviewDecision.reviewDecisionId, reviewDecisionId, "the waiting review itself is applied");
  assert.deepEqual(reviews(), [`${reviewDecisionId}.json`], "no second review");
  assert.equal(await status(), "applied");
  assert.deepEqual(JSON.parse(fs.readFileSync(canon, "utf8")).policies, []);
  for (const later of [review(unlisted), apply()]) assert.equal(later.json?.status, "already-applied", "nothing is left to lose");
  await assertWorldBuilds(root);
});

// The list was given, but the call stopped before it wrote the model: the record does not show that.
test("a review with an empty list whose application stopped is handed in again", async (t) => {
  const { root, changes, canon, next, request } = await waitingVersionLoss(t, { lowerReview: false }),
    given = { ...request, apply: true, resultingProductModel: { ...next, policies: [] } };
  fs.writeFileSync(path.join(root, "added.mjs"), "export const added = true;\n");
  await assert.rejects(reviewDocumentChanges(given), { code: "DOCUMENT_CHANGE_WORLD_MODEL_STALE" });
  await buildWorldModel({ root });
  const [reviewDecisionId] = fs.readdirSync(path.join(changes, "review-decisions")).map((name) => path.basename(name, ".json"));
  await assert.rejects(applyDocumentChangeReview({ root, reviewDecisionId }), { code: "DOCUMENT_CHANGE_POLICY_REMOVAL_NOT_EXPLICIT" });
  assert.equal(JSON.parse(fs.readFileSync(canon, "utf8")).policies.length, 1, "the Policy is still there");
  const applied = await reviewDocumentChanges(given);
  assert.deepEqual([applied.status, applied.reviewDecision.reviewDecisionId], ["applied", reviewDecisionId]);
});

// Lode always writes the key; a record made by another program may lack it.
test("a stored version 2 model without the policies key is refused like one with an empty list, and can be confirmed", async (t) => {
  const { root, changes, next, request } = await waitingVersionLoss(t, { lowerReview: false }),
    unlisted = { ...request, resultingProductModel: { ...next, policies: [] } },
    { reviewDecision, productModelRevision } = await reviewDocumentChanges(unlisted),
    { revisionHash, ...revision } = productModelRevision;
  const { policies, ...document } = revision.document;
  assert.deepEqual(policies, []);
  revision.document = document;
  fs.writeFileSync(
    path.join(changes, "product-model-revisions", `${revision.productModelId}.json`),
    JSON.stringify({ ...revision, revisionHash: digest(documentChangeReviewCanonicalJson(revision)) }),
  );
  await assert.rejects(applyDocumentChangeReview({ root, reviewDecisionId: reviewDecision.reviewDecisionId }), {
    code: "DOCUMENT_CHANGE_POLICY_REMOVAL_NOT_EXPLICIT",
  });
  assert.equal((await reviewDocumentChanges({ ...unlisted, apply: true })).status, "applied");
});

test("a waiting review with a shorter Policy list is applied as recorded", async (t) => {
  const { root, canon, next, request } = await waitingVersionLoss(t, { lowerReview: false, rules: 2 }),
    kept = next.policies.slice(1);
  const { reviewDecisionId } = (await reviewDocumentChanges({ ...request, resultingProductModel: { ...next, policies: kept } })).reviewDecision,
    applied = cli("world-docs-apply", root, "--review", reviewDecisionId, "--json");
  assert.equal(applied.json?.status, "applied", applied.text);
  assert.deepEqual(
    JSON.parse(fs.readFileSync(canon, "utf8")).policies.map((policy) => policy.key),
    ["rule-02"],
  );
});

const digest = (value) => crypto.createHash("sha256").update(value).digest("hex");
const contents = (folder) =>
  fs
    .readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name))
    .sort()
    .map((file) => [file, digest(fs.readFileSync(file))]);

// A Lode before the check recorded this review with `apply: false`: the user accepted a version 1
// model over a stored one with a Policy. Today's writer refuses it, so its two records are re-signed.
async function waitingVersionLoss(t, { lowerReview = true, rules = 1 } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "lode-document-waiting-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  t.after(() => fs.rmSync(`${root}-review.json`, { force: true }));
  initializeProject({ root, pluginRoot, runtimes: ["codex"] });
  const { storage } = inspectProject(root),
    layout = path.join(root, storage.directory),
    changes = path.join(layout, "document-changes"),
    canon = path.join(layout, "context", "product-model.json"),
    page = path.join(layout, "generated", "knowledge", "index.md"),
    lower = { ...model("Deliver a message."), features: [{ key: "send", name: "Send", capabilityKeys: ["delivery"] }] },
    policies = Array.from({ length: rules }, (_, index) => ({
      key: `rule-0${index + 1}`,
      name: "Rule",
      statement: "Receipts are kept.",
      appliesTo: [{ kind: "Feature", key: "send" }],
      governedBy: [],
    })),
    next = { ...lower, schemaVersion: 2, policies };
  fs.writeFileSync(canon, `${JSON.stringify({ ...next, capabilities: model("Deliver.").capabilities }, null, 2)}\n`);
  const world = await buildWorldModel({ root });
  await materializeWorldMarkdownProjection({ root });
  fs.appendFileSync(page, "\nDeliver a message.\n");
  const { candidateSetId } = (await captureWorldMarkdownChanges({ root, persist: true })).candidateSet,
    request = { root, candidateSetId, disposition: "accept-all", rationale: "Adopt.", apply: false };
  if (!lowerReview) return { root, layout, changes, canon, next, request };
  const before = contents(layout);
  await assert.rejects(reviewDocumentChanges({ ...request, resultingProductModel: lower }), { code: "DOCUMENT_CHANGE_PRODUCT_MODEL_VERSION_LOSS" });
  assert.deepEqual(contents(layout), before, "such a review is no longer recorded");

  const made = await reviewDocumentChanges({ ...request, resultingProductModel: next }),
    lowerModel = normalizeProductModelDocument(lower, storage),
    { productModelId, productModelHash } = lowerModel,
    { reviewDecisionId: madeId, reviewDecisionHash: madeHash, ...review } = made.reviewDecision,
    { revisionHash, ...revision } = made.productModelRevision;
  Object.assign(review, { resultingProductModelId: productModelId, resultingProductModelHash: productModelHash });
  review.lineage = review.lineage.map((item) => (item.targetId === made.productModelRevision.productModelId ? { ...item, targetId: productModelId } : item));
  Object.assign(revision, { productModelId, productModelHash, document: productModelDocument(lowerModel) });
  const reviewDecisionHash = digest(documentChangeReviewCanonicalJson(review)),
    reviewDecisionId = `document-change-review-decision-${reviewDecisionHash.slice(0, 24)}`,
    write = (file, value) => fs.writeFileSync(path.join(changes, file), `${JSON.stringify(value, null, 2)}\n`);
  fs.rmSync(path.join(changes, "review-decisions", `${madeId}.json`));
  fs.rmSync(path.join(changes, "product-model-revisions", `${made.productModelRevision.productModelId}.json`));
  write(`review-decisions/${reviewDecisionId}.json`, { ...review, reviewDecisionId, reviewDecisionHash });
  write(`product-model-revisions/${productModelId}.json`, { ...revision, revisionHash: digest(documentChangeReviewCanonicalJson(revision)) });
  assert.equal((await inspectDocumentChangeReviewStatus({ root, candidateSetId })).status, "reviewed-awaiting-application");
  return { root, layout, changes, canon, page, lower, next, request, reviewDecisionId, reviewDecisionHash, write, projectId: review.projectId, world };
}

test("a waiting review of an earlier Lode that would drop Policies is refused, and an edited page opens a new review", async (t) => {
  const { root, layout, page, lower, next, request, reviewDecisionId } = await waitingVersionLoss(t),
    before = contents(layout),
    input = `${root}-review.json`,
    review = (candidateSetId, resultingProductModel) => {
      fs.writeFileSync(input, JSON.stringify({ candidateSetId, disposition: "accept-all", rationale: "Adopt.", apply: true, resultingProductModel }));
      return cli("world-docs-review", root, "--input", input, "--json");
    };
  for (const refused of [cli("world-docs-apply", root, "--review", reviewDecisionId, "--json"), review(request.candidateSetId, lower)]) {
    assert.notEqual(refused.status, 0);
    assert.match(refused.text, /DOCUMENT_CHANGE_PRODUCT_MODEL_VERSION_LOSS/);
    assert.match(
      refused.text,
      /remove 1 stored Policy: rule-01\..*Change one of the edited pages again, run .* and review the new candidate set with a Product Model of schemaVersion 2/,
    );
    assert.ok(refused.text.includes(asJson(printedCommand("world-docs-capture <project>"))), refused.text);
  }
  assert.deepEqual(contents(layout), before, "a refusal writes, changes and removes no file");

  assert.equal(cli("world-docs-capture", root, "--json").json.candidateSet.candidateSetId, request.candidateSetId, "unchanged pages give the reviewed set");
  fs.appendFileSync(page, "\nOne more line.\n");
  const { candidateSetId } = cli("world-docs-capture", root, "--json").json.candidateSet;
  assert.notEqual(candidateSetId, request.candidateSetId);
  assert.equal(review(candidateSetId, next).json.status, "applied");
  const { model: result } = readProductModelCanon({ projectRoot: root, storage: inspectProject(root).storage });
  assert.deepEqual([result.capabilities[0].description, result.policies.map((policy) => policy.key)], ["Deliver a message.", ["rule-01"]]);
  await assertWorldBuilds(root);
});

test("an application that wrote the lower model before it was interrupted still finishes", async (t) => {
  const { root, changes, canon, lower, reviewDecisionId, reviewDecisionHash, write, projectId, world } = await waitingVersionLoss(t),
    basis = {
      schemaVersion: 1,
      kind: "Evidence",
      purpose: "document-application-basis",
      projectId,
      reviewDecisionHash,
      beforeWorldModelId: world.snapshot.worldModelId,
      basisOrigin: "observed-before-application",
      authorityBoundary: artifactAuthorityBoundary("Evidence"),
      instructionAuthority: false,
      promotionAuthority: false,
    };
  fs.mkdirSync(path.join(changes, "application-bases"), { recursive: true });
  write(`application-bases/${reviewDecisionId}.json`, { ...basis, basisHash: digest(documentChangeReviewCanonicalJson(basis)) });
  fs.writeFileSync(canon, `${JSON.stringify(lower, null, 2)}\n`);
  const applied = cli("world-docs-apply", root, "--review", reviewDecisionId, "--json");
  assert.equal(applied.json?.status, "applied", applied.text);
  assert.equal(cli("world-docs-apply", root, "--review", reviewDecisionId, "--json").json.status, "already-applied");
  await assertWorldBuilds(root);
});

test("the commands refuse the build and capture an emptied page and an added empty one", async (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "lode-document-emptied-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, "service.mjs"), "export function deliver() { return true; }\n");
  initializeProject({ root, pluginRoot, runtimes: ["codex"] });
  await buildWorldModel({ root });
  assert.equal(cli("world-docs-build", root, "--json").status, 0);
  const pages = path.join(root, inspectProject(root).storage.directory, "generated", "knowledge"),
    built = fs.readFileSync(path.join(pages, "index.md"), "utf8");
  fs.writeFileSync(path.join(pages, "index.md"), "");
  fs.writeFileSync(path.join(pages, "added.md"), "");
  const refused = cli("world-docs-build", root, "--json");
  assert.notEqual(refused.status, 0);
  assert.match(refused.text, /capture DocumentChangeCandidates before rebuilding/);
  const captured = cli("world-docs-capture", root, "--json");
  assert.equal(captured.status, 0, captured.text);
  assert.deepEqual(
    captured.json.candidateSet.candidates
      .map((candidate) => [candidate.relativePath, candidate.changeType, candidate.baseContent, candidate.proposedContent])
      .sort(([left], [right]) => (left < right ? -1 : 1)),
    [
      ["added.md", "added", null, ""],
      ["index.md", "modified", built, ""],
    ],
  );
});

test("reject on the latest of two captures reconciles and leaves Canon unchanged", async (t) => {
  const { root, layout, sets, latest, pageB } = await recaptured(t, 2);
  const canon = readProductModelCanon({ storage: layout, projectRoot: root }).model.productModelId;
  const result = await reviewDocumentChanges({ root, candidateSetId: latest.candidateSetId, disposition: "reject", rationale: "Keep the pages as built." });
  assert.equal(result.status, "rejected-and-reconciled");
  assert.equal(readProductModelCanon({ storage: layout, projectRoot: root }).model.productModelId, canon);
  assert.doesNotMatch(fs.readFileSync(pageB, "utf8"), /Edit \d of page B/);
  assert.equal((await inspectDocumentChangeReviewStatus({ root, candidateSetId: latest.candidateSetId })).status, "rejected-and-reconciled");
  await assertWorldBuilds(root);
  await assertEarlierSetsStayUnreviewable(root, sets);
});

test("an earlier set reviewed while a later set exists is refused; the latest set still applies", async (t) => {
  const { root, sets, latest } = await recaptured(t, 2);
  await assert.rejects(
    reviewDocumentChanges({ root, candidateSetId: sets[0].candidateSetId, disposition: "accept-all", rationale: "First.", resultingProductModel: model("v1") }),
    { code: "DOCUMENT_CHANGE_CANDIDATE_PUBLISHED_DRIFT" },
  );
  assert.equal(
    fs.readdirSync(path.join(root, inspectProject(root).storage.directory, "document-changes")).includes("review-decisions"),
    false,
    "no decision saved",
  );
  const result = await reviewDocumentChanges({
    root,
    candidateSetId: latest.candidateSetId,
    disposition: "accept-all",
    rationale: "Second.",
    resultingProductModel: model("v2"),
  });
  assert.equal(result.status, "applied");
});

// The state an older Lode left after a second capture: the ReviewDecision and the application basis
// are saved and Product Canon is published, then the World build failed before anything else was
// written. Ending the process right after the Canon publication leaves exactly those records.
function stopAfterCanonPublication(root, reviewDecisionId, layout) {
  const source = `
    import fs from 'node:fs'; import path from 'node:path';
    import {syncBuiltinESMExports} from 'node:module';
    const root=${JSON.stringify(root)}, management=${JSON.stringify(layout.directory)};
    const rename=fs.renameSync;
    fs.renameSync=function(from,to){ const result=rename.apply(this,arguments);
      if(path.relative(root,String(to)).replaceAll('\\\\','/')===management+'/context/product-model.json')process.exit(44);
      return result;}; syncBuiltinESMExports();
    const {applyDocumentChangeReview}=await import(${JSON.stringify(new URL("../scripts/lib/world/document-change-review.mjs", import.meta.url).href)});
    await applyDocumentChangeReview({root,reviewDecisionId:${JSON.stringify(reviewDecisionId)}});
  `;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", source], { cwd: pluginRoot, encoding: "utf8", timeout: 60000, windowsHide: true });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 44, result.stderr);
}

test("a Project left with Canon applied and projection pending completes with world-docs-apply alone", async (t) => {
  const { root, layout, sets, latest } = await recaptured(t, 2);
  const reviewed = await reviewDocumentChanges({
    root,
    candidateSetId: latest.candidateSetId,
    disposition: "accept-all",
    rationale: "Adopt.",
    resultingProductModel: model("Deliver a message."),
    apply: false,
  });
  const reviewDecisionId = reviewed.reviewDecision.reviewDecisionId;
  stopAfterCanonPublication(root, reviewDecisionId, layout);
  const changes = path.join(root, layout.directory, "document-changes");
  assert.deepEqual(fs.readdirSync(path.join(changes, "application-bases")), [`${reviewDecisionId}.json`]);
  assert.equal(fs.existsSync(path.join(changes, "applications")) && fs.readdirSync(path.join(changes, "applications")).length > 0, false);
  assert.equal(readProductModelCanon({ storage: layout, projectRoot: root }).model.productModelId, reviewed.reviewDecision.resultingProductModelId);
  assert.equal((await inspectDocumentChangeReviewStatus({ root, candidateSetId: latest.candidateSetId })).status, "canon-applied-projection-pending");
  const before = new Map(
    fs
      .readdirSync(changes, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => [path.join(entry.parentPath, entry.name), fs.readFileSync(path.join(entry.parentPath, entry.name))]),
  );

  const applied = cli("world-docs-apply", root, "--review", reviewDecisionId, "--json");
  assert.equal(applied.status, 0, applied.text);
  assert.equal(applied.json.status, "applied");
  for (const [file, bytes] of before) assert.deepEqual(fs.readFileSync(file), bytes, `${file} unchanged`);
  const status = await inspectDocumentChangeReviewStatus({ root, candidateSetId: latest.candidateSetId });
  assert.equal(status.status, "applied");
  assert.equal(status.projectionsReady, true);
  await assertWorldBuilds(root);
  assert.equal(cli("world-docs-apply", root, "--review", reviewDecisionId, "--json").json.status, "already-applied");
  assert.equal((await applyDocumentChangeReview({ root, reviewDecisionId })).status, "already-applied");
  await assertEarlierSetsStayUnreviewable(root, sets);
});
