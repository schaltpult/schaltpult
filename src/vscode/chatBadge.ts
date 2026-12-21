// The VS Code chat view's badge: the count of current error and warning
// messages held by the host MessageCenter. Pure; zero at empty (no badge).

import type { MessageCenter } from "../messages/messageCenter.js";
import type { ChatBadge } from "./chatSurface.js";

export function chatBadgeFor(center: Pick<MessageCenter, "snapshot">): ChatBadge | undefined {
  const messages = center.snapshot({}).filter(
    (message) => message.severity === "error" || message.severity === "warning",
  );
  if (messages.length === 0) return undefined;
  const errors = messages.filter((message) => message.severity === "error").length;
  const warnings = messages.length - errors;
  const parts: string[] = [];
  if (errors > 0) parts.push(`${errors} error${errors === 1 ? "" : "s"}`);
  if (warnings > 0) parts.push(`${warnings} warning${warnings === 1 ? "" : "s"}`);
  return { value: messages.length, tooltip: `Messages: ${parts.join(", ")}` };
}
