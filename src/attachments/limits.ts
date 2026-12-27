// The size and count limits of attachments, for every host and client. No
// imports: the web view, the terminal and the validator read them too.

export const MAX_ATTACHMENTS_PER_CHAT = 20;
/** Raw bytes of one text or other file. */
export const MAX_CLIENT_FILE_BYTES = 2 * 1024 * 1024;
/** Raw bytes of one image, picked or pasted. */
export const MAX_CLIENT_IMAGE_BYTES = 8 * 1024 * 1024;
/** Raw bytes of all attachments of one message: 20 MiB is about 26.7 MiB of
 * base64 plus envelope, under the SDK's 32 MiB frame cap. Never raise it past
 * about 21 MiB. */
export const MAX_CLIENT_FILE_TOTAL_BYTES = 20 * 1024 * 1024;
/** Base64 characters of one attachment on its way to the host: the image limit
 * plus slack, whatever the kind, because the kind is known only after decoding.
 * Checked before decoding, so an oversized payload never inflates. */
export const MAX_ATTACHMENT_BASE64_LENGTH = 11_200_000;
