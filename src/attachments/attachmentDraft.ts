// Host-owned per-chat attachment draft model.
// The webview never sees a path or URI — only host-minted opaque ids and
// sanitized basenames. All fs facts live host-side (the draft is
// keyed per chat and cleared only on accepted send).

/** Validator/DoS bound shared with the intent allow-list. */
export const MAX_ATTACHMENTS_PER_CHAT = 20;

/** Dialog-picked file draft — fs facts live host-side. */
export type FileAttachmentDraft = {
  /** Host-minted opaque id (the only attachment fact the webview echoes). */
  id: string;
  /** Sanitized basename — display only, never a path. */
  name: string;
  /** file:// URI built host-side via vscode.Uri.file. */
  uri: string;
  /** Absolute host path — read at send time under the draft's URI
   * (host-side only, never in the webview DTO). */
  fsPath: string;
  size?: number;
  mimeType?: string;
  /** Explicit user embed choice (out-of-cwd files embed when advertised). */
  embed?: boolean;
  /** Visible send-time error on this chip (cleared on the next attempt). */
  sendError?: string;
};

/** Pasted-bitmap draft — bytes + host-sniffed mime, no URI.
 * Same per-chat record as dialog drafts; never a forked store. */
export type ImageAttachmentDraft = {
  id: string;
  name: string;
  size: number;
  sniffedMime: string;
  /** Host-held buffer — the ONLY copy; base64 is computed host-side at send. */
  imageBytes: Uint8Array;
  sendError?: string;
};

/** Renderer-picked file draft — LOCAL bytes handed over the
 * bounded chat/attach-client-file intent; no URI, no fsPath (nothing to
 * resolve at send time). Same per-chat record and id mint as the others. */
export type ClientFileAttachmentDraft = {
  id: string;
  name: string;
  size: number;
  kind: "file" | "image" | "audio";
  /** Host-held decoded buffer — the ONLY copy; base64 is computed at send. */
  bytes: Uint8Array;
  /** Host-sniffed image/audio mime; only a non-media declared mime is
   * retained. Display + block hint only. */
  mimeType?: string;
  sendError?: string;
};

export type AttachmentDraft = FileAttachmentDraft | ImageAttachmentDraft | ClientFileAttachmentDraft;

/** Accept-time raw total over HOST-HELD, encodable bytes only; a link-only
 * dialog draft carries a disk `size` but no bytes and never consumes this. */
export function heldByteTotal(list: readonly AttachmentDraft[]): number {
  let total = 0;
  for (const a of list) {
    if ("bytes" in a) total += a.bytes.byteLength;
    else if ("imageBytes" in a) total += a.imageBytes.byteLength;
  }
  return total;
}

/** Basename only: separators stripped, control chars removed, 256-char cap. */
export function sanitizeBasename(fsPath: string): string {
  const base = fsPath.replace(/\\/g, "/").split("/").pop() ?? "";
  const cleaned = base.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  if (cleaned.length === 0) return "file";
  return cleaned.length > 256 ? cleaned.slice(0, 256) : cleaned;
}

function mintId(seq: number): string {
  return `att-${seq}`;
}

/** Shared id mint (dialog drafts and pasted images share one namespace). */
export function mintAttachmentId(): string {
  return mintId(++idSeq);
}

/** Input the panel produces from a native-dialog Uri (host-side). */
export type PickedFile = { fsPath: string; uri: string; size?: number; mimeType?: string };

let idSeq = 0;

/** Append picked files to a chat's draft. The per-chat cap truncates;
 * `dropped` counts files beyond it so the panel can surface a notice
 * (never a silent drop). Ids are host-minted and opaque. */
export function appendPicked(
  existing: readonly AttachmentDraft[],
  files: readonly PickedFile[],
): { list: AttachmentDraft[]; dropped: number } {
  const r = [...existing];
  let dropped = 0;
  for (const f of files) {
    if (r.length >= MAX_ATTACHMENTS_PER_CHAT) {
      dropped++;
      continue;
    }
    const draft: AttachmentDraft = {
      id: mintAttachmentId(),
      name: sanitizeBasename(f.fsPath),
      uri: f.uri,
      fsPath: f.fsPath,
      ...(f.size !== undefined ? { size: f.size } : {}),
      ...(f.mimeType !== undefined ? { mimeType: f.mimeType } : {}),
    };
    r.push(draft);
  }
  return { list: r, dropped };
}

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
