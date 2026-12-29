// The narrow breakpoint and viewport fallback, shared by the shell and the
// features that route by viewport width.

/** The maximum width (inclusive) that counts as the narrow layout. */
export const NARROW_MAX_PX = 600;

export function isNarrow(): boolean {
  try {
    return typeof window !== "undefined" && typeof window.matchMedia === "function"
      && window.matchMedia(`(max-width: ${NARROW_MAX_PX}px)`).matches;
  } catch {
    return false;
  }
}

export function viewportWidth(): number {
  return typeof window !== "undefined" && typeof window.innerWidth === "number" && window.innerWidth > 0
    ? window.innerWidth
    : 1440;
}
