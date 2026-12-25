// Bounded key segments: a printable short value stays verbatim; anything
// longer or carrying a control character is shortened and hashed so the key
// stays valid for message/dismiss and message/action.

/** Two FNV-1a passes with different seeds: stable and cheap, not cryptographic. */
function keyDigest(value: string): string {
  let a = 0x811c9dc5;
  let b = 0x01000193;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    a = Math.imul(a ^ code, 0x01000193) >>> 0;
    b = Math.imul(b ^ code, 0x811c9dc5) >>> 0;
  }
  return a.toString(16).padStart(8, "0") + b.toString(16).padStart(8, "0");
}

const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;
const HASH_SUFFIX_LENGTH = 17; // "~" + 16 hex digits
const MAX_VERBATIM_PREFIX = 64;

/** The longest key segment kept verbatim; longer ones are shortened and hashed. */
export const MAX_KEY_PART = 100;

export function boundedKeyPart(value: string, max = MAX_KEY_PART): string {
  const limit = Math.max(0, max);
  if (value.length <= limit && !CONTROL_CHARACTERS.test(value)) return value;
  const suffix = `~${keyDigest(value)}`;
  const prefixLength = Math.max(0, Math.min(MAX_VERBATIM_PREFIX, limit - HASH_SUFFIX_LENGTH));
  const prefix = value.slice(0, prefixLength).replace(/[\u0000-\u001f\u007f]/g, "_");
  return `${prefix}${suffix}`;
}
