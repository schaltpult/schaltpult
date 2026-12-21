// The mounted attachment-chip child of the composer
// (slashController pattern): owns the chip strip DOM and its listeners,
// renders ONLY from host-pushed DTOs (ids + sanitized basenames + sizes —
// never paths, content or bytes), and stays inert after
// disposal. textContent/attribute assignment only.
import { messageText } from "../messages/catalog.js";

export interface AttachmentView {
  id: string;
  name: string;
  size?: number;
  /** Image-kind chip marker — glyph + a11y suffix only. */
  image?: boolean;
  /** Host still reading the file — dimmed "Reading…" (Remove stays live). */
  pending?: boolean;
  /** Host-stamped send error — visible on the chip (never silent). */
  error?: string;
  /** A copied or unavailable byte handle's host state. */
  state?: "pending" | "unavailable";
  /** A closed host code; unknown codes fall back to the snapshot copy. */
  reason?: "copy" | "snapshot" | "restart";
}

// The only strings a state chip can show. A host
// reason code selects one; the code itself never reaches the DOM.
export const PENDING_COPY_SENTENCE = "Pending on this copy — unavailable until upload completes";
export const SNAPSHOT_UNAVAILABLE_SENTENCE = messageText("attachment.snapshot-unavailable");
export const RESTART_UNAVAILABLE_SENTENCE = messageText("attachment.restart-unavailable");

/** Host-pushed per-attachment fallback notice (no paths). */
export interface AttachmentNoticeView {
  id: string;
  name: string;
  text: string;
}

// formatSize moved to the shared host module src/util/format.ts —
// re-exported here so existing webview importers are unchanged.
import { formatSize } from "../util/format.js";
import { h } from "./dom.js";


export interface AttachmentChips {
  /** Re-render from a host push. */
  update(attachments: readonly AttachmentView[]): void;
  /** Clear at the accepted-send boundary. */
  clear(): void;
  /** Render the host-pushed fallback notices under the chip strip. */
  notices(list: readonly AttachmentNoticeView[]): void;
  /** Current ids in host order — the send path's attachmentIds payload. */
  ids(): string[];
  dispose(): void;
}

export function createAttachmentChips(opts: {
  chatId: string;
  /** Insertion anchor: the chip strip sits directly above the textarea. */
  getAnchor(): { parent: HTMLElement; ref: HTMLElement | null } | null;
  /** Focus fallback when the last chip is removed. */
  getAttachButton(): HTMLElement | undefined;
  /** Emits chat/attach-remove keyed by the opaque id only. */
  onRemove(id: string): void;
}): AttachmentChips {
  const { chatId, getAnchor, getAttachButton, onRemove } = opts;
  let disposed = false;
  let current: readonly AttachmentView[] = [];
  let mountedRow: HTMLElement | undefined;
  let mountedNotices: HTMLElement | undefined;

  const anchor = (): { parent: HTMLElement; ref: HTMLElement | null } | null => {
    const a = getAnchor();
    if (!a || !a.parent) return null;
    return a;
  };

function labelOf(a: AttachmentView): string {
  const size = a.size !== undefined ? formatSize(a.size) : "";
  const base = size !== "" ? `${a.name}, ${size}` : a.name;
  const kind = a.image === true ? `${base}, image` : base;
  const state = a.error === undefined ? stateSentence(a) : undefined;
  // The reason is ellipsized on narrow chips — keep it whole in the a11y name.
  if (a.error !== undefined) return `${kind}, ${a.error}`;
  return state !== undefined ? `${kind}, ${state}` : kind;
}

function stateSentence(a: AttachmentView): string | undefined {
  if (a.state === "pending") return PENDING_COPY_SENTENCE;
  if (a.state !== "unavailable") return undefined;
  return a.reason === "restart" ? RESTART_UNAVAILABLE_SENTENCE : SNAPSHOT_UNAVAILABLE_SENTENCE;
}

// No icon library — distinct
// text glyphs for the two chip kinds.
const FILE_CHIP_GLYPH = "▤";
const IMAGE_CHIP_GLYPH = "◈";

  function render(): void {
    mountedRow?.remove();
    mountedRow = undefined;
    if (disposed || current.length === 0) return;
    const row = h("div");
    mountedRow = row;
    row.dataset.role = "attachment-row";
    row.setAttribute("role", "list");
    row.setAttribute("aria-label", "Attachments");
    for (const a of current) {
      const cls = a.error !== undefined
        ? "attachment-chip error"
        : a.state === "pending" ? "attachment-chip pending"
        : a.state === "unavailable" ? "attachment-chip unavailable"
        : a.pending === true ? "attachment-chip pending" : "attachment-chip";
      const chip = h("div", cls);
      chip.setAttribute("role", "listitem");
      chip.setAttribute("aria-label", labelOf(a)); // full name survives the ellipsis
      const glyph = h("span", "attach-glyph");
      glyph.textContent = a.image === true ? IMAGE_CHIP_GLYPH : FILE_CHIP_GLYPH;
      chip.appendChild(glyph);
      const name = h("span", "attach-name");
      name.textContent = a.name; // host-supplied basename, textContent only
      name.title = a.name;
      chip.appendChild(name);
      if (a.size !== undefined) {
        const size = h("span", "attach-size");
        size.textContent = formatSize(a.size);
        chip.appendChild(size);
      }
      if (a.error === undefined && a.state === "pending") {
        const pending = h("span", "attach-pending");
        pending.textContent = PENDING_COPY_SENTENCE;
        pending.title = PENDING_COPY_SENTENCE;
        chip.appendChild(pending);
      }
      if (a.error === undefined && a.state === "unavailable") {
        // §7.6 governs over §6.3 on the unavailable span: the error treatment
        // (one-line ellipsis + destructive tone) with the extra stable class.
        const unavailable = h("span", "attach-error attach-unavailable");
        const sentence = stateSentence(a)!;
        unavailable.textContent = sentence;
        unavailable.title = sentence;
        chip.appendChild(unavailable);
      }
      if (a.state === undefined && a.pending === true) {
        const pending = h("span", "attach-pending");
        pending.textContent = "Reading…";
        chip.appendChild(pending);
      }
      if (a.error !== undefined) {
        const err = h("span", "attach-error");
        err.textContent = a.error;
        err.title = a.error; // full reason survives the one-line ellipsis
        chip.appendChild(err);
      }
      const rm = h("button", "attachment-remove") as HTMLButtonElement;
      rm.type = "button";
      rm.setAttribute("aria-label", `Remove ${a.name}`);
      rm.textContent = "×";
      rm.addEventListener("click", () => {
        if (disposed) return;
        // Focus ladder: the next chip's Remove, else the Attach button.
        const next = chip.parentElement;
        const chips = next ? Array.prototype.slice.call(next.children) as HTMLElement[] : [];
        const at = chips.indexOf(chip);
        const later = chips.slice(at + 1).find((c) => c.classList.contains("attachment-chip"));
        const target = (later?.querySelector?.(".attachment-remove") ?? getAttachButton()) as HTMLElement | undefined;
        if (target !== undefined) target.focus();
        onRemove(a.id);
      });
      chip.appendChild(rm);
      row.appendChild(chip);
    }
    const a = anchor();
    if (a) a.parent.insertBefore(row, a.ref);
  }

  function renderNotices(list: readonly AttachmentNoticeView[]): void {
    mountedNotices?.remove();
    mountedNotices = undefined;
    if (disposed || list.length === 0) return;
    const box = h("div");
    mountedNotices = box;
    box.dataset.role = "attachment-notices";
    for (const n of list) {
      const line = h("div", "attachment-notice");
      line.textContent = n.text; // host copy, textContent only — never a path
      box.appendChild(line);
    }
    const a = anchor();
    if (a) a.parent.insertBefore(box, a.ref);
  }

  function update(attachments: readonly AttachmentView[]): void {
    if (disposed) return;
    current = attachments;
    render();
  }

  return {
    update,
    clear(): void {
      current = []; // accepted-send boundary — the host repushes on failure
      render();
    },
    notices(list: readonly AttachmentNoticeView[]): void {
      if (disposed) return;
      renderNotices(list);
    },
    ids: () => (disposed ? [] : current.map((a) => a.id)),
    dispose(): void {
      if (disposed) return;
      disposed = true;
      current = [];
      mountedRow?.remove();
      mountedNotices?.remove();
      void chatId; // captured chat key — the remove intent stays chat-scoped
    },
  };
}
