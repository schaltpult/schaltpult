// The single inventory of the extension's persisted stores. Reset-all latches
// and drains it; deactivate (shutdown) begins, flushes and finishes it. One
// entry list means a new store cannot be omitted from one of those paths.

export type VersionedStore = {
  /** Reset-all one-way latch: later writes are dropped. */
  latch?(): void;
  /** Await in-flight durable writes (reset drain and shutdown flush). */
  flush?(): Promise<unknown>;
  /** Shutdown start: stop accepting new writes before the chats retire. */
  beginShutdown?(): Promise<unknown>;
  /** Shutdown end: final drain after chats retired (late activity is saved). */
  finishShutdown?(): Promise<unknown>;
};

export type VersionedStores = {
  readonly history: VersionedStore;
  readonly capabilityCache: VersionedStore;
  readonly optionsCache: VersionedStore;
  readonly modelFavorites: VersionedStore;
  readonly promptHistory: VersionedStore;
  readonly unsent: VersionedStore;
  readonly savedPrompts: VersionedStore;
  readonly permissionRules: VersionedStore;
  readonly commandsCache: VersionedStore;
  readonly consent: VersionedStore;
  readonly displayModes: VersionedStore;
  readonly location: VersionedStore;
  readonly panel: VersionedStore;
};

export type VersionedStoreSources = {
  history: { dispose(): Promise<unknown>; latch(): void };
  capabilityCache: { flush(): Promise<unknown>; latch(): void };
  optionsCache: { flush(): Promise<unknown>; latch(): void };
  modelFavorites: { flush(): Promise<unknown>; latch(): void };
  promptHistory: { flush(): Promise<unknown>; latch(): void };
  unsent: { close(): Promise<unknown>; flush(): Promise<unknown>; latch(): void };
  savedPrompts: { flush(): Promise<unknown>; latch(): void };
  permissionRules: { flush(): Promise<unknown>; latch(): void };
  commandsCache: { flush(): Promise<unknown>; latch(): void };
  consent: { flush(): Promise<unknown>; latch(): void };
  /** Reset-only latch: global display-mode choice, written synchronously. */
  displayModes: { latch(): void };
  /** Reset-only latch: the chat's remembered surface location. */
  location: { latch(): void };
  panel: { flushMessageDismissals(): Promise<unknown>; latchMessageDismissals(): void };
};

function latchAndFlush(store: { latch(): void; flush(): Promise<unknown> }): VersionedStore {
  return { latch: () => store.latch(), flush: () => store.flush() };
}

export function createVersionedStores(sources: VersionedStoreSources): VersionedStores {
  let unsentClosing: Promise<unknown> | undefined;
  return {
    history: {
      latch: () => sources.history.latch(),
      flush: () => sources.history.dispose(),
      finishShutdown: () => sources.history.dispose(),
    },
    capabilityCache: latchAndFlush(sources.capabilityCache),
    optionsCache: latchAndFlush(sources.optionsCache),
    modelFavorites: latchAndFlush(sources.modelFavorites),
    promptHistory: latchAndFlush(sources.promptHistory),
    unsent: {
      latch: () => sources.unsent.latch(),
      beginShutdown: () => (unsentClosing = sources.unsent.close()),
      flush: async () => {
        if (unsentClosing !== undefined) await unsentClosing;
        return sources.unsent.flush();
      },
    },
    savedPrompts: latchAndFlush(sources.savedPrompts),
    permissionRules: latchAndFlush(sources.permissionRules),
    commandsCache: latchAndFlush(sources.commandsCache),
    consent: latchAndFlush(sources.consent),
    displayModes: { latch: () => sources.displayModes.latch() },
    location: { latch: () => sources.location.latch() },
    panel: {
      latch: () => sources.panel.latchMessageDismissals(),
      flush: () => sources.panel.flushMessageDismissals(),
    },
  };
}

/** Reset-all step 1: latch every latchable store. */
export function latchStores(stores: VersionedStores): void {
  for (const store of Object.values(stores)) store.latch?.();
}

/** Reset-all step 2: await every flush; failures are ignored by design. */
export async function drainStores(stores: VersionedStores): Promise<void> {
  await Promise.all(Object.values(stores).flatMap((store) =>
    store.flush === undefined ? [] : [store.flush().catch(() => undefined)]));
}

/** Shutdown: start every write-closing prefix (e.g. unsent.close) before chats close. */
export function beginShutdownStores(stores: VersionedStores): void {
  for (const store of Object.values(stores)) void store.beginShutdown?.().catch(() => undefined);
}

/** Shutdown: await every ordinary flush; each failure is reported through `onError`. */
export function flushStores(stores: VersionedStores, onError: (error: unknown) => void): Promise<unknown> {
  return Promise.all(Object.values(stores).flatMap((store) =>
    store.flush === undefined ? [] : [store.flush().catch((error: unknown) => { onError(error); })]));
}

/** Shutdown: final drains after chats retired. */
export function finishShutdownStores(stores: VersionedStores, onError: (error: unknown) => void): Promise<unknown> {
  return Promise.all(Object.values(stores).flatMap((store) =>
    store.finishShutdown === undefined ? [] : [store.finishShutdown().catch((error: unknown) => { onError(error); })]));
}
