// Pure lexical path primitives shared by agent path resolution and tool path
// resolution. No node imports: browser-safe.

/** Split on either separator; drop empty and "." segments, keep "..". */
export function splitSegments(path: string): string[] {
  return path.split(/[\\/]/).filter((segment) => segment !== "" && segment !== ".");
}

/** The drive prefix ("C:") of a path, or null. */
export function driveOf(path: string): string | null {
  const match = /^[A-Za-z]:/.exec(path);
  return match === null ? null : match[0]!;
}

/** Whether the path starts with a UNC prefix ("\\\\server\\share"). */
export function isUncPath(path: string): boolean {
  return path.startsWith("\\\\");
}

/** Whether the path starts with a drive prefix ("C:", "C:/", "C:\\"). */
export function isDrivePath(path: string): boolean {
  return /^[A-Za-z]:/.test(path);
}
