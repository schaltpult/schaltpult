// Explicit native path-family resolution for agent-reported
// locations. The family is selected from the string form (UNC / drive /
// POSIX), never from the running platform, so Windows and POSIX hosts
// behave identically. Standard node path.win32/posix normalization applies
// only where the accepted protocol syntax matches; the join floor below is
// family semantics node's normalize does not guarantee.

/** Split on either separator; drop empty and "." segments, keep "..". */
function segments(path: string): string[] {
  return path.split(/[\\/]/).filter((s) => s !== "" && s !== ".");
}

/** Join floor + cwdSegs + rel segments; ".." pops cwd segments but never
 * eats into the immutable root floor (UNC server/share, drive root, "/"). */
function joinFloored(floor: string[], cwdSegs: string[], rel: string, sep: string, prefix: string): string {
  const out = [...floor];
  for (const seg of [...cwdSegs, ...segments(rel)]) {
    if (seg === "..") {
      if (out.length > floor.length) out.pop();
    } else {
      out.push(seg);
    }
  }
  return prefix + out.join(sep);
}

export type PathFamily = "windows" | "posix";

/** Family of a path string, independent of the host platform. */
export function detectPathFamily(path: string): PathFamily {
  return path.startsWith("\\\\") || /^[A-Za-z]:/.test(path) ? "windows" : "posix";
}

/** Normalized comparison key for containment: Windows paths fold separators
 * and case (including drive letters); POSIX paths stay exact. */
export function pathComparisonKey(path: string, family: PathFamily): string {
  return family === "windows" ? path.replace(/\//g, "\\").toLowerCase() : path;
}

/** Resolve an agent-reported path against the captured host cwd. Absolute
 * paths resolve within their own family root; "~"-prefixed paths expand
 * against `home` (agents emit `~/…` even for absolute intents); relative
 * paths join onto the cwd with traversal floored at that root. Unusable
 * input returns undefined — never a throw, never a webview path. */
export function resolveAgentPath(path: string, cwd: string, home?: string): string | undefined {
  if (typeof path !== "string" || path === "" || typeof cwd !== "string" || cwd === "") {
    return undefined;
  }
  // Absolute inputs: resolve relative to their own family root so ".."
  // segments are clamped at the root, not carried through literally.
  if (path.startsWith("\\\\")) {
    const segs = segments(path.slice(2));
    return joinFloored(segs.slice(0, 2), [], segs.slice(2).join("\\"), "\\", "\\\\");
  }
  if (/^[A-Za-z]:[\\/]/.test(path)) {
    const segs = segments(path.slice(3));
    return joinFloored([], [], segs.join(path[2]!), path[2]!, path.slice(0, 3));
  }
  if (path.startsWith("/")) {
    return joinFloored([], [], path.slice(1), "/", "/");
  }
  if (path === "~" || path.startsWith("~/") || path.startsWith("~\\")) {
    // Without a home the expansion would silently fall through to the cwd
    // join below and mint a phantom path — refuse instead.
    if (typeof home !== "string" || home === "") return undefined;
    const rest = path.slice(1);
    if (home.startsWith("\\\\")) {
      const homeSegs = segments(home.slice(2));
      return joinFloored(homeSegs.slice(0, 2), homeSegs.slice(2), rest, "\\", "\\\\");
    }
    if (/^[A-Za-z]:[\\/]/.test(home)) {
      const sep = home[2]!;
      const homeSegs = segments(home.slice(3));
      return joinFloored([], homeSegs, rest, sep, home.slice(0, 3));
    }
    const homeSegs = segments(home.startsWith("/") ? home.slice(1) : home);
    return joinFloored(homeSegs, [], rest, "/", "/");
  }
  // Relative: strip trailing separators (both forms), never a family root's own.
  const anchor = /^[A-Za-z]:[\\/]$/.test(cwd) || cwd === "/" || cwd === "\\\\"
    ? cwd
    : cwd.replace(/[\\/]+$/, "");
  if (anchor.startsWith("\\\\")) {
    // Only the server/share pair is immutable; cwd segments traverse.
    const segs = segments(anchor.slice(2));
    return joinFloored(segs.slice(0, 2), segs.slice(2), path, "\\", "\\\\");
  }
  if (/^[A-Za-z]:[\\/]/.test(anchor)) {
    const segs = segments(anchor.slice(3));
    return joinFloored([], segs, path, anchor[2]!, anchor.slice(0, 3));
  }
  const absolute = anchor.startsWith("/");
  const segs = segments(absolute ? anchor.slice(1) : anchor);
  const joined = joinFloored([], segs, path, "/", absolute ? "/" : "");
  return joined === "" ? "." : joined;
}
