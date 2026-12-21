// The synchronous pre-acceptance representability
// check. It shares the block-builder's byte routine so the browser and the
// real prompt build can never disagree about what this connection can send.
// Pure and synchronous: no fs, no vscode, never mutates or retains a draft.
import type { ContentBlock } from "@agentclientprotocol/sdk/unstable";
import type { AttachmentDraft } from "./attachmentDraft.js";
import { representByteAttachment, type ByteCapabilities } from "./blockBuilder.js";
import {
  MAX_PROMPT_FRAME_BYTES,
  PROMPT_SESSION_ID_RESERVE_BYTES,
  promptFrameBytes,
} from "./promptBudget.js";

export type PreflightCapabilities = ByteCapabilities;

export type PreflightVerdict =
  | { ok: true; frameBytes: number }
  | { ok: false; refusal: "unrepresentable"; attachmentId: string; reason: string }
  | { ok: false; refusal: "too-large"; frameBytes: number };

/** A draft with no host-held bytes has no representation on this wire. */
const NO_HELD_BYTES = "this attachment has no host-held bytes to send";

export function preflightUpload(input: {
  text: string;
  drafts: readonly AttachmentDraft[];
  capabilities: PreflightCapabilities;
  maxFrameBytes?: number;
}): PreflightVerdict {
  const total = { bytes: 0 };
  const blocks: ContentBlock[] = [{ type: "text", text: input.text }];
  for (const draft of input.drafts) {
    if (!("imageBytes" in draft || "bytes" in draft)) {
      return { ok: false, refusal: "unrepresentable", attachmentId: draft.id, reason: NO_HELD_BYTES };
    }
    const representation = representByteAttachment(draft, input.capabilities, total);
    if (representation.status === "failed") {
      return {
        ok: false,
        refusal: "unrepresentable",
        attachmentId: draft.id,
        reason: representation.reason,
      };
    }
    blocks.push(representation.block);
  }
  // The id is minted by session/new after the gate, so reserve room for it.
  const frameBytes = promptFrameBytes("", blocks) + PROMPT_SESSION_ID_RESERVE_BYTES;
  if (frameBytes > (input.maxFrameBytes ?? MAX_PROMPT_FRAME_BYTES)) {
    return { ok: false, refusal: "too-large", frameBytes };
  }
  return { ok: true, frameBytes };
}
