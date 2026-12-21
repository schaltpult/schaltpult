// In-memory dismissal store for tests.

import { createDismissalSet, type DismissalSet } from "../../src/messages/dismissals.js";

export function createMemoryDismissalStore(now?: () => number): DismissalSet {
  return createDismissalSet(now === undefined ? {} : { now });
}
