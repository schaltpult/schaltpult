// The VS Code dismissal store: a versioned `workspaceState` document, written
// through the shared durable writer like the other workspaceState stores.
// Pure module: no vscode, no DOM.

import type { WorkspaceStateLike } from "../discovery/consent.js";
import { createVersionedWriter, type Latchable, type VersionedWriter } from "../storage/versionedWriter.js";
import { createDismissalSet, type DismissalSet, type DismissalRecord } from "./dismissals.js";
import { isPlainObject } from "../util/guards.js";
import { noopLog, type Log } from "../util/log.js";

export const MESSAGE_DISMISSALS_STORAGE_KEY = "schaltpult.messageDismissals";
export const MESSAGE_DISMISSALS_VERSION = 1;

export type WorkspaceDismissalStore = DismissalSet & {
  /** Await every durable write so far; rejects with captured failures. */
  flush(): Promise<void>;
};

function storedRecords(state: WorkspaceStateLike): unknown {
  const raw = state.get(MESSAGE_DISMISSALS_STORAGE_KEY);
  if (!isPlainObject(raw)) return [];
  const shape = raw;
  return shape.version === MESSAGE_DISMISSALS_VERSION ? shape.dismissals : [];
}

export function createWorkspaceDismissals(
  state: WorkspaceStateLike,
  deps: { now?: () => number; log?: Log } = {},
): WorkspaceDismissalStore & Latchable {
  const writer: VersionedWriter = createVersionedWriter({
    update: (key, value) => state.update(key, value),
    log: deps.log ?? noopLog,
  });
  const persist = (records: DismissalRecord[]): void => {
    writer.write(MESSAGE_DISMISSALS_STORAGE_KEY, { version: MESSAGE_DISMISSALS_VERSION, dismissals: records });
  };
  const set = createDismissalSet({
    ...(deps.now === undefined ? {} : { now: deps.now }),
    records: storedRecords(state),
    onChange: persist,
  });
  return {
    has: (key, episode) => set.has(key, episode),
    add: (key, episode, expiresAt) => set.add(key, episode, expiresAt),
    records: () => set.records(),
    flush: () => writer.flush(),
    latch: () => writer.latch(),
  };
}
