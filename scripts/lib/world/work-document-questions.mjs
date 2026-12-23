import { listUserDecisionFolders, readUserDecisionChain, USER_DECISION_FOLDER } from "../storage/user-decision-record.mjs";
import { formatForVerifiedOwner } from "../storage/project-storage-format.mjs";
import { fencedText, humanTodoStatus, oneLine, readableText, readDocumentSession, readRecordedTodo, recordedTime } from "./work-document-source.mjs";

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

// Every stored request of the Project as the page needs it, or null when there is
// none. `preparedOn` (a UTC day) is part of the result only while a question is
// open: the page then says how long it had waited on that day, so an unchanged
// Project prepares the same documents again unless a question still waits.
export function readDocumentQuestions({ root, storage, projectId, preparedOn }) {
  const directory = formatForVerifiedOwner(storage).directory,
    { requestIds, unreadable: foreign, checkedFolder } = listUserDecisionFolders({ root, directory });
  const chains = requestIds.map((requestId) => readUserDecisionChain({ root, directory, projectId, requestId, checkedFolder })),
    readable = chains.filter((chain) => chain.status === "readable"),
    damaged = chains.filter((chain) => chain.status === "unreadable");
  const folderUnread = foreign.some((entry) => entry.path === `${directory}/${USER_DECISION_FOLDER}`);
  if (!readable.length && !damaged.length && !folderUnread) return null;

  const sessions = new Map(),
    todos = new Map();
  const session = (sessionId) => {
    if (!sessions.has(sessionId)) sessions.set(sessionId, readDocumentSession({ root, storage, sessionId }));
    return sessions.get(sessionId);
  };
  const party = (sessionId) => (sessionId ? { sessionId, purpose: session(sessionId).purpose } : null);
  const work = ({ sessionId, todoId }) => {
    const key = `${sessionId}/${todoId}`;
    if (!todos.has(key)) todos.set(key, { sessionId, todoId, ...readRecordedTodo(session(sessionId), todoId) });
    return todos.get(key);
  };
  const questionOf = new Map(readable.map(({ requestId, request }) => [requestId, request.content.question]));
  const items = readable.map(({ requestId, request, revisions, state, closed, stateSince, chainEnd }) => {
    const { waitingWork: first = [], to = null, supersedes = null, ...asked } = request.content;
    const waiting = revisions.findLast((revision) => revision.content.kind === "waiting-work")?.content.waitingWork ?? first;
    const closing = closed ? revisions.findLast((revision) => revision.content.kind === state) : null;
    return {
      requestId,
      requestDigest: request.requestDigest,
      chainEnd,
      records: revisions.length + 1,
      raisedAt: request.recordedAt,
      raisedBy: party(request.sessionId),
      to: party(to),
      asked,
      supersedes: supersedes && { requestId: supersedes, question: questionOf.get(supersedes) ?? null },
      state,
      closed,
      stateSince,
      // What waits on an answer matters until there is one.
      waitingWork: closed ? [] : waiting.map(work),
      closing: closing && { ...closing.content, source: closing.source, recordedAt: closing.recordedAt, recordedBy: party(closing.sessionId) },
    };
  });
  const oldest = (field) => (a, b) => Date.parse(a[field]) - Date.parse(b[field]) || (a.requestId < b.requestId ? -1 : 1);
  const open = items.filter((item) => !item.closed).sort(oldest("raisedAt"));
  return {
    ...(open.length ? { preparedOn } : {}),
    open,
    closed: items
      .filter((item) => item.closed)
      .sort(oldest("stateSince"))
      .reverse(),
    folderUnread,
    unreadable: [...damaged, ...foreign].map(({ requestId, path, reasonCode }) => ({ requestId, path, reasonCode })),
  };
}

const quoted = (value) => readableText(value).replace(/^/gm, "> ");
const bullet = (value) => `- ${readableText(value).split("\n").join("\n  ")}`;
const title = (question) => readableText(oneLine(question, TITLE_CHARACTERS));
const conversation = (party) => (party?.purpose?.trim() ? readableText(oneLine(party.purpose)) : "이름 없는 대화");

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
  const lines = items.filter((item) => item.status === "found").map((item) => `${bullet(item.task)} — ${humanTodoStatus[item.todoStatus] ?? "상태 미확인"}`);
  const count = (statuses, text) => {
    const number = items.filter((item) => statuses.includes(item.status)).length;
    if (number) lines.push(`- ${text} ${number}개`);
  };
  count(["conflict"], "기록이 갈려 지금 상태를 정하지 못한 일");
  count(["not-found"], "기록에서 찾지 못한 일");
  count(["unreadable"], "기록을 읽지 못한 일");
  return lines;
}
function openQuestion(item, preparedOn) {
  const { asked } = item,
    list = (label, lines) => (lines.length ? [`${label}\n\n${lines.join("\n")}`] : []);
  return [
    ...heading(item),
    `질문한 대화: ${conversation(item.raisedBy)}${item.to ? ` · 질문을 모으는 대화: ${conversation(item.to)}` : ""}`,
    `${waited(item.raisedAt, preparedOn)} · ${item.state === "presented" ? `${day(item.stateSince)}에 사용자에게 물음` : "아직 사용자에게 묻지 않음"}`,
    ...(asked.decisionClass === "protected" ? ["이 질문의 답은 질문한 대화에서 직접 해 주세요. 다른 대화가 대신 전할 수 없습니다."] : []),
    ...(item.supersedes ? [`이전 질문을 다시 묻습니다${item.supersedes.question ? `: ${title(item.supersedes.question)}` : "."}`] : []),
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
const askedBy = (item) => `질문한 대화: ${conversation(item.raisedBy)} · ${day(item.raisedAt)}에 물음`;
function closedQuestion(item) {
  const { closing } = item,
    at = recordedTime(closing.recordedAt),
    by = conversation(closing.recordedBy);
  if (item.state === "answered")
    return [
      ...heading(item),
      // A text block shows every character as it was given: list numbers, signs
      // and line breaks in an answer are not taken for formatting.
      `사용자의 답 (${at}, ${by}에서 옮겨 적음)`,
      fencedText(closing.userWords.replace(/\r\n?/g, "\n")),
      ...(closing.recorderNote ? [`옮겨 적은 대화의 메모 (사용자의 말이 아닙니다)\n\n${quoted(closing.recorderNote)}`] : []),
      askedBy(item),
    ].join("\n\n");
  if (item.state === "coordinator-answered")
    return [
      ...heading(item),
      `사용자의 답이 아닙니다. 질문을 모으는 대화가 정했습니다 (${at}, ${by}).`,
      `정한 내용\n\n${quoted(closing.answer)}`,
      `이유\n\n${quoted(closing.reason)}`,
      askedBy(item),
    ].join("\n\n");
  return [...heading(item), `답을 받기 전에 거둬들였습니다 (${at}, ${by}).`, `이유\n\n${quoted(closing.reason)}`, askedBy(item)].join("\n\n");
}

// The two parts of the page Lode keeps current. Each begins with its own heading.
export function renderQuestionRegions(questions) {
  const { open = [], closed = [], unreadable = [], folderUnread = false, preparedOn } = questions ?? {};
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
  const waiting = fitting(open, (item) => openQuestion(item, preparedOn)),
    done = fitting(closed, closedQuestion);
  const damaged = unreadable.filter((entry) => entry.requestId).length;
  const section = (name, state) => {
    const texts = done.filter(({ item }) => item.state === state).map(({ text }) => text);
    return texts.length ? [`## ${name}`, ...texts] : [];
  };
  const finished = [
    ...section("사용자가 답한 질문", "answered"),
    ...section("사용자 대신 대화가 정한 질문", "coordinator-answered"),
    ...section("거둬들인 질문", "withdrawn"),
  ];
  return {
    waiting: [
      "## 답을 기다리는 질문",
      ...(open.length ? [`${preparedOn}(UTC)에 준비한 내용입니다. 그 뒤에 한 답은 다음에 문서를 갱신할 때 들어갑니다.`] : []),
      ...waiting.map(({ text }) => text),
      ...omitted(open, waiting),
      ...(folderUnread ? ["질문 기록을 읽지 못했습니다. 기다리는 질문이 없다는 뜻이 아닙니다."] : []),
      ...(damaged ? [`읽지 못한 질문 기록이 ${damaged}개 있습니다. 그 내용은 이 문서에 없습니다.`] : []),
      ...(open.length || damaged || folderUnread ? [] : ["지금은 없습니다."]),
    ].join("\n\n"),
    finished: [...(finished.length ? finished : ["## 사용자가 답한 질문", ...(closed.length ? [] : ["아직 없습니다."])]), ...omitted(closed, done)].join(
      "\n\n",
    ),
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
      `### ${title(item.asked.question)}`,
      [
        `질문 기록: ${item.requestId} · ${item.requestDigest}`,
        `마지막 기록: ${item.chainEnd} · 기록 ${item.records}개`,
        `상태: ${item.state} · ${item.stateSince}`,
        `구분: ${item.asked.decisionClass}`,
        `질문한 세션: ${item.raisedBy.sessionId} · ${item.raisedAt}`,
        ...(item.to ? [`질문을 모으는 세션: ${item.to.sessionId}`] : []),
        ...(item.supersedes ? [`다시 묻는 이전 질문: ${item.supersedes.requestId}`] : []),
        ...(item.closing ? [`닫은 세션: ${item.closing.recordedBy.sessionId} · ${item.closing.recordedAt}`, `출처 표시: ${item.closing.source}`] : []),
        ...item.waitingWork.map(
          (work) => `기다리는 작업: ${work.sessionId} / ${work.todoId} · ${work.todoStatus ?? work.status}${work.reasonCode ? ` · ${work.reasonCode}` : ""}`,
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
