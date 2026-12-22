// Agent-owned display terminal transcript (v2). Pure state per
// `terminalId`: base64 chunk bytes → streaming UTF-8 decoder → ANSI/VT
// stripper → line accumulator → tail-capped text. Terminal output is agent
// content, so this is a sanitized transcript only: no emulator, no input, no
// links, and every control sequence keeps parser state across chunks.
//
// The stripper is a linear state machine over the decoded code units; no
// regular expression runs over unbounded text.

import type { NormalizedTerminalExitStatus } from "../protocol/normalized.js";
import { noopLog, type Log } from "../util/log.js";

/** Same bound as tool text (`TOOL_TEXT_CAP` in the reducer); the newest
 *  characters win and the caller learns the transcript was truncated. */
export const TERMINAL_TEXT_CAP = 20_000;

/** Grow-then-trim threshold: trimming at twice the cap keeps `append` O(1)
 *  amortized instead of reslicing the whole buffer on every chunk. */
const TRIM_AT = TERMINAL_TEXT_CAP * 2;

export type TerminalTranscript = {
  /** Append one independently base64-encoded chunk; invalid base64 drops the
   *  chunk (logged) and keeps the bytes already held. */
  appendBase64(data: string): void;
  /** Replace all held output: decoder, stripper and text state reset first,
   *  then the snapshot is decoded as the new stream base. */
  replaceBase64(data: string): void;
  text(): string;
  truncated(): boolean;
  exitStatus(): NormalizedTerminalExitStatus | undefined;
  /** `undefined` clears the exit state (a concrete object marked it exited). */
  setExitStatus(status: NormalizedTerminalExitStatus | undefined): void;
};

// --- base64 -----------------------------------------------------------------

const B64 = (() => {
  const table = new Int16Array(128).fill(-1);
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  for (let i = 0; i < alphabet.length; i++) table[alphabet.charCodeAt(i)] = i;
  return table;
})();

/** Strict RFC 4648 base64; `undefined` on any invalid character or padding. */
export function decodeBase64(data: string): Uint8Array | undefined {
  const length = data.length;
  if (length === 0) return new Uint8Array(0);
  if (length % 4 !== 0) return undefined;
  let pad = 0;
  if (data.charCodeAt(length - 1) === 0x3d) pad += 1;
  if (length >= 2 && data.charCodeAt(length - 2) === 0x3d) pad += 1;
  const out = new Uint8Array((length / 4) * 3 - pad);
  let offset = 0;
  for (let i = 0; i < length; i += 4) {
    const c0 = data.charCodeAt(i);
    const c1 = data.charCodeAt(i + 1);
    const c2 = data.charCodeAt(i + 2);
    const c3 = data.charCodeAt(i + 3);
    const v0 = c0 < 128 ? B64[c0]! : -1;
    const v1 = c1 < 128 ? B64[c1]! : -1;
    if (v0 < 0 || v1 < 0) return undefined;
    const lastGroup = i + 4 === length;
    if (c2 === 0x3d) {
      // "xx==" — the final group only, and only with the second pad present.
      if (!lastGroup || c3 !== 0x3d || pad !== 2 || i + 4 !== length) return undefined;
      out[offset++] = (v0 << 2) | (v1 >> 4);
      continue;
    }
    const v2 = c2 < 128 ? B64[c2]! : -1;
    if (v2 < 0) return undefined;
    if (c3 === 0x3d) {
      // "xxx=" — final group only.
      if (!lastGroup || pad !== 1) return undefined;
      out[offset++] = (v0 << 2) | (v1 >> 4);
      out[offset++] = ((v1 & 0x0f) << 4) | (v2 >> 2);
      continue;
    }
    const v3 = c3 < 128 ? B64[c3]! : -1;
    if (v3 < 0) return undefined;
    out[offset++] = (v0 << 2) | (v1 >> 4);
    out[offset++] = ((v1 & 0x0f) << 4) | (v2 >> 2);
    out[offset++] = ((v2 & 0x03) << 6) | v3;
  }
  return out;
}

// --- ANSI/VT stripper -------------------------------------------------------

type StripMode =
  | "ground"
  /** After ESC, before the sequence type is known. */
  | "esc"
  /** ESC + intermediate bytes (0x20–0x2F), waiting for a final byte. */
  | "escInter"
  /** ESC [ … final byte 0x40–0x7E. */
  | "csi"
  /** ESC ] … BEL or ST. */
  | "osc"
  | "oscEsc"
  /** ESC P/X/^/_ … ST. */
  | "str"
  | "strEsc";

type Sink = { text(segment: string): void; resetLine(): void };

/** One persistent stripping pass; state survives across chunks by design. */
class AnsiStripper {
  private mode: StripMode = "ground";
  /** The cursor is at line start after a CR. LF keeps the line (CRLF becomes
   *  LF); the next printable character or an erase replaces it. */
  private crPending = false;

  reset(): void {
    this.mode = "ground";
    this.crPending = false;
  }

  strip(input: string, sink: Sink): void {
    let start = -1;
    const flush = (end: number): void => {
      if (start < 0) return;
      sink.text(input.slice(start, end));
      start = -1;
    };
    for (let i = 0; i < input.length; i += 1) {
      const ch = input.charCodeAt(i);
      if (this.mode !== "ground") {
        // CSI K (erase in line) at line start clears the held line.
        if (this.mode === "csi" && ch === 0x4b && this.crPending) {
          this.crPending = false;
          sink.resetLine();
        }
        const next = this.sequence(ch);
        if (next === "reprocess") {
          this.mode = "ground";
          i -= 1;
        }
        continue;
      }
      if (ch === 0x1b) {
        flush(i);
        this.mode = "esc";
        continue;
      }
      if (ch === 0x0d) {
        flush(i);
        this.crPending = true;
        continue;
      }
      if (ch === 0x0a) {
        flush(i);
        this.crPending = false;
        sink.text("\n");
        continue;
      }
      // C0 (except \n and \t), DEL and C1 are stripped.
      if ((ch < 0x20 && ch !== 0x09) || ch === 0x7f || (ch >= 0x80 && ch <= 0x9f)) {
        flush(i);
        continue;
      }
      if (this.crPending) {
        this.crPending = false;
        sink.resetLine();
      }
      if (start < 0) start = i;
    }
    flush(input.length);
  }

  /** Consumes one code unit in a sequence state. `reprocess` hands the unit
   *  back to the ground pass (a malformed escape must not eat real text). */
  private sequence(ch: number): "consumed" | "reprocess" {
    switch (this.mode) {
      case "esc":
        if (ch === 0x5b) { this.mode = "csi"; return "consumed"; }
        if (ch === 0x5d) { this.mode = "osc"; return "consumed"; }
        if (ch === 0x50 || ch === 0x58 || ch === 0x5e || ch === 0x5f) {
          this.mode = "str";
          return "consumed";
        }
        if (ch >= 0x20 && ch <= 0x2f) { this.mode = "escInter"; return "consumed"; }
        if (ch >= 0x30 && ch <= 0x7e) { this.mode = "ground"; return "consumed"; }
        if (ch === 0x1b) return "consumed";
        return "reprocess";
      case "escInter":
        if (ch >= 0x30 && ch <= 0x7e) { this.mode = "ground"; return "consumed"; }
        if (ch < 0x20 || ch === 0x7f) return "reprocess";
        return "consumed";
      case "csi":
        // Parameter/intermediate bytes run until a final byte; stray controls
        // are swallowed with the sequence.
        if (ch >= 0x40 && ch <= 0x7e) this.mode = "ground";
        return "consumed";
      case "osc":
        if (ch === 0x07) { this.mode = "ground"; return "consumed"; }
        if (ch === 0x1b) { this.mode = "oscEsc"; return "consumed"; }
        return "consumed";
      case "oscEsc":
        if (ch === 0x5c) { this.mode = "ground"; return "consumed"; }
        this.mode = ch === 0x1b ? "oscEsc" : "osc";
        return "consumed";
      case "str":
        if (ch === 0x1b) { this.mode = "strEsc"; return "consumed"; }
        return "consumed";
      case "strEsc":
        if (ch === 0x5c) { this.mode = "ground"; return "consumed"; }
        this.mode = ch === 0x1b ? "strEsc" : "str";
        return "consumed";
      default:
        return "reprocess";
    }
  }
}

// --- transcript -------------------------------------------------------------

function tail(text: string, cap: number): string {
  if (text.length <= cap) return text;
  let start = text.length - cap;
  // Never begin on the low half of a surrogate pair.
  const code = text.charCodeAt(start);
  if (code >= 0xdc00 && code <= 0xdfff && start > 0) start += 1;
  return text.slice(start);
}

export function createTerminalTranscript(
  log: Log = noopLog,
): TerminalTranscript {
  let decoder = new TextDecoder("utf-8");
  const stripper = new AnsiStripper();
  /** Everything before the current partial line (newlines included). */
  let completed = "";
  let partial = "";
  /** Something was dropped to stay bounded, even if the rest is under the cap. */
  let dropped = false;
  let exit: NormalizedTerminalExitStatus | undefined;

  const sink: Sink = {
    text(segment) {
      if (segment.length === 0) return;
      // Search only the new segment: output full of control bytes arrives as
      // many tiny segments, and rescanning the held line would be quadratic.
      const lastBreak = segment.lastIndexOf("\n");
      if (lastBreak >= 0) {
        completed += partial + segment.slice(0, lastBreak + 1);
        partial = segment.slice(lastBreak + 1);
      } else {
        partial += segment;
      }
      if (completed.length + partial.length > TRIM_AT) {
        const kept = tail(completed + partial, TERMINAL_TEXT_CAP);
        const split = kept.lastIndexOf("\n") + 1;
        completed = kept.slice(0, split);
        partial = kept.slice(split);
        dropped = true;
      }
    },
    resetLine() {
      partial = "";
    },
  };

  function feed(bytes: Uint8Array): void {
    const decoded = decoder.decode(bytes, { stream: true });
    if (decoded.length > 0) stripper.strip(decoded, sink);
  }

  function append(data: string): void {
    const bytes = decodeBase64(data);
    if (bytes === undefined) {
      log.warn(`[terminal] invalid base64 chunk dropped (${data.length} chars)`);
      return;
    }
    feed(bytes);
  }

  return {
    appendBase64: append,
    replaceBase64(data) {
      // A snapshot with invalid base64 is ignored as a whole; the bytes
      // already held (and the decoder/stripper state) survive.
      const bytes = decodeBase64(data);
      if (bytes === undefined) {
        log.warn(`[terminal] invalid base64 snapshot dropped (${data.length} chars)`);
        return;
      }
      decoder = new TextDecoder("utf-8");
      stripper.reset();
      completed = "";
      partial = "";
      dropped = false;
      feed(bytes);
    },
    text() {
      return tail(completed + partial, TERMINAL_TEXT_CAP);
    },
    truncated() {
      return dropped || completed.length + partial.length > TERMINAL_TEXT_CAP;
    },
    exitStatus() {
      return exit;
    },
    setExitStatus(status) {
      exit = status;
    },
  };
}
