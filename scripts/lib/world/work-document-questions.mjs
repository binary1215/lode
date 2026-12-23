import { readUserDecisionStore } from "../storage/user-decision-record.mjs";
import { formatForVerifiedOwner } from "../storage/project-storage-format.mjs";
import { fencedText, humanTodoStatus, oneLine, readableText, readDocumentSession, recordedTime } from "./work-document-source.mjs";

// The page of questions for the user (질문과 답): what it says and what its 근거
// document holds. Where the page is and how it is written is the document tree's
// part (work-document-tree.mjs). A page is a copy. It records no answer, and
// nothing reads it back.
export const QUESTIONS_PAGE = { name: "질문과 답", label: "사용자에게 묻는 질문과 받은 답" };

// Bytes of one document. The tree record keeps several copies of each text it
// wrote and is bounded itself. A question that does not fit is left out whole
// and counted; no text is ever cut.
const PAGE_BYTES = 256 * 1024;
const EVIDENCE_BYTES = 128 * 1024;
const TITLE_CHARACTERS = 80;
const day = (value) => new Date(value).toISOString().slice(0, 10);

// The to-dos that open questions wait on, each looked up once and all of a Session
// from one reading: if the look-up turns from the record index to the records on the
// way, the to-dos asked before are asked again.
function openTodos(items, reader) {
  const answers = new Map();
  for (const [sessionId, ofSession] of Map.groupBy(items, (item) => item.sessionId)) {
    let again = false;
    const todoIds = [...new Set(ofSession.map((item) => item.todoId))],
      look = reader(sessionId, { onFallback: () => (again = true) }),
      ask = () => new Map(todoIds.map((todoId) => [todoId, { sessionId, todoId, ...look(todoId) }]));
    const first = ask();
    answers.set(sessionId, again ? ask() : first);
  }
  return ({ sessionId, todoId }) => answers.get(sessionId).get(todoId);
}

// Every stored request of the Project as the page needs it, or null when there is
// none. `preparedOn` (a UTC day) is part of the result only while a question is
// open: the page then says how long it had waited on that day, so an unchanged
// Project prepares the same documents again unless a question still waits.
export function readDocumentQuestions({ root, storage, projectId, preparedOn }) {
  const { requests, unreadable, strayFiles, folderProblem } = readUserDecisionStore({ root, directory: formatForVerifiedOwner(storage).directory, projectId });
  if (!requests.length && !unreadable.length && !folderProblem) return null;

  const sessions = new Map();
  const session = (sessionId) => {
    if (!sessions.has(sessionId)) sessions.set(sessionId, readDocumentSession({ root, storage, sessionId }));
    return sessions.get(sessionId);
  };
  const party = (sessionId) => (sessionId ? { sessionId, purpose: session(sessionId).purpose } : null);
  const work = openTodos(
    requests.filter((item) => !item.closed).flatMap((item) => item.waitingWork),
    (sessionId, options) => session(sessionId).todos(options),
  );
  const questionOf = new Map(requests.map(({ requestId, request }) => [requestId, request.content.question]));
  const items = requests.map((item) => {
    const { requestId, request, revisions, closed, recordedState } = item,
      { waitingWork: _, to = null, supersedes = null, ...asked } = request.content,
      // The last record of each line in a conflict, or the one record that closed the request.
      ends = item.ends ?? revisions.filter((revision) => revision.content.kind === recordedState && recordedState !== "presented").slice(-1);
    return {
      requestId,
      requestDigest: request.requestDigest,
      chainEnd: item.chainEnd,
      records: revisions.length + 1,
      raisedAt: request.recordedAt,
      raisedBy: party(request.sessionId),
      raisedThrough: request.sessionRoute,
      to: party(to),
      asked,
      supersedes: supersedes && { requestId: supersedes, question: questionOf.get(supersedes) ?? null },
      replacedBy: item.replacedBy,
      state: item.state,
      recordedState,
      closed,
      stateSince: item.stateSince,
      // What waits on an answer matters until there is one.
      waitingWork: closed ? [] : item.waitingWork.map(work),
      // Kept for a closed one too: a connection with a list shows only its to-dos' questions.
      waitsFor: item.waitingWork.map(({ sessionId, todoId }) => ({ sessionId, todoId })),
      ends: ends.map((record) => ({
        ...record.content,
        recordId: record.revisionId ?? record.requestId,
        source: record.source,
        recordedAt: record.recordedAt,
        recordedBy: party(record.sessionId),
        sessionRoute: record.sessionRoute,
      })),
    };
  });
  // An earlier question that cannot be read any more is known by the ones that replaced it.
  const replacedUnread = unreadable
    .filter((item) => item.state === "replaced")
    .map(({ requestId, state, replacedBy }) => ({ requestId, state, closed: true, replacedBy, ends: [], waitingWork: [], waitsFor: [] }));
  // Closed ones: the latest first. A replaced one closed when it was first replaced.
  const closedAt = (item) => Date.parse(item.replacedBy[0]?.recordedAt ?? item.stateSince);
  const open = items.filter((item) => !item.closed);
  return {
    ...(open.length ? { preparedOn } : {}),
    open,
    closed: [...items.filter((item) => item.closed), ...replacedUnread].sort((a, b) => closedAt(b) - closedAt(a) || (a.requestId < b.requestId ? -1 : 1)),
    folderUnread: Boolean(folderProblem),
    unreadRequests: unreadable.filter((item) => item.state !== "replaced").length,
    unreadable: [...unreadable, ...strayFiles, ...(folderProblem ? [folderProblem] : [])].map((item) => ({
      path: item.file ?? item.path,
      reasonCode: item.reasonCode,
    })),
  };
}

// Text as it was recorded: beyond readableText, a note that Obsidian would hide
// (%%...%%), a highlight, a formula, a block name, a list number or a line of
// dashes stays visible as typed.
const literal = (value) =>
  readableText(value)
    .replace(/%{2,}|={2,}|~{2,}/g, (run) => run.replace(/./g, "\\$&"))
    .replace(/[$^]/g, "\\$&")
    .replace(/^([ \t]*)([-+=])/gm, "$1\\$2")
    .replace(/^([ \t]*\d+)([.)])/gm, "$1\\$2");
const quoted = (value) => literal(value).replace(/^/gm, "> ");
const bullet = (value) => `- ${literal(value).split("\n").join("\n  ")}`;
const title = (question) => literal(oneLine(question, TITLE_CHARACTERS));
const conversation = (party) => (party?.purpose?.trim() ? literal(oneLine(party.purpose)) : "이름 없는 대화");

// The heading holds one short line. Anything it cannot show follows in full.
function heading(item) {
  const { question } = item.asked;
  return [`### ${title(question)}`, ...(oneLine(question, TITLE_CHARACTERS) === question.trim() ? [] : [quoted(question)])];
}
function waited(raisedAt, preparedOn) {
  const since = day(raisedAt),
    days = Math.round((Date.parse(preparedOn) - Date.parse(since)) / 86400000);
  return `${since}부터 기다리는 중${days > 0 ? ` (${preparedOn}까지 ${days}일)` : ""}`;
}
function waitingWork(items) {
  const lines = items
    .filter((item) => item.status === "found")
    .map(
      (item) =>
        `${bullet(item.task)} — ${humanTodoStatus[item.todoStatus] ?? "상태 미확인"}${item.mayBeOlder ? " (이 대화의 작업 기록 일부를 읽지 못해 예전 상태일 수 있습니다)" : ""}`,
    );
  const count = (statuses, text) => {
    const number = items.filter((item) => statuses.includes(item.status)).length;
    if (number) lines.push(`- ${text} ${number}개`);
  };
  count(["conflict"], "기록이 갈려 지금 상태를 정하지 못한 일");
  count(["not-found"], "기록에서 찾지 못한 일");
  count(["unreadable"], "기록을 읽지 못한 일");
  return lines;
}
// How a record was made is said only where nobody verified the conversation.
const ROUTES = { explicit: "세션을 직접 지정해 기록함", "project-default": "기본 세션으로 기록함" };
const madeBy = (record) =>
  [recordedTime(record.recordedAt), `${conversation(record.recordedBy)}에서 기록함`, ROUTES[record.sessionRoute]].filter(Boolean).join(", ");
const raiser = (item) => `질문한 대화: ${conversation(item.raisedBy)}${ROUTES[item.raisedThrough] ? ` (${ROUTES[item.raisedThrough]})` : ""}`;
// One record as a person reads it, also when it is only one end of a chain that split.
function outcome(record) {
  if (record.kind === "answered")
    return [
      `사용자의 답 (${madeBy(record)})`,
      // A text block shows every character as it was given: list numbers, signs
      // and line breaks in an answer are not taken for formatting.
      fencedText(record.userWords.replace(/\r\n?/g, "\n")),
      ...(record.recorderNote ? [`기록한 대화의 메모 (사용자의 말이 아닙니다)\n\n${quoted(record.recorderNote)}`] : []),
    ];
  if (record.kind === "coordinator-answered")
    return [
      `사용자의 답이 아닙니다. 질문을 모으는 대화가 정했습니다 (${madeBy(record)}).`,
      `정한 내용\n\n${quoted(record.answer)}`,
      `이유\n\n${quoted(record.reason)}`,
    ];
  if (record.kind === "withdrawn") return [`답을 받기 전에 거둬들였습니다 (${madeBy(record)}).`, `이유\n\n${quoted(record.reason)}`];
  if (record.kind === "presented") return [`사용자에게 물었습니다 (${madeBy(record)}).`];
  return [`답을 기다리는 일을 고쳤습니다 (${madeBy(record)}).`];
}
const replacing = (item) => (item.replacedBy ?? []).map((later) => `다음 질문으로 바뀌었습니다: ${named(later)}`);
const named = ({ question, leftOut }) => (leftOut ? "이 문서에 싣지 않은 질문" : question ? title(question) : "읽지 못한 질문");
const stateWords = (item) =>
  item.state === "conflict" ? "기록이 두 갈래로 갈림" : item.state === "presented" ? `${day(item.stateSince)}에 사용자에게 물음` : "아직 사용자에게 묻지 않음";
function openQuestion(item, preparedOn) {
  const { asked } = item,
    list = (label, lines) => (lines.length ? [`${label}\n\n${lines.join("\n")}`] : []);
  return [
    ...heading(item),
    `${raiser(item)}${item.to ? ` · 질문을 모으는 대화: ${conversation(item.to)}` : ""}`,
    `${waited(item.raisedAt, preparedOn)} · ${stateWords(item)}`,
    asked.decisionClass === "protected" ? "보호된 결정입니다. 질문한 대화에서 직접 답해 주세요. 다른 대화가 전해 준 답은 쓰지 않습니다." : "일반 결정입니다.",
    ...(item.supersedes ? [`이전 질문을 다시 묻습니다: ${named(item.supersedes)}`] : []),
    ...(item.state === "conflict"
      ? [
          "두 곳에서 따로 기록한 내용이 합쳐져 어느 쪽이 맞는지 알 수 없습니다. 아래에 모두 적었고 하나를 고르지 않았습니다. 새 질문으로 다시 물으면 정리됩니다.",
          ...item.ends.flatMap(outcome),
        ]
      : []),
    ...(asked.whyNow ? [`지금 묻는 이유\n\n${quoted(asked.whyNow)}`] : []),
    ...list(
      "고를 수 있는 것",
      (asked.options ?? []).map((option) => bullet(option.name + (option.description ? ` — ${option.description}` : ""))),
    ),
    ...(asked.recommendation ? [`질문한 대화의 추천 (참고용이며 정해진 것이 아닙니다)\n\n${quoted(asked.recommendation)}`] : []),
    ...list("답을 기다리는 일", waitingWork(item.waitingWork)),
    ...list("답이 없어도 계속하는 일", (asked.canContinue ?? []).map(bullet)),
  ].join("\n\n");
}
function closedQuestion(item) {
  if (!item.asked) return ["### 읽지 못한 이전 질문", ...replacing(item)].join("\n\n");
  const replaced = item.state === "replaced";
  return [
    ...heading(item),
    ...replacing(item),
    ...(replaced && item.recordedState === "conflict"
      ? ["바뀌기 전에 기록이 두 갈래로 갈려 어느 쪽이 맞는지 정하지 못했습니다. 아래에 모두 적었습니다."]
      : replaced && item.ends.length
        ? ["아래는 바뀌기 전의 기록이며 지금의 답이 아닙니다."]
        : []),
    ...item.ends.flatMap(outcome),
    ...(item.asked.decisionClass === "protected"
      ? ["보호된 결정입니다. 이 기록만으로 정해지는 것은 없습니다. 결정은 그것을 적용하는 대화에서 정해진 절차로 따로 합니다."]
      : ["일반 결정입니다."]),
    `${raiser(item)} · ${day(item.raisedAt)}에 기록함`,
  ].join("\n\n");
}

// The two parts of the page Lode keeps current. Each begins with its own heading.
export function renderQuestionRegions(questions) {
  const { open = [], closed = [], unreadRequests: damaged = 0, folderUnread = false, notChosen = { open: 0, closed: 0 }, preparedOn } = questions ?? {};
  let left = PAGE_BYTES;
  const fitting = (items, render) =>
    items.flatMap((item) => {
      const text = render(item),
        bytes = Buffer.byteLength(text);
      if (bytes > left) return [];
      left -= bytes;
      return [{ item, text }];
    });
  const omitted = (items, shown) =>
    items.length > shown.length ? [`길어서 여기에 싣지 못한 질문이 ${items.length - shown.length}개 더 있습니다. 대화에서 Lode에 물으면 볼 수 있습니다.`] : [];
  const outsideList = (count) =>
    count ? [`이 연결에서 고른 할 일의 질문만 싣습니다. 싣지 않은 질문이 ${count}개 있으며, 대화에서 Lode에 물으면 볼 수 있습니다.`] : [];
  const waiting = fitting(open, (item) => openQuestion(item, preparedOn)),
    done = fitting(closed, closedQuestion);
  const section = (name, state) => {
    const texts = done.filter(({ item }) => item.state === state).map(({ text }) => text);
    return texts.length ? [`## ${name}`, ...texts] : [];
  };
  const finished = [
    ...section("사용자가 답한 질문", "answered"),
    ...section("사용자 대신 대화가 정한 질문", "coordinator-answered"),
    ...section("거둬들인 질문", "withdrawn"),
    ...section("새 질문으로 바뀐 질문", "replaced"),
  ];
  return {
    waiting: [
      "## 답을 기다리는 질문",
      ...(open.length ? [`${preparedOn}(UTC)에 준비한 내용입니다. 그 뒤에 한 답은 다음에 문서를 갱신할 때 들어갑니다.`] : []),
      ...waiting.map(({ text }) => text),
      ...omitted(open, waiting),
      ...outsideList(notChosen.open),
      ...(folderUnread ? ["질문 기록을 읽지 못했습니다. 기다리는 질문이 없다는 뜻이 아닙니다."] : []),
      ...(damaged ? [`읽지 못한 질문 기록이 ${damaged}개 있습니다. 그 내용은 이 문서에 없습니다.`] : []),
      ...(open.length || damaged || folderUnread || notChosen.open ? [] : ["지금은 없습니다."]),
    ].join("\n\n"),
    finished: [
      ...(finished.length ? finished : ["## 사용자가 답한 질문", ...(closed.length || notChosen.closed ? [] : ["아직 없습니다."])]),
      ...omitted(closed, done),
      ...outsideList(notChosen.closed),
    ].join("\n\n"),
  };
}

// Identities, digests and codes for the 근거 document. The records in the
// Project folder stay the source; the user's exact words are in them.
export function renderQuestionEvidence(questions) {
  const { open = [], closed = [], unreadable = [] } = questions ?? {},
    all = [...open, ...closed];
  let left = EVIDENCE_BYTES;
  const blocks = [];
  for (const item of all) {
    const text = [
      item.asked ? `### ${title(item.asked.question)}` : "### 읽지 못한 이전 질문",
      [
        `질문 기록: ${item.requestId}${item.requestDigest ? ` · ${item.requestDigest}` : ""}`,
        `상태: ${item.state}${item.stateSince ? ` · ${item.stateSince}` : ""}${item.state === "replaced" && item.recordedState ? ` · 바뀌기 전 ${item.recordedState}` : ""}`,
        ...(item.asked
          ? [
              `마지막 기록: ${item.chainEnd ?? "갈라짐"} · 기록 ${item.records}개`,
              `구분: ${item.asked.decisionClass}`,
              `질문한 세션: ${item.raisedBy.sessionId} · ${item.raisedAt} · ${item.raisedThrough}`,
            ]
          : []),
        ...(item.replacedBy ?? []).map((later) => `바꾼 질문 기록: ${later.requestId} · ${later.recordedAt}`),
        ...(item.to ? [`질문을 모으는 세션: ${item.to.sessionId}`] : []),
        ...(item.supersedes ? [`다시 묻는 이전 질문: ${item.supersedes.requestId}`] : []),
        ...item.ends.map(
          (record) =>
            `끝 기록: ${record.recordId} · ${record.kind ?? "request"} · ${record.recordedBy.sessionId} · ${record.recordedAt} · ${record.sessionRoute} · ${record.source}`,
        ),
        ...item.waitingWork.map(
          (work) =>
            `기다리는 작업: ${work.sessionId} / ${work.todoId} · ${work.todoStatus ?? work.status}${work.mayBeOlder ? " · mayBeOlder" : ""}${work.reasonCode ? ` · ${work.reasonCode}` : ""}`,
        ),
      ]
        .map((value) => `- ${value}`)
        .join("\n"),
    ].join("\n\n");
    left -= Buffer.byteLength(text);
    if (left < 0) break;
    blocks.push(text);
  }
  return [
    "## 질문 기록",
    "대화가 남긴 기록이며 승인이나 실행 허가가 아닙니다. 사용자의 말은 기록한 대화가 옮긴 것으로, Lode가 말한 사람을 확인한 것은 아닙니다. 정확한 글은 프로젝트의 원기록에 있습니다.",
    ...(all.length ? blocks : ["읽은 질문 기록이 없습니다."]),
    ...(all.length > blocks.length ? [`여기에 싣지 않은 질문 기록: ${all.length - blocks.length}개`] : []),
    ...(unreadable.length
      ? [
          `## 읽지 못한 기록\n\n${unreadable
            .slice(0, 100)
            .map((entry) => `- ${readableText(entry.path)} · ${entry.reasonCode}`)
            .join("\n")}${unreadable.length > 100 ? `\n- 그 밖에 ${unreadable.length - 100}개` : ""}`,
        ]
      : []),
  ].join("\n\n");
}
