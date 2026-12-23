import fs from "node:fs";
import path from "node:path";
import { atomicCreateArtifact } from "../core/fs-atomic.mjs";
import { failCode as fail } from "../core/errors.mjs";
import { copiedProjectFile, readCopiedProjectExcerpt } from "./project-copy-evidence.mjs";
import { closedPortable, digestValid } from "./portable-project-format.mjs";
import { withProjectMutation } from "./project-mutation-lock.mjs";
import {
  listUserDecisionFolders,
  parseUserDecisionRecord,
  readUserDecisionChain,
  USER_DECISION_LIMITS,
  userDecisionFile,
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
const links = (chain) => [chain.request, ...chain.revisions].map((record) => userDecisionLink(record).digest);

// A carried request concerns the selected Session, or a carried work record cites one of its files.
function carriedBy(sessionId, workRecords) {
  const cited = new Set(
    workRecords.flatMap((record) =>
      record.content.references.filter((ref) => ref.kind === "artifact").map((ref) => userDecisionPath(ref.path)?.requestId ?? null),
    ),
  );
  return ({ requestId, request }) => request.sessionId === sessionId || request.content.to === sessionId || cited.has(requestId);
}

// What an export carries: whole chains. A request that cannot be read is named and
// never stops the export. `report` is null when the Project has no requests.
export function collectPortableUserDecisions({ root, directory, projectId, sessionId, workRecords }) {
  const { requestIds, checkedFolder, unreadable } = listUserDecisionFolders({ root, directory }),
    belongs = carriedBy(sessionId, workRecords),
    carried = [],
    notReadable = unreadable.map(({ path: name, reasonCode, reason }) => ({ path: name, reasonCode, reason }));
  let ofOtherSessions = 0;
  for (const requestId of requestIds) {
    const chain = readUserDecisionChain({ root, directory, projectId, requestId, checkedFolder });
    if (chain.status === "unreadable") notReadable.push({ path: chain.path, reasonCode: chain.reasonCode, reason: chain.reason });
    else if (chain.status === "readable") {
      if (belongs(chain)) carried.push(chain);
      else ofOtherSessions += 1;
    }
  }
  const files = carried.flatMap((chain) => chain.files);
  return {
    files,
    entry: files.length ? { schemaVersion: USER_DECISION_BUNDLE_SCHEMA, files } : null,
    scope: carried.length
      ? {
          requestIds: carried.map((chain) => chain.requestId),
          notice:
            "Before export: these requests travel whole, with the question, the user's recorded words and what other Sessions added to them. They are the requests this Session raised, was asked to coordinate or cites in its work records.",
        }
      : null,
    report:
      carried.length || ofOtherSessions || notReadable.length
        ? {
            carried: carried.map((chain) => ({ requestId: chain.requestId, state: chain.state, records: chain.files.length })),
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
  for (const file of entry.files) {
    const place = typeof file?.path === "string" ? userDecisionPath(file.path) : null,
      records = requests.get(place?.requestId) ?? [];
    if (
      !place ||
      place.directory !== manifest.directory ||
      place.place !== records.length ||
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
    requests.set(place.requestId, [...records, bytes]);
  }
  const belongs = carriedBy(manifest.selectedSessionId, workRecords);
  return [...requests].map(([requestId, files]) => {
    let chain;
    try {
      chain = verifyUserDecisionChain(files.map(parseUserDecisionRecord), { projectId: manifest.projectId, requestId });
    } catch (error) {
      invalid(`The bundle's request ${requestId} is not usable: ${error.message}`);
    }
    if (!belongs(chain)) invalid(`The bundle's request ${requestId} does not concern its Session.`);
    return { ...chain, files };
  });
}

export const summarizePortableUserDecisions = (requests) => ({
  status: "present",
  requests: requests.map(({ requestId, request, state, files }) => ({
    requestId,
    raisedBy: request.sessionId,
    to: request.content.to ?? null,
    state,
    records: files.length,
  })),
});

const target = (root, relative) => path.join(copiedProjectFile(root, path.posix.dirname(relative)), path.posix.basename(relative));

// The records go where they are not yet, the request first and then each revision, so
// an interrupted import leaves a valid shorter chain that the next one continues.
function writeRecords({ root, files, from = 0, relative }) {
  for (let place = from; place < files.length; place += 1) atomicCreateArtifact(target(root, relative(place)), files[place]);
}

// Keeps a chain that could not be placed. A copy a person changed stays; the new one goes beside it.
function archive({ root, folder, directory, request }) {
  for (let attempt = 1; ; attempt += 1) {
    const kept = `${folder}/${request.requestId}${attempt > 1 ? `-${attempt}` : ""}`,
      relative = (place) => `${kept}/${path.posix.basename(userDecisionFile(directory, request.requestId, place))}`,
      missing = [];
    let differs = false;
    for (const [place, bytes] of request.files.entries()) {
      const file = target(root, relative(place)),
        stat = fs.lstatSync(file, { throwIfNoEntry: false });
      if (!stat) missing.push(place);
      else if (!stat.isFile() || stat.size !== bytes.length || !fs.readFileSync(file).equals(bytes)) differs = true;
    }
    if (differs) continue;
    for (const place of missing) atomicCreateArtifact(target(root, relative(place)), request.files[place]);
    return { archivedAs: kept, added: missing.length > 0 };
  }
}

// Puts the bundle's requests into the target without a fork and without replacing
// anything. Chains are compared by the digests their records carry. `storage` is the
// target's when it is a Project already; it then shares the lock of ordinary writes.
export function placePortableUserDecisions({ root, requests, directory, projectId, sessionFolder, bundleId, storage = null, onPublication = null }) {
  if (!requests.length) return null;
  const result = { written: [], continued: [], alreadyPresent: [], archived: [] },
    place = () => {
      for (const request of requests) {
        const { requestId, files } = request,
          stored = readUserDecisionChain({ root, directory, projectId, requestId }),
          source = links(request),
          here = stored.status === "readable" ? links(stored) : [],
          relative = (index) => userDecisionFile(directory, requestId, index);
        if (stored.status === "unreadable" || here.some((digest, index) => index < source.length && digest !== source[index])) {
          const { archivedAs, added } = archive({ root, folder: `${sessionFolder}/imports/${bundleId}/user-decisions`, directory, request });
          result.archived.push({
            requestId,
            archivedAs,
            reason:
              stored.status === "unreadable"
                ? `the target's own records of this request cannot be read (${stored.reasonCode})`
                : "the target recorded something else for this request, which stays as it is",
          });
          if (added) onPublication?.("user-decision", archivedAs);
        } else if (here.length >= source.length) result.alreadyPresent.push(requestId);
        else {
          writeRecords({ root, files, from: here.length, relative });
          if (here.length) result.continued.push({ requestId, added: files.length - here.length });
          else result.written.push(requestId);
          onPublication?.("user-decision", userDecisionFile(directory, requestId, files.length - 1));
        }
      }
    };
  if (storage) withProjectMutation({ root, storage, scope: "user-decision" }, place);
  else place();
  if (result.archived.length)
    result.note = "Archived requests are not in use. The target's own records decide what is shown; open the archived files to compare.";
  return result;
}
