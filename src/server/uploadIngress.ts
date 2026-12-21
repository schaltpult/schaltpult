// The single browser upload-ingress boundary. The
// channel decodes nothing and owns no per-connection notice state: every
// attach, paste and remove goes through this module, which decodes once,
// calls the unchanged src/attachments acceptors via the host byte store,
// raises one composer message per rejection (4F) and projects the chip frame.
// Pure of vscode/fs; all byte facts stay host-side.

import { appendPastedImage } from "../attachments/pasteImage.js";
import { MAX_ATTACHMENTS_PER_CHAT, sanitizeBasename } from "../attachments/attachmentDraft.js";
import { resolveClientFileKind } from "../attachments/clientFile.js";
import type { ByteEntryView, ByteOwnership, DraftOwner, ReadingVia } from "../application/byteOwnership.js";
import type { StatusSink } from "../messages/deliveryMessages.js";
import { createAttachmentNoticeLedger, reportAttachmentNotAdded } from "../messages/attachmentNoticeLedger.js";
import {
  clearIngressNotices,
  raiseAttachmentUploadCap,
} from "../messages/refusalMessages.js";

import type { Log } from "../util/log.js";
export type IngressCapabilities = { image?: boolean } | null;

export type IngressDeps = {
  /** The live runtime byte store getter — one store per project runtime. */
  bytes(): ByteOwnership;
  /** Existence check for the authorized chat (count/presence only). */
  hasChat(chatId: string): boolean;
  /** Per-connection capability truth (promptCapabilities), never from wire. */
  capabilities(chatId: string): IngressCapabilities;
  post(message: Record<string, unknown>): void;
  log: Log;
  /** The project's message sink for ingress rejections; absent in hand-built channels. */
  refusals?(): Pick<StatusSink, "raise" | "clear"> | undefined;
  /** The one-turn host read between acceptance and completion.
   * A test/evidence seam (`ServerOptions.uploadYield`); default setImmediate. */
  uploadYield?: () => Promise<void>;
  /** This connection's tab: its notices are keyed per tab so another tab on the chat cannot replace or clear them. */
  tabId?: string;
};

export type IngressInput = {
  bytesBase64: string;
  fileName?: string;
  declaredMime?: string;
};

function decode(base64: string): Uint8Array {
  return new Uint8Array(Buffer.from(base64, "base64"));
}

/** The exact byte count of a validated base64 payload, computed from
 * its length and padding — the decode waits for the host read. */
function base64Size(text: string): number {
  const padding = text.endsWith("==") ? 2 : text.endsWith("=") ? 1 : 0;
  return (text.length / 4) * 3 - padding;
}

/** The native panel's exact field rules, copied once: bounded keys, host
 * reasons only, and the two rendered fallbacks for capability gaps. It adds the
 * additive state/reason fields; a ready entry keeps its old shape. */
function projectEntry(
  entry: ByteEntryView,
  imageUnsupported: boolean,
): Record<string, unknown> {
  const isImage = entry.kind === "image";
  const pendingCopy = entry.state === "copy-pending";
  const unavailable = entry.state === "unavailable";
  return {
    id: entry.id,
    name: entry.name,
    size: entry.size,
    ...(isImage ? { image: true } : {}),
    ...(entry.state === "reading" ? { pending: true } : {}),
    ...(pendingCopy ? { state: "pending", reason: "copy" } : {}),
    ...(unavailable ? { state: "unavailable", reason: "snapshot" } : {}),
    ...(isImage && imageUnsupported && entry.error === undefined && !pendingCopy && !unavailable
      ? { error: `Couldn't attach ${entry.name}: this agent does not support images.` }
      : {}),
    ...(entry.error !== undefined
      ? { error: `Couldn't attach ${entry.name}: ${entry.error}.` }
      : {}),
  };
}

export function createUploadIngress(deps: IngressDeps) {
  const refuse = (): Pick<StatusSink, "raise" | "clear"> | undefined => deps.refusals?.();
  const targetOf = (): { targetTabId?: string } => (deps.tabId === undefined ? {} : { targetTabId: deps.tabId });
  /** The composer field messages accumulate picker rejections; an accepted
   * upload retires its own kind's notices, as the old strip did. */
  const notices = createAttachmentNoticeLedger({
    clearKeys: (keys) => {
      const sink = refuse();
      if (sink !== undefined) clearIngressNotices(sink, keys);
    },
    ...(deps.tabId !== undefined ? { targetTabId: deps.tabId } : {}),
  });

  const project = (chatId: string, owner: DraftOwner): Record<string, unknown> => {
    const caps = deps.capabilities(chatId);
    // The browser picker always exists; a known initialize
    // record is all the capability support this frame reports.
    const supported = caps === null ? null : true;
    const entries = deps.bytes().entriesOf(owner);
    const imageUnsupported = caps !== null && caps.image !== true &&
      entries.some(entry => entry.kind === "image");
    return {
      t: "chat-attachments",
      chatId,
      supported,
      ...(imageUnsupported ? { imageUnsupported: true } : {}),
      attachments: entries.map(entry => projectEntry(entry, imageUnsupported)),
    };
  };

  const postProjected = (chatId: string, owner: DraftOwner): void => {
    deps.post(project(chatId, owner));
  };

  const ownerOf = (chatId: string, tabId: string): DraftOwner => ({ kind: "draft", tabId, chatId });

  const wait = deps.uploadYield ?? ((): Promise<void> => new Promise(resolve => setImmediate(resolve)));

  /** One attach command runs as read → yield → accept. The
   * pending chip is host truth while the bytes have not been decoded yet, so a
   * concurrent Duplicate observes a handle that is never usable. */
  const ingest = async (
    chatId: string,
    tabId: string,
    input: IngressInput,
    via: ReadingVia,
    displayName: string,
    kind: "file" | "image" | "audio",
    refuseIngress: (chatId: string, text: string) => void,
  ): Promise<void> => {
    const owner = ownerOf(chatId, tabId);
    const store = deps.bytes();
    // In-flight reads count toward the per-chat chip cap — the
    // check must run before `beginReading` parks another full base64 payload
    // and another reading chip.
    if (store.entriesOf(owner).length >= MAX_ATTACHMENTS_PER_CHAT) {
      // The cap sentence names the ingress; the message wrapper names the kind (4F).
      const sink = refuse();
      if (sink !== undefined) {
        const noticeKind = via === "paste" ? "image" as const : "file" as const;
        raiseAttachmentUploadCap(sink, {
          chatId,
          kind: noticeKind,
          via: via === "paste" ? "pasted-image" : "file",
          ...targetOf(),
        });
        notices.rememberNotAdded(chatId, noticeKind);
      }
      return;
    }
    const id = store.beginReading(owner, { name: displayName, size: base64Size(input.bytesBase64), kind, via });
    postProjected(chatId, owner);
    await wait();
    const result = store.completeReading(owner, id, {
      bytes: decode(input.bytesBase64),
      ...(input.fileName !== undefined ? { fileName: input.fileName } : {}),
      ...(input.declaredMime !== undefined ? { declaredMime: input.declaredMime } : {}),
    });
    if (result === undefined) {
      // The entry is gone (removed, evicted or already completed); nothing to say.
      return;
    }
    if (!result.ok) refuseIngress(chatId, result.rejection);
    else notices.clear(chatId, via === "paste" ? "image" : "file");
    postProjected(chatId, owner);
  };

  /** Accept one picker file. Rejection accumulates a suffixed notice; an
   * accepted file clears only the picker notices, never a paste notice. */
  const ingestClientFile = (chatId: string, tabId: string, input: IngressInput): Promise<void> => {
    const name = sanitizeBasename(input.fileName ?? "");
    return ingest(
      chatId,
      tabId,
      input,
      "picker",
      name,
      resolveClientFileKind(name, input.declaredMime),
      (chatId, text) => {
        reportAttachmentNotAdded(refuse(), notices, { chatId, kind: "file", reason: text, ...targetOf() });
      },
    );
  };

  /** Accept one pasted bitmap. The unchanged appendPastedImage owns cap and
   * magic-byte rules; a rejection replaces only the single paste notice. */
  const ingestPastedImage = (chatId: string, tabId: string, input: IngressInput): Promise<void> => ingest(
    chatId,
    tabId,
    input,
    "paste",
    input.fileName === undefined ? "Pasted image" : sanitizeBasename(input.fileName),
    "image",
    (chatId, text) => {
      reportAttachmentNotAdded(refuse(), notices, { chatId, kind: "image", reason: text, ...targetOf() });
    },
  );

  /** The outcome distinguishes a previous runtime's handle (a
   * truthful refusal) from an unknown or foreign id (a silent no-op). */
  const removeAttachment = (chatId: string, tabId: string, attachmentId: string): "removed" | "old-runtime" | "unknown" => {
    const owner = ownerOf(chatId, tabId);
    const store = deps.bytes();
    const classification = store.classifyId(attachmentId);
    const removed = store.remove(owner, attachmentId);
    notices.clear(chatId);
    postProjected(chatId, owner);
    if (removed) return "removed";
    return classification === "old-runtime" ? "old-runtime" : "unknown";
  };

  return {
    ingestClientFile,
    ingestPastedImage,
    removeAttachment,
    project,
    /** Used by the send path: accepted chips retire the ingress entries and re-project. */
    projectAttachments(chatId: string, tabId: string): void {
      notices.clear(chatId);
      postProjected(chatId, ownerOf(chatId, tabId));
    },
    /** Test seam: the acceptor's pure entry point (no frame side effects). */
    appendPastedImage,
  };
}

export type UploadIngress = ReturnType<typeof createUploadIngress>;
