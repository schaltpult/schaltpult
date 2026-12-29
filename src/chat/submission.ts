// A message on its way to the agent, as whoever sends it hands it to the chat.

import type { AttachmentDraft } from "../attachments/attachmentDraft.js";

/** `dropped`: withdrawn before it was sent (Remove, Clear, a closed chat). */
export type SubmissionOutcome = "sent" | "failed" | "uncertain" | "dropped";

/** Who answers for a message that waits. With an owner, the chat itself says
 * nothing about a failure: no row, and no draft that comes back. */
/** The typed failure classes a settled submission may carry (mirrors the acceptance store's union). */
export type SubmissionFailureKind = "agent-refused" | "auth-required" | "session-gone" | "pre-delivery" | "busy";

export type SubmissionOwner = {
  /** Called exactly once. */
  settled(outcome: SubmissionOutcome, detail?: { reason?: string; failureKind?: SubmissionFailureKind }): void;
  /** The user changed the text of the scheduled message. */
  edited?(text: string): void;
};

export type Submission = {
  readonly text: string;
  readonly attachments?: readonly AttachmentDraft[];
  /** v2: a retry repeats the key of its first attempt. Never leaves the host otherwise. */
  readonly idempotencyKey?: string;
  readonly owner?: SubmissionOwner;
  /** A retry: the agent may accept a known key and start no work. */
  readonly settleAfterAcceptance?: true;
};
