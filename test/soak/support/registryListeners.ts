import type { ChatRegistry } from "../../../src/chat/chatRegistry.js";

export function trackRegistryListeners() {
  const active = new Set<symbol>();
  let added = 0;
  return {
    count: () => active.size,
    added: () => added,
    wrap: (registry: ChatRegistry): ChatRegistry => ({
      ...registry,
      onChatsChange(callback) {
        const unsubscribe = registry.onChatsChange(callback);
        const token = Symbol();
        active.add(token);
        added++;
        return () => {
          unsubscribe();
          active.delete(token);
        };
      },
    }),
  };
}
