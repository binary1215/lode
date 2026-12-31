import assert from "node:assert/strict";
import fs from "node:fs";

// The suite imports every test file into one process before the first test runs,
// so this is node's own function, and a stand-in that an earlier test did not
// take back is told from it. Such a stand-in reports nothing and throws nothing:
// without this check a test that waits for a change only runs out of time.
const own = fs.watch;

export function assertOwnFsWatch() {
  assert.ok(fs.watch === own && !own.mock, "fs.watch is not node's own function here: a test that ran before this one in the same process left its stand-in");
}
