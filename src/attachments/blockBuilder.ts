// Uri → ACP ContentBlock construction —
// the ONLY place prompt blocks are built (host-owned prompt construction).
// Field names per the installed SDK's contracts (09-RESEARCH). The embed
// path is pure around an injected read function so tests need no real files.

import { readFile } from "node:fs/promises";
import type { ContentBlock } from "@agentclientprotocol/sdk/unstable";
import { MAX_CLIENT_FILE_BYTES, MAX_CLIENT_FILE_TOTAL_BYTES, MAX_CLIENT_IMAGE_BYTES } from "./limits.js";
import { sniffAudioMime } from "./sniff.js";
import { fieldsOf } from "../util/guards.js";
import { detectPathFamily, pathComparisonKey } from "../util/pathFamily.js";

/** Caps: per-file and total embedded-text budgets (32 MiB SDK cap backstop only). */
export const INLINE_MAX_BYTES = 2 * 1024 * 1024;
const INLINE_TOTAL_MAX_BYTES = 8 * 1024 * 1024;

/** Default and only automatic representation: a baseline-safe link. */
export function linkBlock(a: {
  uri: string;
  name: string;
  mimeType?: string;
  size?: number;
}): ContentBlock {
  return {
    type: "resource_link",
    uri: a.uri,
    name: a.name,
    ...(a.mimeType !== undefined ? { mimeType: a.mimeType } : {}),
    ...(a.size !== undefined ? { size: a.size } : {}),
  };
}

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

/** Kinds this client maps to link-only (image/audio are never inlined). */
export type AttachmentKind = "file" | "image" | "audio";

const IMAGE_EXT = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg", "ico", "avif"]);
const AUDIO_EXT = new Set(["mp3", "wav", "ogg", "flac", "m4a", "aac", "opus"]);

export function attachmentKind(name: string, mimeType?: string): AttachmentKind {
  if (mimeType !== undefined) {
    if (mimeType.startsWith("image/")) return "image";
    if (mimeType.startsWith("audio/")) return "audio";
  }
  const ext = name.includes(".") ? name.split(".").pop()!.toLowerCase() : "";
  if (IMAGE_EXT.has(ext)) return "image";
  if (AUDIO_EXT.has(ext)) return "audio";
  return "file";
}

/** Resolved-path containment: symlink targets compared, no prefix-sibling false positives. */
export function isPathInCwd(path: string, cwd: string): boolean {
  const windows = detectPathFamily(path) === "windows" || detectPathFamily(cwd) === "windows";
  if (windows) {
    const p = pathComparisonKey(path, "windows").replace(/\\+$/, "");
    const c = pathComparisonKey(cwd, "windows").replace(/\\+$/, "");
    if (p === c) return true;
    return p.startsWith(`${c}\\`);
  }
  if (path === cwd) return true;
  return path.startsWith(cwd.endsWith("/") ? cwd : cwd + "/");
}

/** Per-attachment input to the pure embed/link decision. */
export type FileBuildAttachment = {
  id: string;
  name: string;
  uri: string;
  /** Absolute host path — read at send time under the draft's recorded URI. */
  fsPath: string;
  size?: number;
  mimeType?: string;
  /** Explicit user embed choice (out-of-cwd files embed when the capability allows). */
  embed?: boolean;
  /** Caller-computed resolved-path containment against the chat's cwd. */
  inCwd: boolean;
  kind?: AttachmentKind;
};

/** Pasted-bitmap input — bytes + sniffed mime, no URI/path. */
export type ImageBuildAttachment = {
  id: string;
  name: string;
  imageBytes: Uint8Array;
  sniffedMime?: string;
  size?: number;
};

/** Renderer-picked file input — host-held bytes + resolved
 * kind, no URI/path. */
export type BytesBuildAttachment = {
  id: string;
  name: string;
  kind: AttachmentKind;
  bytes: Uint8Array;
  mimeType?: string;
  size?: number;
};

export type BuildAttachment = FileBuildAttachment | ImageBuildAttachment | BytesBuildAttachment;

export type AttachmentNoticeKind = "not-inlined" | "out-of-cwd" | "oversize" | "total" | "binary";
export type AttachmentNotice = { attachmentId: string; name: string; kind: AttachmentNoticeKind; text: string };
type AttachmentOutcome =
  | { status: "sent"; attachmentId: string; block: ContentBlock }
  | { status: "failed"; attachmentId: string; reason: string };
export type BuildResult = { blocks: ContentBlock[]; outcomes: AttachmentOutcome[]; notices: AttachmentNotice[] };

/** Typed send failure: per-attachment reasons for the visible error surface. */
export class AttachmentSendError extends Error {
  readonly failures: { attachmentId: string; name: string; reason: string }[];
  constructor(failures: { attachmentId: string; name: string; reason: string }[]) {
    super("some attachments could not be read at send time");
    this.name = "AttachmentSendError";
    this.failures = failures;
  }
}

const NOTICE_TEXT: Record<AttachmentNoticeKind, string> = {
  "not-inlined": "Sent as a link — this client does not inline image or audio content.",
  "out-of-cwd": "Linked a file outside this chat's folder — the agent may not be able to read this path. Attach it embedded if available.",
  oversize: "Too large to embed (over 2 MB) — sent as a link instead.",
  // Distinct copy — the file itself was small; the 8 MB total budget was exhausted.
  total: "Sent as a link — the 8 MB embedded-content budget for this message was already used.",
  binary: "Not readable as text — sent as a link instead.",
};

const decoder = new TextDecoder("utf-8", { fatal: true }); // Pitfall 7: binary refuses, never replaces

/** Fs error text embeds absolute paths — classify to a
 * stable reason string; expose at most the error.code token, never messages. */
function readFailureReason(error: unknown): string {
  const code = fieldsOf(error).code;
  const suffix = typeof code === "string" && /^[A-Z0-9]{1,16}$/.test(code) ? ` [${code}]` : "";
  return `the file could not be read at send time (it may have been moved, deleted, or is unreadable)${suffix}`;
}

/** Capabilities that gate byte representation. */
export type ByteCapabilities = { embeddedContext: boolean; promptImage?: boolean; promptAudio?: boolean };

export type ByteRepresentation =
  | { status: "sent"; block: ContentBlock }
  | { status: "failed"; reason: string };

/**
 * The single synchronous per-draft byte routine. buildBlocks and the browser
 * preflight both call it, so a browser refusal and the real prompt build can
 * never disagree about what this connection can represent. Mutates the
 * running total only after every gate for this draft passed.
 */
export function representByteAttachment(
  a: ImageBuildAttachment | BytesBuildAttachment,
  capabilities: ByteCapabilities,
  total: { bytes: number },
): ByteRepresentation {
  if ("imageBytes" in a) {
    // Capability-off is a per-attachment failure — a pasted
    // bitmap has no URI, so there is no link fallback.
    if (capabilities.promptImage !== true) {
      return { status: "failed", reason: "this agent does not support image attachments" };
    }
    // Dual-gate: pasted images share the SAME 20 MiB raw combined
    // total as client-file bytes — order-independent.
    if (total.bytes + a.imageBytes.byteLength > MAX_CLIENT_FILE_TOTAL_BYTES) {
      return { status: "failed", reason: "attachments exceed the total budget for this message" };
    }
    total.bytes += a.imageBytes.byteLength;
    return {
      status: "sent",
      block: {
        type: "image",
        data: Buffer.from(a.imageBytes).toString("base64"),
        mimeType: a.sniffedMime ?? "application/octet-stream",
      },
    };
  }
  // Client-file bytes — base64 blocks gated on the
  // owning connection; a byte attachment has no host-valid URI, so a
  // degrade is a per-attachment FAILURE, never a link fallback.
  const perFileCap = a.kind === "image" ? MAX_CLIENT_IMAGE_BYTES : MAX_CLIENT_FILE_BYTES;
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

/** The pure send-time decision: link vs embed, caps, UTF-8 sniff, typed outcomes. */
export async function buildBlocks(input: {
  text: string;
  attachments: readonly BuildAttachment[];
  /** promptImage gates the image branch. */
  capabilities: ByteCapabilities;
  read?: (fsPath: string) => Promise<Uint8Array>;
}): Promise<BuildResult> {
  const read = input.read ?? ((fsPath: string) => readFile(fsPath));
  // An attachments-only message carries no text block: some model APIs refuse empty text.
  const blocks: ContentBlock[] = input.text.length === 0 && input.attachments.length > 0
    ? []
    : [{ type: "text", text: input.text }];
  const outcomes: AttachmentOutcome[] = [];
  const notices: AttachmentNotice[] = [];
  let embeddedTotal = 0;
  // Amended 2026-10-06 (user): per-kind 2 MiB text/other (original
  // Value, unchanged), 8 MiB image, 20 MiB/message. Wire math: 20 MiB
  // raw ≈ 26.7 MiB base64 + envelope < the SDK's 32 MiB per-frame cap —
  // never raise totals past ~21 MiB raw. agent math: the worst single
  // intent is an 8 MiB image ≈ 10,485,760 base64 chars (~10 MiB), well under
  // the verified-INCLUSIVE 16 MiB per-block limit (~5.7 MiB raw of margin).
  const byteTotal = { bytes: 0 };
  for (const a of input.attachments) {
    const send = (block: ContentBlock): void => { blocks.push(block); outcomes.push({ status: "sent", attachmentId: a.id, block }); };
    const notice = (kind: AttachmentNoticeKind): void => {
      notices.push({ attachmentId: a.id, name: a.name, kind, text: NOTICE_TEXT[kind] });
    };
    if ("imageBytes" in a || "bytes" in a) {
      const representation = representByteAttachment(a, input.capabilities, byteTotal);
      if (representation.status === "failed") {
        outcomes.push({ status: "failed", attachmentId: a.id, reason: representation.reason });
      } else {
        send(representation.block);
      }
      continue;
    }
    const link = () => linkBlock({ uri: a.uri, name: a.name, ...(a.size !== undefined ? { size: a.size } : {}) });
    const kind = a.kind ?? attachmentKind(a.name, a.mimeType);
    if (kind !== "file") {
      // Image/audio always link, with an explicit not-inlined notice.
      send(link()); notice("not-inlined");
      continue;
    }
    const wantEmbed = input.capabilities.embeddedContext === true && (a.embed === true || a.inCwd !== true);
    if (!wantEmbed) {
      send(link());
      if (a.inCwd !== true) notice("out-of-cwd");
      continue;
    }
    if (a.size !== undefined && a.size > INLINE_MAX_BYTES) {
      send(link()); notice("oversize");
      continue;
    }
    let bytes: Uint8Array;
    try {
      bytes = await read(a.fsPath);
    } catch (error) {
      outcomes.push({
        status: "failed",
        attachmentId: a.id,
        reason: readFailureReason(error),
      });
      continue;
    }
    if (bytes.length > INLINE_MAX_BYTES || embeddedTotal + bytes.length > INLINE_TOTAL_MAX_BYTES) {
      // Only the per-file excess is "oversize"; a compliant file that
      // missed the total budget gets the honest total-budget copy.
      send(link()); notice(bytes.length > INLINE_MAX_BYTES ? "oversize" : "total");
      continue;
    }
    let text: string;
    try {
      text = decoder.decode(bytes);
    } catch {
      send(link()); notice("binary");
      continue;
    }
    embeddedTotal += bytes.length;
    send(embeddedTextBlock(a.uri, text, a.mimeType));
  }
  return { blocks, outcomes, notices };
}
