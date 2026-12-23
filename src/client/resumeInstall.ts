// The browser-owned half of the resume install. Pure
// state, no DOM and no transport — the composition root feeds it the composer
// intents and posts the frames it asks for.

/** Whether this tab's text is newer than the host's draft for a root. */
export type DraftReconcile = { kind: "keep-local"; text: string } | { kind: "accept-server" };

export type LocalDraft = {
  /** A composer edit for the named root (every input event). */
  edited(chatId: string, text: string): void;
  /** The connection left `live`; edits from now on did not reach the host. */
  connectionLost(): void;
  /** The connection is live again; later edits are shared once more. */
  connectionRestored(): void;
  /** The host's tab/restore draft for that root arrived after a resume. */
  reconcile(chatId: string, host: { draft?: string }): DraftReconcile;
  /** This episode's install is over. A buffer no `reconcile` consumed
   * belongs to a surface that was not resumed — it must never outrank a later
   * episode's host draft. */
  settleEpisode(): void;
  clear(): void;
};

/**
 * An edit that never reached the host outranks the host's draft. Only
 * text composed while the connection was not live is unshared — everything
 * earlier was already posted as `chat/draft`, so the host holds it.
 */
export function createLocalDraft(): LocalDraft {
  const latest = new Map<string, string>();
  const unshared = new Set<string>();
  let disconnected = false;

  return {
    edited(chatId, text) {
      latest.set(chatId, text);
      if (disconnected) unshared.add(chatId);
      // A shared edit supersedes the gap buffer: the host has this text.
      else unshared.delete(chatId);
    },
    connectionLost() {
      disconnected = true;
      // A new episode starts empty: what was buffered before it was shared.
      unshared.clear();
    },
    connectionRestored() {
      // Keep `unshared` until the resumed install's own reconcile: the base
      // installs before `tab/restore`, and that is the frame the gap buffer
      // must still outrank.
      disconnected = false;
    },
    reconcile(chatId, host) {
      const text = latest.get(chatId);
      if (text === undefined || !unshared.has(chatId)) return { kind: "accept-server" };
      unshared.delete(chatId);
      if (text === (host.draft ?? "")) return { kind: "accept-server" };
      return { kind: "keep-local", text };
    },
    settleEpisode() {
      unshared.clear();
    },
    clear() {
      latest.clear();
      unshared.clear();
    },
  };
}

/** The verdict for a root op frame. */
export type RevisionVerdict = "apply" | "drop" | "gap";

export type RevisionTracker = {
  /** A root base snapshot installed at this revision. */
  installed(chatId: string, rev: number): void;
  classify(chatId: string, rev: number): RevisionVerdict;
  forget(chatId: string): void;
};

export function createRevisionTracker(): RevisionTracker {
  // The installed base per presented root. Only a snapshot establishes it;
  // an op may advance it by exactly one revision.
  const base = new Map<string, number>();
  return {
    installed(chatId, rev) {
      if (Number.isFinite(rev)) base.set(chatId, rev);
    },
    classify(chatId, rev) {
      const current = base.get(chatId);
      if (current === undefined) return "gap";
      if (!Number.isFinite(rev) || rev <= current) return "drop";
      if (rev === current + 1) {
        base.set(chatId, rev);
        return "apply";
      }
      return "gap";
    },
    forget(chatId) {
      base.delete(chatId);
    },
  };
}
