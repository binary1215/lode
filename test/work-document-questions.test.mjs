import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { createLodeSession, withSessionRoute } from "../scripts/lib/session/session-routing.mjs";
import { raiseUserDecisionRequest, readUserDecisionRequests, reviseUserDecisionRequest } from "../scripts/lib/session/user-decision-requests.mjs";
import { projectDocumentStore } from "../scripts/lib/world/work-document-store.mjs";
import { configureWorkDocuments } from "../scripts/lib/world/work-document-publication.mjs";
import { prepareProjectDocuments, publishProjectDocuments } from "../scripts/lib/world/project-document-publication.mjs";
import { readDocumentQuestions, renderQuestionEvidence, renderQuestionRegions } from "../scripts/lib/world/work-document-questions.mjs";
import { CHAINS, chainProject } from "./helpers/user-decision-chains.mjs";
import { fixture } from "./helpers/session-work-linkage-fixture.mjs";

const PRODUCT = "Lode/project";
const PAGE = `${PRODUCT}/질문과 답.md`;
const EVIDENCE = `${PRODUCT}/근거/질문과 답 근거.md`;

function project(t) {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-20T09:00:00Z") });
  const f = fixture(t, "로그인 화면 만들기"),
    vault = path.join(f.base, "vault"),
    member = f.session.sessionId,
    lead = createLodeSession({ root: f.root, purpose: "전체 일정 조율" }).sessionId;
  fs.mkdirSync(vault);
  configureWorkDocuments({
    root: f.root,
    sessionId: member,
    targets: [{ id: "vault", kind: "obsidian", vaultRoot: vault, automatic: false, todoIds: [], projectDocuments: true }],
  });
  const as = (sessionId, run) => withSessionRoute(f.root, sessionId, run),
    store = projectDocumentStore({ root: f.root, sessionId: member });
  const publishPrepared = async (prepared) => {
    for (let call = 0; call < 20; call++) {
      const result = await publishProjectDocuments({ root: f.root, sessionId: member, projectionId: prepared.projectionId, targetIds: ["vault"] });
      if (result.status !== "continuation-required") return result;
    }
    assert.fail("The publication made no terminal progress.");
  };
  const prepare = (options = {}) => prepareProjectDocuments({ root: f.root, sessionId: member, ...options });
  return {
    ...f,
    vault,
    member,
    lead,
    store,
    prepare,
    publishPrepared,
    at: (time) => t.mock.timers.setTime(Date.parse(time)),
    raise: (input, sessionId = member) => as(sessionId, () => raiseUserDecisionRequest({ root: f.root, input })).request,
    revise: (sessionId, request, kind, input = {}) =>
      as(sessionId, () => reviseUserDecisionRequest({ root: f.root, requestId: request.requestId, follows: request.chainEnd, kind, input })).request,
    questions: () =>
      readDocumentQuestions({ root: store.caller.root, storage: store.caller.storage, projectId: store.caller.projectId, preparedOn: "2026-12-23" }),
    async publish() {
      const prepared = await prepare(),
        result = await publishPrepared(prepared);
      assert.equal(result.status, "published", JSON.stringify(result));
      return { prepared, destination: result.destinations[0] };
    },
    read: (relative) => fs.readFileSync(path.join(vault, ...relative.split("/")), "utf8"),
  };
}
const vaultFiles = (vault) =>
  Object.fromEntries(
    fs
      .readdirSync(vault, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => path.join(entry.parentPath, entry.name))
      .sort()
      .map((file) => [path.relative(vault, file).split(path.sep).join("/"), fs.readFileSync(file, "utf8")]),
  );
const order = (text, ...parts) => {
  const places = parts.map((part) => text.indexOf(part));
  assert.ok(!places.includes(-1), `every part is there: ${parts[places.indexOf(-1)]}`);
  assert.deepEqual(
    places,
    [...places].sort((a, b) => a - b),
    "in this order",
  );
};

test("the page: what waits first, then the user's words, a conversation's own decision and a withdrawal", async (t) => {
  const f = project(t);
  f.save({
    todos: [
      {
        todoId: "todo-screen",
        task: "로그인 화면 문구 정하기",
        status: "waiting",
        reason: "답이 필요함",
        nextAction: "답을 받아 반영",
        origin: "user-directed",
      },
    ],
  });
  const later = f.raise({ question: "모바일 화면도 이번에 하나요?" }, f.lead);
  const words = "  3. 이메일로 해 주세요\r\n5. 단, %%금요일은%% 빼고 ==꼭== ```끝```  ";
  const answered = f.raise({ question: "어떤 계정으로 로그인하나요?", to: f.lead });
  f.revise(f.lead, answered, "answered", { userWords: words, recorderNote: "이메일 계정으로 이해했습니다" });
  const decided = f.raise({ question: "글꼴은 무엇으로 하나요?", to: f.lead });
  f.revise(f.lead, decided, "coordinator-answered", { answer: "기본 글꼴", reason: "월요일에 이미 정한 내용" });
  const withdrawn = f.raise({ question: "로그를 남기나요?" });
  f.revise(f.member, withdrawn, "withdrawn", { reason: "코드에 이미 답이 있음" });
  f.at("2026-12-21T09:00:00Z");
  const asked = f.raise({
    question: "틀린 비밀번호를 몇 번까지\n허용하나요?",
    whyNow: "화면 문구가 달라집니다",
    options: [{ name: "세 번", description: "더 엄격함" }, { name: "다섯 번" }],
    recommendation: "다섯 번",
    canContinue: ["버튼 모양 다듬기"],
    waitingWork: [{ todoId: "todo-screen" }, { todoId: "todo-unknown" }],
    decisionClass: "protected",
    to: f.lead,
  });
  f.revise(f.lead, asked, "presented");
  f.at("2026-12-23T09:00:00Z");
  await f.publish();

  const page = f.read(PAGE);
  order(
    page,
    "# 질문과 답",
    "## 답을 기다리는 질문",
    "모바일 화면도 이번에 하나요?",
    "틀린 비밀번호를 몇 번까지 허용하나요?",
    "## 사용자가 답한 질문",
    "어떤 계정으로 로그인하나요?",
    "## 사용자 대신 대화가 정한 질문",
    "글꼴은 무엇으로 하나요?",
    "## 거둬들인 질문",
    "로그를 남기나요?",
  );
  for (const part of [
    "> 틀린 비밀번호를 몇 번까지\n> 허용하나요?",
    "질문한 대화: 로그인 화면 만들기 (세션을 직접 지정해 기록함) · 질문을 모으는 대화: 전체 일정 조율",
    "2026-12-21부터 기다리는 중 (2026-12-23까지 2일) · 2026-12-21에 사용자에게 물음",
    "2026-12-20부터 기다리는 중 (2026-12-23까지 3일) · 아직 사용자에게 묻지 않음",
    "보호된 결정입니다. 질문한 대화에서 직접 답해 주세요.",
    "- 세 번 — 더 엄격함\n- 다섯 번",
    "참고용이며 정해진 것이 아닙니다)\n\n> 다섯 번",
    "- 로그인 화면 문구 정하기 — 기다리는 중\n- 기록에서 찾지 못한 일 1개",
    "답이 없어도 계속하는 일\n\n- 버튼 모양 다듬기",
    // Every character of the answer, in a block that nothing in it can close.
    "````text\n" + words.replace("\r\n", "\n") + "\n````",
    "사용자의 말이 아닙니다)\n\n> 이메일 계정으로 이해했습니다",
    "사용자의 답이 아닙니다. 질문을 모으는 대화가 정했습니다 (2026-12-20 09:00 UTC, 전체 일정 조율에서 기록함, 세션을 직접 지정해 기록함).",
    "이유\n\n> 월요일에 이미 정한 내용",
    "이유\n\n> 코드에 이미 답이 있음",
  ])
    assert.ok(page.includes(part), part);
  assert.equal(later.state, "open");

  // A person's page: no identity, digest, code or management line.
  assert.doesNotMatch(page, /user-decision|session-|todo-|[a-f0-9]{16}|관리 정보|protected|coordinator|presented|USER_DECISION/);
  const evidence = f.read(EVIDENCE);
  for (const part of ["관리 정보", asked.requestId, answered.requestId, f.lead, "todo-unknown", "user-words-conveyed-by-recording-conversation"])
    assert.ok(evidence.includes(part), part);
  assert.ok(!evidence.includes("금요일"), "the words stay in the records and on the page");
  assert.match(f.read(`${PRODUCT}/project.md`), /- \[질문과 답\]\([^)]+\) — 사용자에게 묻는 질문과 받은 답/);
  for (const [file, text] of Object.entries(vaultFiles(f.vault)))
    for (const [, link] of text.matchAll(/\]\(([^)]+\.md)\)/g))
      assert.ok(fs.existsSync(path.resolve(f.vault, path.dirname(file), decodeURIComponent(link))), `${file} -> ${link}`);
});

test("nothing a person or a conversation wrote is taken for formatting", async (t) => {
  const f = project(t);
  const words =
    " \t# 제목 아님\r\n- [ ] 할 일\r\n[[링크]] ![[그림]] %%숨김%% ==표시== $x$ ^이름\r\n```\n<b>굵게</b>\n~~~\n````끝\n1) 하나\n3) 셋\n---\ncafe\u0301 \u{1F44D}  \t";
  const text = "%%숨김%% 다음\n===\n3. 셋\n7) 일곱\n- [ ] 칸\n$x$ ~~지움~~ ^이름 %%%";
  const request = f.raise({ question: text, whyNow: text, options: [{ name: "%%가%%" }], recommendation: text, canContinue: [text] });
  await f.publish();
  const open = f.read(PAGE);
  for (const active of [/%%/, /==/, /~~/, /(?<!\\)[$^]/, /^[> ]*\d+[.)]/m, /^[> ]*[-=]{3}\s*$/m, /(?<!\\)\[ \]/]) {
    const body = open.slice(0, open.indexOf("상위: "));
    assert.doesNotMatch(body, active);
  }
  assert.ok(open.includes("> \\%\\%숨김\\%\\% 다음\n> \\=\\=\\=\n> 3\\. 셋\n> 7\\) 일곱\n> \\- \\[ \\] 칸"), "the text is still there");
  f.revise(f.member, request, "answered", { userWords: words });
  await f.publish();
  const [, fence, shown] = f.read(PAGE).match(/(?:^|\n)(`{3,})text\n([\s\S]*?)\n\1\n/);
  assert.equal(shown, words.replaceAll("\r\n", "\n"), "every character of the answer, in one block");
  assert.equal(fence, "`````");
});

test("a Project without questions prepares and publishes as before; the first question adds one page, its evidence and one line", async (t) => {
  const f = project(t);
  const { prepared, destination } = await f.publish(),
    before = vaultFiles(f.vault);
  assert.deepEqual(
    Object.keys(before).filter((file) => file.includes("질문")),
    [],
  );
  assert.equal(f.questions(), null);
  const record = f.store.read("prepared", `${prepared.projectionId}.json`);
  assert.deepEqual(Object.keys(record).sort(), ["basisId", "kind", "layoutVersion", "nodeCount", "projectId", "projectionId", "selectionDigest"]);
  f.at("2026-12-25T09:00:00Z");
  assert.equal((await f.prepare()).projectionId, prepared.projectionId, "the day changes nothing");

  const request = f.raise({ question: "배포할까요?" });
  const first = await f.publish(),
    after = vaultFiles(f.vault);
  assert.equal(first.destination.documents, destination.documents + 1);
  assert.deepEqual(
    Object.keys(after).filter((file) => after[file] !== before[file]),
    [`${PRODUCT}/project.md`, EVIDENCE, PAGE].sort(),
  );
  // An answer changes the page and its evidence only.
  f.revise(f.member, request, "answered", { userWords: "네" });
  await f.publish();
  const done = vaultFiles(f.vault);
  assert.deepEqual(
    Object.keys(done).filter((file) => done[file] !== after[file]),
    [EVIDENCE, PAGE].sort(),
  );
  assert.match(done[PAGE], /## 답을 기다리는 질문\n\n지금은 없습니다\./);
  // With nothing open the day does not matter again.
  const closed = await f.prepare();
  f.at("2026-12-28T09:00:00Z");
  assert.equal((await f.prepare()).projectionId, closed.projectionId);
});

test("a prepared publication keeps its day, and is refused once a question or a waiting to-do changed", async (t) => {
  const f = project(t),
    todo = { todoId: "todo-a", task: "연결하기", status: "waiting", reason: "답이 필요함", nextAction: "묻기", origin: "user-directed" },
    saved = f.save({ todos: [todo] }),
    request = f.raise({ question: "어느 서버인가요?", waitingWork: [{ todoId: "todo-a" }] });
  const prepared = await f.prepare();
  f.at("2026-12-21T00:10:00Z");
  assert.equal((await f.publishPrepared(prepared)).status, "published", "midnight does not make it stale");
  assert.ok(f.read(PAGE).includes("2026-12-20부터 기다리는 중 · 아직"));
  assert.notEqual((await f.prepare()).projectionId, prepared.projectionId, "a new day counts again");

  const stale = await f.prepare();
  f.save({
    todos: [
      {
        ...todo,
        status: "completed",
        reason: undefined,
        nextAction: undefined,
        prior: { evidenceId: saved.evidence.evidenceId, evidenceDigest: saved.evidence.evidenceDigest },
      },
    ],
  });
  assert.equal((await f.publishPrepared(stale)).destinations[0].reasonCode, "PROJECT_DOCUMENT_SOURCE_CHANGED");
  await f.publish();
  assert.ok(f.read(PAGE).includes("- 연결하기 — 완료"));
  const again = await f.prepare();
  f.revise(f.member, request, "presented");
  assert.equal((await f.publishPrepared(again)).destinations[0].reasonCode, "PROJECT_DOCUMENT_SOURCE_CHANGED");
});

test("a person's note on the page stays while the lists are updated", async (t) => {
  const f = project(t),
    request = f.raise({ question: "어느 서버인가요?" });
  await f.publish();
  const file = path.join(f.vault, ...PAGE.split("/"));
  fs.appendFileSync(file, "\n내 메모: 회의에서 이야기하기\n");
  f.revise(f.member, request, "answered", { userWords: "첫 번째 서버" });
  const { destination } = await f.publish(),
    page = f.read(PAGE);
  assert.ok(page.includes("내 메모: 회의에서 이야기하기"));
  assert.ok(page.includes("```text\n첫 번째 서버\n```"));
  assert.ok(page.includes("지금은 없습니다."));
  assert.equal(destination.status, "current");
});

test("a damaged record is said on the page and named in the evidence; the others are published", async (t) => {
  const f = project(t),
    broken = f.raise({ question: "망가질 질문" });
  f.raise({ question: "온전한 질문" });
  fs.appendFileSync(path.join(f.root, ".lode/user-decisions", broken.requestId, "request.json"), "x");
  await f.publish();
  const page = f.read(PAGE);
  assert.ok(page.includes("온전한 질문"));
  assert.ok(page.includes("읽지 못한 질문 기록이 1개 있습니다."));
  assert.doesNotMatch(page, /user-decision|USER_DECISION/);
  assert.match(f.read(EVIDENCE), new RegExp(`${broken.requestId}.*USER\\\\?_DECISION`));
  // A question that replaced the unreadable one names it, and it no longer counts as one that is missing.
  f.raise({ question: "다시 묻는 질문", supersedes: broken.requestId });
  fs.writeFileSync(path.join(f.root, ".lode/user-decisions/notes.txt"), "mine");
  await f.publish();
  order(f.read(PAGE), "## 새 질문으로 바뀐 질문", "### 읽지 못한 이전 질문", "다음 질문으로 바뀌었습니다: 다시 묻는 질문");
  assert.doesNotMatch(f.read(PAGE), /읽지 못한 질문 기록이/);
  assert.match(f.read(EVIDENCE), /notes\.txt/);
  // Records that went away leave the page standing and empty, not stale.
  fs.rmSync(path.join(f.root, ".lode/user-decisions"), { recursive: true });
  await f.publish();
  assert.ok(!f.read(PAGE).includes("온전한 질문"));
  assert.match(f.read(PAGE), /지금은 없습니다\.[\s\S]*아직 없습니다\./);
});

for (const item of CHAINS)
  test(`shared case, on the page as the record reader has it: ${item.name}`, (t) => {
    const p = chainProject(t, item),
      caller = projectDocumentStore({ root: p.root, sessionId: p.raiser }).caller,
      read = () => readDocumentQuestions({ root: caller.root, storage: caller.storage, projectId: caller.projectId, preparedOn: "2026-12-23" }),
      page = read(),
      reader = readUserDecisionRequests({ root: p.root, includeClosed: true, limit: null }),
      entries = new Map([...page.open, ...page.closed].map((entry) => [entry.requestId, entry])),
      text = Object.values(renderQuestionRegions(page)).join("\n\n");
    const states = Object.values(item.expected);
    assert.equal(page.open.length, states.filter((one) => one.closed === false).length);
    assert.equal(page.unreadRequests, states.filter((one) => one.state === "unreadable").length);
    assert.equal(text.includes("읽지 못한 질문 기록이"), page.unreadRequests > 0);
    for (const [name, { state, closed, waitingWork, mayBeOlder, ends, replacedBy = [] }] of Object.entries(item.expected)) {
      const entry = entries.get(p.ids.get(name));
      if (state === "unreadable") {
        assert.equal(entry, undefined, "an unreadable request is counted, not shown");
        continue;
      }
      assert.deepEqual([entry.state, entry.closed], [state, closed], name);
      assert.deepEqual(
        entry.replacedBy.map((later) => later.requestId),
        replacedBy.map((later) => p.ids.get(later)),
      );
      if (ends) assert.deepEqual(entry.ends.map((end) => end.kind).sort(), [...ends].sort());
      if (waitingWork) {
        assert.deepEqual(
          entry.waitingWork.map((todo) => [todo.todoId, todo.status === "found" ? todo.todoStatus : todo.status]),
          Object.entries(waitingWork).map(([todo, status]) => [p.todoId(todo), status]),
        );
        const older = entry.waitingWork.filter((todo) => todo.mayBeOlder).map((todo) => todo.todoId);
        if (mayBeOlder) assert.deepEqual(older.sort(), mayBeOlder.map(p.todoId));
        assert.equal(
          text.includes("예전 상태일 수 있습니다"),
          entry.waitingWork.some((todo) => todo.mayBeOlder && todo.status === "found"),
        );
      }
      // Whatever the reader says of a request, the page says the same.
      const expected = reader.requests.find((one) => one.requestId === entry.requestId);
      if (!expected) continue;
      assert.deepEqual([entry.recordedState, entry.stateSince, entry.chainEnd], [expected.recordedState, expected.stateSince, expected.chainEnd]);
      if (!closed)
        assert.deepEqual(
          entry.waitingWork.map(({ sessionId, todoId, status, task = null, todoStatus = null, mayBeOlder = false }) => [
            sessionId,
            todoId,
            status,
            task,
            todoStatus,
            mayBeOlder,
          ]),
          expected.waitingWork.map((todo) => [todo.sessionId, todo.todoId, todo.status, todo.task, todo.todoStatus, todo.mayBeOlder]),
        );
    }
    // The record index changes nothing on the page.
    fs.rmSync(path.join(p.root, ".lode/graph-discovery"), { recursive: true, force: true });
    assert.deepEqual(renderQuestionRegions(read()), renderQuestionRegions(page));
  });

test("every to-do on the page comes from one reading, in whatever order the questions name them", (t) => {
  const f = project(t),
    todo = (todoId, more = {}) => ({ todoId, task: `Do ${todoId}`, status: "pending", nextAction: "Go", origin: "user-directed", ...more }),
    { evidence } = f.save({ todos: [todo("todo-a")] }),
    prior = { evidenceId: evidence.evidenceId, evidenceDigest: evidence.evidenceDigest },
    last = f.save({ todos: [todo("todo-a", { task: "Do it now", prior })] });
  f.save({ todos: [todo("todo-b")] });
  f.raise({ question: "First?", waitingWork: [{ todoId: "todo-b" }] });
  // Two questions of one instant would be ordered by their ids, which differ in every run.
  f.at("2026-12-20T10:00:00Z");
  f.raise({ question: "Second?", waitingWork: [{ todoId: "todo-b" }, { todoId: "todo-a" }] });
  // The record that holds the current to-do is damaged, and the record index cannot tell.
  const bytes = fs.readFileSync(last.file),
    times = fs.statSync(last.file);
  fs.writeFileSync(last.file, Buffer.concat([Buffer.from("x"), bytes.subarray(1)]));
  fs.utimesSync(last.file, times.atime, times.mtime);
  const withIndex = f.questions();
  assert.deepEqual(
    withIndex.open.map((item) => item.waitingWork.map((work) => [work.todoId, work.task, work.mayBeOlder])),
    [
      [["todo-b", "Do todo-b", true]],
      [
        ["todo-b", "Do todo-b", true],
        ["todo-a", "Do todo-a", true],
      ],
    ],
  );
  fs.rmSync(path.join(f.root, ".lode/graph-discovery"), { recursive: true });
  assert.deepEqual(withIndex, f.questions());
});

test("a split record shows both ends and picks none; a replaced question leads to the new one", (t) => {
  const texts = (name) => {
    const p = chainProject(
        t,
        CHAINS.find((item) => item.name === name),
      ),
      { caller } = projectDocumentStore({ root: p.root, sessionId: p.raiser }),
      page = readDocumentQuestions({ root: caller.root, storage: caller.storage, projectId: caller.projectId, preparedOn: "2026-12-23" });
    return { ...renderQuestionRegions(page), evidence: renderQuestionEvidence(page) };
  };
  const split = texts("two answers to a protected question in the raising Session");
  order(split.waiting, "### Question q", "기록이 두 갈래로 갈림", "하나를 고르지 않았습니다", "사용자의 답");
  assert.ok(split.waiting.includes("\nYes\n") && split.waiting.includes("\nNo\n"));
  assert.ok(!split.finished.includes("Question q"));
  const replaced = texts("an answered request replaced, and its replacement too");
  order(replaced.finished, "## 새 질문으로 바뀐 질문", "### Question next", "다음 질문으로 바뀌었습니다: Question last", "### Question q", "Once");
  assert.ok(!replaced.finished.includes("## 거둬들인 질문"));
  assert.match(replaced.evidence, /바뀌기 전 answered/);
  const twice = texts("two copies merged: replaced in both").finished;
  order(twice, "다음 질문으로 바뀌었습니다: Question next", "다음 질문으로 바뀌었습니다: Question again");
  for (const text of [split.waiting, replaced.finished, twice]) assert.doesNotMatch(text, /user-decision|session-|conflict|replaced|[a-f0-9]{24}/);
});

test("a page that would grow too long leaves whole questions out and says how many", () => {
  const item = (number) => ({
    requestId: `r${number}`,
    asked: { question: `질문 ${number}` },
    raisedBy: { purpose: "" },
    raisedAt: "2026-12-20T09:00:00Z",
    state: "answered",
    replacedBy: [],
    ends: [{ kind: "answered", userWords: "가".repeat(16000), recordedAt: "2026-12-20T09:00:00Z", recordedBy: { purpose: null } }],
  });
  const { finished } = renderQuestionRegions({ closed: Array.from({ length: 10 }, (_, number) => item(number)) });
  const shown = finished.split("가".repeat(16000)).length - 1;
  assert.ok(shown > 0 && shown < 10);
  assert.ok(finished.includes(`길어서 여기에 싣지 못한 질문이 ${10 - shown}개 더 있습니다.`));
  assert.ok(Buffer.byteLength(finished) < 300 * 1024);
  assert.ok(finished.includes("이름 없는 대화"));
});

test("a feature already named like the page keeps its name", async (t) => {
  const f = project(t);
  fs.writeFileSync(
    path.join(f.root, ".lode/context/product-model.json"),
    JSON.stringify({
      schemaVersion: 1,
      featureGroups: [],
      features: [{ key: "qa", name: "질문과 답", featureGroupKeys: [], capabilityKeys: [], governedBy: [] }],
    }),
  );
  await f.publish();
  assert.ok(vaultFiles(f.vault)[`${PRODUCT}/질문과 답/질문과 답.md`]);
  f.raise({ question: "어느 쪽인가요?" });
  await f.publish();
  assert.ok(f.read(PAGE).includes("어느 쪽인가요?"));
  assert.ok(vaultFiles(f.vault)[`${PRODUCT}/질문과 답/질문과 답.md`]);
});
