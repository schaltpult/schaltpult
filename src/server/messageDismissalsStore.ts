// The only reader/writer of `message-dismissals.json` under the application
// state root: the standalone server's saved dismissals (messages refactor 3A).
// A versioned document of `{ key, episode, expiresAt }` records, pruned on load
// and on every add. Reads are defensive: a missing, unreadable or malformed
// file starts an empty set (a lost dismissal only shows a message again).
// Writes go through one FIFO queue and an atomic same-directory rename. No DOM,
// vscode or webview imports.

import { join } from "node:path";
import { createDismissalSet } from "../messages/dismissals.js";
import type { DismissalRecord, DismissalSet } from "../messages/dismissals.js";
import { readJsonDocument, serializeJsonDocument } from "../storage/jsonDocumentCodec.js";
import { errorMessage } from "../util/errorMessage.js";
import type { Log } from "../util/log.js";
import * as storeSupport from "./agentDefinitionStoreSupport.js";
import type { StateDirInput } from "./agentDefinitionStoreSupport.js";

export const MESSAGE_DISMISSALS_FILE = "message-dismissals.json";
export const MESSAGE_DISMISSALS_DOCUMENT_VERSION = 1;

export type MessageDismissalsStore = DismissalSet & {
  /** Read the file once into memory; resolves even when it is unusable. */
  load(): Promise<void>;
  /** Await every queued write. */
  flush(): Promise<void>;
};

export type MessageDismissalsStoreOptions = {
  stateDir: StateDirInput;
  log: Log;
  now?: () => number;
};

export function createMessageDismissalsStore(options: MessageDismissalsStoreOptions): MessageDismissalsStore {
  const resolved = storeSupport.normalizeStateDir(options.stateDir);
  const enqueue = storeSupport.createMutationQueue();
  const now = options.now ?? Date.now;
  let loading: Promise<void> | undefined;
  let lastWrite: Promise<void> = Promise.resolve();

  function write(records: DismissalRecord[]): void {
    if (!resolved.ok) return;
    const stateDir = resolved.stateDir;
    const payload = serializeJsonDocument({ version: MESSAGE_DISMISSALS_DOCUMENT_VERSION, dismissals: records });
    lastWrite = enqueue(() => storeSupport.writeAtomicFile(stateDir, MESSAGE_DISMISSALS_FILE, payload)).catch((error) => {
      options.log.error(`messageDismissals store: write failed: ${errorMessage(error)}`);
    });
  }

  let set: DismissalSet = createDismissalSet({ now, onChange: write });

  function load(): Promise<void> {
    if (loading !== undefined) return loading;
    loading = (async () => {
      if (!resolved.ok) {
        options.log.warn(`messageDismissals store: ${resolved.detail}`);
        return;
      }
      const path = join(resolved.stateDir, MESSAGE_DISMISSALS_FILE);
      const read = await readJsonDocument(path, { versions: [MESSAGE_DISMISSALS_DOCUMENT_VERSION], label: "message dismissals" });
      let stored: unknown[] = [];
      if (read.status === "error") options.log.warn(`messageDismissals store: ignoring ${read.detail}`);
      else if (read.status === "ready" && Array.isArray(read.document.dismissals)) stored = read.document.dismissals;
      // Adds made while the file was being read stay on top of what it held.
      set = createDismissalSet({ now, records: [...stored, ...set.records()], onChange: write });
      // The load pruned expired and invalid records: persist that, but never
      // create the file on a quiet start.
      if (set.records().length !== stored.length && read.status === "ready") write(set.records());
    })();
    return loading;
  }

  return {
    has: (key, episode) => set.has(key, episode),
    add: (key, episode, expiresAt) => set.add(key, episode, expiresAt),
    records: () => set.records(),
    load,
    flush: async () => {
      await loading;
      await lastWrite;
    },
  };
}
