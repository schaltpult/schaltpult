// One topmost-local-surface rule for Escape. The shell installs the
// only document keydown listener and runs the topmost surface's close callback;
// each surface's close removes its own entry. Component-local menus/rename/
// confirm/search keep their local handlers, which stop propagation before this
// stack (UI-SPEC §16.4). A consumed Escape never becomes a chat/cancel-turn or
// stop intent.

export type LocalSurface = "palette" | "shortcuts" | "messages" | "menu" | "rename" | "confirm" | "search" | "drawer" | "inline-decision" | "launcher";

/** Fixed precedence, highest first. The command palette is a modal over every
 * other local surface, so it is the first Escape to be consumed; the message
 * list is an overlay on the window's bottom edge and closes before the rest.
 * "rename" and "confirm" are reserved legacy names (no surface opens them today;
 * component-local confirmations handle their own Escape). */
const PRECEDENCE: readonly LocalSurface[] = ["palette", "shortcuts", "messages", "menu", "rename", "confirm", "search", "drawer", "inline-decision", "launcher"];

export type EscapeStack = {
  /** Register a surface; the optional callback is what Escape runs for it. */
  open(surface: LocalSurface, onEscape?: () => void): void;
  close(surface: LocalSurface): void;
  topmost(): LocalSurface | undefined;
  /** The close callback registered with the topmost surface, when any. */
  topmostClose(): (() => void) | undefined;
  isOpen(surface: LocalSurface): boolean;
};

export function createEscapeStack(): EscapeStack {
  const open = new Map<LocalSurface, (() => void) | undefined>();
  const topmost = (): LocalSurface | undefined => PRECEDENCE.find((surface) => open.has(surface));
  return {
    open(surface, onEscape) { open.set(surface, onEscape); },
    close(surface) { open.delete(surface); },
    topmost,
    topmostClose() {
      const surface = topmost();
      return surface === undefined ? undefined : open.get(surface);
    },
    isOpen: (surface) => open.has(surface),
  };
}
