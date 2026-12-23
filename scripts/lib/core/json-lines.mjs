import { EventEmitter } from "node:events";
import { StringDecoder } from "node:string_decoder";

// The lines of a newline-delimited JSON stream. Only a line feed ends a line:
// JSON may hold U+2028 and U+2029 unescaped inside a string, and node:readline
// would cut a request there. Emits "line" (without a trailing carriage return)
// and, once, "close"; close() stops reading.
export function readJsonLines(stream) {
  const lines = new EventEmitter();
  const decoder = new StringDecoder("utf8");
  let pending = [],
    closed = false;
  const finish = () => {
    if (closed) return;
    const line = pending.join("");
    pending = [];
    lines.emit("line", line.endsWith("\r") ? line.slice(0, -1) : line);
  };
  const take = (text) => {
    const parts = text.split("\n");
    pending.push(parts[0]);
    for (const part of parts.slice(1)) {
      finish();
      pending.push(part);
    }
  };
  const onData = (chunk) => take(decoder.write(chunk));
  const onEnd = () => {
    take(decoder.end());
    if (pending.some(Boolean)) finish();
    lines.close();
  };
  lines.close = () => {
    if (closed) return;
    closed = true;
    stream.off("data", onData).off("end", onEnd).off("close", onEnd);
    stream.pause();
    lines.emit("close");
  };
  stream.on("data", onData).on("end", onEnd).on("close", onEnd);
  return lines;
}
