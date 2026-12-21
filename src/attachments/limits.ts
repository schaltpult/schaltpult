// Client-file size caps, in a dependency-free leaf so blockBuilder and
// clientFile can both read them without importing each other.

/** Amended 2026-10-06 (user): per-kind — 2 MiB text/other (original
 * value, unchanged), 8 MiB image, 20 MiB/message. */
export const MAX_CLIENT_FILE_BYTES = 2 * 1024 * 1024;
export const MAX_CLIENT_IMAGE_BYTES = 8 * 1024 * 1024;
/** Raw total across base64-bearing drafts in one chat — 20 MiB ≈ 26.7 MiB
 * base64 + envelope stays under the SDK 32 MiB frame cap; never raise past
 * ~21 MiB raw. */
export const MAX_CLIENT_FILE_TOTAL_BYTES = 20 * 1024 * 1024;
