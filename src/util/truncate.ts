/** Truncate to `cap` UTF-16 code units, ending with a single U+2026 — never ASCII dots. */
export function truncateWithEllipsis(text: string, cap: number): string {
  return text.length <= cap ? text : `${text.slice(0, cap - 1)}…`;
}
