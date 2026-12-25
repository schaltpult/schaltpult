// Text a user decides on, shown without hiding anything. A leaf module: the
// terminal and the hosts write such text the same way.

/** Everything a terminal acts on, except the newline (and the tab). */
export const CONTROLS = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/gu;

/** Reordering characters: they can make a command read as another one. */
export const BIDI_CONTROLS = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu;

export const LONE_SURROGATES = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/gu;

const EMOJI = String.raw`\p{Extended_Pictographic}(?:\p{Emoji_Modifier}|\uFE0F)?`;
/** Joins inside emoji and the emoji variation selector stay readable. */
const KEEP = String.raw`(?<=${EMOJI})\u200D(?=\p{Extended_Pictographic})|(?<=\p{Extended_Pictographic})\uFE0F`;

const INVISIBLE = new RegExp(
  `(${KEEP})|${CONTROLS.source}|${BIDI_CONTROLS.source}|[\\u2028\\u2029]|\\p{Default_Ignorable_Code_Point}`,
  "gu",
);

function written(character: string): string {
  const code = character.codePointAt(0)!;
  return code > 0xffff ? `\\u{${code.toString(16)}}` : `\\u${code.toString(16).padStart(4, "0")}`;
}

/** Text the user decides on (a command, an address): nothing is dropped. What
 * would be invisible or act on the terminal is written out as \\u001b. */
export function literalText(raw: string): string {
  return raw
    .replace(/\r\n/g, "\n")
    .replace(/\t/g, "    ")
    .replace(INVISIBLE, (character, kept: string | undefined) => kept !== undefined ? character : written(character))
    .replace(LONE_SURROGATES, "\ufffd");
}
