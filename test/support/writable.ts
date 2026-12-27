/** A plain object that stands in for a live state in a test: the test sets the
 * facts that the real state derives. */
export function writable<T extends object>(value: T): { -readonly [K in keyof T]: T[K] } {
  return value;
}
