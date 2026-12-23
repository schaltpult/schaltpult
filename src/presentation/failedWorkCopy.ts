// What every client says about a message that was not delivered.

// --- UI-SPEC §13 copy, declared once --------------------------------------

/** §13 #14. */
export const OUTCOME_FAILED = "Not delivered";
/** §13 #15. */
export const OUTCOME_UNCERTAIN = "Delivery uncertain";
/** §13 #16. */
export const MEANING_FAILED = "The agent did not run this message.";
/** §13 #17. */
export const MEANING_UNCERTAIN = "The agent may have run this message. It was not sent again.";
/** §13 #19. */
export const PREVIEW_ONE_ATTACHMENT = "1 attachment";
/** §13 #20. */
export const PREVIEW_NO_TEXT = "No message text";
/** §13 #21/#22. */
export const DETAIL_SHOW = "Show full message";
export const DETAIL_HIDE = "Hide full message";
/** §13 #24. */
export const RECOVER_LABEL = "Recover";
/** V9 §13 (D6c): resend an uncertain message with its stored key. */
export const RETRY_LABEL = "Retry";
/** §13 #27. */
export const DISCARD_LABEL = "Discard";
/** §13 #30. */
export const DISCARD_PROMPT = "Discard this message? It cannot be recovered.";
/** §13 #33/#34. */
export const CONFLICT_HEADING_DRAFT = "This tab already has a draft";
export const CONFLICT_HEADING_RETAINED = "This tab already has retained unsent work";
/** §13 #35. */
export const CONFLICT_BODY = "Choose how to recover the failed message.";
/** §13 #37-#39. */
export const CONFLICT_REPLACE = "Replace";
export const CONFLICT_APPEND = "Append";
export const CONFLICT_CANCEL = "Cancel";
/** §13 #40-#43. */
export const RECOVERED_DRAFT = "Recovered the failed message into this tab's draft. It is not sent.";
export const RECOVERED_RETAINED = "Recovered the failed message into this tab's retained unsent work. It is not sent.";
export const REPLACED_DRAFT = "Replaced this tab's draft with the failed message. It is not sent.";
export const APPENDED_DRAFT = "Appended the failed message to this tab's draft. It is not sent.";
/** §13 #44. */
export const RECOVERY_NOT_CONFIRMED = "Recovery was not confirmed. The failed message is still listed.";
/** V9: a successful retry consumed the row. */
export const RETRIED_SENTENCE = "Sent the failed message again.";
/** §13 #48. */
export const DISCARDED_SENTENCE = "Discarded the failed message.";
/** §13 #50. */
export const DISCARD_CANCELLED = "Discard cancelled. The failed message is still listed.";
/** §13 #53/#54. */
export const INSERTED_FAILED = "A message failed to send. It is under Failed to send.";
export const INSERTED_UNCERTAIN = "A message's delivery is uncertain. It is under Failed to send.";

/** §13 #45, with the host's inert reason before the final period. */
export function couldntRecover(reason: string): string {
  return `Couldn't recover this message: ${reason}. It is still listed.`;
}

/** §13 #49. */
export function couldntDiscard(reason: string): string {
  return `Couldn't discard this message: ${reason}. It is still listed.`;
}

/** V9: a failed retry keeps the row with the new reason. */
export function couldntRetry(reason: string): string {
  return `Couldn't send this message again: ${reason}. It is still listed.`;
}

/** The chat a message belongs to is gone; the host still lists the message. */
export const ORIGIN_GONE = "That conversation is no longer open. The failed message is still listed.";

export function recoveredSentence(destination: "draft" | "retained", resolution: string | undefined): string {
  if (destination === "retained") return RECOVERED_RETAINED;
  if (resolution === "replace") return REPLACED_DRAFT;
  if (resolution === "append") return APPENDED_DRAFT;
  return RECOVERED_DRAFT;
}

/** The host refused what was asked; an unnamed request was a recovery. */
export function refusedSentence(intent: "recover" | "discard" | "retry" | undefined, reason: string): string {
  if (intent === "retry") return couldntRetry(reason);
  if (intent === "discard") return couldntDiscard(reason);
  return reason === "not-presented" || reason === "origin-gone" ? ORIGIN_GONE : couldntRecover(reason);
}

/** §13 #47: the conflict's own cancellation, never the discard sentence. */
export function conflictCancelled(variant: "draft" | "retained"): string {
  const destination = variant === "retained" ? "retained unsent work" : "draft";
  return `Recovery cancelled. The failed message and this tab's ${destination} were not changed.`;
}

/** §13 #36. */
export function conflictOpened(variant: "draft" | "retained"): string {
  return `${variant === "retained" ? CONFLICT_HEADING_RETAINED : CONFLICT_HEADING_DRAFT}. Choose Replace, Append or Cancel.`;
}

/** §13 #37-#39: the accessible names, stopped-work variant substituted. */
export function conflictNames(variant: "draft" | "retained"): {
  replace: string;
  append: string;
  cancel: string;
} {
  const destination = variant === "retained" ? "retained unsent work" : "draft";
  return {
    replace: `Replace this tab's ${destination} with the failed message`,
    append: `Append the failed message to this tab's ${destination}`,
    cancel: "Cancel recovery and keep both",
  };
}
