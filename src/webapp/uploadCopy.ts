// The one whole-send refusal copy. A held byte
// this connection cannot represent (or a handle this tab no longer owns)
// refuses the entire send; the sentence is verbatim and browser-safe.
import { messageText } from "../messages/catalog.js";

export const WHOLE_SEND_REFUSAL_SENTENCE = messageText("send.whole-refusal");

/** The one conservative refusal when a failed
 * item still holds bytes this connection cannot hand back. The row and its
 * text stay in Failed to send until an explicit Discard. */
export const BYTES_UNAVAILABLE_SENTENCE = messageText("attachment.bytes-unavailable");

/** A stopped record that still holds attachments is never
 * recovered as text-only; its explicit Discard is the bytes' release point. */
export const STOP_BYTES_UNAVAILABLE_SENTENCE = messageText("attachment.stop-bytes-unavailable");
