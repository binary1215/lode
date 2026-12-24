import path from "node:path";

// The command line that a source checkout hands out, written out here without
// the code under test: node with the full path of its entry file.
const entry = path.resolve(import.meta.dirname, "../../scripts/lode.mjs").replaceAll("\\", "/");
export const printedCommand = (command) => `node "${entry}" ${command}`;
