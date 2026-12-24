import fs from "node:fs";
import path from "node:path";
import { atomicCreateArtifact } from "../core/fs-atomic.mjs";
import { sha256Hex } from "../core/digest.mjs";
import { failCode as fail } from "../core/errors.mjs";
import { enabledMemoryScopes, loadMemoryFile, MEMORY_FILE_MAX_BYTES, MEMORY_SCOPE_VARIABLE, memoryPaths, memoryText } from "./memory-file.mjs";
import { copiedProjectFile, readCopiedProjectExcerpt } from "./project-copy-evidence.mjs";
import { closedPortable, digestValid } from "./portable-project-format.mjs";

// Memory files in a Project bundle. They are named in the manifest's own `memory`
// entry and never in `files`: Lode before 0.3.0-beta.145 refuses a whole bundle
// whose `files` name a path it does not know, and passes over an entry it does not know.
const SCOPES = Object.freeze(["project", "session"]);
export const MEMORY_BUNDLE_SCHEMA = 1;
export const MEMORY_OLDER_READER_NOTE =
  "This bundle carries memory. Lode versions before 0.3.0-beta.145 import everything else in it and leave memory out without saying so.";
const present = (file) => Boolean(fs.lstatSync(file, { throwIfNoEntry: false }));
const switchedOff = `the ${MEMORY_SCOPE_VARIABLE} setting switches this layer off`;

// What an export carries. A file that is switched off or unusable is named, not
// carried, and never stops the export. `entry` is null when nothing is carried.
export function collectPortableMemory({ root, directory, sessionFolder, environment = process.env }) {
  const paths = memoryPaths(directory, sessionFolder),
    enabled = enabledMemoryScopes(environment),
    files = [],
    notCarried = [];
  for (const scope of SCOPES) {
    const relative = paths[scope];
    if (!enabled.includes(scope)) {
      if (present(path.join(root, relative))) notCarried.push({ scope, path: relative, reasonCode: "MEMORY_SCOPE_DISABLED", reason: switchedOff });
      continue;
    }
    const found = loadMemoryFile(root, relative, scope);
    if (found.status === "unusable") notCarried.push({ scope, path: relative, ...found.unusable });
    else if (found.status === "read") files.push({ path: relative, bytes: found.bytes.length, sha256: sha256Hex(found.bytes) });
  }
  return {
    files,
    entry: files.length ? { schemaVersion: MEMORY_BUNDLE_SCHEMA, files } : null,
    report:
      files.length || notCarried.length
        ? { carried: files.map((file) => file.path), notCarried, ...(files.length ? { note: MEMORY_OLDER_READER_NOTE } : {}) }
        : null,
  };
}

// The verified memory of a bundle with its bytes, or [] when it carries none.
export function verifyPortableMemory({ bundleRoot, manifest, signal }) {
  if (!Object.hasOwn(manifest, "memory")) return [];
  const paths = memoryPaths(manifest.directory, path.posix.dirname(manifest.selectedSessionPath)),
    entry = manifest.memory;
  if (
    !closedPortable(entry, ["schemaVersion", "files"]) ||
    entry.schemaVersion !== MEMORY_BUNDLE_SCHEMA ||
    !Array.isArray(entry.files) ||
    !entry.files.length ||
    new Set(entry.files.map((file) => file?.path)).size !== entry.files.length
  )
    fail("PROJECT_BUNDLE_MANIFEST_INVALID", "The bundle's memory entry is malformed, or a newer version of Lode wrote it. Nothing was imported.");
  return entry.files.map((file) => {
    const scope = SCOPES.find((name) => paths[name] === file?.path);
    if (
      !scope ||
      !closedPortable(file, ["path", "bytes", "sha256"]) ||
      !digestValid(file.sha256) ||
      !Number.isSafeInteger(file.bytes) ||
      file.bytes < 0 ||
      file.bytes > MEMORY_FILE_MAX_BYTES
    )
      fail("PROJECT_BUNDLE_MANIFEST_INVALID", "The bundle's memory entry names a file this version of Lode does not accept. Nothing was imported.");
    const { bytes } = readCopiedProjectExcerpt(
      bundleRoot,
      { path: `objects/${file.sha256}.bin`, sha256: file.sha256, bytes: file.bytes },
      { maxBytes: MEMORY_FILE_MAX_BYTES, signal },
    );
    if (memoryText(bytes) === null) fail("PROJECT_BUNDLE_MANIFEST_INVALID", `The bundle's ${file.path} is not UTF-8 text. Nothing was imported.`);
    return { scope, path: file.path, bytes, sha256: file.sha256 };
  });
}

// Creates `relative` when nothing is there. Something already there is never replaced.
function create(root, relative, bytes) {
  const file = path.join(copiedProjectFile(root, path.posix.dirname(relative)), path.posix.basename(relative));
  if (!present(file)) {
    try {
      atomicCreateArtifact(file, bytes);
      return "created";
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
  }
  // A file that cannot be read is not ours to judge; it stays and counts as different.
  try {
    const stat = fs.lstatSync(file);
    return stat.isFile() && stat.size === bytes.length && fs.readFileSync(file).equals(bytes) ? "identical" : "different";
  } catch {
    return "different";
  }
}

// The archived copy keeps a readable name, so a person can open it and take lines back.
function archive(root, folder, { scope, bytes }) {
  for (let attempt = 1; ; attempt += 1) {
    const relative = `${folder}/${scope}${attempt > 1 ? `-${attempt}` : ""}.md`;
    if (create(root, relative, bytes) !== "different") return relative;
  }
}

// Puts bundled memory into the target without merging or overwriting. A Project that
// was already there keeps its own Project layer, whether or not it has a file.
export function placePortableMemory({ root, memory, directory, sessionFolder, bundleId, existingProject, environment = process.env, onPublication = null }) {
  if (!memory.length) return null;
  const paths = memoryPaths(directory, sessionFolder),
    enabled = enabledMemoryScopes(environment),
    result = { written: [], alreadyPresent: [], archived: [] };
  for (const item of memory) {
    const target = paths[item.scope],
      keepArchived = (reason) => {
        const archivedAs = archive(root, `${sessionFolder}/imports/${bundleId}/memory`, item);
        result.archived.push({ scope: item.scope, target, archivedAs, reason });
        onPublication?.("memory", archivedAs);
      };
    if (!enabled.includes(item.scope)) {
      keepArchived(switchedOff);
      continue;
    }
    if (item.scope === "project" && existingProject && !present(path.join(root, target))) {
      keepArchived("the Project was already here, so its own Project memory stays as it is: empty");
      continue;
    }
    const outcome = create(root, target, item.bytes);
    if (outcome === "different") keepArchived("the target already has its own memory file, which stays as it is");
    else {
      result[outcome === "created" ? "written" : "alreadyPresent"].push(target);
      if (outcome === "created") onPublication?.("memory", target);
    }
  }
  if (result.archived.length)
    result.note =
      "Archived memory is not in use. To take it back, open the archived file and copy the lines you want into the target file, or add them as new items.";
  return result;
}
