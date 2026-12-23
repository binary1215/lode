// Child of test/npm-test-entrypoint.test.mjs. Loads test files the way one
// operating system would, without running any test body, and prints which tests
// each one declares with a skip reason, as the last line of its output:
//
//   node test/helpers/declared-skips.mjs <platform> <file>...
//   {"declared":[{"file","test","skip"}],"failed":[{"file","error"}]}
//
// "node:test" is replaced by a recorder, so names made in loops are the real
// ones, and process.platform is replaced before anything else loads, so a
// `process.platform !== "win32" && ...` gate gives that system's answer. Paths,
// the filesystem and native modules stay those of the real system. A skip that
// a test body decides (t.skip) is not seen.
import { registerHooks } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

const [platform, ...files] = process.argv.slice(2);
Object.defineProperty(process, "platform", { value: platform });

const declared = [];
const failed = [];
let current = null;
const suites = [];

function record(name, options, body) {
  const given = [name, options, body];
  const settings = given.find((item) => item && typeof item === "object") ?? {};
  const label = typeof name === "string" ? name : (given.find((item) => typeof item === "function")?.name ?? "") || "<anonymous>";
  if (settings.skip) declared.push({ file: current, test: [...suites, label].join(" > "), skip: settings.skip });
  return { settings, label, body: given.find((item) => typeof item === "function") };
}

const test = (...given) => void record(...given);
const describe = (...given) => {
  const { settings, label, body } = record(...given);
  if (settings.skip || !body) return;
  suites.push(label);
  try {
    body();
  } finally {
    suites.pop();
  }
};
const nothing = () => {};
const hooks = { before: nothing, after: nothing, beforeEach: nothing, afterEach: nothing };
globalThis.declaredSkipRecorder = Object.assign(test, { test, it: test, describe, suite: describe, ...hooks });

const RECORDER = "data:text/javascript,const%20t%3DglobalThis.declaredSkipRecorder%3Bexport%20default%20t%3Bexport%20const%20%7Btest%2Cit%2Cdescribe%2Csuite%2Cbefore%2Cafter%2CbeforeEach%2CafterEach%7D%3Dt%3B";
registerHooks({ resolve: (specifier, context, next) => (specifier === "node:test" ? { url: RECORDER, shortCircuit: true } : next(specifier, context)) });

for (const file of files) {
  current = file;
  try {
    await import(pathToFileURL(path.resolve(file)).href);
  } catch (error) {
    failed.push({ file, error: `${error?.code ?? error?.name}: ${error?.message}`.slice(0, 300) });
  }
}
// A test file may print while it loads: the result is the last line.
process.stdout.write(`\n${JSON.stringify({ declared, failed })}`, () => process.exit(0));
