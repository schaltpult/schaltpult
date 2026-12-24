// Text a user decides on, shown without hiding anything. A leaf module: the
// terminal and the hosts write such text the same way.

/** Everything a terminal acts on, except the newline (and the tab). */
export const CONTROLS = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/g;

/** Reordering characters: they can make a command read as another one. */
export const BIDI_CONTROLS = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

export const LONE_SURROGATES = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;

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
