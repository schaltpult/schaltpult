// One mount harness for the compiled `chatMount` view: loads the module into a
// fresh fake DOM, owns the bridge and a JSON-cloned `sent` sink, and tracks
// mounts for `disposeChatMounts()` so a test cannot leak a mount.
import { join } from "node:path";
import type { ChatMemory } from "../../src/presentation/chatMemory.js";
import type { InteractionCapabilities } from "../../src/webview/capabilities.js";
import type { mountChatView } from "../../src/webview/chatMount.js";
import { loadWebviewModule, minimalContext, type Element, type FakeDocument, type MinimalContext } from "./fakeDom.js";

const CHAT_MOUNT = join(__dirname, "..", "..", "src", "webview", "chatMount.js");

export type ChatMountHandle = ReturnType<typeof mountChatView>;
type ChatMountOptions = Parameters<typeof mountChatView>[0];

export type ChatMountViewHarnessOptions = {
  /** Pre-built fake DOM; a fresh `minimalContext()` otherwise. */
  env?: MinimalContext;
  /** Mount point; defaults to `env.root`. */
  root?: Element;
  capabilities?: InteractionCapabilities;
  memory?: ChatMemory;
  messages?: ChatMountOptions["messages"];
  /** Observation seam for captured copy bodies (outlives the mount when injected). */
  pendingBodies?: ChatMountOptions["pendingBodies"];
  /** Manual fake timers in the VM context; run them with `runIdle()`. */
  manualTimers?: boolean;
  /** Initial persisted webview state (bridge getState/setState). */
  state?: Record<string, unknown>;
  /** Clone posted frames across the VM boundary (default true). */
  clonePosts?: boolean;
  /** Host frame delivered right after mount (e.g. the initial `view`). */
  prime?: unknown;
  /** Adjust the fake DOM before the module is loaded. */
  configure?: (env: MinimalContext) => void;
  /** Wall clock passed to the mount; absent = Date.now in the VM realm. */
  now?: () => number;
};

export type ChatMountViewHarness = {
  env: MinimalContext;
  root: Element;
  document: FakeDocument;
  view: ChatMountHandle;
  sent: Record<string, unknown>[];
  /** Host-to-view delivery through the bridge subscription (as the panel does). */
  receive(message: unknown): void;
  /** The mount's own update seam. */
  update(message: unknown): void;
  /** Run every pending manual timer callback once. */
  runIdle(): void;
  pendingTimers(): number;
  /** How many times a bridge subscription was unsubscribed. */
  unsubscribed(): number;
  /** The webview's persisted state (bridge getState/setState sink). */
  state(): Record<string, unknown>;
  dispose(): void;
};

const liveMounts = new Set<() => void>();

/** Dispose every mount created since the last call (for `afterEach`). */
export function disposeChatMounts(): void {
  for (const dispose of [...liveMounts]) dispose();
  liveMounts.clear();
}

/** Load the compiled chatMount module for a fake-DOM context. */
export function loadChatMountModule(context: Record<string, unknown>): {
  mountChatView: typeof mountChatView;
} {
  return loadWebviewModule(context, CHAT_MOUNT) as unknown as { mountChatView: typeof mountChatView };
}

/** Mount the compiled chat view against a fake DOM and own its bridge/sink. */
export function mountChatViewHarness(options: ChatMountViewHarnessOptions = {}): ChatMountViewHarness {
  const env = options.env ?? minimalContext();
  options.configure?.(env);
  const timers = new Map<number, () => void>();
  let nextTimer = 0;
  if (options.manualTimers === true) {
    env.context.setTimeout = (fn: () => void) => {
      const id = ++nextTimer;
      timers.set(id, fn);
      return id;
    };
    env.context.clearTimeout = (id: number) => { timers.delete(id); };
  }
  const { mountChatView } = loadChatMountModule(env.context);
  const sent: Record<string, unknown>[] = [];
  const listeners: Array<(message: unknown) => void> = [];
  let unsubscribes = 0;
  let storedState: Record<string, unknown> = { ...(options.state ?? {}) };
  const view = mountChatView({
    root: (options.root ?? env.root) as unknown as HTMLElement,
    bridge: {
      post: (message) => {
        sent.push(
          options.clonePosts === false
            ? message as unknown as Record<string, unknown>
            : JSON.parse(JSON.stringify(message)) as Record<string, unknown>,
        );
      },
      subscribe: (listener) => {
        listeners.push(listener);
        return () => {
          unsubscribes += 1;
          const index = listeners.indexOf(listener);
          if (index >= 0) listeners.splice(index, 1);
        };
      },
      ready: () => undefined,
      getState: () => ({ ...storedState }),
      setState: (next) => { storedState = { ...(next as Record<string, unknown>) }; },
    },
    capabilities: options.capabilities ?? {},
    ...(options.memory !== undefined ? { memory: options.memory } : {}),
    ...(options.messages !== undefined ? { messages: options.messages } : {}),
    ...(options.pendingBodies !== undefined ? { pendingBodies: options.pendingBodies } : {}),
    ...(options.now !== undefined ? { now: options.now } : {}),
  });
  let disposed = false;
  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    liveMounts.delete(dispose);
    view.dispose();
  };
  liveMounts.add(dispose);
  const harness: ChatMountViewHarness = {
    env,
    root: options.root ?? env.root,
    document: env.document,
    view,
    sent,
    receive: (message) => { for (const listener of [...listeners]) listener(message); },
    update: (message) => { view.update(message); },
    runIdle: () => {
      for (const [id, fn] of [...timers]) {
        timers.delete(id);
        fn();
      }
    },
    pendingTimers: () => timers.size,
    unsubscribed: () => unsubscribes,
    state: () => storedState,
    dispose,
  };
  if (options.prime !== undefined) harness.receive(options.prime);
  return harness;
}
