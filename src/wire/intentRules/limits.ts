// Per-intent size bounds shared by the intent rules (and the host composer clamp).

/** Per-intent attachment bounds — count cap and id length. */
export const MAX_ATTACHMENTS_PER_INTENT = 20;
export const MAX_ATTACHMENT_ID_LENGTH = 128;
/** Declared transport bound for
 * pasted-image base64 (8 MiB image ≈ 11.2M chars); the authoritative
 * byteLength check stays in pasteImage. */
export const MAX_PASTE_BASE64_LENGTH = 11_200_000;
/** Transport bound for client-file base64
 * — ⌈8 MiB × 4/3⌉ + slack, kind-agnostic (declared mime is untrusted, kind
 * is only known post-decode); checked BEFORE decode so an oversized payload
 * never inflates. */
export const MAX_CLIENT_FILE_BASE64_LENGTH = 11_200_000;

/** Composer height clamp bounds — one source for both the
 * host mirror and the validator. */
export const COMPOSER_MIN_PX = 90;
export const COMPOSER_MAX_PX = 400;
