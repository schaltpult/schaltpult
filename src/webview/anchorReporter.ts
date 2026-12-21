// The browser viewport reporter. The renderer reports
// its reading position on switch-away and on a trailing scroll idle; the host
// stores it per connection. Browser-only — the native VSIX mount never creates
// one, so it never gains scroll-idle reports (G-VSIX).
//
// A scroll is sampled when it happens: once the shell hides the chat surface to
// show the launcher the timeline has no layout, so a deferred read would see a
// zero-height box and report a wrong (empty) anchor.

/** Trailing idle after the last scroll notification. */
const ANCHOR_IDLE_MS = 200;

export type AnchorValue = { anchorItemId?: string; pinned: boolean };
type AnchorReport = { chatId: string; anchorItemId?: string; pinned: boolean };

export interface AnchorReporterEnv {
  /** The current viewport, or undefined when there is no transcript to read. */
  read(): AnchorValue | undefined;
  post(value: AnchorReport): void;
  /** The chat currently presented — the idle report names it. */
  chatId(): string;
  /** Injected for tests; defaults to the global timer. */
  schedule?(fn: () => void, ms: number): unknown;
  cancel?(handle: unknown): void;
  idleMs?: number;
}

export interface AnchorReporter {
  /** A scroll happened: (re)start the trailing idle. */
  notifyScroll(): void;
  /** Post the pending value now and cancel the timer (the Duplicate action). */
  flush(): void;
  /** Post the current value for the NAMED chat (a switch-away report). */
  reportNow(chatId: string): void;
  dispose(): void;
}

const keyOf = (value: AnchorValue): string => `${value.anchorItemId ?? ""}\u0000${value.pinned}`;

export function createAnchorReporter(env: AnchorReporterEnv): AnchorReporter {
  const idleMs = env.idleMs ?? ANCHOR_IDLE_MS;
  const schedule = env.schedule ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const cancel = env.cancel ?? ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  /** Last posted value per chat — never two identical consecutive reports. */
  const last = new Map<string, string>();
  /** The last scroll's sample, kept for a switch-away that lands before the idle. */
  let sampled: { chatId: string; value: AnchorValue } | undefined;
  let pending: unknown | undefined;
  let disposed = false;

  const clearPending = (): void => {
    if (pending === undefined) return;
    cancel(pending);
    pending = undefined;
  };

  const postValue = (chatId: string, value: AnchorValue): void => {
    const key = keyOf(value);
    if (last.get(chatId) === key) return;
    last.set(chatId, key);
    env.post({ chatId, ...(value.anchorItemId !== undefined ? { anchorItemId: value.anchorItemId } : {}), pinned: value.pinned });
  };

  /** The current viewport, else the sample taken for this same chat before the
   * surface hid (an unmeasurable timeline is never a fact). */
  const valueFor = (chatId: string): AnchorValue | undefined => {
    const current = env.read();
    if (current !== undefined) return current;
    return sampled !== undefined && sampled.chatId === chatId ? sampled.value : undefined;
  };

  return {
    notifyScroll(): void {
      if (disposed) return;
      const value = env.read();
      if (value !== undefined) sampled = { chatId: env.chatId(), value };
      clearPending();
      pending = schedule(() => {
        pending = undefined;
        const sample = sampled;
        sampled = undefined;
        if (!disposed && sample !== undefined) postValue(sample.chatId, sample.value);
      }, idleMs);
    },
    flush(): void {
      if (disposed) return;
      clearPending();
      const chatId = env.chatId();
      const value = valueFor(chatId);
      if (value !== undefined) postValue(chatId, value);
    },
    reportNow(chatId: string): void {
      if (disposed || chatId === "") return;
      clearPending();
      const value = valueFor(chatId);
      if (value !== undefined) postValue(chatId, value);
    },
    dispose(): void {
      disposed = true;
      clearPending();
      sampled = undefined;
    },
  };
}
