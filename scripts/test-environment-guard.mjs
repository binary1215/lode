// Root test hooks for scripts/run-tests.mjs, which loads this file with --import.
//
// The suite is one process, so a LODE_AGENT_* or HEAD_AGENT_* variable that one
// test leaves changed reaches every later test. These hooks compare those
// variables around each top-level test, fail the test that left one changed
// with a message that names the test and the variables, never a value, and put
// the earlier values back, so one leak gives one failure.
//
// node runs afterEach before the test's own t.after callbacks. The comparison
// is therefore registered from afterEach as one more t.after callback: node
// runs those in the order they were registered, so it comes last. Subtests are
// not compared alone, since a parent may prepare variables for them and clean
// up itself; what they leave counts for their top-level test.
import path from "node:path";
import { after, afterEach, before, beforeEach } from "node:test";

export const ENVIRONMENT_CHANGED = "TEST_ENVIRONMENT_CHANGED";
// Windows names ignore case.
const GUARDED = process.platform === "win32" ? /^(?:LODE|HEAD)_AGENT_/i : /^(?:LODE|HEAD)_AGENT_/;

function guardedValues() {
  const values = new Map();
  for (const name of Object.keys(process.env)) if (GUARDED.test(name)) values.set(name, process.env[name]);
  return values;
}

// Puts `earlier` back and returns what differed, such as "LODE_AGENT_X (set)".
function restore(earlier) {
  const now = guardedValues();
  const changes = [];
  for (const name of now.keys()) {
    if (earlier.has(name)) continue;
    changes.push(`${name} (set)`);
    delete process.env[name];
  }
  for (const [name, value] of earlier) {
    if (now.get(name) === value) continue;
    changes.push(`${name} (${now.has(name) ? "changed" : "removed"})`);
    process.env[name] = value;
  }
  return changes.sort();
}

const changed = (message) => Object.assign(new Error(`${ENVIRONMENT_CHANGED}: ${message}`), { code: ENVIRONMENT_CHANGED });
const isTopLevel = (t) => t.fullName === t.name;
const describeTest = (t) => `${path.relative(process.cwd(), t.filePath).split(path.sep).join("/")} > ${t.fullName}`;

// The values once every file has loaded and before any test runs: what each top-level test must find.
let start;
let previous = "the first hook";
const between = [];

function checkBetween(next) {
  const changes = restore(start);
  if (changes.length) between.push(`${changes.join(", ")} after ${previous} had finished and before ${next}`);
}

before(() => {
  start = guardedValues();
});

beforeEach((t) => {
  if (isTopLevel(t)) checkBetween(`${describeTest(t)} started`);
});

afterEach((t) => {
  if (!isTopLevel(t)) return;
  previous = describeTest(t);
  t.after(() => {
    const changes = restore(start);
    if (!changes.length) return;
    const error = changed(
      `${describeTest(t)} left these variables changed: ${changes.join(", ")}. They were put back for the next test. ` +
        "Restore them in t.after; those callbacks run in the order they were registered, so two fixtures in one test can restore the wrong value.",
    );
    // node ignores a cleanup error of a test that already failed.
    if (t.error) t.diagnostic(error.message);
    else throw error;
  });
});

// Work that outlives its test, or a suite's own hooks, can change a variable
// where no test can be failed for it. The run fails at its end instead.
after(() => {
  checkBetween("the end of the run");
  if (between.length) throw changed(`variables changed outside a test: ${between.join("; ")}. They were put back.`);
});
