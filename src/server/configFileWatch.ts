// Edits made by hand to `agents.json` and `settings.json` while the server
// runs. `createPublishedView` remembers what clients were last told, so a store
// can say what a new read of its file changed; `watchConfigFile` says when to read.

import { unwatchFile, watchFile } from "node:fs";

/** What a new read of a file changed since clients were last told. */
export type ConfigFileChange = {
  /** Added, changed and removed names. */
  changed: string[];
  /** What is wrong with the file now; absent when that did not change, empty once it is repaired. */
  problems?: readonly string[];
};

/** Name to content revision. */
type Revisions = ReadonlyMap<string, string>;

export function createPublishedView() {
  let known: Map<string, string> | undefined;
  let problems = "[]";
  return {
    /** The first read: clients start from it. */
    start(revisions: Revisions, diagnostics: readonly string[]): void {
      if (known !== undefined) return;
      known = new Map(revisions);
      problems = JSON.stringify(diagnostics);
    },
    /** A client's own save or removal, which its handler announces. */
    saved(name: string, revision: string | undefined): void {
      if (revision === undefined) known?.delete(name);
      else known?.set(name, revision);
    },
    /** Compare with the file as it is now, and remember that. */
    take(revisions: Revisions, diagnostics: readonly string[]): ConfigFileChange {
      const before = known ?? new Map<string, string>();
      const changed = [...new Set([...before.keys(), ...revisions.keys()])].filter(name => before.get(name) !== revisions.get(name));
      const now = JSON.stringify(diagnostics);
      const same = now === problems;
      known = new Map(revisions);
      problems = now;
      return { changed, ...(same ? {} : { problems: [...diagnostics] }) };
    },
  };
}

const POLL_MS = 1_000;
/** An editor may empty or replace the file before it writes the new text. */
const SETTLE_MS = 200;

/** Calls `onChange` after the file changed. It polls, because a directory watch
 * misses edits behind a symbolic link, and the file may not exist yet. */
export function watchConfigFile(path: string, onChange: () => void): () => void {
  let timer: NodeJS.Timeout | undefined;
  const changed = (): void => {
    clearTimeout(timer);
    timer = setTimeout(onChange, SETTLE_MS);
    timer.unref();
  };
  watchFile(path, { persistent: false, interval: POLL_MS }, changed);
  return () => {
    clearTimeout(timer);
    unwatchFile(path, changed);
  };
}
