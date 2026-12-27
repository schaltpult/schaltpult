// The attachment list of a chat's composer as both hosts send it: bounded
// facts, host reasons only, and the one sentence for an image the agent refuses.

import type { AttachmentKind } from "../attachments/attachmentDraft.js";
import type { HostMessage } from "../wire/protocol.js";

export type AttachmentsFrame = Extract<HostMessage, { t: "chat-attachments" }>;

export type AttachmentEntry = {
  id: string;
  name: string;
  size: number;
  kind: AttachmentKind;
  /** Absent = ready. */
  state?: "ready" | "reading" | "copy-pending" | "unavailable";
  /** Why the last send left it out. */
  error?: string;
};

/** `caps`: what the agent accepts; null before it answered, undefined when the chat is gone. */
export function attachmentsFrame(
  chatId: string,
  caps: { image?: boolean } | null | undefined,
  entries: readonly AttachmentEntry[],
): AttachmentsFrame {
  const noImages = caps != null && caps.image !== true;
  return {
    t: "chat-attachments",
    chatId,
    supported: caps === undefined ? false : caps === null ? null : true,
    ...(noImages && entries.some((entry) => entry.kind === "image") ? { imageUnsupported: true } : {}),
    attachments: entries.map((entry) => {
      const usable = entry.state !== "copy-pending" && entry.state !== "unavailable";
      const reason = entry.error
        ?? (entry.kind === "image" && noImages && usable ? "this agent does not support images" : undefined);
      return {
        id: entry.id,
        name: entry.name,
        size: entry.size,
        ...(entry.kind === "image" ? { image: true } : {}),
        ...(entry.state === "reading" ? { pending: true } : {}),
        ...(entry.state === "copy-pending" ? { state: "pending", reason: "copy" } : {}),
        ...(entry.state === "unavailable" ? { state: "unavailable", reason: "snapshot" } : {}),
        ...(reason !== undefined ? { error: `Couldn't attach ${entry.name}: ${reason}.` } : {}),
      };
    }),
  };
}
