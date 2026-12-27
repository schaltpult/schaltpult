// Host-owned per-chat attachment draft model.
// The bytes live here; the webview only sees host-minted opaque ids and
// sanitized basenames. The draft is keyed per chat and cleared only on an
// accepted send.

export type AttachmentKind = "file" | "image" | "audio";

/** One picked file or pasted image. */
export type AttachmentDraft = {
  id: string;
  name: string;
  size: number;
  kind: AttachmentKind;
  /** The only copy of the bytes; base64 is computed at send. */
  bytes: Uint8Array;
  /** Read from the bytes for images and audio; the declared type of any other
   * file, for display and as a hint to the agent. */
  mimeType?: string;
  /** Why the last send left it out. */
  sendError?: string;
};

/** Accept-time raw total over the host-held bytes. */
export function heldByteTotal(list: readonly AttachmentDraft[]): number {
  let total = 0;
  for (const a of list) total += a.bytes.byteLength;
  return total;
}

/** Basename only: separators stripped, control chars removed, 256-char cap. */
export function sanitizeBasename(path: string): string {
  const base = path.replace(/\\/g, "/").split("/").pop() ?? "";
  const cleaned = base.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  if (cleaned.length === 0) return "file";
  return cleaned.length > 256 ? cleaned.slice(0, 256) : cleaned;
}

function mintId(seq: number): string {
  return `att-${seq}`;
}

/** Shared id mint (picked files and pasted images share one namespace). */
export function mintAttachmentId(): string {
  return mintId(++idSeq);
}

let idSeq = 0;

/** Remove drafts by id (returns the NEW list). */
export function removeAttachments(
  existing: readonly AttachmentDraft[],
  ids: readonly string[],
): AttachmentDraft[] {
  if (ids.length === 0) return [...existing];
  const consumed = new Set(ids);
  return existing.filter((a) => !consumed.has(a.id));
}

/** Remove one draft by id (returns the NEW list). */
export function removeAttachment(
  existing: readonly AttachmentDraft[],
  id: string,
): AttachmentDraft[] {
  return removeAttachments(existing, [id]);
}

/** Resolve send-time ids against ONE chat's draft. Unknown (forged/stale)
 * ids are skipped and reported — one bad id must not drop the whole
 * set; foreign ids never reach the wire. */
export function resolveIds(
  existing: readonly AttachmentDraft[],
  ids: readonly string[],
): { resolved: AttachmentDraft[]; unknown: string[] } {
  const resolved: AttachmentDraft[] = [];
  const unknown: string[] = [];
  for (const id of ids) {
    const found = existing.find((a) => a.id === id);
    if (found === undefined) unknown.push(id);
    else resolved.push(found);
  }
  return { resolved, unknown };
}

/** Stamp send-time failures onto the draft — failed chips stay
 * visible with their error; others are cleared for the next attempt. */
export function markSendErrors(
  existing: readonly AttachmentDraft[],
  failures: readonly { attachmentId: string; reason: string }[],
): AttachmentDraft[] {
  return existing.map((a) => {
    const hit = failures.find((f) => f.attachmentId === a.id);
    return hit === undefined && a.sendError === undefined ? a : { ...a, sendError: hit?.reason };
  });
}

/** The composer content after a failed delivery: the failed submission comes
 * back in front of whatever was typed or attached while it was in flight. */
export function restoreSubmission(
  failed: { text: string; attachments: readonly AttachmentDraft[] },
  current: { text: string; attachments: readonly AttachmentDraft[] },
): { text: string; attachments: AttachmentDraft[] } {
  const known = new Set(current.attachments.map((a) => a.id));
  return {
    text: current.text.length === 0 ? failed.text : `${failed.text}\n${current.text}`,
    attachments: [...failed.attachments.filter((a) => !known.has(a.id)), ...current.attachments],
  };
}
