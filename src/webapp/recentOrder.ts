// Ordering for the project catalog view: most recently opened first, then most
// recently created. Shared by main's recents and the command palette.

export type RecentOrderRecord = { readonly lastOpenedAt: string; readonly createdAt: string };

function timeOf(value: string): number {
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? 0 : parsed;
}

export function compareRecents(a: RecentOrderRecord, b: RecentOrderRecord): number {
  const opened = timeOf(b.lastOpenedAt) - timeOf(a.lastOpenedAt);
  return opened !== 0 ? opened : timeOf(b.createdAt) - timeOf(a.createdAt);
}
