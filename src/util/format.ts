// The single pinned decimal byte formatter shared by
// host labels (imageIngress oversize-bytes) and webview chips. Labels say
// MB/kB (decimal), never MiB — pinned by the 14-UI-SPEC example note.

/** UI-SPEC: human-readable decimal sizes ("12 kB", "1.0 MB", "3.4 MB"). */
export function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "";
  const units = ["B", "kB", "MB", "GB", "TB"];
  let n = bytes;
  let u = 0;
  // From 999.5 on, rounding would show "1000" of the smaller unit.
  while (n >= 999.5 && u < units.length - 1) {
    n /= 1000;
    u++;
  }
  // ≥10 rounds to an integer ("12 kB"); below keeps one decimal ("2.0 kB").
  const text = u === 0 ? String(n) : n >= 10 ? String(Math.round(n)) : n.toFixed(1);
  return `${text} ${units[u]}`;
}

/** Last path segment, splitting on "/" and "\" ("" for a trailing separator). */
export function basename(p: string): string {
  const i = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
  return i === -1 ? p : p.slice(i + 1);
}

/** Compact last-active time: "just now" / "5m ago" / "2h ago" / "3d ago". */
export function relativeTime(at: number, now: number): string {
  const seconds = Math.max(0, Math.floor((now - at) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}
