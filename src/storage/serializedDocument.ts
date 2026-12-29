// The shared serialized read-modify-write store over one stored document:
// a FIFO tail chain, the reset-all latch, and the read/edit/save ordering.
// Each document keeps its own parse/format prose through the two problem
// callbacks.

import { errorMessage } from "../util/errorMessage.js";
import { isPlainObject } from "../util/guards.js";

export type SerializedDocumentOutcome<T> =
  | { ok: true; document: T }
  | { ok: false; problem: string; document?: T };

export type SerializedDocumentStoreOptions<T> = {
  /** The stored document; undefined when there is none. May throw. */
  load(): unknown | Promise<unknown>;
  /** Persist the next payload. */
  save(document: T): Promise<void>;
  /** The envelope version the stored document must carry. */
  version: number;
  /** Parse the stored document into the payload; throws when unreadable. */
  parse(document: unknown): T;
  /** Whether latch() stops later writes. */
  latchable: boolean;
  /** Prose for a failed read/edit; `changing` is false only for a pure read. */
  readProblem?(error: unknown, changing: boolean): string;
  /** Prose for a failed write. */
  saveProblem?(error: unknown): string;
};

export type SerializedDocumentStore<T> = {
  /** A serialized pure read; ignores the reset latch. */
  read(): Promise<SerializedDocumentOutcome<T>>;
  /** A serialized read, edit and save. Returning a string is a problem. */
  change(edit: (document: T) => T | string): Promise<SerializedDocumentOutcome<T>>;
  /** Await every change so far. */
  flush(): Promise<void>;
  latch(): void;
};

export function createSerializedDocumentStore<T>(options: SerializedDocumentStoreOptions<T>): SerializedDocumentStore<T> {
  let tail: Promise<unknown> = Promise.resolve();
  let latched = false;
  const readProblem = options.readProblem ?? ((error: unknown, changing: boolean): string =>
    `The stored list could not be ${changing ? "changed" : "read"}: ${errorMessage(error)}`);
  const saveProblem = options.saveProblem ?? ((error: unknown): string =>
    `The stored list could not be saved: ${errorMessage(error)}`);

  async function execute(edit: ((document: T) => T | string) | undefined): Promise<SerializedDocumentOutcome<T>> {
    let document: T;
    try {
      const stored = await options.load();
      if (stored !== undefined && (!isPlainObject(stored) || stored.version !== options.version)) {
        throw new Error("the stored list is not readable");
      }
      document = options.parse(stored);
    } catch (error) {
      return { ok: false, problem: readProblem(error, edit !== undefined) };
    }
    if (edit === undefined) return { ok: true, document };
    try {
      const next = edit(document);
      if (typeof next === "string") return { ok: false, problem: next, document };
      if (options.latchable && latched) {
        return { ok: false, problem: "The application is being reset.", document };
      }
      await options.save(next);
      return { ok: true, document: next };
    } catch (error) {
      return { ok: false, problem: saveProblem(error), document };
    }
  }

  function enqueue<T>(work: () => Promise<T>): Promise<T> {
    const next = tail.then(work);
    tail = next;
    return next;
  }

  return {
    read: () => enqueue(() => execute(undefined)),
    change: edit => enqueue(() => execute(edit)),
    flush: async () => { await tail; },
    latch: () => { if (options.latchable) latched = true; },
  };
}

/** One FIFO promise chain: each run starts after the previous settles; a
 * rejection never stalls the queue, and the returned promise still carries it. */
export type SerializedQueue = <T>(run: () => Promise<T>) => Promise<T>;

export function createSerializedQueue(): SerializedQueue {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(run: () => Promise<T>): Promise<T> => {
    const next = tail.then(run, run);
    tail = next.catch(() => undefined);
    return next;
  };
}
