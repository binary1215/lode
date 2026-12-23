// Which delivered prompts a person did not type, by marks that stand in the
// delivery itself. A Host runs its prompt event for other deliveries too, and
// no command Hook has a field for the sender. So only these envelopes count,
// and only at the start of the text: the same words inside a prompt are part of
// what a person wrote. Everything else stays, with an unverified origin.

// Lode's own message to another conversation (renderInjection in
// conversation-messaging.mjs). It arrives as an ordinary prompt where Lode
// hands it to the Host itself: Codex's shared engine and OpenCode.
const LODE_MESSAGE = /^Same-project conversation (?:message\.\nid: |notice\.\nnotice: )/;

// Claude Code. The two message tags are named in the Agent SDK reference
// (peer messages), the reminder tag in the glossary. The task tag and the lines
// before the tags are observed in deliveries, not documented; when Claude Code
// changes them, such a delivery is kept again with an unverified origin.
const REMINDER = /^\s*<system-reminder( id="[^"]*")?>/;
const PEER_MESSAGE =
  /^\s*(?:Another Claude session sent a message(?: while you were working)?:\s*)?<(cross-session-message|agent-message)(?:\s[^>]*)?>[\s\S]*<\/\1>/;
const TASK_NOTIFICATION = /^\s*(?:\[SYSTEM NOTIFICATION - NOT USER INPUT\]\n(?:[^\n]*\n)*?)?<task-notification>[\s\S]*<\/task-notification>/;

// The text after one leading reminder, or null when none stands there. The
// closing tag of a reminder with an id may repeat the id or be plain.
function afterReminder(text) {
  const open = REMINDER.exec(text);
  if (!open) return null;
  for (const close of new Set([`</system-reminder${open[1] ?? ""}>`, "</system-reminder>"])) {
    const end = text.indexOf(close, open[0].length);
    if (end >= 0) return text.slice(end + close.length);
  }
  return null;
}

// The text a person may have typed, or null when the delivery is marked as
// something else. Reminders that Claude Code puts before a prompt are left out.
// Words after a message or task tag go with it: Claude Code puts a note of its
// own after a message, and nothing tells that note from typed words.
export function possiblyTypedPrompt(runtime, text) {
  if (typeof text !== "string" || LODE_MESSAGE.test(text)) return null;
  if (runtime !== "claude") return text;
  let rest = text;
  for (let next = afterReminder(rest); next !== null; next = afterReminder(rest)) rest = next;
  if (rest !== text && !rest.trim()) return null;
  return PEER_MESSAGE.test(rest) || TASK_NOTIFICATION.test(rest) ? null : rest;
}
