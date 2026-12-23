import fs from "node:fs";
import path from "node:path";
import { atomicCreateArtifact } from "../core/fs-atomic.mjs";
import { failCode as fail } from "../core/errors.mjs";
import { copiedProjectFile, readCopiedProjectExcerpt } from "./project-copy-evidence.mjs";
import { closedPortable, digestValid } from "./portable-project-format.mjs";
import { withProjectMutation } from "./project-mutation-lock.mjs";
import {
  parseUserDecisionRecord,
  readUserDecisionChain,
  readUserDecisionStore,
  USER_DECISION_LIMITS,
  userDecisionFile,
  userDecisionFolder,
  userDecisionLink,
  userDecisionPath,
  verifyUserDecisionChain,
} from "./user-decision-record.mjs";

// Questions for the user in a Project bundle. Like memory they are named in an
// entry of their own, `userDecisions`, because older versions refuse a bundle whose
// `files` name a path they do not know. The entry holds paths, sizes and digests
// only: an importing Project keeps the whole manifest, older versions included.
export const USER_DECISION_BUNDLE_SCHEMA = 1;
export const USER_DECISION_OLDER_READER_NOTE =
  "This bundle carries questions for the user. Lode versions before 0.3.0-beta.146 import everything else in it and leave the questions out without saying so.";
const invalid = (message) => fail("PROJECT_BUNDLE_MANIFEST_INVALID", `${message} Nothing was imported.`);
// The records of a request, by the ID that also names their file.
const digests = (chain) => new Map([chain.request, ...chain.revisions].map(userDecisionLink).map(({ id, digest }) => [id, digest]));

// The IDs a bundle carries: requests that concern the selected Session or that a
// carried work record cites, and every request that replaces a carried one, so that
// a replaced question never arrives as if its old answer were the last word.
function carriedIds(requests, sessionId, workRecords) {
  const carried = new Set(
      workRecords.flatMap((record) =>
        record.content.references.filter((ref) => ref.kind === "artifact").map((ref) => userDecisionPath(ref.path)?.requestId ?? null),
      ),
    ),
    ids = new Set();
  for (const { requestId, request } of requests) if ([request.sessionId, request.content.to].includes(sessionId) || carried.has(requestId)) ids.add(requestId);
  for (let size = 0; size !== ids.size;) {
    size = ids.size;
    for (const { requestId, request } of requests) if (ids.has(request.content.supersedes)) ids.add(requestId);
  }
  return ids;
}

// What an export carries: whole chains. A request that cannot be read is named and
// never stops the export. `report` is null when the Project has no requests.
export function collectPortableUserDecisions({ root, directory, projectId, sessionId, workRecords }) {
  const { requests, unreadable, strayFiles, folderProblem } = readUserDecisionStore({ root, directory, projectId }),
    ids = carriedIds(requests, sessionId, workRecords),
    carried = requests.filter((item) => ids.has(item.requestId)).sort((a, b) => (a.requestId < b.requestId ? -1 : 1)),
    ofOtherSessions = requests.length - carried.length,
    notReadable = [folderProblem, ...strayFiles, ...unreadable]
      .filter(Boolean)
      .map(({ path: name, reasonCode, reason }) => ({ path: name, reasonCode, reason })),
    files = carried.flatMap((item) => item.files);
  return {
    files,
    entry: files.length ? { schemaVersion: USER_DECISION_BUNDLE_SCHEMA, files } : null,
    scope: carried.length
      ? {
          requestIds: carried.map((chain) => chain.requestId),
          notice:
            "Before export: these requests travel whole, with the question, the user's recorded words and what other Sessions added to them. They are the requests this Session raised, was asked to coordinate or cites in its work records, and every request that replaced one of these. A replacing request may come from another Session and hold the user's later words.",
        }
      : null,
    report:
      carried.length || ofOtherSessions || notReadable.length
        ? {
            carried: carried.map((chain) => ({ requestId: chain.requestId, state: chain.state, records: chain.files.length })),
            ...(carried.some((chain) => ids.has(chain.request.content.supersedes))
              ? { replacements: "A request that replaced a carried one travels too. It may hold what another Session wrote and the user's later words." }
              : {}),
            notCarriedOfOtherSessions: ofOtherSessions,
            unreadable: notReadable,
            ...(carried.length ? { note: USER_DECISION_OLDER_READER_NOTE } : {}),
          }
        : null,
  };
}

// The verified requests of a bundle with their bytes, or [] when it carries none.
export function verifyPortableUserDecisions({ bundleRoot, manifest, workRecords, signal }) {
  if (!Object.hasOwn(manifest, "userDecisions")) return [];
  const entry = manifest.userDecisions,
    requests = new Map();
  if (
    !closedPortable(entry, ["schemaVersion", "files"]) ||
    entry.schemaVersion !== USER_DECISION_BUNDLE_SCHEMA ||
    !Array.isArray(entry.files) ||
    !entry.files.length
  )
    invalid("The bundle's entry of questions for the user is malformed, or a newer version of Lode wrote it.");
  // Each request's own file comes first, and no file comes twice.
  for (const file of entry.files) {
    const named = typeof file?.path === "string" ? userDecisionPath(file.path) : null,
      id = named?.revisionId ?? named?.requestId,
      records = requests.get(named?.requestId) ?? new Map();
    if (
      !named ||
      named.directory !== manifest.directory ||
      Boolean(named.revisionId) !== records.size > 0 ||
      records.has(id) ||
      !closedPortable(file, ["path", "bytes", "sha256"]) ||
      !digestValid(file.sha256) ||
      !Number.isSafeInteger(file.bytes) ||
      file.bytes < 1 ||
      file.bytes > USER_DECISION_LIMITS.recordBytes
    )
      invalid("The bundle's entry of questions for the user names a file that does not belong there.");
    const { bytes } = readCopiedProjectExcerpt(
      bundleRoot,
      { path: `objects/${file.sha256}.bin`, sha256: file.sha256, bytes: file.bytes },
      { maxBytes: USER_DECISION_LIMITS.recordBytes, signal },
    );
    requests.set(named.requestId, records.set(id, bytes));
  }
  const verified = [...requests].map(([requestId, records]) => {
    let chain;
    try {
      const parsed = [...records].map(([id, bytes]) => [id, parseUserDecisionRecord(bytes)]);
      chain = verifyUserDecisionChain(
        parsed.map(([, record]) => record),
        { projectId: manifest.projectId, requestId },
      );
      if (parsed.some(([id, record]) => userDecisionLink(record).id !== id)) fail("USER_DECISION_RECORD_INVALID", "A record is named by another identity.");
    } catch (error) {
      invalid(`The bundle's request ${requestId} is not usable: ${error.message}`);
    }
    return { ...chain, files: new Map([...digests(chain).keys()].map((id) => [id, records.get(id)])) };
  });
  const ids = carriedIds(verified, manifest.selectedSessionId, workRecords),
    foreign = verified.find((item) => !ids.has(item.requestId));
  if (foreign) invalid(`The bundle's request ${foreign.requestId} does not concern its Session.`);
  return verified;
}

export const summarizePortableUserDecisions = (requests) => ({
  status: "present",
  requests: requests.map(({ requestId, request, state, files }) => ({
    requestId,
    raisedBy: request.sessionId,
    to: request.content.to ?? null,
    state: requests.some((later) => later.request.content.supersedes === requestId) ? "replaced" : state,
    records: files.size,
  })),
});

const target = (root, relative) => path.join(copiedProjectFile(root, path.posix.dirname(relative)), path.posix.basename(relative));

const fileOf = (directory, requestId, id) => userDecisionFile(directory, requestId, id === requestId ? null : id);
const holds = (file, bytes) => {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  return Boolean(stat?.isFile()) && stat.size === bytes.length && fs.readFileSync(file).equals(bytes);
};

// Keeps a chain that could not be placed. A copy a person changed stays; the new one goes beside it.
function archive({ root, folder, directory, request }) {
  for (let attempt = 1; ; attempt += 1) {
    const kept = `${folder}/${request.requestId}${attempt > 1 ? `-${attempt}` : ""}`,
      relative = (id) => `${kept}/${path.posix.basename(fileOf(directory, request.requestId, id))}`,
      missing = [];
    let differs = false;
    for (const [id, bytes] of request.files) {
      const file = target(root, relative(id));
      if (!fs.lstatSync(file, { throwIfNoEntry: false })) missing.push(id);
      else if (!holds(file, bytes)) differs = true;
    }
    if (differs) continue;
    for (const id of missing) atomicCreateArtifact(target(root, relative(id)), request.files.get(id));
    return { archivedAs: kept, added: missing.length > 0 };
  }
}

// What the target lacks of a request, or why nothing may be written there. Records
// are added only where the target has nothing that the bundle does not have.
function compare({ root, directory, projectId, request }) {
  const { requestId, files } = request,
    stored = readUserDecisionChain({ root, directory, projectId, requestId }),
    ids = [...files.keys()];
  if (stored.status === "absent") return { missing: ids, here: 0 };
  if (stored.status === "unreadable") {
    // A stopped import, or a file that was lost: what is left is the bundle's own bytes.
    const folder = target(root, userDecisionFolder(directory, requestId)),
      names = fs.lstatSync(folder).isDirectory() ? fs.readdirSync(folder).filter((name) => !name.startsWith(".")) : [],
      byName = new Map(ids.map((id) => [path.posix.basename(fileOf(directory, requestId, id)), id])),
      copies = names.length && names.every((name) => byName.has(name) && holds(path.join(folder, name), files.get(byName.get(name))));
    return copies
      ? { missing: ids.filter((id) => !names.some((name) => byName.get(name) === id)), here: names.length }
      : { refused: `the target's own records of this request cannot be read (${stored.reasonCode})` };
  }
  const here = digests(stored),
    source = digests(request),
    missing = ids.filter((id) => !here.has(id));
  const differs = ids.some((id) => here.has(id) && here.get(id) !== source.get(id));
  // The identity covers what was recorded, and not when: every record is here under its own identity.
  if (differs && !missing.length)
    return { refused: "the target recorded the same thing at another time; both say the same, and the target's own records stay as they are" };
  if (differs || (missing.length && [...here.keys()].some((id) => !source.has(id))))
    return { refused: "the target recorded something else for this request, which stays as it is" };
  if (missing.length && request.state === "conflict")
    return { refused: "the bundle's copy of this request is in conflict, and the target's own records stay as they are" };
  return { missing, here: here.size };
}

// Puts the bundle's requests into the target without a fork and without replacing
// anything. A request that was in conflict already comes into a new folder as it was.
// `storage` is the target's when it is a Project already; it then shares the lock of
// ordinary writes.
export function placePortableUserDecisions({ root, requests, directory, projectId, sessionFolder, bundleId, storage = null, onPublication = null }) {
  if (!requests.length) return null;
  const result = { written: [], continued: [], alreadyPresent: [], archived: [] },
    place = () => {
      for (const request of requests) {
        const { requestId, files } = request,
          { missing, here, refused } = compare({ root, directory, projectId, request });
        if (refused) {
          const { archivedAs, added } = archive({ root, folder: `${sessionFolder}/imports/${bundleId}/user-decisions`, directory, request });
          result.archived.push({ requestId, archivedAs, reason: refused });
          if (added) onPublication?.("user-decision", archivedAs);
        } else if (!missing.length) result.alreadyPresent.push(requestId);
        else {
          // The request goes first, so that a stopped import leaves a valid shorter
          // chain. In a conflict it goes last: one end alone would look like the answer.
          const order = request.state === "conflict" ? missing.toSorted((a, b) => (a === requestId) - (b === requestId)) : missing;
          for (const id of order) atomicCreateArtifact(target(root, fileOf(directory, requestId, id)), files.get(id));
          if (here) result.continued.push({ requestId, added: missing.length });
          else result.written.push(requestId);
          onPublication?.("user-decision", fileOf(directory, requestId, order.at(-1)));
        }
      }
    };
  if (storage) withProjectMutation({ root, storage, scope: "user-decision" }, place);
  else place();
  if (result.archived.length)
    result.note = "Archived requests are not in use. The target's own records decide what is shown; open the archived files to compare.";
  return result;
}
