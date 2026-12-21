// Saved dismissals (proposal decision 4): sticky messages are rebuilt from host
// state, so the only thing a host saves is "the user dismissed this key in this
// episode", with an expiry. Pure: no DOM, no vscode, no node. The stores that
// persist the set (workspaceState in VS Code, a JSON file in the server) are
// thin wrappers over `createDismissalSet`.

import { MAX_MESSAGE_KEY_LENGTH } from "./model.js";
import { isPlainObject } from "../util/guards.js";

/** A dismissal is forgotten after this long (7 days). */
export const DISMISSAL_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** The set never holds more than this many entries; the soonest to expire go first. */
export const MAX_DISMISSALS = 500;

/** A stored key may carry a prefix (the server scopes keys by project), so its bound is wider. */
const MAX_STORED_KEY_LENGTH = MAX_MESSAGE_KEY_LENGTH + 256;

export type DismissalRecord = { key: string; episode: number; expiresAt: number };

/** The port `MessageCenter` uses. `episode` is 0 for a message without one. */
export type DismissalStore = {
  has(key: string, episode: number): boolean;
  add(key: string, episode: number, expiresAt: number): void;
};

export type DismissalSet = DismissalStore & {
  /** The live (unexpired) records, for persistence. */
  records(): DismissalRecord[];
};

export type DismissalSetOptions = {
  now?: () => number;
  /** Stored records to start from; invalid and expired ones are dropped. */
  records?: unknown;
  /** Called after every `add`/prune that changed the set. */
  onChange?(records: DismissalRecord[]): void;
};

/** The valid records of an untrusted stored value (never throws). */
export function parseDismissalRecords(raw: unknown): DismissalRecord[] {
  if (!Array.isArray(raw)) return [];
  const out: DismissalRecord[] = [];
  for (const item of raw) {
    if (!isPlainObject(item)) continue;
    const { key, episode, expiresAt } = item;
    if (typeof key !== "string" || key.length === 0 || key.length > MAX_STORED_KEY_LENGTH) continue;
    if (typeof episode !== "number" || !Number.isSafeInteger(episode) || episode < 0) continue;
    if (typeof expiresAt !== "number" || !Number.isFinite(expiresAt)) continue;
    out.push({ key, episode, expiresAt });
  }
  return out;
}

function idOf(key: string, episode: number): string {
  return `${episode}\u0000${key}`;
}

export function createDismissalSet(options: DismissalSetOptions = {}): DismissalSet {
  const now = options.now ?? Date.now;
  const entries = new Map<string, DismissalRecord>();

  /** Drop expired entries and, past the cap, the ones that expire first. */
  function prune(): boolean {
    const at = now();
    let changed = false;
    for (const [id, record] of entries) {
      if (record.expiresAt <= at) {
        entries.delete(id);
        changed = true;
      }
    }
    if (entries.size > MAX_DISMISSALS) {
      const byExpiry = [...entries].sort((a, b) => a[1].expiresAt - b[1].expiresAt);
      for (const [id] of byExpiry.slice(0, entries.size - MAX_DISMISSALS)) entries.delete(id);
      changed = true;
    }
    return changed;
  }

  for (const record of parseDismissalRecords(options.records)) entries.set(idOf(record.key, record.episode), record);
  prune();

  return {
    has(key, episode) {
      const record = entries.get(idOf(key, episode));
      return record !== undefined && record.expiresAt > now();
    },
    add(key, episode, expiresAt) {
      if (key.length === 0 || key.length > MAX_STORED_KEY_LENGTH) return;
      entries.set(idOf(key, episode), { key, episode, expiresAt });
      prune();
      options.onChange?.([...entries.values()]);
    },
    records() {
      return [...entries.values()].filter((record) => record.expiresAt > now());
    },
  };
}
