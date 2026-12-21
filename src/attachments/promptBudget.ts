// The exact serialized session/prompt frame budget. The SDK
// enforces 32 MiB only on inbound frames; the client must self-limit before
// the RPC. Measure the real ndjson frame, never a raw-size estimate.

import type { ContentBlock } from "@agentclientprotocol/sdk/unstable";

export const MAX_PROMPT_FRAME_BYTES = 32 * 1024 * 1024;

/** Conservative room for a sessionId minted by session/new after the gate. */
export const PROMPT_SESSION_ID_RESERVE_BYTES = 256;

/** UTF-8 bytes of the full JSON-RPC request plus its trailing newline. */
export function promptFrameBytes(sessionId: string, prompt: readonly ContentBlock[]): number {
  const message = {
    jsonrpc: "2.0",
    // Conservative 16-digit id vs the SDK's request counter.
    id: Number.MAX_SAFE_INTEGER,
    method: "session/prompt",
    params: { sessionId, prompt },
  };
  return Buffer.byteLength(JSON.stringify(message) + "\n", "utf8");
}

/** Whole-prompt rejection — deliberately not an AttachmentSendError, so the
 * failure never routes to per-chip attachment errors. */
export class PromptTooLargeError extends Error {
  readonly frameBytes: number;
  constructor(frameBytes: number) {
    const mib = (frameBytes / (1024 * 1024)).toFixed(1);
    super(`this prompt is too large to send (${mib} MiB; the limit is 32 MiB). Remove or shrink an attachment and try again.`);
    this.name = "PromptTooLargeError";
    this.frameBytes = frameBytes;
  }
}
