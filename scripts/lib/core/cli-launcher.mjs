import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ARTIFACT_COMPOSITION, cliCommand } from "../lode-artifact-composition.mjs";

// How a command that Lode hands out is started in the installation that prints
// it. Only scripts/install.sh and install.ps1 create the `lode-agent` command;
// a marketplace copy and a source checkout have no such command.
const PLUGIN_ROOT = fs.realpathSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", ".."));

const readRecord = (file) => {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.size > 64 * 1024) throw new Error("Not an installation record.");
  return JSON.parse(fs.readFileSync(file, "utf8"));
};
const samePath = (left, right) => {
  const [a, b] = [left, right].map((item) => fs.realpathSync(item));
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
};

// True only when typing `lode-agent` starts exactly this copy of Lode:
// 1. this copy is a release folder of a script installation;
// 2. that installation has this release selected;
// 3. the command folder it recorded holds its launcher for this installation;
// 4. the first `lode-agent` on this process's PATH is the one in that folder.
// Anything missing, unreadable or different answers false. The launcher itself
// verifies the release's files when it runs; this check does not hash them.
export function launcherStartsThisCopy({ pluginRoot = PLUGIN_ROOT, identity = ARTIFACT_COMPOSITION.identity, env = process.env } = {}) {
  const releases = path.dirname(pluginRoot);
  if (path.basename(releases) !== "releases" || !/^release-[a-f0-9]{24}$/.test(path.basename(pluginRoot))) return false;
  const installRoot = path.dirname(releases);
  const command = `${identity}-agent`;
  const names = process.platform === "win32" ? [`${command}.com`, `${command}.exe`, `${command}.bat`, `${command}.cmd`] : [command];
  const own = process.platform === "win32" ? `${command}.cmd` : command;
  try {
    if (readRecord(path.join(installRoot, "current.json")).activeReleaseId !== path.basename(pluginRoot)) return false;
    const { binDirectory } = readRecord(path.join(installRoot, "installation.json"));
    if (typeof binDirectory !== "string" || !path.isAbsolute(binDirectory)) return false;
    if (!samePath(readRecord(path.join(binDirectory, `${command}-installation.json`)).installRoot, installRoot)) return false;
    if (!fs.statSync(path.join(binDirectory, `${command}-launcher.mjs`)).isFile()) return false;
    for (const entry of (env.PATH ?? env.Path ?? "").split(path.delimiter)) {
      const directory = entry.replace(/^"(.*)"$/, "$1");
      const found = path.isAbsolute(directory) ? names.find((name) => fs.existsSync(path.join(directory, name))) : undefined;
      if (found) return found === own && samePath(directory, binDirectory);
    }
    return false;
  } catch {
    return false;
  }
}

// One argument of a command line that Lode prints. Forward slashes also work in
// Windows shells, and a POSIX-style shell there keeps them as they are.
export function shellArgument(value) {
  const text = process.platform === "win32" ? value.replaceAll("\\", "/") : value;
  return /^[\w@%+=:,./-]+$/u.test(text) ? text : `"${process.platform === "win32" ? text : text.replace(/["$`\\]/gu, "\\$&")}"`;
}

const nodeForm = `node "${shellArgument(path.join(PLUGIN_ROOT, ...ARTIFACT_COMPOSITION.cliEntry.split("/"))).replace(/^"|"$/gu, "")}"`;
let launcher;
// Read once for this process: an installer that runs meanwhile selects another
// release, and this process keeps running the old one.
const hasLauncher = () => (launcher ??= launcherStartsThisCopy());

// A command line for whoever asked, in answers, refusals and next steps. It
// runs in this installation: `lode-agent <command>` where that command exists,
// otherwise node with this copy's entry file. Text that is stored in a Project
// or shared uses `cliCommand`, which names no folder of this computer.
export const runnableCommand = (command) => (hasLauncher() ? cliCommand(command) : `${nodeForm} ${command}`);

// For a text that writes `lode-agent <command>`: one line that says what to
// type here instead, or null where `lode-agent` is a command.
export const launcherNote = () =>
  hasLauncher() ? null : `Command: ${ARTIFACT_COMPOSITION.identity}-agent is not installed as a command here; type ${nodeForm} in its place.`;

// A message in the form a person reads in a narrow terminal, where a long
// folder name would be broken over several lines: the short name in the text,
// and that one line apart from it.
export function commandsForReading(message) {
  const long = `${nodeForm} `;
  return message.includes(long) ? { text: message.replaceAll(long, cliCommand("")), note: launcherNote() } : { text: message, note: null };
}
