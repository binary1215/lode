// The status view's reading of a Graph Explorer snapshot: the user's current
// direction, Sessions, saved work records, 남은 일 and 모르는 것. Pure: it
// reads only the snapshot's exported records. Stored fields read:
// ProjectDirection.directionEvidence (goal, constraints, decisions,
// cancelledActions) and freshness; LodeSessionStateReference.purpose;
// SessionWorkEvidence nodes' sessionId, recordedAt, evidenceDigest and
// workContent (summary, judgments, pending, unknowns, todos with todoId,
// status, task, nextAction, prior and resolves, references) and
// referenceEvidence. A 남은 일 item is shown finished only when a later record
// of the same Session has a completed todo with the same todoId whose prior or
// resolves names the item's record (directly, or through such later
// revisions). Nothing else ever marks an item finished.
// Requests for the user's decision (UserDecisionRequest and its revisions) are
// read on their own: they change no count and no 남은 일 item. A request's
// state follows its chain of revisions, one after the other.
export const explorerStatus = (() => {
  const OPEN_TODO = new Set(["pending", "partial", "waiting"]);
  const compare = (left, right) => (left < right ? -1 : left > right ? 1 : 0);
  const recordId = (node) => node.sourceReference?.artifactId || node.nodeId;

  // ---------- requests for the user's decision ----------

  // The project graph hands over only requests whose records Lode's own reader
  // accepted, each record whole, and names the others apart. What is computed
  // here is the state; one shared fixture set runs through both readers.
  const REQUEST = "UserDecisionRequest";
  const REVISION = "UserDecisionRequestRevision";
  const CLOSING = new Set(["answered", "coordinator-answered", "withdrawn"]);
  const KINDS = new Set(["presented", "waiting-work", ...CLOSING]);

  // The one place that knows how the graph stores the two records.
  function decisionRecord(node) {
    if (node.kind !== "Evidence" || (node.subtype !== REQUEST && node.subtype !== REVISION)) return null;
    return {
      id: recordId(node),
      type: node.subtype === REQUEST ? "request" : "revision",
      sessionId: node.sessionId || null,
      recordedAt: node.recordedAt || null,
      route: node.sessionRoute || null,
      requestId: node.requestId || null,
      follows: node.follows?.id || null,
      kind: node.decisionKind || null,
      partial: node.contentPartial === true || !node.decisionContent,
      content: node.decisionContent || {},
    };
  }

  // Requests the graph could not read, by the id it reports. A stray file in
  // the folder is no request and is not counted; the folder itself is told apart.
  const excludedOf = (snapshot) => snapshot?.graph?.integrity?.excluded || [];
  const damagedDecisions = (snapshot) => new Set(excludedOf(snapshot).filter((item) => item.layer === "userDecisions" && item.requestId).map((item) => item.requestId));
  const folderUnread = (snapshot) => excludedOf(snapshot).some((item) => (item.path ? /(?:^|\/)user-decisions$/.test(item.path) : item.layer === "userDecisions"));

  // The records of one request as one chain, two ends, or a problem:
  // { chain }: each record follows the one before it.
  // { chain, ends }: a fork of valid records. The chain is the part both ends
  // share; nothing is picked by time.
  // { problem }: a missing record, or one that cannot stand there. No state then.
  function decisionChain(request, revisions) {
    const known = new Map([request, ...revisions].map((record) => [record.id, record]));
    if (revisions.some((record) => !known.has(record.follows))) return { problem: "gap" };
    const next = new Map();
    for (const record of revisions) next.set(record.follows, [...(next.get(record.follows) || []), record]);
    const ends = [];
    const visited = new Set();
    const walk = [[request]];
    while (walk.length) {
      const path = walk.pop();
      const last = path.at(-1);
      visited.add(last.id);
      const following = next.get(last.id) || [];
      if (!following.length) ends.push(path);
      for (const record of following) {
        if (!KINDS.has(record.kind) || CLOSING.has(last.kind)) return { problem: "rule" };
        walk.push([...path, record]);
      }
    }
    // Records that follow each other in a circle are never reached.
    if (visited.size !== known.size) return { problem: "gap" };
    if (ends.length === 1) return { chain: ends[0] };
    const shared = ends[0].filter((record) => ends.every((path) => path.includes(record)));
    return { chain: shared, ends: ends.map((path) => path.at(-1)).sort((a, b) => compare(a.id, b.id)) };
  }

  const endOf = (record) => ({
    id: record.id,
    kind: record.kind,
    sessionId: record.sessionId,
    recordedAt: record.recordedAt,
    route: record.route,
    userWords: record.content.userWords ?? null,
    recorderNote: record.content.recorderNote ?? null,
    answer: record.content.answer ?? null,
    reason: record.content.reason ?? null,
    partial: record.partial,
  });

  // Every request of the snapshot with its computed state. damaged holds the
  // ids of requests with a file that could not be read; currentTodo reads a
  // to-do from the saved work records of the copy.
  function decisionRequests(nodes, generatedAt, damaged, currentTodo) {
    const requests = new Map(),
      revisions = new Map(),
      all = [],
      unreadable = new Map([...damaged].map((id) => [id, "damaged"]));
    for (const node of nodes) {
      const record = decisionRecord(node);
      if (record?.type === "request") requests.set(record.id, record);
      else if (record) revisions.set(record.requestId, [...(revisions.get(record.requestId) || []), record]);
    }
    for (const id of revisions.keys()) if (!requests.has(id) && !unreadable.has(id)) unreadable.set(id, "gap");
    for (const request of requests.values()) {
      if (unreadable.has(request.id)) continue;
      const { chain, ends = null, problem } = decisionChain(request, revisions.get(request.id) || []);
      if (!chain) {
        unreadable.set(request.id, problem);
        continue;
      }
      const { content } = request;
      const closing = ends ? null : chain.find((record) => CLOSING.has(record.kind)) || null;
      // Put to the user more than once: the last time counts.
      const presented = chain.filter((record) => record.kind === "presented").at(-1) || null;
      const waiting = chain.filter((record) => record.kind === "waiting-work").at(-1) || request;
      const waited = Date.parse(generatedAt || "") - Date.parse(request.recordedAt || "");
      all.push({
        id: request.id,
        state: ends ? "conflict" : closing ? closing.kind : presented ? "presented" : "open",
        closed: Boolean(closing),
        sessionId: request.sessionId,
        to: content.to || null,
        recordedAt: request.recordedAt,
        presentedAt: presented?.recordedAt || null,
        // As of the copy, never of the moment it is read.
        waitedMinutes: Number.isFinite(waited) && waited >= 0 ? Math.floor(waited / 60000) : null,
        question: content.question || "",
        whyNow: content.whyNow || "",
        options: content.options || [],
        recommendation: content.recommendation || "",
        decisionClass: content.decisionClass === "protected" ? "protected" : "ordinary",
        canContinue: content.canContinue || [],
        waitingWork: (waiting.content.waitingWork || []).map((entry) => currentTodo(entry.sessionId || request.sessionId, entry.todoId)),
        supersedes: content.supersedes || null,
        partial: request.partial || waiting.partial,
        closing: closing ? endOf(closing) : null,
        ends: ends ? ends.map(endOf) : null,
        replacedBy: null,
      });
    }
    // A request that a readable request supersedes is replaced and closed,
    // also when it was in conflict or could not be read. Several can name the
    // same one after a merge of two copies: all are shown, oldest first.
    const byTime = (a, b) => compare(a.recordedAt || "", b.recordedAt || "") || compare(a.id, b.id);
    const replaced = new Map();
    for (const later of all.filter((item) => item.supersedes && item.supersedes !== item.id).sort(byTime)) {
      replaced.set(later.supersedes, [...(replaced.get(later.supersedes) || []), { id: later.id, question: later.question, recordedAt: later.recordedAt }]);
    }
    for (const [id, replacedBy] of replaced) {
      const earlier = all.find((item) => item.id === id);
      if (earlier) Object.assign(earlier, { state: "replaced", closed: true, replacedBy });
      else if (unreadable.delete(id)) all.push({ id, state: "replaced", closed: true, replacedBy, question: null, closing: null, ends: null });
    }
    const closedAt = (item) => item.closing?.recordedAt || item.replacedBy?.at(-1).recordedAt || "";
    return {
      open: all.filter((item) => !item.closed).sort(byTime),
      closed: all.filter((item) => item.closed).sort((a, b) => compare(closedAt(b), closedAt(a)) || compare(a.id, b.id)),
      unreadable: [...unreadable].map(([id, problem]) => ({ id, problem })).sort((a, b) => compare(a.id, b.id)),
    };
  }

  function model(snapshot) {
    const nodes = snapshot?.graph?.nodes || [];
    const project = snapshot?.project ? { available: true, projectId: snapshot.project.projectId, root: snapshot.project.root || null } : { available: false };
    const directions = nodes.filter((node) => node.kind === "ProjectDirection");
    const current = directions.find((node) => node.freshness === "current-direction-reference") || null;
    const direction = {
      current: current ? { ...current.directionEvidence, objective: current.objective || current.directionEvidence?.goal || "", path: current.origin?.path, digest: current.origin?.digest, partial: current.directionContentCoverage?.partial === true } : null,
      superseded: directions.filter((node) => node !== current).map((node) => ({ goal: node.directionEvidence?.goal || node.objective || "", path: node.origin?.path, freshness: node.freshness })),
    };
    const sessions = new Map();
    const session = (id) => {
      if (!sessions.has(id)) sessions.set(id, { sessionId: id, purpose: null, records: [], pending: 0, unknowns: 0, latest: null });
      return sessions.get(id);
    };
    for (const node of nodes) {
      if (node.kind === "LodeSessionStateReference" && node.sessionId) session(node.sessionId).purpose = node.purpose || null;
      else if (node.kind === "LodeSession" && node.sessionId) session(node.sessionId);
    }
    const records = new Map();
    for (const node of nodes) {
      if (node.kind !== "Evidence" || node.subtype !== "SessionWorkEvidence" || !node.sessionId) continue;
      const content = node.workContent || null;
      const record = {
        id: recordId(node),
        nodeId: node.nodeId,
        digest: node.evidenceDigest || null,
        originDigest: node.origin?.digest || null,
        path: node.origin?.path || null,
        sessionId: node.sessionId,
        recordedAt: node.recordedAt || null,
        bodyIncluded: Boolean(content),
        // The exported body is only part of the record (the copy's reading
        // budget): what is missing may hold more pending work or links.
        partial: node.workContentCoverage?.partial === true || node.contentPartial === true,
        summary: content?.summary || "",
        judgments: content?.judgments || [],
        observedWork: content?.observedWork || [],
        pending: [],
        unknowns: [],
        todos: content?.todos || [],
        references: (node.referenceEvidence || []).map((ref) => ({ path: ref.path, digest: ref.digest, kind: ref.kind, currentness: ref.currentness })),
        before: null,
        after: null,
      };
      if (!node.referenceEvidence?.length) for (const ref of content?.references || []) record.references.push({ path: ref.path, digest: ref.digest, kind: ref.kind, currentness: null });
      records.set(record.id, record);
      session(node.sessionId).records.push(record);
      // 남은 일: every pending text and every todo revision still open in its record.
      (content?.pending || []).forEach((text, index) => record.pending.push({ key: `${record.id}#pending/${index}`, text, kind: "pending", state: "open" }));
      for (const todo of record.todos)
        if (OPEN_TODO.has(todo.status))
          record.pending.push({ key: `${record.id}#todo/${todo.todoId}`, text: todo.task, kind: "todo", todoId: todo.todoId, status: todo.status, nextAction: todo.nextAction || "", state: "open" });
      (content?.unknowns || []).forEach((text, index) => record.unknowns.push({ key: `${record.id}#unknown/${index}`, text }));
    }
    // Later revisions of the same todo, in the same Session only.
    const successors = new Map();
    for (const record of records.values())
      for (const todo of record.todos)
        for (const selector of [todo.prior, ...(todo.resolves || [])].filter(Boolean)) {
          const target = records.get(selector.evidenceId);
          if (!target || target.sessionId !== record.sessionId || (selector.evidenceDigest && target.digest && selector.evidenceDigest !== target.digest)) continue;
          if (!target.todos.some((item) => item.todoId === todo.todoId)) continue;
          const key = `${target.id}#todo/${todo.todoId}`;
          if (!successors.has(key)) successors.set(key, []);
          successors.get(key).push({ record, todo });
        }
    // A to-do's current revision, by the rule the saved records' own reader
    // uses: the one no later revision of the same Session follows. Two such
    // revisions are a conflict, not a choice by time. While a work record of the
    // Session cannot be read, what the readable ones show may be older,
    // and a to-do none of them shows is "unreadable", never "not found". The same
    // goes for a to-do missing from a body that is only partly in the copy.
    const excluded = excludedOf(snapshot).map((item) => item.path || "").filter((path) => path.includes("/work-evidence/"));
    const unread = (sessionId) => excluded.some((path) => !path.includes("/by-id/") || path.includes(`/by-id/${sessionId}/`));
    const currentTodo = (sessionId, todoId) => {
      const own = [...records.values()].filter((record) => record.sessionId === sessionId);
      const last = own.flatMap((record) =>
        record.todos.filter((todo) => todo.todoId === todoId && !successors.has(`${record.id}#todo/${todoId}`)).map((todo) => ({ record, todo })),
      );
      const mayBeOlder = unread(sessionId);
      if (last.length === 1) return { sessionId, todoId, status: last[0].todo.status, task: last[0].todo.task, recordId: last[0].record.id, mayBeOlder };
      if (last.length > 1) return { sessionId, todoId, status: "conflict", task: last[0].todo.task, recordId: null, mayBeOlder };
      const unknown = mayBeOlder || own.some((record) => record.partial || !record.bodyIncluded);
      return { sessionId, todoId, status: unknown ? "unreadable" : "not-found", task: null, recordId: null, mayBeOlder: false };
    };
    // The first later revision that ends the item: completed (finished) or
    // cancelled, directly or through later open revisions.
    const endedBy = (key, seen = new Set()) => {
      if (seen.has(key)) return null;
      seen.add(key);
      for (const next of successors.get(key) || []) {
        if (next.todo.status === "completed") return { state: "finished", by: next.record.id };
        if (next.todo.status === "cancelled") return { state: "cancelled", by: next.record.id };
        const deeper = endedBy(`${next.record.id}#todo/${next.todo.todoId}`, seen);
        if (deeper) return deeper;
      }
      return null;
    };
    for (const record of records.values())
      for (const item of record.pending)
        if (item.kind === "todo") {
          const ended = endedBy(item.key);
          if (ended?.state === "finished") Object.assign(item, { state: "finished", finishedBy: ended.by });
          else if (ended?.state === "cancelled") Object.assign(item, { state: "cancelled", cancelledBy: ended.by });
        }
    // An open todo counts once per Session and todoId: its latest open
    // revision. Earlier open revisions are its history.
    const latestOpen = new Map();
    for (const record of records.values())
      for (const item of record.pending)
        if (item.kind === "todo" && item.state === "open") {
          const key = `${record.sessionId}\u0000${item.todoId}`;
          const current = latestOpen.get(key);
          if (!current || compare(current.record.recordedAt || "", record.recordedAt || "") < 0 || (current.record.recordedAt === record.recordedAt && compare(current.record.id, record.id) < 0))
            latestOpen.set(key, { record, item });
        }
    for (const record of records.values())
      for (const item of record.pending)
        if (item.kind === "todo" && item.state === "open") {
          const latest = latestOpen.get(`${record.sessionId}\u0000${item.todoId}`);
          if (latest.item !== item) Object.assign(item, { state: "earlier", laterRevision: latest.record.id });
        }
    for (const group of sessions.values()) {
      group.records.sort((a, b) => compare(b.recordedAt || "", a.recordedAt || "") || compare(b.id, a.id));
      const chronological = [...group.records].reverse();
      chronological.forEach((record, index) => {
        record.before = chronological[index - 1]?.id || null;
        record.after = chronological[index + 1]?.id || null;
      });
      group.latest = group.records[0] || null;
      group.pending = group.records.reduce((sum, record) => sum + record.pending.filter((item) => item.state === "open").length, 0);
      group.unknowns = group.records.reduce((sum, record) => sum + record.unknowns.length, 0);
      group.partial = group.records.filter((record) => record.partial).length;
    }
    // A Session with a record whose body is only partly in the copy is never
    // folded as having nothing left.
    const rank = (group) => (group.pending ? 0 : group.unknowns || group.partial ? 1 : 2);
    const ordered = [...sessions.values()].sort((a, b) => rank(a) - rank(b) || compare(b.latest?.recordedAt || "", a.latest?.recordedAt || "") || compare(a.sessionId, b.sessionId));
    const items = [];
    for (const group of ordered)
      for (const record of group.records) {
        for (const item of record.pending) items.push({ ...item, sessionId: group.sessionId, recordId: record.id, recordedAt: record.recordedAt, type: "pending" });
        for (const item of record.unknowns) items.push({ ...item, sessionId: group.sessionId, recordId: record.id, recordedAt: record.recordedAt, type: "unknown", state: "open" });
      }
    const files = new Set(nodes.filter((node) => node.kind === "File" && node.path).map((node) => node.path));
    return {
      project,
      direction,
      sessions: ordered,
      records,
      items,
      decisions: { ...decisionRequests(nodes, snapshot?.generatedAt, damagedDecisions(snapshot), currentTodo), folderUnread: folderUnread(snapshot) },
      counts: {
        sessions: ordered.length,
        records: records.size,
        pending: items.filter((item) => item.type === "pending" && item.state === "open").length,
        unknowns: items.filter((item) => item.type === "unknown").length,
        files: files.size,
        partialRecords: [...records.values()].filter((record) => record.partial).length,
      },
    };
  }

  // Records newest first, across Sessions.
  const recent = (status) => [...status.records.values()].sort((a, b) => compare(b.recordedAt || "", a.recordedAt || "") || compare(b.id, a.id));

  // The judgments the agent wrote, each with its record.
  const judgments = (status) => recent(status).flatMap((record) => record.judgments.map((judgment) => ({ ...judgment, recordId: record.id, sessionId: record.sessionId, recordedAt: record.recordedAt })));

  // Files the records refer to, each with the records.
  function files(status) {
    const byPath = new Map();
    for (const record of recent(status))
      for (const ref of record.references) {
        if (!byPath.has(ref.path)) byPath.set(ref.path, []);
        byPath.get(ref.path).push({ recordId: record.id, sessionId: record.sessionId, recordedAt: record.recordedAt, currentness: ref.currentness });
      }
    return [...byPath.entries()].sort((a, b) => compare(a[0], b[0])).map(([path, uses]) => ({ path, uses }));
  }

  // Compared in NFC; a path typed with backslashes also matches forward slashes.
  const fold = (value) => String(value).normalize("NFC").toLocaleLowerCase();
  function search(status, text) {
    const first = fold(text || "");
    if (!first) return [];
    const wanted = [...new Set([first, first.replaceAll("\\", "/")])];
    const hit = (value) => typeof value === "string" && wanted.some((needle) => fold(value).includes(needle));
    const found = [];
    for (const record of recent(status)) {
      const texts = [
        record.summary,
        ...record.judgments.flatMap((item) => [item.assessment, item.reason, ...(item.alternatives || [])]),
        ...record.observedWork,
        ...record.pending.map((item) => item.text),
        ...record.unknowns.map((item) => item.text),
        ...record.references.map((ref) => ref.path),
      ];
      const match = texts.find(hit);
      if (match) found.push({ recordId: record.id, sessionId: record.sessionId, recordedAt: record.recordedAt, match });
    }
    return found;
  }

  return Object.freeze({ model, recent, judgments, files, search });
})();
