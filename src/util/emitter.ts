/** Listener registry for the hand-rolled `on`/`subscribe` seams. Dependency-
 * free leaf: imported by browser and webview bundles. */
export type EmitterOptions = {
  /** Iterate a copy: add/remove during emit takes effect on the next emit. Default true. */
  snapshot?: boolean;
  /** Catch listener errors: `true` swallows, a function receives the error. Default false: the throw stops the loop and reaches emit's caller. */
  isolateErrors?: boolean | ((error: unknown) => void);
};

export type Emitter<T extends unknown[] = []> = {
  /** Register a listener; the disposer is idempotent. */
  on(listener: (...args: T) => void): () => void;
  emit(...args: T): void;
  /** Currently registered listeners. */
  readonly size: number;
  /** Drop every listener; their disposers become no-ops. */
  clear(): void;
};

export function createEmitter<T extends unknown[] = []>(options: EmitterOptions = {}): Emitter<T> {
  const listeners = new Set<(...args: T) => void>();
  const snapshot = options.snapshot ?? true;
  const isolate = options.isolateErrors ?? false;
  return {
    on(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    emit(...args) {
      for (const listener of snapshot ? [...listeners] : listeners) {
        if (isolate === false) {
          listener(...args);
        } else {
          try {
            listener(...args);
          } catch (error) {
            if (isolate !== true) isolate(error);
          }
        }
      }
    },
    get size() {
      return listeners.size;
    },
    clear() {
      listeners.clear();
    },
  };
}
