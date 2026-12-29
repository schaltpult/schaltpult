// The child-change notification seam: a short trailing debounce coalesces a
// wire burst (each frame lands in its own macrotask) into one emission per
// (root, child). Payload is host identifiers only; this is burst coalescing,
// not polling.

export type ChildChangeNotifierPorts = {
  readonly chatId: string;
  readonly deps: {
    onSubagentsChange?(change: { rootChatId: string; childId: string; bulk?: true }): void;
    /** Run once after `ms`; returns the cancel. Absent = `setTimeout`. */
    wakeAfter?(ms: number, run: () => void): () => void;
  };
  isDisposed(): boolean;
  /** Child facts changed; runs after the per-child notifications. */
  childrenChanged(): void;
};

/** The trailing debounce window before a burst is emitted. */
export const CHILD_CHANGE_DEBOUNCE_MS = 10;

export type ChildChangeNotifier = {
  schedule(childId: string, opts?: { bulk?: true }): void;
};

export function createChildChangeNotifier(ports: ChildChangeNotifierPorts): ChildChangeNotifier {
  const pendingChildChanges = new Set<string>();
  // A bulk mark must survive coalescing with non-bulk marks
  // for the same child (a trailing timeline frame must not downgrade it).
  const pendingChildBulk = new Set<string>();
  let cancelChildChange: (() => void) | undefined;
  const wakeAfter = (ms: number, run: () => void): (() => void) => {
    if (ports.deps.wakeAfter !== undefined) return ports.deps.wakeAfter(ms, run);
    const timer = setTimeout(run, ms);
    return () => clearTimeout(timer);
  };

  function schedule(childId: string, opts?: { bulk?: true }): void {
    if (ports.deps.onSubagentsChange === undefined) return;
    pendingChildChanges.add(childId);
    if (opts?.bulk === true) pendingChildBulk.add(childId);
    if (cancelChildChange !== undefined) return;
    cancelChildChange = wakeAfter(CHILD_CHANGE_DEBOUNCE_MS, () => {
      cancelChildChange = undefined;
      if (ports.isDisposed()) return;
      const ids = [...pendingChildChanges];
      pendingChildChanges.clear();
      for (const id of ids) {
        const bulk = pendingChildBulk.delete(id);
        ports.deps.onSubagentsChange?.({
          rootChatId: ports.chatId,
          childId: id,
          ...(bulk ? { bulk: true as const } : {}),
        });
      }
      ports.childrenChanged();
    });
  }

  return { schedule };
}
