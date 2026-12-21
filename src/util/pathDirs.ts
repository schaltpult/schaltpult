/** Keep only absolute directory-looking entries — an env-style "KEY=value"
 * string that leaked into the PATH split is dropped, not copied. */
export function isDirectoryLike(dir: string): boolean {
  return dir.length > 0 && !dir.includes("=") && (dir.startsWith("/") || /^[A-Za-z]:[\\/]/.test(dir));
}

export function pathDirs(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((d): d is string => typeof d === "string" && isDirectoryLike(d));
}
