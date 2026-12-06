import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { claudeProposalOperationalDirectory } from "../scripts/lib/runtime/runtime-claude-proposal.mjs";
import { createOperationalFolders, OPERATIONAL_FOLDER_RETRY_TOTAL_MS } from "../scripts/lib/runtime/runtime-operational-folders.mjs";

// Every Claude worker of a Project creates and removes the two shared parents
// runtime-claude-proposals and runtime-claude-proposals/<projectId>. Another
// worker may do the same between this worker's steps; each case forces one such
// interleaving. The worker's own folder keeps its strict checks.
const authorization = { projectId: "project-0123456789abcdef", authorizationId: "execution-authorization-0123456789abcdef01234567" };
function scratch(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "head-claude-folders-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const parent = path.join(root, "runtime-claude-proposals");
  const project = path.join(parent, authorization.projectId);
  return { root, parent, project, own: path.join(project, authorization.authorizationId), sibling: path.join(project, "execution-authorization-sibling") };
}
function patch(method, replacement) {
  const original = fs[method];
  fs[method] = function (...args) {
    return replacement.call(this, original, ...args);
  };
  return () => {
    fs[method] = original;
  };
}

test("cleanup loses shared-parent races without failing and keeps other failures strict", async (t) => {
  const cases = [
    { name: "project folder removed before lstat", method: "lstatSync", race: "remove" },
    { name: "project folder removed before realpath", method: "realpathSync", race: "remove" },
    { name: "project folder removed before readdir", method: "readdirSync", race: "remove" },
    { name: "project folder removed before rmdir", method: "rmdirSync", race: "remove" },
    { name: "member created before rmdir", method: "rmdirSync", race: "member" },
    ...(process.platform === "win32"
      ? [
          { name: "delete-pending EPERM at rmdir for a removed folder", method: "rmdirSync", race: "remove", error: "EPERM" },
          { name: "delete-pending EBUSY at rmdir for a removed folder", method: "rmdirSync", race: "remove", error: "EBUSY" },
          { name: "delete-pending EPERM at lstat for a removed folder", method: "lstatSync", race: "remove", error: "EPERM" },
        ]
      : []),
    // Past the safety check, Windows EPERM/EBUSY on a shared parent means another
    // worker is using it: it is left as it is. Elsewhere EPERM stays an error.
    ...(process.platform === "win32"
      ? [
          { name: "EPERM at rmdir for a shared parent that is still there", method: "rmdirSync", race: "none", error: "EPERM", left: true },
          { name: "EBUSY at readdir for a shared parent that is still there", method: "readdirSync", race: "none", error: "EBUSY", left: true },
        ]
      : [{ name: "EPERM for a folder that is still there", method: "rmdirSync", race: "none", error: "EPERM", rejects: "EPERM" }]),
    { name: "EIO before realpath", method: "lstatSync", race: "none", error: "EIO", rejects: "EIO" },
  ];
  for (const scenario of cases) {
    await t.test(scenario.name, (t) => {
      const s = scratch(t);
      const folders = claudeProposalOperationalDirectory(s.root, authorization);
      fs.writeFileSync(folders.controlFile, "{}\n");
      const rmdir = fs.rmdirSync;
      let triggered = false;
      const restore = patch(scenario.method, function (original, file, ...args) {
        // Only the shared-parent cleanup reaches the project folder after the
        // worker's own folder is gone.
        if (!triggered && file === s.project && !fs.existsSync(s.own)) {
          triggered = true;
          if (scenario.race === "remove") rmdir.call(fs, s.project);
          if (scenario.race === "member") fs.mkdirSync(s.sibling);
          if (scenario.error) throw Object.assign(new Error(`Synthetic ${scenario.error}`), { code: scenario.error, path: file });
        }
        return original.call(this, file, ...args);
      });
      try {
        if (scenario.rejects) assert.throws(() => folders.cleanup(), { code: scenario.rejects });
        else folders.cleanup();
      } finally {
        restore();
      }
      assert.equal(triggered, true);
      if (scenario.rejects) return;
      assert.equal(fs.existsSync(s.own), false);
      assert.equal(fs.existsSync(s.project), scenario.race === "member" || scenario.left === true);
      if (scenario.race === "member") assert.deepEqual(fs.readdirSync(s.project), [path.basename(s.sibling)]);
    });
  }
});

test("creation recreates a shared parent another worker removed under it", async (t) => {
  for (const removed of ["project", "parent"]) {
    await t.test(`${removed} folder removed before the worker's own folder is made`, (t) => {
      const s = scratch(t);
      const rmdir = fs.rmdirSync;
      let triggered = false;
      const restore = patch("mkdirSync", function (original, file, ...args) {
        if (!triggered && file === s.own) {
          triggered = true;
          rmdir.call(fs, s.project);
          if (removed === "parent") rmdir.call(fs, s.parent);
        }
        return original.call(this, file, ...args);
      });
      let folders;
      try {
        folders = claudeProposalOperationalDirectory(s.root, authorization);
      } finally {
        restore();
      }
      assert.equal(triggered, true);
      assert.equal(fs.lstatSync(s.own).isDirectory(), true);
      folders.cleanup();
      assert.equal(fs.existsSync(s.parent), false);
    });
  }
});

test("the worker's own folder stays strict: an unexpected file fails cleanup and keeps the folder", (t) => {
  const s = scratch(t);
  const folders = claudeProposalOperationalDirectory(s.root, authorization);
  fs.writeFileSync(path.join(s.own, "unexpected.txt"), "x");
  assert.throws(() => folders.cleanup(), { code: "CLAUDE_FRESH_PROPOSAL_UNEXPECTED_OPERATIONAL_FILE" });
  assert.equal(fs.existsSync(s.own), true);
});

// The user's decision of 2026-12-06: macOS answered EINVAL to a mkdir that met a
// sibling's removal (CI run 46906217815). Creation retries it as ENOENT, on
// macOS only and for mkdir only; everything else is unchanged.
test("creation on macOS retries an EINVAL from mkdir within the bound, and nowhere else", async (t) => {
  const unsafe = () => {
    throw Object.assign(new Error("unsafe"), { code: "UNSAFE" });
  };
  const einval = (syscall, file) => Object.assign(new Error(`Synthetic EINVAL, ${syscall}`), { code: "EINVAL", syscall, path: file });
  const run = (s, platform, method, failAt, { times = 1, before = () => {} } = {}) => {
    let calls = 0,
      thrown = 0;
    const restore = patch(method, function (original, file, ...args) {
      if (file === failAt) {
        calls++;
        if (thrown < times) {
          thrown++;
          before();
          throw einval(method === "mkdirSync" ? "mkdir" : "lstat", file);
        }
      }
      return original.call(this, file, ...args);
    });
    try {
      createOperationalFolders([s.parent, s.project, s.own], { unsafe, platform });
    } finally {
      restore();
    }
    return calls;
  };
  await t.test("a sibling removed the project folder: the worker's own mkdir answers EINVAL once", (t) => {
    const s = scratch(t);
    run(s, "darwin", "mkdirSync", s.own, { before: () => fs.rmdirSync(s.project) });
    assert.equal(fs.lstatSync(s.own).isDirectory(), true);
  });
  await t.test("the shared project folder exists, its mkdir answers EINVAL once", (t) => {
    const s = scratch(t);
    run(s, "darwin", "mkdirSync", s.project, { before: () => fs.mkdirSync(s.project, { recursive: true }) });
    assert.equal(fs.lstatSync(s.own).isDirectory(), true);
  });
  for (const platform of ["linux", "win32"])
    await t.test(`on ${platform} the same EINVAL is thrown at once`, (t) => {
      const s = scratch(t);
      assert.throws(() => run(s, platform, "mkdirSync", s.own), { code: "EINVAL" });
      assert.equal(fs.existsSync(s.own), false);
    });
  await t.test("on macOS an EINVAL that is not from mkdir is thrown at once", (t) => {
    const s = scratch(t);
    assert.throws(() => run(s, "darwin", "lstatSync", s.project), { code: "EINVAL" });
  });
  await t.test("on macOS an EINVAL that stays is thrown when the bound ends", (t) => {
    const s = scratch(t);
    const started = Date.now();
    assert.throws(() => run(s, "darwin", "mkdirSync", s.own, { times: Infinity }), { code: "EINVAL" });
    assert.ok(Date.now() - started >= OPERATIONAL_FOLDER_RETRY_TOTAL_MS);
    assert.equal(fs.existsSync(s.own), false);
  });
});

// PENDING the user's decision: on Windows a mkdir of a shared level answered
// EPERM while the level existed at the next look (main's push run 47627839924).
// Creation retries EPERM/EBUSY from mkdir of a shared level on Windows only;
// the worker's own level, other calls, other codes and other systems are unchanged.
test("pending: creation on Windows retries EPERM or EBUSY from mkdir of a shared level within the bound, and nothing else", async (t) => {
  const unsafe = () => {
    throw Object.assign(new Error("unsafe"), { code: "UNSAFE" });
  };
  const failure = (code, syscall, file) => Object.assign(new Error(`Synthetic ${code}, ${syscall}`), { code, syscall, path: file });
  const run = (s, platform, method, failAt, code, { times = 1, before = () => {} } = {}) => {
    let thrown = 0;
    const restore = patch(method, function (original, file, ...args) {
      if (file === failAt && thrown < times) {
        thrown++;
        before();
        throw failure(code, method === "mkdirSync" ? "mkdir" : "lstat", file);
      }
      return original.call(this, file, ...args);
    });
    try {
      createOperationalFolders([s.parent, s.project, s.own], { unsafe, platform });
    } finally {
      restore();
    }
  };
  for (const code of ["EPERM", "EBUSY"])
    for (const level of ["parent", "project"])
      await t.test(`the shared ${level} folder exists at the next look, its mkdir answers ${code} once`, (t) => {
        const s = scratch(t);
        run(s, "win32", "mkdirSync", s[level], code, { before: () => fs.mkdirSync(s[level], { recursive: true }) });
        assert.equal(fs.lstatSync(s.own).isDirectory(), true);
      });
  await t.test("the worker's own level that exists is still thrown at once", (t) => {
    const s = scratch(t);
    assert.throws(() => run(s, "win32", "mkdirSync", s.own, "EPERM", { before: () => fs.mkdirSync(s.own, { recursive: true }) }), { code: "EPERM" });
  });
  await t.test("an EPERM from lstat of an existing shared level is thrown at once", (t) => {
    const s = scratch(t);
    fs.mkdirSync(s.project, { recursive: true });
    assert.throws(() => run(s, "win32", "lstatSync", s.project, "EPERM"), { code: "EPERM" });
  });
  await t.test("another code from mkdir of an existing shared level is thrown at once", (t) => {
    const s = scratch(t);
    assert.throws(() => run(s, "win32", "mkdirSync", s.project, "EACCES", { before: () => fs.mkdirSync(s.project, { recursive: true }) }), { code: "EACCES" });
  });
  for (const platform of ["linux", "darwin"])
    await t.test(`on ${platform} the same EPERM is thrown at once`, (t) => {
      const s = scratch(t);
      assert.throws(() => run(s, platform, "mkdirSync", s.project, "EPERM", { before: () => fs.mkdirSync(s.project, { recursive: true }) }), { code: "EPERM" });
      assert.equal(fs.existsSync(s.own), false);
    });
  await t.test("an EPERM that stays is thrown when the bound ends", (t) => {
    const s = scratch(t);
    fs.mkdirSync(s.project, { recursive: true });
    const started = Date.now();
    assert.throws(() => run(s, "win32", "mkdirSync", s.project, "EPERM", { times: Infinity }), { code: "EPERM" });
    assert.ok(Date.now() - started >= OPERATIONAL_FOLDER_RETRY_TOTAL_MS);
    assert.equal(fs.existsSync(s.own), false);
  });
});
