import { projectDocumentStore, workDocumentStore, documentFailure as fail, storeDocumentValue, readDocumentValue } from "./work-document-store.mjs";
import { readProjectDocumentBasis, projectDocumentNodeId } from "../storage/project-document-hierarchy.mjs";
import { workDocumentHash as hash, readWorkDocumentBasis, renderWorkDocument } from "./work-document-source.mjs";
import { createNotionWorkDocumentAdapter, createBoundedNotionRequest, documentDestinationIdentity } from "./work-document-destinations.mjs";
import { DOCUMENT_LAYOUT_VERSION, documentTreeKey, openDocumentTree } from "./work-document-tree.mjs";
import { readDocumentQuestions } from "./work-document-questions.mjs";
import { withLocalMutation, withLocalMutationAsync } from "../storage/project-mutation-lock.mjs";

const HEX = /^[a-f0-9]{64}$/;
const workKey = (value) => value.sessionId + "/" + value.evidenceId;
// What an automatic connection was asked to publish: every record while its list is
// empty, otherwise only a record that names to-dos and names no other than the chosen ones.
export const chosenByList = (list, todos) => !list.length || (todos.length > 0 && todos.every((todo) => list.includes(todo.todoId)));
const projectionKey = (basisId, automatic) => hash([basisId, "readable-document-tree", DOCUMENT_LAYOUT_VERSION, ...(automatic ? [automatic] : [])]);
const readSelection = (store) => {
  const latest = store.read("selection.json");
  return latest ? { ...latest, selection: readDocumentValue(store, latest.valueDigest) } : null;
};
function readingOriginal(root, ref, projectId) {
  if (!ref?.sessionId || !HEX.test(ref.projectionId || "") || Object.keys(ref).some((key) => !["sessionId", "projectionId"].includes(key)))
    fail("Select an exact saved task reading.");
  const original = workDocumentStore({ root, sessionId: ref.sessionId }).read("prepared", ref.projectionId + ".json");
  if (
    !original ||
    original.basis.projectId !== projectId ||
    original.basis.sessionId !== ref.sessionId ||
    hash([original.basis.basisId, original.views.map((view) => view.viewId), ...(original.featureKeys?.length ? [original.featureKeys] : [])]) !==
      ref.projectionId
  )
    fail("Task reading owner or digest differs.", "WORK_DOCUMENT_RECORD_TAMPER");
  return original;
}
function mergeSelection(root, previous, supplied, caller) {
  const work = new Map((previous?.workEvidence || []).map((ref) => [workKey(ref), ref]));
  for (const ref of supplied.workEvidence || []) {
    const prior = work.get(workKey(ref));
    if (prior && prior.evidenceDigest !== ref.evidenceDigest) fail("Work original digest differs.", "WORK_DOCUMENT_ORIGINAL_IDENTITY_MISMATCH");
    work.set(workKey(ref), { ...ref, featureKeys: [...new Set([...(prior?.featureKeys || []), ...(ref.featureKeys || [])])].sort() });
  }
  const readings = new Map();
  for (const ref of [...(previous?.readings || []), ...(supplied.readings || [])]) {
    const original = readingOriginal(root, ref, caller.projectId);
    readings.set(ref.sessionId + "/" + original.basis.logicalKey, ref);
  }
  const narratives = new Map((previous?.narratives || []).map((ref) => [ref.kind + "/" + ref.key, ref]));
  for (const ref of supplied.narratives || []) narratives.set(ref.kind + "/" + ref.key, structuredClone(ref));
  return {
    projectTitle: supplied.projectTitle ?? previous?.projectTitle,
    workEvidence: [...work.values()].sort((a, b) => workKey(a).localeCompare(workKey(b))),
    readings: [...readings.values()],
    narratives: [...narratives.values()],
  };
}

// Re-read the exact task selection using the existing source/diff/quote/graph
// reader. A file list is not code mapping, semantic sufficiency or execution.
async function currentBasis(root, selection, { caller, preparedOn }) {
  const { sessionId } = caller;
  const basis = readProjectDocumentBasis({ root, ...selection, sessionId });
  const byId = new Map(basis.nodes.map((node) => [node.id, node])),
    readingTodos = new Map();
  for (const ref of selection.readings || []) {
    const original = readingOriginal(root, ref, basis.projectId);
    const source = await readWorkDocumentBasis({ root, ...original.basis.selection });
    const views = ["human", "agent"].map((audience) => renderWorkDocument(source, { audience, title: original.views[0].title }));
    const key = ref.sessionId + "/" + source.logicalKey,
      id = projectDocumentNodeId(basis.projectId, "WorkDetail", key);
    if (byId.has(id)) fail("Select one reading scope for each task.", "PROJECT_DOCUMENT_READING_CONFLICT");
    const sourceKey = "reading:" + key,
      readingBody = {};
    basis.sources[sourceKey] = {
      kind: "WorkDocumentPair",
      sessionId: ref.sessionId,
      projectionId: ref.projectionId,
      sourceBasisId: source.basisId,
      views: views.map((view) => ({ audience: view.audience, viewId: view.viewId })),
    };
    for (const view of views) readingBody[view.audience] = view.markdown;
    const node = {
      id,
      kind: "WorkDetail",
      key,
      title: original.views[0].title,
      sourceKeys: [sourceKey],
      parents: [],
      children: [],
      related: [],
      data: { readingBody },
    };
    basis.nodes.push(node);
    byId.set(id, node);
    const { todoId, taskEvidenceId } = source.selection;
    readingTodos.set(id, todoId ? [{ todoId }] : (source.records.find((record) => record.evidenceId === taskEvidenceId)?.content.todos ?? []));
    for (const record of source.records) {
      const work = byId.get(projectDocumentNodeId(basis.projectId, "Work", record.sessionId + "/" + record.evidenceId));
      if (work) {
        node.related.push({ id: work.id, relation: "exact-task-reading-original" });
        work.related.push({ id, relation: "exact-task-reading-detail" });
      }
    }
    byId.get(basis.workIndexId).children.push(id);
  }
  basis.nodes.sort((a, b) => a.id.localeCompare(b.id));
  const { basisId: ignored, selection: oldSelection, ...payload } = basis;
  // Present only in a Project that holds such records.
  const questions = readDocumentQuestions({ root: caller.root, storage: caller.storage, projectId: caller.projectId, preparedOn });
  if (questions) payload.questions = questions;
  return { ...payload, basisId: hash(payload), selection, readingTodos };
}

// Prepared because someone asked: holds all the selected work.
export async function prepareProjectDocuments(options = {}) {
  return prepare(options);
}
// Prepared by a save for the connections that take the record (targetIds). It keeps
// each one's list, so that every call that continues it writes within the same lists.
export async function prepareAutomaticProjectDocuments(options, targetIds) {
  return prepare(options, targetIds);
}
async function prepare(options, automaticTargetIds = null) {
  const store = projectDocumentStore(options),
    previous = readSelection(store);
  const selection = mergeSelection(options.root, previous?.selection, options, store.caller);
  if (options.narratives?.length) {
    const originals = readProjectDocumentBasis({ root: options.root, sessionId: store.caller.sessionId, workEvidence: selection.workEvidence, narratives: [] });
    for (const proposal of options.narratives) {
      if (proposal.sourceBindings) fail("Source bindings are captured by Core, not supplied prose.");
      const retained = selection.narratives.find((item) => item.kind === proposal.kind && item.key === proposal.key);
      retained.sourceBindings = Object.fromEntries(
        proposal.sourceKeys.map((key) => {
          if (!originals.sources[key]) fail("Narrative source is unavailable.", "PROJECT_DOCUMENT_NARRATIVE_SOURCE_UNKNOWN");
          return [key, originals.sources[key]];
        }),
      );
    }
  }
  const basis = await currentBasis(options.root, selection, { caller: store.caller, preparedOn: new Date().toISOString().slice(0, 10) });
  const automatic = automaticTargetIds && automaticScope(store, automaticTargetIds);
  const projectionId = projectionKey(basis.basisId, automatic);
  const selectionDigest = storeDocumentValue(store, selection);
  store.write(["prepared", projectionId + ".json"], {
    kind: "ProjectDocumentPreparation",
    projectId: basis.projectId,
    projectionId,
    basisId: basis.basisId,
    selectionDigest,
    layoutVersion: DOCUMENT_LAYOUT_VERSION,
    nodeCount: basis.nodes.length,
    ...(automatic ? { automatic } : {}),
    // The day the waiting time on the page of questions is counted to.
    ...(basis.questions?.preparedOn ? { questionsPreparedOn: basis.questions.preparedOn } : {}),
  });
  withLocalMutation({ directory: store.file("selection.lock") }, () => {
    if ((readSelection(store)?.valueDigest || null) !== (previous?.valueDigest || null))
      fail("Another Session contributed; prepare again to retain both selections.", "PROJECT_DOCUMENT_SELECTION_CHANGED");
    store.write(["selection.json"], { valueDigest: selectionDigest }, true);
  });
  return {
    kind: "ProjectDocumentPreparationProjection",
    authorityPlane: "P4",
    status: "prepared",
    projectionId,
    projectId: basis.projectId,
    basisId: basis.basisId,
    nodeCount: basis.nodes.length,
    layoutVersion: DOCUMENT_LAYOUT_VERSION,
    coverage: basis.coverage,
    publication: "not-attempted",
    ordinaryWorkBlocked: false,
  };
}
function loadPreparation(store, projectionId) {
  if (!HEX.test(projectionId || "")) fail("Select an exact prepared hierarchy.");
  const prepared = store.read("prepared", projectionId + ".json");
  if (
    !prepared ||
    prepared.projectId !== store.owner.projectId ||
    prepared.projectionId !== projectionId ||
    prepared.layoutVersion !== DOCUMENT_LAYOUT_VERSION ||
    projectionKey(prepared.basisId, prepared.automatic) !== projectionId
  )
    fail("Preparation owner differs.", "WORK_DOCUMENT_RECORD_TAMPER");
  return { ...prepared, selection: readDocumentValue(store, prepared.selectionDigest) };
}
export function projectDocumentStatus({ root, sessionId, targetIds } = {}) {
  const store = projectDocumentStore({ root, sessionId }),
    task = workDocumentStore({ root, sessionId: store.caller.sessionId });
  return {
    kind: "ProjectDocumentStatusProjection",
    authorityPlane: "P4",
    projectId: store.owner.projectId,
    ordinaryWorkBlocked: false,
    recoveryAuthority: false,
    liveRemoteFreshness: "not-inspected",
    destinations: (task.read("configuration.json")?.targets || [])
      .filter((target) => !targetIds || targetIds.includes(target.id))
      .map((target) => {
        const identity = documentDestinationIdentity(target),
          key = documentTreeKey(store.owner.projectId, identity);
        // A publication made before the readable layout keeps reading as
        // published in the old layout until a new one completes.
        const oldKey = hash([store.owner.projectId, identity, "project-documents-v1"]);
        const current = store.read("current", key + ".json"),
          old = store.read("current", oldKey + ".json");
        return {
          id: target.id,
          scopeEnabled: target.projectDocuments === true,
          layoutVersion: current ? DOCUMENT_LAYOUT_VERSION : old ? 1 : null,
          current: current || (old ? { ...old, layout: "old-layout", layoutVersion: 1 } : null),
          progress: store.read("progress", key + ".json") || (old ? store.read("progress", oldKey + ".json") : null),
          ...(current && old ? { oldLayout: { ...old, layout: "old-layout", layoutVersion: 1 } } : {}),
        };
      }),
  };
}
// The page of questions goes to Obsidian targets only. A Notion update finds its old
// text by exact match, the page escapes many ordinary signs, and nobody has yet seen
// how Notion gives such text back; if it differs, publications there would stop.
const QUESTIONS_NOT_ON_NOTION =
  "Questions for the user are shown in Obsidian targets and in the Graph Explorer for now; this Notion publication has no page for them.";
async function destination(target, supplied) {
  const identity = documentDestinationIdentity(target);
  if (supplied?.[target.id]) return { adapter: supplied[target.id], identity };
  if (target.kind === "obsidian") return { identity, adapter: { kind: "obsidian", identity: hash(["obsidian-tree", identity]) } };
  const token = process.env[target.tokenEnvironment];
  if (!token) fail("The selected connection is unavailable.", "WORK_DOCUMENT_UNCONNECTED");
  return { identity, adapter: createNotionWorkDocumentAdapter({ parentPageId: target.parentPageId, request: createBoundedNotionRequest({ token }) }) };
}
// Work originals and task readings for the 작업 기록 list. Feature links are
// Lode-authored reading links, never Canon membership.
function recordsInput(basis) {
  const byId = new Map(basis.nodes.map((node) => [node.id, node]));
  return {
    works: basis.nodes
      .filter((node) => node.kind === "Work")
      .map((node) => ({
        key: node.key,
        recordedAt: basis.sources[node.sourceKeys[0]]?.recordedAt,
        content: node.data.content,
        featureKeys: node.related.filter((ref) => ref.relation.startsWith("HEAD-") && byId.get(ref.id)?.kind === "Feature").map((ref) => byId.get(ref.id).key),
      })),
    readings: basis.nodes
      .filter((node) => node.kind === "WorkDetail")
      .map((node) => ({ logicalKey: node.key.split("/").at(-1), title: node.title }))
      .sort((a, b) => a.title.localeCompare(b.title)),
  };
}
// Where a connection publishes, or null while its place cannot be read.
function placeOf(target) {
  try {
    return documentDestinationIdentity(target);
  } catch {
    return null;
  }
}
const publishesByItself = (target) => target.automatic && target.projectDocuments === true;
// The connections an automatic preparation is for, and the Session's other automatic
// ones to the same places: work that one of those takes belongs there too, also when
// its own publication was overtaken before it finished.
function automaticScope(store, targetIds) {
  const connections = (workDocumentStore(store.caller).read("configuration.json")?.targets ?? [])
      .filter(publishesByItself)
      .map((target) => [target.id, { place: placeOf(target), todoIds: [...target.todoIds].sort(), publishes: targetIds.includes(target.id) }]),
    places = new Set(connections.filter(([, { place, publishes }]) => publishes && place).map(([, { place }]) => place));
  return {
    sessionId: store.caller.sessionId,
    connections: Object.fromEntries(connections.filter(([, { place, publishes }]) => publishes || places.has(place))),
  };
}
const SAVE_AGAIN =
  "Save the same work record again, with exactly the same content: that publishes within the present lists, or names the to-dos that are not chosen. An explicit preparation is not the way out here, because it holds all the selected work.";
const PREPARE_FOR_IT =
  "A save prepares only for the connections that take its record, and only its own Session can publish that. To publish to another connection, prepare Project documents explicitly in the Session of that connection; they hold all the selected work.";
const CALL_AGAIN =
  "A connection changed while this call was writing. Publish the same preparation again: it goes by the connections as they are now, and finished steps are kept.";
// The lists an automatic preparation writes this destination within, or null for
// everything. Connections of one Session to the same place share one tree; each
// admits work by its own list, never by what the lists name together.
function automaticLists({ prepared, configuration, targetId, identity, sessionId }) {
  const { automatic } = prepared;
  if (!automatic) return null;
  if (automatic.sessionId !== sessionId || !Object.hasOwn(automatic.connections, targetId) || !automatic.connections[targetId].publishes)
    throw Object.assign(new Error("This automatic preparation was not made for that connection."), {
      code: "PROJECT_DOCUMENT_TARGET_NOT_PREPARED",
      guidance: PREPARE_FOR_IT,
      refused: true,
    });
  const here = [];
  for (const [id, { place, todoIds }] of Object.entries(automatic.connections)) {
    if (id !== targetId && place !== identity) continue;
    const target = configuration.targets.find((item) => item.id === id);
    if (
      !target ||
      !(id === targetId || publishesByItself(target)) ||
      (place ?? identity) !== placeOf(target) ||
      hash([...target.todoIds].sort()) !== hash(todoIds)
    )
      throw Object.assign(new Error("A connection to this place changed after the preparation."), {
        code: "WORK_DOCUMENT_CONFIGURATION_CHANGED",
        guidance: SAVE_AGAIN,
        refused: true,
      });
    here.push(todoIds);
  }
  return here.some((list) => !list.length) ? null : here;
}
// What the last completed publication listed at a destination.
function listedBefore(root, store, key) {
  const receipt = store.read("current", key + ".json"),
    nothing = { works: [], readings: [], questions: [] };
  if (receipt?.listedDigest) return readDocumentValue(store, receipt.listedDigest);
  // A receipt from before lists were kept stands for its whole selection.
  const prepared = receipt && store.read("prepared", receipt.projectionId + ".json");
  if (!prepared) return nothing;
  const selection = readDocumentValue(store, prepared.selectionDigest);
  return {
    ...nothing,
    works: selection.workEvidence.map(workKey),
    readings: selection.readings.map((ref) => {
      const original = readingOriginal(root, ref, store.owner.projectId);
      return { logicalKey: original.basis.logicalKey, title: original.views[0].title };
    }),
  };
}
// The Project's selection is shared by every connection and Session. A connection
// with a list adds only what belongs to its own Session's chosen to-dos; what its
// destination already lists stays there.
function withinLists({ basis, lists, sessionId, before, narrativesThere, narrativesModelHash, questionPageThere }) {
  const records = recordsInput(basis),
    narratives = new Map(basis.nodes.filter((node) => node.narrative).map((node) => [node.kind + "/" + node.key, node.narrative])),
    questions = basis.questions ?? null;
  if (!lists) return { records, narratives, questions };
  const ofSession = (key) => key.startsWith(sessionId + "/"),
    admitted = (todos) => lists.some((list) => chosenByList(list, todos));
  const works = records.works.filter((work) => before.works.includes(work.key) || (ofSession(work.key) && admitted(work.content.todos ?? []))),
    workKeys = new Set(works.map((work) => work.key));
  const chosen = basis.nodes
    .filter((node) => node.kind === "WorkDetail" && ofSession(node.key) && admitted(basis.readingTodos.get(node.id)))
    .map((node) => node.key.split("/").at(-1));
  const readings = [
    ...records.readings.filter((reading) => chosen.includes(reading.logicalKey)),
    ...before.readings.filter((reading) => !chosen.includes(reading.logicalKey)),
  ].sort((a, b) => a.title.localeCompare(b.title));
  // An explanation that cites work left out here stays as this destination has it,
  // marked as an earlier one once the Product model is another.
  for (const [name, narrative] of narratives) {
    const cited = narrative.sourceKeys.map((key) => basis.sources[key]).filter((source) => source?.kind === "SessionWorkEvidence");
    if (cited.every((source) => workKeys.has(workKey(source)))) continue;
    const kept = narrativesThere?.[name];
    if (kept) narratives.set(name, narrativesModelHash === basis.productCanon.productModelHash ? kept : { ...kept, historical: true });
    else narratives.delete(name);
  }
  const within = (item) =>
    before.questions.includes(item.requestId) || (item.waitsFor.every((todo) => todo.sessionId === sessionId) && admitted(item.waitsFor));
  const open = questions?.open.filter(within) ?? [],
    closed = questions?.closed.filter(within) ?? [];
  // A question asked again names the other one; not when that one is left out here.
  const here = new Set([...open, ...closed].map((item) => item.requestId));
  const named = (other) => (here.has(other.requestId) ? other : { ...other, question: null, leftOut: true });
  const linked = (item) => ({ ...item, replacedBy: (item.replacedBy ?? []).map(named), ...(item.supersedes ? { supersedes: named(item.supersedes) } : {}) });
  const page = questions && (open.length || closed.length || questions.unreadable.length || questionPageThere);
  return {
    records: { works, readings },
    narratives,
    questions: page
      ? {
          ...questions,
          open: open.map(linked),
          closed: closed.map(linked),
          notChosen: { open: questions.open.length - open.length, closed: questions.closed.length - closed.length },
        }
      : null,
  };
}

export async function publishProjectDocuments({ root, sessionId, projectionId, targetIds, adapters, retryRejectedWrites = [], maxPageOperations = 3 } = {}) {
  if (
    !Array.isArray(targetIds) ||
    !targetIds.length ||
    targetIds.length > 8 ||
    new Set(targetIds).size !== targetIds.length ||
    !Number.isInteger(maxPageOperations) ||
    maxPageOperations < 1 ||
    maxPageOperations > 3 ||
    !Array.isArray(retryRejectedWrites) ||
    retryRejectedWrites.some((ref) => !targetIds.includes(ref?.targetId) || !HEX.test(ref?.attemptId || "")) ||
    new Set(retryRejectedWrites.map((ref) => ref.targetId)).size !== retryRejectedWrites.length
  )
    fail("Select bounded publication operations.");
  const store = projectDocumentStore({ root, sessionId }),
    task = workDocumentStore({ root, sessionId: store.caller.sessionId });
  const prepared = loadPreparation(store, projectionId),
    configuration = task.read("configuration.json"),
    results = [];
  for (const targetId of targetIds) {
    const target = configuration?.targets.find((item) => item.id === targetId);
    if (!target || target.projectDocuments !== true) {
      results.push({ id: targetId, status: target ? "project-scope-not-connected" : "unconnected", externalEffects: 0 });
      continue;
    }
    try {
      const { adapter, identity } = await destination(target, adapters),
        key = documentTreeKey(store.owner.projectId, identity);
      // The same lock as task results: one tree, one writer at a time.
      const result = await withLocalMutationAsync({ directory: store.file("locks", key + ".lock"), timeoutMs: 10000 }, async () => {
        const check = async () => {
          if (task.read("configuration.json")?.configurationDigest !== configuration.configurationDigest)
            throw Object.assign(new Error("Destination scope changed."), { code: "WORK_DOCUMENT_CONFIGURATION_CHANGED", guidance: CALL_AGAIN });
          if (readSelection(store)?.valueDigest !== prepared.selectionDigest)
            fail("New shared evidence needs merged preparation.", "PROJECT_DOCUMENT_SELECTION_CHANGED");
          const basis = await currentBasis(root, prepared.selection, { caller: store.caller, preparedOn: prepared.questionsPreparedOn ?? null });
          if (basis.basisId !== prepared.basisId) fail("Source basis changed.", "PROJECT_DOCUMENT_SOURCE_CHANGED");
          return basis;
        };
        adapter.beginPublication?.();
        const retryRef = retryRejectedWrites.find((ref) => ref.targetId === targetId)?.attemptId;
        if (retryRef) {
          const attempt = store.read("attempts", retryRef + ".json"),
            outcome = store.read("outcomes", retryRef + ".json");
          if (
            !attempt?.scope ||
            attempt.scope.targetId !== key ||
            !outcome?.rejectedWrite ||
            attempt.context?.configurationDigest !== configuration.configurationDigest
          )
            fail("Retry does not belong to this exact Project destination.", "WORK_DOCUMENT_RETRY_SCOPE_CHANGED");
        }
        const tree = openDocumentTree({
          store,
          key,
          target,
          adapter,
          permissionDigest: hash([store.owner.projectId, identity, "explicit-document-destination-scope"]),
          retryAttemptId: retryRef,
          attemptContext: { configurationDigest: configuration.configurationDigest },
          check,
        });
        // A publication refused because its source, its selection or a connection's
        // list changed cannot finish: its own in-progress line goes. Nothing is
        // written when a connection changed during this call, and a place the
        // connection has left keeps the line; the next publication allowed to
        // write there replaces it.
        const stale = (error) =>
          ["PROJECT_DOCUMENT_SOURCE_CHANGED", "PROJECT_DOCUMENT_SELECTION_CHANGED", "WORK_DOCUMENT_CONFIGURATION_CHANGED"].includes(error?.code);
        const endIfStale = async (error) => {
          if (stale(error) && task.read("configuration.json")?.configurationDigest === configuration.configurationDigest)
            await tree.endProgress(projectionId).catch(() => {});
          throw error;
        };
        const basis = await check().catch(endIfStale);
        let lists;
        try {
          lists = automaticLists({ prepared, configuration, targetId, identity, sessionId: store.caller.sessionId });
        } catch (error) {
          return endIfStale(error);
        }
        const { records, narratives, ...content } = withinLists({
            basis,
            lists,
            sessionId: store.caller.sessionId,
            before: lists && listedBefore(root, store, key),
            narrativesThere: tree.state.narratives,
            narrativesModelHash: tree.state.narrativesModelHash,
            questionPageThere: Boolean(tree.state.documents.questions),
          }),
          questions = adapter.kind === "notion" ? null : content.questions,
          notice = content.questions && !questions ? { notice: QUESTIONS_NOT_ON_NOTION } : {};
        tree.setExtras({
          narratives,
          records: records.works.length || records.readings.length ? records : null,
          questions,
        });
        const steps = tree.projectSteps({ records: records.works.length || records.readings.length, questions });
        let state = store.read("progress", key + ".json");
        if (state?.projectionId !== projectionId) state = { projectionId, phase: "write", cursor: 0, personEdited: [] };
        const saveState = () => store.write(["progress", key + ".json"], state, true);
        // Person edits found in any call of this publication are reported at its end.
        const noteEdits = () => {
          const seen = new Set(state.personEdited.map((value) => JSON.stringify(value)));
          for (const value of tree.report.personEdited) if (!seen.has(JSON.stringify(value))) state.personEdited = [...state.personEdited, value];
        };
        let operations = 0;
        try {
          while (state.phase === "write" && state.cursor < steps.length && operations++ < maxPageOperations) {
            await tree.runProjectStep(steps[state.cursor], { multiCall: steps.length > maxPageOperations, projectionId });
            state.cursor++;
            noteEdits();
            saveState();
          }
        } catch (error) {
          // The bounded Notion request budget ends this call; journaled steps continue next time.
          if (error.code !== "WORK_DOCUMENT_TRANSPORT_BUDGET" || error.rejectedWrite) return endIfStale(error);
          noteEdits();
          saveState();
          return {
            status: "continuation-required",
            projectionId,
            processed: state.cursor,
            documentCount: steps.length,
            reasonCode: error.code,
            headActionRequired: true,
            userActionRequired: false,
            remoteCAS: false,
          };
        }
        if (state.phase === "write" && state.cursor === steps.length) {
          await check();
          const product = tree.folderDoc("product");
          const receipt = {
            kind: "ProjectDocumentPublicationReceipt",
            authorityPlane: "P5",
            layoutVersion: DOCUMENT_LAYOUT_VERSION,
            projectId: basis.projectId,
            projectionId,
            basisId: basis.basisId,
            destinationIdentity: identity,
            productDocument: tree.url(product),
            documents: steps.length,
            // What this destination now lists; a later publication within a list keeps it.
            listedDigest: storeDocumentValue(store, {
              works: records.works.map((work) => work.key),
              readings: records.readings,
              questions: questions ? [...questions.open, ...questions.closed].map((item) => item.requestId) : [],
            }),
            verifiedScope: "paged-last-observations-not-simultaneous-remote-CAS",
            remoteCAS: false,
            completedWorkInferred: false,
            recoveryAuthority: false,
          };
          store.write(["receipts", hash(receipt) + ".json"], receipt);
          store.write(["current", key + ".json"], receipt, true);
          state = { ...state, phase: "complete" };
          saveState();
          return { status: "current", ...receipt, ...notice, ...(state.personEdited.length ? { personEdited: state.personEdited } : {}) };
        }
        if (state.phase === "complete") return { status: "current", ...store.read("current", key + ".json"), ...notice };
        return {
          status: "continuation-required",
          projectionId,
          processed: state.cursor,
          documentCount: steps.length,
          ...(state.personEdited.length ? { personEdited: state.personEdited } : {}),
          headActionRequired: true,
          userActionRequired: false,
          remoteCAS: false,
        };
      });
      results.push({ id: targetId, ...result });
    } catch (error) {
      results.push({
        id: targetId,
        status: error.rejectedWrite ? "request-rejected-no-write" : error.refused ? "refused" : "publication-unconfirmed",
        reasonCode: error.code || "WORK_DOCUMENT_TRANSPORT_UNKNOWN",
        // A name held by a file Lode did not write: it clears when the person
        // moves or renames that file.
        ...(error.occupiedPath ? { occupiedPath: error.occupiedPath } : {}),
        ...(error.guidance ? { guidance: error.guidance } : {}),
        ...(error.recoveryLimit ? { recoveryLimit: error.recoveryLimit } : {}),
        ...(error.primaryReasonCode ? { primaryReasonCode: error.primaryReasonCode } : {}),
        executionReplayAllowed: false,
        ...(error.candidateObservations
          ? {
              candidateObservations: error.candidateObservations,
              coverage: error.coverage,
              searchComplete: error.searchComplete,
              automaticRetryAllowed: false,
              attemptId: error.attemptId,
            }
          : {}),
        ...(error.rejectedWrite ? { rejectedWrite: error.rejectedWrite, retry: { targetId, attemptId: error.attemptId } } : {}),
        ...(error.rejectionRecordingFailure
          ? { rejectionRecordingFailure: error.rejectionRecordingFailure, observedServiceError: error.observedServiceError }
          : {}),
        headActionRequired: true,
        userActionRequired: false,
      });
    }
  }
  return {
    kind: "ProjectDocumentPublicationOutcome",
    authorityPlane: "P5",
    projectionId,
    destinations: results,
    status: results.every((r) => r.status === "current")
      ? "published"
      : results.some((r) => r.status === "continuation-required")
        ? "continuation-required"
        : "partial-or-unconfirmed",
    ordinaryWorkBlocked: false,
    reviewOrCheckpointCreated: false,
    taskEffectsReplayed: false,
  };
}
