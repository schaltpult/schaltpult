// One topmost-local-surface rule for Escape. The shell installs the
// only document keydown listener and reads topmost(); each surface's close
// removes its own entry. Component-local menus/rename/confirm/search keep their
// local handlers, which stop propagation before this stack (UI-SPEC §16.4).
// A consumed Escape never becomes a chat/cancel-turn or stop intent.

export type LocalSurface = "palette" | "shortcuts" | "messages" | "menu" | "rename" | "confirm" | "search" | "drawer" | "inline-decision" | "launcher";

/** Fixed precedence, highest first. The command palette is a modal over every
 * other local surface, so it is the first Escape to be consumed; the message
 * list is an overlay on the window's bottom edge and closes before the rest. */
const PRECEDENCE: readonly LocalSurface[] = ["palette", "shortcuts", "messages", "menu", "rename", "confirm", "search", "drawer", "inline-decision", "launcher"];

export type EscapeStack = {
  open(surface: LocalSurface): void;
  close(surface: LocalSurface): void;
  topmost(): LocalSurface | undefined;
  isOpen(surface: LocalSurface): boolean;
};

export function createEscapeStack(): EscapeStack {
  const open = new Set<LocalSurface>();
  return {
    open(surface) { open.add(surface); },
    close(surface) { open.delete(surface); },
    topmost() { return PRECEDENCE.find((surface) => open.has(surface)); },
    isOpen(surface) { return open.has(surface); },
  };
}
