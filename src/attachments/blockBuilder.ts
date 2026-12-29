// Attachment bytes → ACP ContentBlock construction —
// the ONLY place prompt blocks are built (host-owned prompt construction).
// Field names per the installed SDK's contracts (09-RESEARCH).

import type { ContentBlock } from "@agentclientprotocol/sdk/unstable";
import { MAX_CLIENT_FILE_TOTAL_BYTES } from "./limits.js";
import { extensionOf, perFileByteCap } from "./admission.js";
import type { AttachmentDraft, AttachmentKind } from "./attachmentDraft.js";
import { sniffAudioMime } from "./sniff.js";

/** Explicit representation: embedded text (TextResourceContents). */
export function embeddedTextBlock(uri: string, text: string, mimeType?: string): ContentBlock {
  return {
    type: "resource",
    resource: {
      uri,
      text,
      ...(mimeType !== undefined ? { mimeType } : {}),
    },
  };
}

const IMAGE_EXT = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg", "ico", "avif"]);
const AUDIO_EXT = new Set(["mp3", "wav", "ogg", "flac", "m4a", "aac", "opus"]);

export function attachmentKind(name: string, mimeType?: string): AttachmentKind {
  if (mimeType !== undefined) {
    if (mimeType.startsWith("image/")) return "image";
    if (mimeType.startsWith("audio/")) return "audio";
  }
  const ext = extensionOf(name);
  if (IMAGE_EXT.has(ext)) return "image";
  if (AUDIO_EXT.has(ext)) return "audio";
  return "file";
}

/** What the block of one attachment is built from. */
type BuildAttachment = Pick<AttachmentDraft, "id" | "name" | "kind" | "bytes" | "mimeType">;

type AttachmentOutcome =
  | { status: "sent"; attachmentId: string; block: ContentBlock }
  | { status: "failed"; attachmentId: string; reason: string };
type BuildResult = { blocks: ContentBlock[]; outcomes: AttachmentOutcome[] };

/** Typed send failure: per-attachment reasons for the visible error surface. */
export class AttachmentSendError extends Error {
  readonly failures: { attachmentId: string; name: string; reason: string }[];
  constructor(failures: { attachmentId: string; name: string; reason: string }[]) {
    super("some attachments could not be read at send time");
    this.name = "AttachmentSendError";
    this.failures = failures;
  }
}

const decoder = new TextDecoder("utf-8", { fatal: true }); // Pitfall 7: binary refuses, never replaces

/** Capabilities that gate byte representation. */
export type ByteCapabilities = { embeddedContext: boolean; promptImage?: boolean; promptAudio?: boolean };

type ByteRepresentation =
  | { status: "sent"; block: ContentBlock }
  | { status: "failed"; reason: string };

/**
 * The single synchronous per-draft byte routine. buildBlocks and the browser
 * preflight both call it, so a browser refusal and the real prompt build can
 * never disagree about what this connection can represent. Mutates the
 * running total only after every gate for this draft passed.
 */
export function representByteAttachment(
  a: BuildAttachment,
  capabilities: ByteCapabilities,
  total: { bytes: number },
): ByteRepresentation {
  // An attachment has no address the agent could read, so what this connection
  // cannot take fails; there is no link instead.
  const perFileCap = perFileByteCap(a.kind);
  if (a.bytes.length > perFileCap) {
    return {
      status: "failed",
      reason: a.kind === "image" ? "this file is larger than 8 MB" : "this file is larger than 2 MB",
    };
  }
  if (total.bytes + a.bytes.length > MAX_CLIENT_FILE_TOTAL_BYTES) {
    return { status: "failed", reason: "attachments exceed the total budget for this message" };
  }
  if (a.kind === "image") {
    if (capabilities.promptImage !== true) {
      return { status: "failed", reason: "this agent does not support image attachments" };
    }
    total.bytes += a.bytes.length;
    return {
      status: "sent",
      block: {
        type: "image",
        data: Buffer.from(a.bytes).toString("base64"),
        mimeType: a.mimeType ?? "application/octet-stream",
      },
    };
  }
  if (a.kind === "audio") {
    // Capability first so the existing per-chip reason is preserved.
    if (capabilities.promptAudio !== true) {
      return { status: "failed", reason: "this agent does not support audio attachments" };
    }
    // Re-sniff at the wire — only the host-verified MIME may
    // appear in an audio block; the declared MIME never does.
    const sniffed = sniffAudioMime(a.bytes);
    if (sniffed.status !== "ok") {
      return { status: "failed", reason: "the file contents do not match an audio file" };
    }
    total.bytes += a.bytes.length;
    return {
      status: "sent",
      block: { type: "audio", data: Buffer.from(a.bytes).toString("base64"), mimeType: sniffed.mimeType },
    };
  }
  if (capabilities.embeddedContext !== true) {
    return { status: "failed", reason: "this agent does not support file attachments" };
  }
  let text: string;
  try {
    // Reuses the fatal sniff: zero U+FFFD on the wire.
    text = decoder.decode(a.bytes);
  } catch {
    // The agent silently drops blob resources — reject visibly instead.
    return {
      status: "failed",
      reason: "this agent cannot receive binary files without a shared filesystem",
    };
  }
  total.bytes += a.bytes.length;
  // Display-only, non-resolvable, host-minted uri — never a path.
  return { status: "sent", block: embeddedTextBlock(`attachment://${a.id}/${a.name}`, text, a.mimeType) };
}

/** The prompt's content blocks, with one outcome for every attachment. */
export function buildBlocks(input: {
  text: string;
  attachments: readonly BuildAttachment[];
  capabilities: ByteCapabilities;
}): BuildResult {
  return promptBlocksOf(input.text, input.attachments, input.capabilities);
}

/** The one prompt block assembly: an attachments-only message carries no text
 * block, because some model APIs refuse empty text. */
export function promptBlocksOf(
  text: string,
  attachments: readonly BuildAttachment[],
  capabilities: ByteCapabilities,
): BuildResult {
  const blocks: ContentBlock[] = text.length === 0 && attachments.length > 0
    ? []
    : [{ type: "text", text }];
  const outcomes: AttachmentOutcome[] = [];
  // Amended 2026-10-06 (user): per-kind 2 MiB text/other (original
  // Value, unchanged), 8 MiB image, 20 MiB/message. Wire math: 20 MiB
  // raw ≈ 26.7 MiB base64 + envelope < the SDK's 32 MiB per-frame cap —
  // never raise totals past ~21 MiB raw. agent math: the worst single
  // intent is an 8 MiB image ≈ 10,485,760 base64 chars (~10 MiB), well under
  // the verified-INCLUSIVE 16 MiB per-block limit (~5.7 MiB raw of margin).
  const total = { bytes: 0 };
  for (const a of attachments) {
    const representation = representByteAttachment(a, capabilities, total);
    if (representation.status === "sent") blocks.push(representation.block);
    outcomes.push({ attachmentId: a.id, ...representation });
  }
  return { blocks, outcomes };
}
