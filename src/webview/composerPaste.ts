// The composer's clipboard-paste handler: image items, file lists, html data-URIs and
// file:// URI flavors become paste intents. Moved out of composer.ts unchanged; the
// size caps, sniffable-image sets and base64 helper stay shared with the attach path.

import { basename } from "../util/format.js";
import type { ComposerIntents } from "./composer.js";

/** Per-kind client-side pre-read gate —
 * 8 MiB image/ (declared type is UX-only here; the host stays authoritative
 * post-sniff) and 2 MiB other (the original value, unchanged). Exists
 * to avoid the base64 memory spike of reading a huge buffer into the webview. */
export const MAX_FILE_BYTES = 2 * 1024 * 1024;
export const MAX_IMAGE_FILE_BYTES = 8 * 1024 * 1024;
/** Mirrors the host's image-kind resolution (clientFile.ts) so the
 * renderer pre-gate applies the 8 MiB image cap to exactly the files the
 * host would accept as images — notably empty-File.type PNGs/JPEGs. */
const SNIFFABLE_IMAGE_EXT = new Set(["png", "jpg", "jpeg", "gif", "webp"]);
const SNIFFABLE_IMAGE_MIME = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

/** Client-side image-kind classification: sniffable extension, sniffable
 * mime, or an extension-less image/* declaration. */
export function isImageFile(file: { name: string; type?: string }): boolean {
  const dot = file.name.lastIndexOf(".");
  const ext = dot === -1 ? "" : file.name.slice(dot + 1).toLowerCase();
  const type = file.type ?? "";
  return SNIFFABLE_IMAGE_EXT.has(ext) ||
    (type !== "" && (SNIFFABLE_IMAGE_MIME.has(type) || (ext === "" && type.startsWith("image/"))));
}

/** The per-kind client-side pre-read size cap. */
export function fileSizeCap(file: { name: string; type?: string }): number {
  return isImageFile(file) ? MAX_IMAGE_FILE_BYTES : MAX_FILE_BYTES;
}

const B64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** Transport-only base64 (the host owns the wire base64) — no
 * btoa dependency so the fakeDom vm context runs the same code. */
export function toBase64(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i]!, b1 = bytes[i + 1], b2 = bytes[i + 2];
    out += B64_ALPHABET[b0 >> 2];
    out += B64_ALPHABET[((b0 & 0x03) << 4) | ((b1 ?? 0) >> 4)];
    out += b1 === undefined ? "=" : B64_ALPHABET[((b1 & 0x0f) << 2) | ((b2 ?? 0) >> 6)];
    out += b2 === undefined ? "=" : B64_ALPHABET[b2 & 0x3f];
  }
  return out;
}

/** Generic clipboard-bitmap names (browsers mint these) are not filenames. */
const GENERIC_BITMAP_NAME = /^image\.(png|jpe?g|gif|webp|bmp)$/i;
type PasteClipboardItem = {
  kind: string;
  type: string;
  getAsFile(): PasteFile | null;
  getAsString?(cb: (data: string) => void): void;
};
type PasteFile = { name: string; size?: number; type?: string; arrayBuffer(): Promise<ArrayBuffer> };
type PasteFileList = { length: number; [index: number]: PasteFile | undefined };
const HTML_DATA_URI = /data:(image\/[a-z0-9!#$&^_.+-]{1,63});base64,([A-Za-z0-9+/]*={0,2})/i;
const URI_LINE = /^file:\/\/\S+$/;

/** First entry whose basename carries a sniffable image extension. */
function firstImageExtEntry(lines: string[]): string | undefined {
  for (const line of lines) {
    const base = basename(line);
    const dot = base.lastIndexOf(".");
    if (dot === -1) continue;
    if (SNIFFABLE_IMAGE_EXT.has(base.slice(dot + 1).toLowerCase())) return line;
  }
  return undefined;
}

export interface PasteHandlerCtx {
  input: HTMLTextAreaElement;
  pasteNote: HTMLElement;
  intents: Pick<ComposerIntents, "pasteImage" | "pasteImageUri">;
  /** The one current-state admission predicate for input effects. */
  inputEligible(): boolean;
  /** The load overlay owns the composer. */
  loadOverlayUp(): boolean;
}

export function createPasteHandler(ctx: PasteHandlerCtx): (e: Event) => void {
  const { input, pasteNote, intents, inputEligible } = ctx;
  const onPaste = (e: Event): void => {
    // Same gate as Attach/Send — no divergent input channel while a
    // replacement overlay owns the composer, the chat crashed, or the session
    // is not ready. The busy-turn disjunct is GONE — paste
    // stays usable while a turn runs (a queued item carries attachments).
    // Recovery is part of that same current-state admission.
    if (!inputEligible()) return;
    const cd = (e as { clipboardData?: { items?: Iterable<PasteClipboardItem>; files?: PasteFileList } }).clipboardData;
    const items = [...(cd?.items ?? [])];
    let imageIshSeen = false; // An image-ish paste never fails silently
    // Real clipboards deliver the screenshot in several shapes.
    // Cascade: (1) items scan (unchanged), (2) clipboardData.files,
    // (3) text/html string flavors carrying a data-URI img.
    const takeFile = (file: PasteFile, mimeHint: string): void => {
      if (!inputEligible()) return;
      e.preventDefault(); // only a taken image suppresses native paste
      // Reject on file.size BEFORE reading/encoding — the host cap
      // (8 MiB) stays authoritative; this only avoids the ~4/3 base64
      // memory spike of a huge clipboard buffer in the webview.
      if (typeof file.size === "number" && file.size > MAX_IMAGE_FILE_BYTES) {
        pasteNote.textContent = "Image not attached: larger than 8 MB.";
        return;
      }
      pasteNote.textContent = ""; // accepted paste retires a prior rejection
      void file.arrayBuffer().then((buffer) => {
        // The gate may have closed while arrayBuffer was pending —
        // re-check before emitting, same conditions as the event-time gate
        // (busy-turn excluded).
        // Recovery is re-checked here too.
        if (!inputEligible() || ctx.loadOverlayUp()) return;
        intents.pasteImage({
          bytesBase64: toBase64(new Uint8Array(buffer)),
          mime: mimeHint,
          ...(file.name !== "" && !GENERIC_BITMAP_NAME.test(file.name) ? { fileName: file.name } : {}),
        });
      }).catch(() => {
        // Read failed after the paste was already preventDefault-ed —
        // visible note, swallowed rejection (no unhandled promise).
        // Names the Attach-button alternative — a path-backed File
        // the sandboxed webview cannot read is the user-visible case.
        if (!inputEligible() || ctx.loadOverlayUp()) return; // stale read: no note
        pasteNote.textContent =
          "Image not attached: couldn't read the image from the clipboard. If you copied a file, its path may not be readable — try the Attach button.";
      });
    };
    const pasteGatesOpen = (): boolean => inputEligible() && !ctx.loadOverlayUp();
    // (4) file-manager copies arrive as string flavors
    // carrying file:// URIs — text/uri-list, or a text/plain payload that is
    // solely URI lines. The payload only arrives asynchronously, so
    // preventDefault is NOT called: the chip is the contract (same stance
    // as the text/plain native paste). Shared by the top-level cascade step
    // and the data-URI-less html fall-through below.
    const extractUriFlavors = (noteOnMiss: boolean): boolean => {
      const flavors = items.filter((it) => it.kind === "string" && (it.type === "text/uri-list" || it.type === "text/plain"));
      if (flavors.length === 0) return false;
      const uriList = flavors.find((it) => it.type === "text/uri-list") ?? flavors[0]!;
      const isUriList = uriList.type === "text/uri-list";
      uriList.getAsString?.((payload) => {
        // The payload arrives later — recheck the current state
        // before any note, emission or native URI-line stripping.
        if (!inputEligible()) return;
        const lines = payload.split(/\r?\n/).map((s) => s.trim()).filter((s) => s.length > 0);
        const entries = isUriList ? lines.filter((l) => !l.startsWith("#")) : lines;
        // An empty payload (e.g. the vacuous text/plain
        // flavor beside a text/html one) is no-flavor — the vacuous
        // entries.every() on [] must not classify the paste as a URI paste.
        if (entries.length === 0) return;
        // text/plain: the ENTIRE payload must be file:// URI lines — a URI
        // merely mentioned among other text is an ordinary text paste.
        if (!isUriList && !entries.every((l) => URI_LINE.test(l))) return;
        const entry = firstImageExtEntry(entries);
        if (entry === undefined) {
          // A file paste without an image extension is not an image paste —
          // no take, no note (the html fall-through keeps its own note).
          if (noteOnMiss) pasteNote.textContent = "Image not attached: couldn't read the image from the clipboard.";
          return;
        }
        if (!pasteGatesOpen()) return;
        pasteNote.textContent = ""; // accepted paste retires a prior rejection
        intents.pasteImageUri({ uri: entry, fileName: basename(entry) });
        // The accept decision is async, so the browser's
        // native insertion of the URI line already happened — strip whole
        // trimmed lines exactly equal to the entry so the raw file:// text
        // never rides the next send. Never rewrites unrelated user text.
        const stripped = input.value.split("\n").filter((l) => l.trim() !== entry).join("\n");
        if (stripped !== input.value) input.value = stripped;
      });
      return true;
    };
    for (const item of items) {
      if (item.kind !== "file" || !item.type.startsWith("image/")) continue;
      imageIshSeen = true;
      const file = item.getAsFile();
      if (file === null) continue;
      takeFile(file, item.type);
      return; // first image only — one emit, no byte state kept
    }
    // (2) files-list fallback — same sniffable-image heuristic the Attach
    // picker uses; file.type/name are hints only, the host sniffs anyway.
    const files = cd?.files;
    if (files !== undefined) {
      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        if (file === undefined) continue;
        const type = file.type ?? "";
        if (!isImageFile(file)) continue;
        imageIshSeen = true;
        takeFile(file, type);
        return; // first image only — one emit, no byte state kept
      }
    }
    // (3) text/html string flavor: the markup only arrives asynchronously via
    // getAsString, so the take decision is made there (decide-then-prevent).
    // Synchronously we only preventDefault for an html-ONLY clipboard — when a text/plain flavor exists the browser
    // inserts the plain text natively and no markup reaches the textarea.
    for (const item of items) {
      if (item.kind !== "string" || item.type !== "text/html") continue;
      const hasPlainFlavor = items.some((it) => it.kind === "string" && it.type === "text/plain");
      if (!hasPlainFlavor) e.preventDefault();
      item.getAsString?.((markup) => {
        // Same current-state recheck for the deferred markup.
        if (!inputEligible()) return;
        const m = HTML_DATA_URI.exec(markup);
        if (m === null) {
          // A data-URI-less html flavor is not by itself
          // image-ish — fall through to the URI step; the miss note fires
          // only when something else actually marked the paste image-ish.
          extractUriFlavors(imageIshSeen);
          return;
        }
        imageIshSeen = true; // data-URI present — this IS an image paste
        const [, mime, body] = m as unknown as [string, string, string];
        // Reject before emitting when the decoded size would
        // exceed the cap (same pre-read guard as the file.size check).
        if ((body.length * 3) / 4 > MAX_IMAGE_FILE_BYTES) {
          pasteNote.textContent = "Image not attached: larger than 8 MB.";
          return;
        }
        if (!pasteGatesOpen()) return;
        pasteNote.textContent = ""; // accepted paste retires a prior rejection
        // Pass-through, no decode — the host owns decoding/sniffing;
        // the data-URI mediatype is a mime hint exactly like item.type.
        intents.pasteImage({ bytesBase64: body, mime });
      });
      return; // first image-ish flavor only — one emit, no byte state kept
    }
    // (4) top-level URI step — only reached when items/files/html took nothing.
    extractUriFlavors(false);
    if (imageIshSeen) {
      pasteNote.textContent = "Image not attached: couldn't read the image from the clipboard.";
    }
  };
  return onPaste;
}
