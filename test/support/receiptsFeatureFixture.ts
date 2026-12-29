// Shared `createReceiptsFeature` ports: complete defaults with per-suite
// overrides, typed against the production context so a new port fails here once.
import type { ReceiptsFeatureCtx } from "../../src/client/receipts.js";
import { createNavigation } from "../../src/client/navigation.js";
import { createEmitter } from "../../src/util/emitter.js";

function memorySessionStorage(): ReceiptsFeatureCtx["sessionStorage"] {
  const stored = new Map<string, string>();
  return {
    getItem: (key) => stored.get(key) ?? null,
    setItem: (key, value) => { stored.set(key, value); },
    removeItem: (key) => { stored.delete(key); },
  };
}

/** Complete receipts-feature ports; `overrides` replace the defaults. */
export function receiptsFeatureCtx(overrides: Partial<ReceiptsFeatureCtx> = {}): ReceiptsFeatureCtx {
  return {
    messages: { entries: () => [], clear: () => {} },
    createViews: () => ({ renderDelivery: () => {}, renderRejected: () => {}, clearRestoring: () => {} }),
    composer: { text: () => undefined, focusEnd: () => {} },
    showEnded: () => () => {},
    session: { selection: { kind: "absent" }, currentChatId: undefined },
    navigation: createNavigation(),
    lastOverviewSnapshot: () => undefined,
    setDisplay: () => {},
    setSelectionTitle: () => {},
    postToHost: () => {},
    deliverLocal: () => {},
    requestRootActivation: () => true,
    disposeChatView: () => {},
    forgetRevision: () => {},
    bridge: createEmitter<[unknown]>({ snapshot: false }),
    sessionStorage: memorySessionStorage(),
    localStatus: { raise: () => undefined, clear: () => false },
    ...overrides,
  };
}
