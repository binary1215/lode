import { recordSessionWorkEvidence } from "./session-work-context.mjs";
import { workDocumentStore } from "../world/work-document-store.mjs";
import { prepareWorkDocuments, publishWorkDocuments, readWorkDocumentSelections } from "../world/work-document-publication.mjs";
import { workDocumentHash } from "../world/work-document-source.mjs";
import { chosenByList, prepareAutomaticProjectDocuments, publishProjectDocuments } from "../world/project-document-publication.mjs";
import { runnableCommand } from "../core/cli-launcher.mjs";

function authoredSelection(selection, record) {
  const allowed = ["title", "evidenceIds", "related", "diffs", "excerpts", "graphAnchors", "featureKeys"];
  if (!selection || typeof selection !== "object" || Array.isArray(selection) || Object.keys(selection).some((key) => !allowed.includes(key)))
    throw Object.assign(new Error("Invalid Lode document selection."), { code: "WORK_DOCUMENT_SELECTION_INVALID" });
  const id = (value) => (value === "recorded" ? record.evidenceId : value);
  const source = (value) => ({ ...value, evidenceId: id(value.evidenceId) });
  const evidenceIds = (selection.evidenceIds || ["recorded"]).map(id);
  if (!evidenceIds.includes(record.evidenceId))
    throw Object.assign(new Error("The selected result must be included."), { code: "WORK_DOCUMENT_RECORDED_RESULT_NOT_SELECTED" });
  return {
    ...selection,
    evidenceIds,
    diffs: (selection.diffs || []).map((pair) => ({ before: source(pair.before), after: source(pair.after) })),
    excerpts: (selection.excerpts || []).map(source),
  };
}
const rich = (selection) =>
  selection && (selection.evidenceIds.length > 1 || ["related", "diffs", "excerpts", "graphAnchors"].some((key) => selection[key]?.length));
const exact = (a, b) => a?.evidenceId === b?.evidenceId && a?.evidenceDigest === b?.evidenceDigest;

// The automatic connections that did not publish this record, each with the to-dos
// that were not chosen for it. Another connection may have published it, also to the
// same place. A task-only connection takes one to-do.
const notPublishedBy = (targets, todos) =>
  targets
    .filter(
      (target) =>
        target.automatic && !(target.projectDocuments ? chosenByList(target.todoIds, todos) : todos.length === 1 && target.todoIds.includes(todos[0].todoId)),
    )
    .map((target) => {
      const notChosenTodoIds = todos.map((todo) => todo.todoId).filter((id) => !target.todoIds.includes(id));
      return {
        targetId: target.id,
        reason: !todos.length ? "record-names-no-todo" : notChosenTodoIds.length ? "todos-not-chosen-for-this-connection" : "record-names-several-todos",
        notChosenTodoIds,
      };
    });

// Preserve the synchronous create-only P3 writer. Only public async composition
// attaches optional effects, after that original has been saved successfully.
export async function recordSessionWorkAndProjectDocuments({ root, input, documentSelection, documentSelectionError, adapters } = {}) {
  const result = recordSessionWorkEvidence({ root, input });
  let documentProjection;
  try {
    if (documentSelectionError) throw Object.assign(new Error("The optional Lode document selection could not be read."), { code: documentSelectionError });
    const record = result.evidence,
      store = workDocumentStore({ root, sessionId: record.sessionId });
    const targets = store.read("configuration.json")?.targets || [];
    const todo = record.content.todos?.length === 1 ? record.content.todos[0] : null;
    const chosen = todo ? targets.filter((target) => target.automatic && !target.projectDocuments && target.todoIds.includes(todo.todoId)) : [];
    if (!targets.length) documentProjection = { status: "unconnected", externalEffects: 0 };
    else if (!todo)
      documentProjection = {
        status: "manual-exact-document-available",
        externalEffects: 0,
        reason: "No unique task result scope; existing work does not require Todos.",
      };
    else if (!chosen.length) documentProjection = { status: "outside-automatic-scope", externalEffects: 0 };
    else if (todo.status === "pending" && !todo.prior && !record.content.observedWork.length)
      documentProjection = { status: "no-confirmed-result-change", externalEffects: 0 };
    else {
      const logicalKey = workDocumentHash([record.projectId, record.sessionId, todo.todoId, "work-document"]);
      const prior = readWorkDocumentSelections({ root, sessionId: record.sessionId, logicalKey, targetIds: chosen.map((target) => target.id) });
      const published = [...new Map(prior.published.map((item) => [item.projectionId, item])).values()];
      let selection,
        title = todo.task.slice(0, 160);
      if (/[\uD800-\uDBFF]$/.test(title)) title = title.slice(0, -1);
      if (title.length < todo.task.length) title += "…";
      if (documentSelection !== undefined) {
        selection = authoredSelection(documentSelection, record);
        title = selection.title || title;
      } else {
        const matches = published.filter((item) => exact(item.taskRevision, record));
        if (matches.length === 1) {
          selection = matches[0].sourceSelection;
          title = matches[0].title;
        } else if (!published.length && exact(prior.draft?.taskRevision, record)) {
          selection = prior.draft.sourceSelection;
          title = prior.draft.title;
        } else if (published.length > 1 || published.some((item) => rich(item.sourceSelection)) || rich(prior.draft?.sourceSelection)) {
          documentProjection = {
            status: "lode-selection-required",
            headActionRequired: true,
            userActionRequired: false,
            savedTaskStatus: todo.status,
            taskStatusReason: todo.reason || todo.progress || null,
            remoteDocumentState: "previous-published-basis-not-updated",
            externalEffects: 0,
            reason: "Keep or deliberately revise the existing exact evidence/diff/quote/related/graph scope; old after bytes are not the new change.",
            followUp: {
              action: "prepare-and-publish-related-work-documents",
              root,
              sessionId: record.sessionId,
              todoId: todo.todoId,
              targetIds: chosen.map((target) => target.id),
              recorded: { evidenceId: record.evidenceId, evidenceDigest: record.evidenceDigest },
              previousSelections: published.length
                ? published.map((item) => ({ projectionId: item.projectionId, title: item.title, selection: item.sourceSelection }))
                : [{ projectionId: prior.draft.projectionId, title: prior.draft.title, selection: prior.draft.sourceSelection }],
              guidance: `Lode reads the result and authors explicit selection, then uses ${runnableCommand("work-document-prepare <project>")} and ${runnableCommand("work-document-publish <project>")}. No user JSON, new approval, P3 save or task-effect replay.`,
            },
          };
        } else selection = { evidenceIds: [record.evidenceId] };
      }
      if (selection) {
        const projection = await prepareWorkDocuments({ ...selection, root, sessionId: record.sessionId, todoId: todo.todoId, title });
        documentProjection = await publishWorkDocuments({
          root,
          sessionId: record.sessionId,
          projectionId: projection.projectionId,
          targetIds: chosen.map((target) => target.id),
          adapters,
        });
      }
    }
  } catch (error) {
    documentProjection = {
      status: "document-update-unconfirmed",
      reasonCode: error.code || "WORK_DOCUMENT_UNAVAILABLE",
      ...(error.primaryReasonCode ? { primaryReasonCode: error.primaryReasonCode, originalFailures: error.originalFailures } : {}),
      originalWorkSaved: true,
      ordinaryWorkBlocked: false,
      executionReplayAllowed: false,
    };
  }
  const record = result.evidence;
  const todos = record.content.todos || [];
  let store, projectTargets, left;
  try {
    store = workDocumentStore({ root, sessionId: record.sessionId });
    const automatic = (store.read("configuration.json")?.targets || []).filter((target) => target.automatic),
      ofProject = automatic.filter((target) => target.projectDocuments === true);
    projectTargets = ofProject.filter((target) => chosenByList(target.todoIds, todos));
    const missed = notPublishedBy(automatic, todos);
    // Task-only connections alone keep their own answer.
    left = ofProject.length && missed.length ? { notPublishedBy: missed } : {};
    // "Prepare it by hand" answers a task-only connection. A Project connection
    // did not need that: its list left the record out.
    if (ofProject.length && ofProject.length === automatic.length && documentProjection.status === "manual-exact-document-available")
      documentProjection = { status: "outside-automatic-scope", externalEffects: 0 };
  } catch (error) {
    return {
      ...result,
      documentProjection: {
        status: "document-update-unconfirmed",
        reasonCode: error.code || "WORK_DOCUMENT_UNAVAILABLE",
        originalWorkSaved: true,
        ordinaryWorkBlocked: false,
        executionReplayAllowed: false,
      },
    };
  }
  if (projectTargets.length) {
    let projectDocuments;
    try {
      if (documentSelectionError) throw Object.assign(new Error("Optional reading selection unavailable."), { code: documentSelectionError });
      const todo = record.content.todos?.length === 1 ? record.content.todos[0] : null;
      const logicalKey = workDocumentHash([record.projectId, record.sessionId, todo?.todoId || record.evidenceId, "work-document"]);
      const prior = store.read("selections", logicalKey + ".json");
      if (!documentSelection && rich(prior?.sourceSelection) && !exact(prior.taskRevision, record)) {
        projectDocuments = {
          status: "lode-selection-required",
          headActionRequired: true,
          userActionRequired: false,
          externalEffects: 0,
          reason: "Retain or deliberately revise the existing exact reading scope for the new result.",
          previousSelection: prior,
          recorded: { evidenceId: record.evidenceId, evidenceDigest: record.evidenceDigest },
        };
      } else {
        const selected = documentSelection
          ? authoredSelection(documentSelection, record)
          : prior && exact(prior.taskRevision, record)
            ? prior.sourceSelection
            : { evidenceIds: [record.evidenceId] };
        const pair = await prepareWorkDocuments({
          ...selected,
          root,
          sessionId: record.sessionId,
          title: selected.title || prior?.title || todo?.task.slice(0, 160) || "작업 기록",
          todoId: todo?.todoId || null,
          taskEvidenceId: todo ? null : record.evidenceId,
        });
        // The result is a file in its feature folder; Project documents then
        // refresh the product, group and feature documents around it.
        const resultDocuments = await publishWorkDocuments({
          root,
          sessionId: record.sessionId,
          projectionId: pair.projectionId,
          targetIds: projectTargets.map((target) => target.id),
          adapters,
        });
        const prepared = await prepareAutomaticProjectDocuments(
          {
            root,
            sessionId: record.sessionId,
            workEvidence: [
              { sessionId: record.sessionId, evidenceId: record.evidenceId, evidenceDigest: record.evidenceDigest, featureKeys: selected.featureKeys || [] },
            ],
            readings: [{ sessionId: record.sessionId, projectionId: pair.projectionId }],
          },
          projectTargets.map((target) => target.id),
        );
        projectDocuments = await publishProjectDocuments({
          root,
          sessionId: record.sessionId,
          projectionId: prepared.projectionId,
          targetIds: projectTargets.map((target) => target.id),
          adapters,
        });
        projectDocuments.resultDocuments = resultDocuments;
        if (projectDocuments.status === "continuation-required")
          projectDocuments.followUp = {
            action: "continue-project-document-publication",
            projectionId: prepared.projectionId,
            targetIds: projectTargets.map((target) => target.id),
            userActionRequired: false,
          };
      }
    } catch (error) {
      projectDocuments = {
        status: "document-update-unconfirmed",
        reasonCode: error.code || "WORK_DOCUMENT_UNAVAILABLE",
        ...(error.primaryReasonCode ? { primaryReasonCode: error.primaryReasonCode } : {}),
        originalWorkSaved: true,
        ordinaryWorkBlocked: false,
        executionReplayAllowed: false,
      };
    }
    // "Outside the scope" never sits beside a result that was published. A task-only
    // connection that got nothing is named in notPublishedBy instead.
    const taskDocuments = ["outside-automatic-scope", "manual-exact-document-available"].includes(documentProjection.status)
      ? {}
      : { taskDocuments: documentProjection };
    return {
      ...result,
      documentProjection: { status: projectDocuments.status, ...taskDocuments, ...left, projectDocuments, ordinaryWorkBlocked: false },
    };
  }
  return { ...result, documentProjection: { ...documentProjection, ...left } };
}
