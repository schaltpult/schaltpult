// The shell's local backstop for a captured command
// that cannot reach an open socket. Pure — no DOM and no socket access.
/** Builds the one terminal frame a dropped captured command earns, or null.
 * Only bounded ids copied from the command plus a fixed reason/outcome; every
 * frame is built from named fields, never by spreading the input. */
export function capturedOfflineFrame(
  message: Record<string, unknown>,
  projectId: string,
): Record<string, unknown> | null {
  const { command, chatId, toolCallId } = message;
  if (typeof chatId !== "string" || chatId.length === 0) return null;
  if (typeof toolCallId !== "string" || toolCallId.length === 0) return null;
  // The displayed child's own row is the only scope this local answer
  // may reach; the renderer drops an unscoped frame in a child view.
  const childId = typeof message.childId === "string" ? { childId: message.childId } : {};
  const field: "input" | "output" = message.field === "output" ? "output" : "input";
  if (command === "captured/copy-result") {
    return { t: "captured/copy-outcome", chatId, ...childId, toolCallId, field, outcome: "failed" };
  }
  if (command !== "captured/body" && command !== "captured/copy" && command !== "captured/resolve") return null;
  const diffIndex = message.diffIndex;
  if (typeof diffIndex === "number" && Number.isInteger(diffIndex)) {
    return { t: "captured/refused", projectId, chatId, ...childId, toolCallId, kind: "diff", reason: "unavailable", diffIndex };
  }
  return { t: "captured/refused", projectId, chatId, ...childId, toolCallId, kind: "raw", reason: "unavailable", field };
}

/** The enabled captured command controls join the shell's connection gate.
 * `:not(:disabled)` matters: the gate restores the prior `aria-disabled` when
 * it unmarks, so a control that owns its own disabled state (pending,
 * truncated, unavailable) must never be marked — a stale restore would leave
 * `aria-disabled` on a control that has since been enabled. */
export const CAPTURED_CONTROL_SELECTORS: readonly string[] = [
  ".tool .disclosure .copy-btn:not(:disabled)",
  ".tool .diff-row .review-diff:not(:disabled)",
];
