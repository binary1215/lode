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
// before the tags are not documented; they are what Claude Code delivers.
const REMINDER = /^\s*<system-reminder( id="[^"]*")?>[\s\S]*?<\/system-reminder\1>/;
const PEER_MESSAGE = /^\s*(?:Another Claude session sent a message(?: while you were working)?:\s*)?<(cross-session-message|agent-message)(?:\s[^>]*)?>[\s\S]*<\/\1>/;
const TASK_NOTIFICATION = /^\s*(?:\[SYSTEM NOTIFICATION - NOT USER INPUT\]\n(?:[^\n]*\n)*?)?<task-notification>[\s\S]*<\/task-notification>/;

// The text a person may have typed, or null when the delivery is marked as
// something else. Reminders that Claude Code puts before a prompt are left out.
export function possiblyTypedPrompt(runtime, text) {
  if (typeof text !== "string" || LODE_MESSAGE.test(text)) return null;
  if (runtime !== "claude") return text;
  let rest = text;
  while (REMINDER.test(rest)) rest = rest.replace(REMINDER, "");
  if (rest !== text && !rest.trim()) return null;
  return PEER_MESSAGE.test(rest) || TASK_NOTIFICATION.test(rest) ? null : rest;
}
