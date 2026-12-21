// One debug line per accepted UI command, shared by the VS Code views and the web
// channel. Only the listed identity fields are read; texts, values and paths are not.

import { fieldsOf } from "../util/guards.js";
import type { Log } from "../util/log.js";
import { safeToken } from "../util/wireTrace.js";

/** Commands a view sends on its own, many per second or per keystroke. */
const CONTINUOUS = new Set([
  "chat/draft",
  "chat/anchor",
  "chat/partial-form",
  "chat/popup-state",
  "child/viewport",
  "overview/local-ui",
  "ui/composer-height",
]);

const FIELDS = ["projectId", "chatId", "childId", "interactionId", "sessionId", "agentName", "configId", "optionId", "methodId", "toolCallId", "key", "scope", "code", "episode", "mode"] as const;

function describeCommand(source: Record<string, unknown>): string {
  const command = safeToken(source.command);
  // This one command carries its agent as `name`.
  const fields = command === "welcome/click" ? { ...source, agentName: source.name } : source;
  const parts = FIELDS.flatMap((name) => {
    const value = fields[name];
    if (value === undefined || value === null || typeof value === "object") return [];
    // Agent names are the user's own configuration keys and may hold spaces.
    return [`${name}=${name === "agentName" ? JSON.stringify(String(value).slice(0, 80)) : safeToken(value)}`];
  });
  if (typeof fields.text === "string") parts.push(`textChars=${fields.text.length}`);
  for (const name of ["attachments", "attachmentIds"]) {
    const list = fields[name];
    if (Array.isArray(list)) parts.push(`${name}=${list.length}`);
  }
  return `${command}${parts.length > 0 ? ` (${parts.join(", ")})` : ""}`;
}

/** The trace text, or undefined for a command that is not worth a line. */
export function describeUiCommand(intent: object): string | undefined {
  const fields = fieldsOf(intent);
  const command = safeToken(fields.command);
  if (CONTINUOUS.has(command) || command.endsWith("/ack")) return undefined;
  return `ui: ${describeCommand(fields)}`;
}

/** One line for a refused UI command, naming it. A view can still send for a chat that
 * closed a moment ago; that is expected and logs at debug, every other refusal at warn. */
export function logRefusedCommand(
  log: Log,
  what: string,
  raw: unknown,
  reason: string,
  closedRecently: (chatId: string) => boolean,
): void {
  const fields = fieldsOf(raw);
  const late = /unknown chat|not an open chat/.test(reason)
    && typeof fields.chatId === "string" && closedRecently(fields.chatId);
  const line = `${what} (${reason}): ${describeCommand(fields)}`;
  if (late) log.debug(`${line}, the chat just closed`);
  else log.warn(line);
}
