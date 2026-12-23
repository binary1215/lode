// Builds the cases of test/fixtures/user-decisions/chains.json in a synthetic
// Project, through Lode's own write functions, and applies their damage to the
// files. Every reader of the state is run over the same Project.
import fs from "node:fs";
import path from "node:path";
import { createLodeSession, withSessionRoute } from "../../scripts/lib/session/session-routing.mjs";
import { raiseUserDecisionRequest, readUserDecisionRequests, reviseUserDecisionRequest } from "../../scripts/lib/session/user-decision-requests.mjs";
import {
  createUserDecisionRequest,
  createUserDecisionRevision,
  readUserDecisionChain,
  userDecisionFile,
  userDecisionLink,
} from "../../scripts/lib/storage/user-decision-record.mjs";
import { exact, fixture, pluginRoot } from "./session-work-linkage-fixture.mjs";

export const CHAINS = JSON.parse(fs.readFileSync(path.join(pluginRoot, "test/fixtures/user-decisions/chains.json"), "utf8")).cases;

export function chainProject(t, { todos = {}, requests, steps = [], damage = [], then = [] }) {
  const f = fixture(t, "Raises the questions"),
    raiser = f.session.sessionId,
    coordinator = createLodeSession({ root: f.root, purpose: "Coordinates" }).sessionId,
    sessions = { raiser, coordinator },
    ids = new Map(),
    works = new Map(),
    todoId = (name) => `todo-${name}`;
  for (const [name, statuses] of Object.entries(todos)) {
    let prior = null;
    for (const entry of statuses) {
      const separate = entry.startsWith("+"),
        status = entry.replace("+", "");
      prior = f.save({
        summary: `${name}: ${entry}`,
        todos: [
          {
            todoId: todoId(name),
            task: `Task ${name}`,
            status,
            origin: "user-directed",
            ...(["pending", "partial", "waiting"].includes(status) ? { nextAction: "Go on" } : {}),
            ...(["waiting", "cancelled"].includes(status) ? { reason: "An answer" } : {}),
            ...(prior && !separate ? { prior: exact(prior) } : {}),
          },
        ],
      });
      works.set(name, prior.file);
    }
  }
  const named = (input) => ({
    ...input,
    ...(input.waitingWork ? { waitingWork: input.waitingWork.map((name) => ({ todoId: todoId(name) })) } : {}),
    ...(input.supersedes ? { supersedes: ids.get(input.supersedes) } : {}),
  });
  const as = (who, run) => withSessionRoute(f.root, sessions[who], run);
  const raise = (name, who, input) =>
    ids.set(name, as(who, () => raiseUserDecisionRequest({ root: f.root, input: { question: `Question ${name}`, to: coordinator, ...named(input) } })).request.requestId);
  const one = (requestId) => readUserDecisionRequests({ root: f.root, requestId }).requests[0];
  const run = ([name, kind, who, input = {}]) => {
    if (name === "raise") return raise(kind, who, input);
    const requestId = ids.get(name);
    as(who, () => reviseUserDecisionRequest({ root: f.root, requestId, follows: one(requestId).chainEnd, kind, input: named(input) }));
  };
  for (const [name, input] of Object.entries(requests)) raise(name, "raiser", input);
  steps.forEach(run);
  const projectId = f.owner.project.projectId,
    chainOf = (name) => readUserDecisionChain({ root: f.root, directory: ".lode", projectId, requestId: ids.get(name) }),
    // A record as another copy of the Project wrote it: in the store, but not by this one's writer.
    put = (requestId, { id, bytes }) => {
      const file = path.join(f.root, userDecisionFile(".lode", requestId, id === requestId ? null : id));
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, bytes, { flag: "wx" });
    };
  for (const [what, name, ...rest] of damage) {
    if (what === "break-work") fs.appendFileSync(works.get(name), "x");
    else if (what === "raise-copy") {
      const [who, input] = rest,
        copy = createUserDecisionRequest({
          projectId,
          sessionId: sessions[who],
          sessionRoute: "explicit",
          content: { question: `Question ${name}`, decisionClass: "ordinary", to: coordinator, ...named(input) },
          recordedAt: new Date().toISOString(),
        });
      ids.set(name, copy.id);
      put(copy.id, copy);
    } else {
      const { request, revisions, files } = chainOf(name);
      if (what === "remove") fs.rmSync(path.join(f.root, files[rest[0]].path));
      else if (what === "break") fs.appendFileSync(path.join(f.root, files[rest[0]].path), "x");
      else if (what === "append" || what === "fork") {
        const place = what === "fork" ? rest.shift() : revisions.length,
          [kind, who, input = {}] = rest;
        put(
          request.requestId,
          createUserDecisionRevision({
            request,
            follows: userDecisionLink([request, ...revisions][place]),
            sessionId: sessions[who],
            sessionRoute: "explicit",
            content: { kind, ...named(input) },
            recordedAt: new Date().toISOString(),
          }),
        );
      } else throw new Error(`Unknown damage: ${what}`);
    }
  }
  then.forEach(run);
  return { ...f, ...sessions, ids, todoId };
}
