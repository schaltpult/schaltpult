// The only path from remote text to the terminal. Agent output, titles, paths
// and server sentences are untrusted: an escape sequence in them could write the
// clipboard, forge a link, move the cursor or repaint a permission prompt.
//
// Text is cleaned whole, never chunk by chunk: a transcript row always carries
// its complete text, so a sequence split over two stream chunks is seen whole.

import { BIDI_CONTROLS, CONTROLS, literalText, LONE_SURROGATES } from "../util/literalText.js";

/** CSI sequences, and OSC/DCS/SOS/PM/APC strings with their payload, in 7-bit
 * and C1 form. The bounded payload keeps hostile input linear; what does not
 * match loses its control characters below and stays visible as plain text. */
const TERMINAL_SEQUENCES =
  /(?:\x1b\[|\x9b)[0-?]{0,256}[ -/]{0,16}[@-~]|(?:\x1b[\]PX^_]|[\x90\x98\x9d\x9e\x9f])[^\x07\x1b\x9c]{0,4096}(?:\x07|\x1b\\|\x9c)/g;

/** Multi-line text without anything a terminal would act on. */
export const cleanText = (raw: string): string => copyableText(raw).replace(/\t/g, "    ");

/** The same with its tabs, for the clipboard: a paste must not act either. */
export function copyableText(raw: string): string {
  return raw
    .replace(TERMINAL_SEQUENCES, "")
    .replace(/\r\n?|[\u2028\u2029\x85]/g, "\n")
    .replace(CONTROLS, "")
    .replace(BIDI_CONTROLS, "")
    .replace(LONE_SURROGATES, "\ufffd");
}

export { literalText };

/** The same for a place that shows exactly one line. */
export function cleanLine(raw: string): string {
  return cleanText(raw).replace(/\s*\n\s*/g, " ").trim();
}
