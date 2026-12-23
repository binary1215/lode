import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import readline from "node:readline";
import { PassThrough } from "node:stream";
import test from "node:test";
import { jsonLine, readJsonLines } from "../scripts/lib/core/json-lines.mjs";

const server = path.resolve(import.meta.dirname, "../scripts/mcp-server.mjs");

test("only a line feed ends a line, whatever the chunks are", async () => {
  const sent = ['{"a":"one\u2028two\u2029three\u0085four"}', "", '{"b":"한글 🙂"}', '{"c":"no line end"}'];
  const bytes = Buffer.from(`${sent[0]}\n${sent[1]}\r\n${sent[2]}\r\n${sent[3]}`);
  for (const size of [1, 7, bytes.length]) {
    const stream = new PassThrough();
    const got = [];
    const lines = readJsonLines(stream);
    lines.on("line", (line) => got.push(line));
    const closed = new Promise((resolve) => lines.once("close", resolve));
    for (let at = 0; at < bytes.length; at += size) stream.write(bytes.subarray(at, at + size));
    stream.end();
    await closed;
    assert.deepEqual(got, sent);
  }
});

test("close stops reading and is reported once", async () => {
  const stream = new PassThrough();
  const lines = readJsonLines(stream);
  let closed = 0;
  lines.on("close", () => (closed += 1));
  lines.on("line", () => assert.fail("nothing is read after close"));
  lines.close();
  lines.close();
  stream.write("late\n");
  stream.end();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(closed, 1);
});

test("a written line holds no other line separator and means the same value", () => {
  const value = { "k\u2028": ["a\u2029b", "\\u2028", "한글 🙂\r\n"] };
  const line = jsonLine(value);
  assert.match(line, /^[^\n\r\u2028\u2029]*\n$/);
  assert.deepEqual(JSON.parse(line), value);
});

test("a client with node:readline gets the server's answer whole", async (t) => {
  const child = spawn(process.execPath, [server], { stdio: ["pipe", "pipe", "ignore"] });
  t.after(() => child.kill());
  const answered = new Promise((resolve) => readline.createInterface({ input: child.stdout }).once("line", resolve));
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: "a\u2028b\u2029c", method: "ping" })}\n`);
  assert.equal(JSON.parse(await answered).id, "a\u2028b\u2029c");
});

test("the MCP server answers a request that holds an unescaped U+2028", async (t) => {
  const child = spawn(process.execPath, [server], { stdio: ["pipe", "pipe", "ignore"] });
  t.after(() => child.kill());
  const answers = [];
  const closed = new Promise((resolve) => child.once("close", resolve));
  const answered = new Promise((resolve) => readJsonLines(child.stdout).on("line", (line) => resolve(answers.push(JSON.parse(line)))));
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: "a\u2028b", method: "ping" })}\n`);
  await answered;
  assert.deepEqual(
    answers.map((answer) => answer.id),
    ["a\u2028b"],
  );
  child.stdin.end();
  await closed;
});
