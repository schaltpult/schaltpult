// Host-only, bounded opaque-handle store for already
// captured tool bodies. Tokens are capabilities but ownership is rechecked on
// every resolve. No filesystem, network, path or editor adapter is involved.

export type CapturedBodyOwner = {
  tabId: string;
  chatId: string;
  /** The displayed child that owns the call, absent = root.
   * Part of owner equality, so a handle is never valid in another scope. */
  childId?: string;
  toolCallId: string;
  field: "input" | "output";
};

export type CapturedBodyResolve =
  | { ok: true; text: string }
  | { ok: false; reason: "stale" };

export type CapturedBodyStore = {
  mint(owner: CapturedBodyOwner, text: string): string;
  resolve(handle: string, owner: CapturedBodyOwner): CapturedBodyResolve;
  dropConnection(tabId: string): void;
};

const DEFAULT_MAX_ENTRIES = 100;
const DEFAULT_TTL_MS = 5 * 60 * 1_000;

/** 16 random bytes hex-encoded: >=128 bits from the injected source. */
function defaultRandomId(): string {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function sameOwner(a: CapturedBodyOwner, b: CapturedBodyOwner): boolean {
  return (
    a.tabId === b.tabId &&
    a.chatId === b.chatId &&
    a.childId === b.childId &&
    a.toolCallId === b.toolCallId &&
    a.field === b.field
  );
}

export function createCapturedBodyStore(opts: {
  maxEntries?: number;
  ttlMs?: number;
  now?: () => number;
  randomId?: () => string;
} = {}): CapturedBodyStore {
  const maxEntries = opts.maxEntries ?? DEFAULT_MAX_ENTRIES;
  const ttlMs = opts.ttlMs ?? DEFAULT_TTL_MS;
  const now = opts.now ?? (() => Date.now());
  const randomId = opts.randomId ?? defaultRandomId;
  // Insertion order is eviction order; a resolve never promotes an entry.
  const entries = new Map<string, {
    owner: CapturedBodyOwner;
    text: string;
    expiresAt: number;
  }>();

  const stale = (): CapturedBodyResolve => ({ ok: false, reason: "stale" });

  return {
    mint(owner, text) {
      let handle = randomId();
      // A colliding source must not overwrite another owner's capability.
      while (entries.has(handle)) handle = randomId();
      entries.set(handle, { owner, text, expiresAt: now() + ttlMs });
      while (entries.size > maxEntries) {
        const oldest = entries.keys().next().value;
        if (oldest === undefined) break;
        entries.delete(oldest);
      }
      return handle;
    },
    resolve(handle, owner) {
      const entry = entries.get(handle);
      if (entry === undefined) return stale();
      if (now() >= entry.expiresAt || !sameOwner(entry.owner, owner)) return stale();
      return { ok: true, text: entry.text };
    },
    dropConnection(tabId) {
      for (const [handle, entry] of entries) {
        if (entry.owner.tabId === tabId) entries.delete(handle);
      }
    },
  };
}
