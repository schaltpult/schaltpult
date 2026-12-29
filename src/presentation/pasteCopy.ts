// The clipboard-paste refusal copy shared by the composer's paste handler.
// Pure string data; the host's own refusal codes live in the message catalog.

/** An image paste larger than the client-side pre-read cap. */
export const PASTE_IMAGE_TOO_LARGE = "Image not attached: larger than 8 MB.";
/** The clipboard image could not be read; names the Attach alternative. */
export const PASTE_READ_FAILED = "Image not attached: couldn't read the image from the clipboard. If you copied a file, its path may not be readable — try the Attach button.";
/** A file/URI paste had no readable image. */
export const PASTE_UNREADABLE = "Image not attached: couldn't read the image from the clipboard.";

/** Terminal attach refusals: the same causes in the terminal's own wording. */
export const ATTACH_LEFT_CHAT = "Not attached: you left the chat while the file was read.";
export const ATTACH_IMAGE_TOO_LARGE = "Not attached: the image is larger than 8 MB.";
export const attachFailed = (reason: string): string => `Not attached: ${reason}`;
