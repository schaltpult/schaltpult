// The synchronous pre-acceptance representability
// check. It shares the block-builder's byte routine so the browser and the
// real prompt build can never disagree about what this connection can send.
// Pure and synchronous: no fs, no vscode, never mutates or retains a draft.
import type { AttachmentDraft } from "./attachmentDraft.js";
import { promptBlocksOf, type ByteCapabilities } from "./blockBuilder.js";
import {
  MAX_PROMPT_FRAME_BYTES,
  PROMPT_SESSION_ID_RESERVE_BYTES,
  promptFrameBytes,
} from "./promptBudget.js";

type PreflightCapabilities = ByteCapabilities;

export type PreflightVerdict =
  | { ok: true; frameBytes: number }
  | { ok: false; refusal: "unrepresentable"; attachmentId: string; reason: string }
  | { ok: false; refusal: "too-large"; frameBytes: number };

export function preflightUpload(input: {
  text: string;
  drafts: readonly AttachmentDraft[];
  capabilities: PreflightCapabilities;
  maxFrameBytes?: number;
}): PreflightVerdict {
  // Measure the same blocks the real prompt build produces.
  const built = promptBlocksOf(input.text, input.drafts, input.capabilities);
  const failed = built.outcomes.find((outcome): outcome is Extract<typeof outcome, { status: "failed" }> => outcome.status === "failed");
  if (failed !== undefined) {
    return {
      ok: false,
      refusal: "unrepresentable",
      attachmentId: failed.attachmentId,
      reason: failed.reason,
    };
  }
  // The id is minted by session/new after the gate, so reserve room for it.
  const frameBytes = promptFrameBytes("", built.blocks) + PROMPT_SESSION_ID_RESERVE_BYTES;
  if (frameBytes > (input.maxFrameBytes ?? MAX_PROMPT_FRAME_BYTES)) {
    return { ok: false, refusal: "too-large", frameBytes };
  }
  return { ok: true, frameBytes };
}
