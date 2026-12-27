// The words stored and shown for a message that failed. An agent's error can
// repeat its launch values, so its text never leaves here unredacted.

import { RequestError } from "@agentclientprotocol/sdk/unstable";
import { MAY_HAVE_RUN_REASON, NOT_SENT_CANCELLED_REASON } from "../domain/failedWorkReasons.js";
import { errorMessage } from "../util/errorMessage.js";
import { classifyPromptFailure } from "../util/errors.js";

/** What ACP v2 lets the host know for certain; undefined when only the error itself tells. */
export function knownFailureReason(error: unknown): string | undefined {
  const { outcome } = classifyPromptFailure(error);
  if (outcome === "cancelled") return NOT_SENT_CANCELLED_REASON;
  return outcome === "uncertain" && !(error instanceof RequestError) ? MAY_HAVE_RUN_REASON : undefined;
}

export function promptFailureReason(error: unknown, options: { v2: boolean; redact: (text: string) => string }): string {
  return (options.v2 ? knownFailureReason(error) : undefined) ?? options.redact(errorMessage(error));
}
