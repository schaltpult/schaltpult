/** Bounded token store for read-only virtual documents: at most
 * MAX_CONTENT_ENTRIES entries, oldest evicted first. */
export const MAX_CONTENT_ENTRIES = 100;

export type BoundedContentStore<T> = {
  get(token: string): T | undefined;
  set(token: string, value: T): void;
  delete(token: string): void;
  clear(): void;
};

export function createBoundedContentStore<T>(): BoundedContentStore<T> {
  const entries = new Map<string, T>();
  return {
    get: (token) => entries.get(token),
    set(token, value) {
      entries.set(token, value);
      if (entries.size > MAX_CONTENT_ENTRIES) {
        const oldest = entries.keys().next().value;
        if (oldest !== undefined) entries.delete(oldest);
      }
    },
    delete(token) {
      entries.delete(token);
    },
    clear() {
      entries.clear();
    },
  };
}
