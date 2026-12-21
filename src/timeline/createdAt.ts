// Deterministic host timestamp label. Manual formatting only —
// `toLocaleString` varies by ICU/timezone and would break byte-identity across
// snapshot/restore/replay.

const pad = (n: number): string => String(n).padStart(2, "0");

/** Local `YYYY-MM-DD HH:mm:ss` for a host epoch-ms. */
export function formatCreatedAt(epochMs: number): string {
  const d = new Date(epochMs);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} `
    + `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
