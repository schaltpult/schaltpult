// An elapsed duration, not a date — the one renderer-side format in the timeline.

/** mm:ss, zero-padded, minutes may pass 59. */
export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}
