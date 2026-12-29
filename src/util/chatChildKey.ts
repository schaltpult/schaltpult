/** Composite key for one chat or one of its children: the bare chatId for
 * the root, `${chatId}\0${childId}` for a child. NUL cannot occur in a
 * host-minted id, so the scopes never alias. */
export function chatChildKey(chatId: string, childId?: string): string {
  return childId === undefined ? chatId : `${chatId}\u0000${childId}`;
}
