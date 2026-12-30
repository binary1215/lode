import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ARTIFACT_COMPOSITION, cliCommand } from "../lode-artifact-composition.mjs";

// How a command that Lode hands out is started in the installation that prints
// it. Only scripts/install.sh and install.ps1 create the `lode-agent` command;
// a marketplace copy and a source checkout have no such command.
const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

const readRecord = (file) => {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.size > 64 * 1024) throw new Error("Not an installation record.");
  return JSON.parse(fs.readFileSync(file, "utf8"));
};
const samePath = (left, right) => {
  const [a, b] = [left, right].map((item) => fs.realpathSync(item));
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
};

// A PATH entry that names one folder for every caller. An empty, relative or
// quoted entry, or one without a drive, depends on who reads it.
const fullPath = (folder) => path.isAbsolute(folder) && (process.platform !== "win32" || path.parse(folder).root.length > 1);
// As the installer writes it: a file, and one that a POSIX shell may start.
const startable = (file) => {
  if (!fs.lstatSync(file).isFile()) return false;
  if (process.platform !== "win32" && !file.endsWith(".cmd")) fs.accessSync(file, fs.constants.X_OK);
  return true;
};
const filesIn = (folder) => {
  try {
    return fs.readdirSync(folder);
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return [];
    throw error;
  }
};

// True only when typing `lode-agent` starts exactly this copy of Lode:
// 1. this copy is a release folder of a script installation;
// 2. that installation has this release selected;
// 3. the command folder it recorded holds its launcher for this installation;
// 4. on this process's PATH that folder is the first one with any file named
//    `lode-agent` or `lode-agent.*`. Shells differ in which of them they start,
//    so none of them is taken for harmless.
// Anything missing, unreadable, different or not to be judged answers false: a
// wrong no costs a longer command, a wrong yes starts another program. Not seen
// from here: a caller with another PATH, an alias, and cmd.exe, which looks in
// the current folder first. The launcher itself verifies the release's files
// when it runs; this check does not hash them.
export function launcherStartsThisCopy({ pluginRoot = PLUGIN_ROOT, identity = ARTIFACT_COMPOSITION.identity, env = process.env } = {}) {
  const releases = path.dirname(pluginRoot);
  if (path.basename(releases) !== "releases" || !/^release-[a-f0-9]{24}$/.test(path.basename(pluginRoot))) return false;
  const installRoot = path.dirname(releases);
  const command = `${identity}-agent`;
  const own = [command, `${command}.cmd`];
  try {
    if (readRecord(path.join(installRoot, "current.json")).activeReleaseId !== path.basename(pluginRoot)) return false;
    const { binDirectory } = readRecord(path.join(installRoot, "installation.json"));
    if (typeof binDirectory !== "string" || !fullPath(binDirectory)) return false;
    if (!samePath(readRecord(path.join(binDirectory, `${command}-installation.json`)).installRoot, installRoot)) return false;
    if (!fs.statSync(path.join(binDirectory, `${command}-launcher.mjs`)).isFile()) return false;
    for (const folder of (env.PATH ?? env.Path ?? "").split(path.delimiter)) {
      if (!fullPath(folder)) return false;
      const found = filesIn(folder).filter((name) => name.toLowerCase() === command || name.toLowerCase().startsWith(`${command}.`));
      if (!found.length) continue;
      if (!samePath(folder, binDirectory) || found.length !== own.length) return false;
      return own.every((name) => found.includes(name) && startable(path.join(folder, name)));
    }
    return false;
  } catch {
    return false;
  }
}

// One argument of a command line that Lode prints, for a POSIX shell, and on
// Windows for Git Bash and PowerShell. A name that those shells would run or
// expand inside double quotes goes into single quotes; on Windows no quoting is
// right in every shell for a name that breaks both, so its place is named
// instead. cmd.exe knows no single quotes and expands %NAME% in any of them.
// Forward slashes also work in Windows shells, and Git Bash keeps them.
function quoted(value, placeholder) {
  if (process.platform !== "win32") return /["$`\\!]/u.test(value) ? `'${value.replaceAll("'", "'\\''")}'` : `"${value}"`;
  const text = value.replaceAll("\\", "/");
  if (!/["“”„$`!]/u.test(text)) return `"${text}"`;
  return /['‘’‚‛&]/u.test(text) ? placeholder : `'${text}'`;
}
export function shellArgument(value, placeholder = "<path>") {
  const text = process.platform === "win32" ? value.replaceAll("\\", "/") : value;
  return /^[\w@%+=:,./-]+$/u.test(text) ? text : quoted(value, placeholder);
}

// Node with this copy's entry file, which runs in every installation. `node` is
// the one on the caller's PATH.
export const entryCommand = `node ${quoted(path.join(PLUGIN_ROOT, ...ARTIFACT_COMPOSITION.cliEntry.split("/")), `"<plugin-root>/${ARTIFACT_COMPOSITION.cliEntry}"`)}`;
// Looked up once for this process, which keeps the answer while it runs. After an
// upgrade the name starts the release selected since. After an uninstall, or when
// another `lode-agent` comes first on PATH later, it starts that other one or
// nothing.
let launcher;
const hasLauncher = () => (launcher ??= launcherStartsThisCopy());

// A command line for whoever asked, in answers, refusals and next steps. It
// runs in this installation: `lode-agent <command>` where that command exists,
// otherwise node with this copy's entry file. Text that is stored in a Project
// or shared uses `cliCommand`, which names no folder of this computer.
export const runnableCommand = (command) => (hasLauncher() ? cliCommand(command) : `${entryCommand} ${command}`);

// For a text that writes `lode-agent <command>`: one line that says what to
// type here instead, or null where `lode-agent` is a command.
export const launcherNote = () =>
  hasLauncher() ? null : `Command: ${ARTIFACT_COMPOSITION.identity}-agent does not start this copy of Lode here; type ${entryCommand} in its place.`;

// A message in the form a person reads in a narrow terminal, where a long
// folder name would be broken over several lines: the short name in the text,
// and that one line apart from it.
export function commandsForReading(message) {
  const long = `${entryCommand} `;
  return message.includes(long) ? { text: message.replaceAll(long, cliCommand("")), note: launcherNote() } : { text: message, note: null };
}

// An answer whose texts come from files that keep the short name: the same
// answer with that one line beside them.
export function withLauncherNote(value) {
  const note = launcherNote();
  return note && value && typeof value === "object" && JSON.stringify(value).includes(cliCommand("")) ? { ...value, launcherNote: note } : value;
}
