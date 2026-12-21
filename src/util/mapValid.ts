/** Decode the entries of an unknown array, dropping entries the decoder
 * rejects by returning `undefined`; a non-array input yields an empty list. */
export function mapValid<T>(raw: unknown, decode: (entry: unknown) => T | undefined): T[] {
  if (!Array.isArray(raw)) return [];
  const out: T[] = [];
  for (const entry of raw) {
    const value = decode(entry);
    if (value !== undefined) out.push(value);
  }
  return out;
}
