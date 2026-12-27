// 7G: the socket's one frame boundary. A frame is any JSON object with a
// string `t`; nothing below `t` is inspected. That is exactly the shallow
// check the old receive path made before dispatching, so unknown tags and
// extra keys pass through unchanged. The caller owns JSON parsing and the
// non-object close: null and primitives still close the socket there.
import type { ServerFrame } from "../wire/standaloneFrames.js";
import { isPlainObject } from "../util/guards.js";

export type DecodedFrame =
  | { readonly kind: "frame"; readonly frame: ServerFrame }
  | { readonly kind: "ignored" };

/** Shallow only: the union's field rules are documentation, never a runtime
 * validator. Handlers keep their own field checks. */
function hasStringTag(value: Record<string, unknown>): value is ServerFrame {
  return typeof value.t === "string";
}

export function decodeFrame(raw: unknown): DecodedFrame {
  if (!isPlainObject(raw)) return { kind: "ignored" };
  if (!hasStringTag(raw)) return { kind: "ignored" };
  return { kind: "frame", frame: raw };
}
