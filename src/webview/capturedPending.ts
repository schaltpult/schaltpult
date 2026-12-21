// Bounded per-mount store for captured-body handles awaiting
// their body frame. Entries hold bounded ids only — never captured text.

/** The renderer's backstop: a tab can never accumulate more than this many
 * unanswered captured-body tokens. */
export const MAX_PENDING_CAPTURED_BODIES = 32;

/** One armed captured-body handle and the bounded ids it was asked for.
 * Armed diffs; the raw side is armed separately, and the host releases its body. */
export type PendingCapturedEntry =
  | { kind: "diff"; chatId: string; toolCallId: string; diffIndex: number }
  | { kind: "raw"; chatId: string; toolCallId: string; field: "input" | "output" };

export class PendingCapturedBodies {
  private readonly entries = new Map<string, PendingCapturedEntry>();

  /** Insertion-order cap: the 33rd distinct arm evicts the oldest token. */
  arm(token: string, entry: PendingCapturedEntry): void {
    this.entries.set(token, entry);
    while (this.entries.size > MAX_PENDING_CAPTURED_BODIES) {
      const oldest = this.entries.keys().next();
      if (oldest.done === true) break;
      this.entries.delete(oldest.value);
    }
  }

  get(token: string): PendingCapturedEntry | undefined {
    return this.entries.get(token);
  }

  /** Return and delete — a handle is one-shot. */
  take(token: string): PendingCapturedEntry | undefined {
    const entry = this.entries.get(token);
    if (entry === undefined) return undefined;
    this.entries.delete(token);
    return entry;
  }

  dropWhere(predicate: (entry: PendingCapturedEntry) => boolean): void {
    for (const [token, entry] of [...this.entries]) {
      if (predicate(entry)) this.entries.delete(token);
    }
  }

  clear(): void {
    this.entries.clear();
  }

  get size(): number {
    return this.entries.size;
  }
}
