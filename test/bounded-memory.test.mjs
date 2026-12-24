import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { addMemory, enabledMemoryScopes, listMemory, MEMORY_LIMITS, removeMemory, renderMemory } from "../scripts/lib/session/bounded-memory.mjs";
import { inspectProject } from "../scripts/lib/session/lode-core.mjs";
import { fixture, pluginRoot, snapshot } from "./helpers/session-work-linkage-fixture.mjs";

const environment = {};
const now = new Date("2026-12-22T09:00:00Z");
const item = (number, text = "note", basis = "test") => `- [m${number}] 2026-12-22 · ${text} · basis: ${basis}`;
const sized = (number, size) => item(number, "x".repeat(size - [...item(number, "")].length));

function project(t) {
  const f = fixture(t),
    files = {
      project: path.join(f.root, ".lode/memory.md"),
      session: path.join(f.root, ".lode/sessions/memory.md"),
      named: path.join(f.root, ".lode/sessions/by-id", f.session.sessionId, "memory.md"),
    };
  const bind = (operation) => (options) => operation({ root: f.root, environment, now, ...options });
  return { ...f, files, add: bind(addMemory), remove: bind(removeMemory), list: bind(listMemory), render: bind(renderMemory) };
}

test("a Project without memory files reads as empty, renders nothing and gains no file", (t) => {
  const p = project(t),
    before = snapshot(p.root);
  for (const scope of ["session", "project"]) {
    const listed = p.list({ scope });
    assert.equal(listed.status, "absent");
    assert.deepEqual(listed.items, []);
    assert.deepEqual(listed.remaining, { items: MEMORY_LIMITS[scope].items, characters: MEMORY_LIMITS[scope].characters });
  }
  assert.equal(p.render(), "");
  assert.deepEqual(snapshot(p.root), before);
});

test("each layer keeps its own file, the Session layer follows the selected Session, and a number is never reused", (t) => {
  const p = project(t);
  assert.equal(p.add({ scope: "project", text: "Use tabs", basis: "user, 22 Dec" }).item.id, "m1");
  p.add({ text: "Default note", basis: "b" });
  p.route(() => p.add({ text: "Named note", basis: "b" }));
  assert.equal(fs.readFileSync(p.files.project, "utf8"), "<!-- lode-memory 1 next=2 -->\n- [m1] 2026-12-22 · Use tabs · basis: user, 22 Dec\n");
  assert.match(fs.readFileSync(p.files.session, "utf8"), /Default note/);
  assert.match(fs.readFileSync(p.files.named, "utf8"), /Named note/);
  assert.deepEqual(
    p.route(() => p.list()).items.map((entry) => entry.text),
    ["Named note"],
  );
  const removed = p.remove({ scope: "project", id: "m1" });
  assert.equal(removed.item.text, "Use tabs");
  assert.deepEqual(removed.memory.items, []);
  assert.equal(p.add({ scope: "project", text: "Next", basis: "b" }).item.id, "m2");
  assert.throws(() => p.remove({ scope: "project", id: "m1" }), { code: "MEMORY_ITEM_NOT_FOUND" });
  // Not hash-tracked: the Project stays ready after memory is written.
  assert.equal(inspectProject(p.root).status, "ready");
});

test("a full layer refuses an add by count and by size, with the current list, and leaves the file as it was", (t) => {
  const p = project(t);
  for (let number = 1; number <= MEMORY_LIMITS.project.items; number += 1) p.add({ scope: "project", text: `Note ${number}`, basis: "b" });
  let before = snapshot(p.root);
  assert.throws(
    () => p.add({ scope: "project", text: "One more", basis: "b" }),
    (error) => error.code === "MEMORY_FULL" && error.memory.items.length === 8 && error.memory.remaining.items === 0,
  );
  assert.deepEqual(snapshot(p.root), before);
  // Exactly at the character limit still fits; one more character does not.
  const lines = [1, 2, 3, 4, 5, 6, 7, 8].map((number) => sized(number, 300));
  fs.writeFileSync(p.files.session, lines.join("\n") + "\n");
  const room = 2500 - 2400 - [...item(9, "")].length;
  before = snapshot(p.root);
  assert.throws(() => p.add({ text: "y".repeat(room + 1), basis: "test" }), { code: "MEMORY_FULL" });
  assert.deepEqual(snapshot(p.root), before);
  assert.deepEqual(p.add({ text: "y".repeat(room), basis: "test" }).memory.used, { items: 9, characters: 2500 });
});

test("limits count code points of the whole stored line and an over-long item is refused, not shortened", (t) => {
  const p = project(t),
    room = 300 - [...item(1, "")].length;
  assert.throws(() => p.add({ text: "😀".repeat(room + 1), basis: "test" }), { code: "MEMORY_ITEM_TOO_LONG" });
  assert(!fs.existsSync(p.files.session));
  const added = p.add({ text: "😀".repeat(room), basis: "test" });
  assert.equal(added.memory.used.characters, 300);
  assert.equal(added.memory.items[0].text, "😀".repeat(room));
});

test("text and basis must be one plain line that reads back as given", (t) => {
  const p = project(t);
  for (const input of [
    {},
    { text: "a" },
    { text: " ", basis: "b" },
    { text: "a", basis: "" },
    { text: 1, basis: "b" },
    { text: "a\nb", basis: "b" },
    { text: "a\u2028b", basis: "b" },
    { text: "a\u0000b", basis: "b" },
    { text: "a", basis: "b · basis: c" },
    { text: "a", basis: "· basis: c" },
  ])
    assert.throws(() => p.add(input), { code: "MEMORY_TEXT_INVALID" });
  assert(!fs.existsSync(p.files.session));
  p.add({ text: "a · basis: inner", basis: "outer" });
  assert.deepEqual([p.list().items[0].text, p.list().items[0].basis], ["a · basis: inner", "outer"]);
  assert.throws(() => p.add({ scope: "global", text: "a", basis: "b" }), { code: "MEMORY_SCOPE_INVALID" });
});

test("a hand-made file is read, foreign lines survive every write byte for byte, and hand edits between calls stay", (t) => {
  const p = project(t),
    foreign = [
      "\uFEFF# My notes\r\n",
      "\r\n",
      "  free text\t \n",
      "- [m7] not an item\r\n",
      "- [m02] 2026-12-22 · leading zero · basis: b\n",
      item(3) + "\r\n",
      "tail without ending",
    ];
  fs.writeFileSync(p.files.session, foreign.join(""));
  assert.equal(p.list().items.length, 1);
  assert.equal(p.list().ignoredLines, 5);
  const added = p.add({ text: "Added", basis: "b" });
  assert.equal(added.item.id, "m8");
  const header = "<!-- lode-memory 1 next=9 -->\r\n",
    body = foreign.join("").slice(1),
    line = "- [m8] 2026-12-22 · Added · basis: b\r\n";
  assert.equal(fs.readFileSync(p.files.session, "utf8"), "\uFEFF" + header + body + "\r\n" + line);
  fs.appendFileSync(p.files.session, "typed by hand\n");
  p.remove({ id: "m8" });
  assert.equal(fs.readFileSync(p.files.session, "utf8"), "\uFEFF" + header + body + "\r\ntyped by hand\n");
  // A header whose number is too low is corrected in place; a removal alone also records it.
  fs.writeFileSync(p.files.session, `intro\n<!-- lode-memory 1 next=2 -->\n${item(5)}\n`);
  p.remove({ id: "m5" });
  assert.equal(fs.readFileSync(p.files.session, "utf8"), "intro\n<!-- lode-memory 1 next=6 -->\n");
});

test("a file pushed over the limit delivers the leading part, says how many are outside, and refuses an add until it fits", (t) => {
  const p = project(t);
  fs.writeFileSync(p.files.project, Array.from({ length: 10 }, (_, index) => item(index + 1, `note ${index + 1}`)).join("\n") + "\n" + sized(20, 251) + "\n");
  const listed = p.list({ scope: "project" });
  assert.equal(listed.itemsOutsideLimit, 2);
  assert.equal(listed.ignoredLines, 1);
  assert.deepEqual(
    listed.items.filter((entry) => !entry.delivered).map((entry) => entry.id),
    ["m9", "m10"],
  );
  const text = p.render();
  assert.match(text, /note 8 /);
  assert.doesNotMatch(text, /note 9 |xxxx/);
  assert.match(text, /\(2 more in \.lode\/memory\.md are outside the limit and not shown\.\)$/);
  const before = snapshot(p.root);
  assert.throws(() => p.add({ scope: "project", text: "a", basis: "b" }), { code: "MEMORY_FULL" });
  assert.deepEqual(snapshot(p.root), before);
  for (const id of ["m9", "m10", "m1"]) p.remove({ scope: "project", id });
  assert.equal(p.add({ scope: "project", text: "a", basis: "b" }).item.id, "m21");
  // The leading run ends at the first item that does not fit, even if a later one would.
  fs.writeFileSync(p.files.project, [250, 250, 250, 250, 250, 100].map((size, index) => sized(index + 1, size)).join("\n"));
  assert.equal(p.list({ scope: "project" }).itemsOutsideLimit, 2);
});

test("an item line over the limit for one item is named at the start; a person's own notes are not", (t) => {
  const p = project(t);
  fs.writeFileSync(p.files.project, ["my own heading", item(1), sized(2, 251), item(3)].join("\n") + "\n");
  fs.writeFileSync(p.files.session, [sized(1, 301), sized(2, 400)].join("\n") + "\n");
  assert.deepEqual(p.render().split("\n").slice(1), [
    "Project memory:",
    item(1),
    item(3),
    "(1 more in .lode/memory.md is not shown: one project memory item may have 250 characters, counting its number, date and basis.)",
    "Session memory:",
    "(2 more in .lode/sessions/memory.md are not shown: one session memory item may have 300 characters, counting its number, date and basis.)",
  ]);
  // The line is no reason to refuse an item that fits.
  assert.equal(p.add({ scope: "project", text: "a", basis: "b" }).item.id, "m4");
  fs.writeFileSync(p.files.project, "my own heading\n");
  fs.rmSync(p.files.session);
  assert.equal(p.render(), "");
});

test("an unusable file is reported, delivers nothing of its own and is never written", (t) => {
  const p = project(t),
    cases = [
      ["MEMORY_FILE_NOT_UTF8", () => fs.writeFileSync(p.files.session, Buffer.from([0x2d, 0xff, 0xfe]))],
      ["MEMORY_FILE_TOO_LARGE", () => fs.writeFileSync(p.files.session, item(1) + "\n" + "z".repeat(64 * 1024))],
      ["MEMORY_FORMAT_UNSUPPORTED", () => fs.writeFileSync(p.files.session, `<!-- lode-memory 2 next=2 kept -->\n${item(1, "SECRETLY")}\n`)],
      ["MEMORY_FILE_NOT_REGULAR", () => fs.mkdirSync(p.files.session)],
      [
        "MEMORY_FILE_NOT_REGULAR",
        () => {
          fs.writeFileSync(path.join(p.base, "elsewhere.md"), item(1, "SECRETLY"));
          fs.linkSync(path.join(p.base, "elsewhere.md"), p.files.session);
        },
      ],
    ];
  p.add({ scope: "project", text: "Kept", basis: "b" });
  for (const [code, prepare] of cases) {
    prepare();
    const before = snapshot(p.root),
      listed = p.list();
    assert.equal(listed.status, "unusable");
    assert.equal(listed.unusable.reasonCode, code);
    for (const operation of [() => p.add({ text: "a", basis: "b" }), () => p.remove({ id: "m1" })])
      assert.throws(operation, (error) => error.code === code && error.memory.status === "unusable");
    const text = p.render();
    assert.match(text, /· Kept ·/);
    assert.match(text, /\.lode\/sessions\/memory\.md was not used: /);
    assert.doesNotMatch(text, /SECRETLY|zzz/);
    assert.deepEqual(snapshot(p.root), before);
    fs.rmSync(p.files.session, { recursive: true });
  }
  // Foreign lines count toward the 64 KiB, so an add must not push the file past it.
  fs.writeFileSync(p.files.session, "z".repeat(64 * 1024 - 20));
  assert.throws(() => p.add({ text: "a", basis: "b" }), { code: "MEMORY_FILE_TOO_LARGE" });
});

test("a symbolic link is never followed", (t) => {
  const p = project(t),
    target = path.join(p.base, "target.md");
  fs.writeFileSync(target, item(1, "SECRETLY"));
  try {
    fs.symlinkSync(target, p.files.session);
  } catch (error) {
    if (error.code !== "EPERM") throw error;
    // Windows without the symlink privilege: a junction above the file is the case that exists there.
    const folder = path.dirname(p.files.named);
    fs.rmSync(p.files.named, { force: true });
    fs.renameSync(folder, path.join(p.base, "moved"));
    fs.symlinkSync(path.join(p.base, "moved"), folder, "junction");
    assert.throws(() => p.route(() => p.add({ text: "a", basis: "b" })), { code: "SESSION_PATH_ESCAPE" });
    assert(!fs.existsSync(path.join(p.base, "moved/memory.md")));
    return;
  }
  assert.equal(p.list().unusable.reasonCode, "MEMORY_FILE_NOT_REGULAR");
  assert.throws(() => p.add({ text: "a", basis: "b" }), { code: "MEMORY_FILE_NOT_REGULAR" });
  assert.equal(fs.readFileSync(target, "utf8"), item(1, "SECRETLY"));
});

test("an item number used twice by hand is not guessed at", (t) => {
  const p = project(t);
  fs.writeFileSync(p.files.session, `${item(1, "one")}\n${item(1, "two")}\n`);
  const before = snapshot(p.root);
  assert.throws(() => p.remove({ id: "m1" }), { code: "MEMORY_ITEM_AMBIGUOUS" });
  assert.deepEqual(snapshot(p.root), before);
});

test("the delivery text puts the Project layer first and gives the age of an item older than 45 days", (t) => {
  const p = project(t);
  p.add({ text: "Session note", basis: "b" });
  p.add({ scope: "project", text: "Aged", basis: "b", now: new Date("2026-11-06T23:59:59Z") });
  p.add({ scope: "project", text: "Edge", basis: "b", now: new Date("2026-11-07T00:00:00Z") });
  const lines = p.render().split("\n");
  assert.match(lines[0], /^Lode memory: .*the current request, constraints and cancellations come first\.$/);
  assert.deepEqual(lines.slice(1), [
    "Project memory:",
    "- [m1] 2026-11-06 · Aged · basis: b (46 days old)",
    "- [m2] 2026-11-07 · Edge · basis: b",
    "Session memory:",
    "- [m1] 2026-12-22 · Session note · basis: b",
  ]);
  assert.doesNotMatch(p.render({ scopes: ["project"] }), /Session/);
});

test("LODE_AGENT_MEMORY governs reading, writing and delivery, and an unknown value means session", (t) => {
  const p = project(t);
  p.add({ text: "Session note", basis: "b" });
  p.add({ scope: "project", text: "Project note", basis: "b" });
  assert.deepEqual(enabledMemoryScopes({}), ["project", "session"]);
  assert.deepEqual(enabledMemoryScopes({ LODE_AGENT_MEMORY: "all" }), ["project", "session"]);
  const before = snapshot(p.root);
  for (const value of ["session", "ALL", "typo"]) {
    const off = { environment: { LODE_AGENT_MEMORY: value }, scope: "project" };
    assert.throws(() => p.list(off), { code: "MEMORY_SCOPE_DISABLED" });
    assert.throws(() => p.add({ ...off, text: "a", basis: "b" }), { code: "MEMORY_SCOPE_DISABLED" });
    assert.throws(() => p.remove({ ...off, id: "m1" }), { code: "MEMORY_SCOPE_DISABLED" });
    assert.match(p.render(off), /Session note/);
    assert.doesNotMatch(p.render(off), /Project/);
  }
  const none = { environment: { LODE_AGENT_MEMORY: "none" } };
  assert.equal(p.render(none), "");
  assert.throws(() => p.list(none), { code: "MEMORY_SCOPE_DISABLED" });
  assert.deepEqual(snapshot(p.root), before);
});

test("an editor saving between Lode's read and its write is not overwritten", (t) => {
  const p = project(t);
  p.add({ text: "First", basis: "b" });
  // The staged file is opened after the memory file was read and before it is replaced.
  const open = fs.openSync;
  let saves = 0;
  t.mock.method(fs, "openSync", (file, flags, ...rest) => {
    if (flags === "wx" && path.basename(String(file)).startsWith(".memory.md.") && saves < 1) {
      saves += 1;
      fs.appendFileSync(p.files.session, "typed while Lode was writing\n");
    }
    return open(file, flags, ...rest);
  });
  p.add({ text: "Second", basis: "b" });
  assert.equal(saves, 1);
  assert.equal(
    fs.readFileSync(p.files.session, "utf8"),
    "<!-- lode-memory 1 next=3 -->\n- [m1] 2026-12-22 · First · basis: b\ntyped while Lode was writing\n- [m2] 2026-12-22 · Second · basis: b\n",
  );
});

test("processes adding at the same moment lose no line and share no number", async (t) => {
  const p = project(t),
    module = pathToFileURL(path.join(pluginRoot, "scripts/lib/session/bounded-memory.mjs")).href,
    source = `import { addMemory } from ${JSON.stringify(module)};
      const [root, name] = process.argv.slice(1), done = [];
      process.stdout.write("ready\\n");
      process.stdin.once("data", () => {
        for (let index = 0; index < 4; index += 1)
          try { done.push(addMemory({ root, scope: "project", text: name + index, basis: "b", environment: {} }).item.id); } catch (error) { done.push(error.code); }
        process.stdout.write(JSON.stringify(done));
        process.exit();
      });`;
  const workers = ["a", "b", "c"].map((name) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", source, p.root, name], { stdio: ["pipe", "pipe", "inherit"], windowsHide: true });
    let output = "";
    const ready = new Promise((resolve) => child.stdout.on("data", (data) => ((output += data), output.includes("ready\n") && resolve())));
    const closed = new Promise((resolve) => child.on("close", () => resolve(JSON.parse(output.replace("ready\n", "")))));
    return { child, ready, closed };
  });
  await Promise.all(workers.map((worker) => worker.ready));
  for (const worker of workers) worker.child.stdin.write("go\n");
  const results = (await Promise.all(workers.map((worker) => worker.closed))).flat(),
    listed = p.list({ scope: "project" });
  assert.equal(results.filter((result) => result === "MEMORY_FULL").length, 4);
  assert.deepEqual(
    listed.items.map((entry) => entry.id),
    ["m1", "m2", "m3", "m4", "m5", "m6", "m7", "m8"],
  );
  assert.deepEqual(results.filter((result) => result !== "MEMORY_FULL").sort(), ["m1", "m2", "m3", "m4", "m5", "m6", "m7", "m8"]);
});
