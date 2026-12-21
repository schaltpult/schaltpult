/** Append `entry` to the per-chat list unless an entry with the same `key` is already there. */
export function rememberKeyed<E extends { key: string }>(lists: Map<string, E[]>, chatId: string, entry: E): void {
  const list = lists.get(chatId) ?? [];
  if (!list.some(existing => existing.key === entry.key)) list.push(entry);
  lists.set(chatId, list);
}
