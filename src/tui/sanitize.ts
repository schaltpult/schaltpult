// The only path from remote text to the terminal. Agent output, titles, paths
// and server sentences are untrusted: an escape sequence in them could write the
// clipboard, forge a link, move the cursor or repaint a permission prompt.
//
// Text is cleaned whole, never chunk by chunk: a transcript row always carries
// its complete text, so a sequence split over two stream chunks is seen whole.

/** CSI sequences, and OSC/DCS/SOS/PM/APC strings with their payload, in 7-bit
 * and C1 form. The bounded payload keeps hostile input linear; what does not
 * match loses its control characters below and stays visible as plain text. */
const TERMINAL_SEQUENCES =
  /(?:\x1b\[|\x9b)[0-?]{0,256}[ -/]{0,16}[@-~]|(?:\x1b[\]PX^_]|[\x90\x98\x9d\x9e\x9f])[^\x07\x1b\x9c]{0,4096}(?:\x07|\x1b\\|\x9c)/g;

/** Everything left that a terminal acts on, except the newline. */
const CONTROLS = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/g;

/** Reordering characters: they can make a command read as another one. */
const BIDI_CONTROLS = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

const LONE_SURROGATES = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;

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

const INVISIBLE = new RegExp(`${CONTROLS.source}|${BIDI_CONTROLS.source}|[\\u200b\\u200c\\u2028\\u2029\\u2060\\ufeff]`, "g");

/** Text the user decides on (a command, an address): nothing is dropped. What
 * would be invisible or act on the terminal is written out as \\u001b. */
export function literalText(raw: string): string {
  return raw
    .replace(/\r\n/g, "\n")
    .replace(/\t/g, "    ")
    .replace(INVISIBLE, character => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`)
    .replace(LONE_SURROGATES, "\ufffd");
}

/** The same for a place that shows exactly one line. */
export function cleanLine(raw: string): string {
  return cleanText(raw).replace(/\s*\n\s*/g, " ").trim();
}
