// Which sections are folded. An absent id is expanded; an unknown id matches
// no section. The stored form is an array of ids; anything else is corrupt and
// means nothing is folded.

export const FOLD_IDS = ["context", "quota", "queue", "plan", "running", "changes", "agents", "chats"] as const;
export type FoldId = (typeof FOLD_IDS)[number];

/** One stored set, from an already parsed JSON value. Never throws. */
export function parseFolds(value: unknown): Set<string> {
  return Array.isArray(value)
    ? new Set(value.filter((id): id is string => typeof id === "string"))
    : new Set();
}

/** One stored set, from localStorage text; corrupt text folds nothing. */
export function parseStoredFolds(text: string | null | undefined): Set<string> {
  if (typeof text !== "string" || text === "") return new Set();
  try {
    return parseFolds(JSON.parse(text));
  } catch {
    return new Set();
  }
}

/** The stored form of a set. */
export function serializeFolds(folds: ReadonlySet<string>): string[] {
  return [...folds];
}

/** The set with `id` folded when it was expanded, and expanded otherwise. */
export function toggleFold(folds: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(folds);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}
