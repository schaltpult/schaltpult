// In-page fixture entry: mounts the shared chat view with a synthetic ChatBridge.
// `mount` keeps per-mount sent arrays across remounts unless resetSentOnMount
// is requested (the copy-outcome entry clears its array on every mount).
import { mountChatView, type ChatBridge } from "../../../src/webview/chatMount.js";
import type { ChatFixture } from "./chatFixtureApi.js";

interface MountRecord {
  view: ReturnType<typeof mountChatView>;
  deliver: (message: unknown) => void;
}

const mounts = new Map<string, MountRecord>();
const sentByMount: Record<string, Record<string, unknown>[]> = {};

const fixture: ChatFixture = {
  mount(id, options = {}) {
    mounts.get(id)?.view.dispose();
    if (options.resetSentOnMount === true) sentByMount[id] = [];
    const sent = sentByMount[id] ?? (sentByMount[id] = []);
    let listener: ((message: unknown) => void) | undefined;
    const bridge: ChatBridge = {
      post: (message) => {
        sent.push(options.clonePost === true
          ? JSON.parse(JSON.stringify(message)) as Record<string, unknown>
          : message as unknown as Record<string, unknown>);
      },
      subscribe: (fn) => { listener = fn; return () => { if (listener === fn) listener = undefined; }; },
      ready: () => undefined,
    };
    const view = mountChatView({
      root: document.getElementById(id)!,
      bridge,
      ...(options.hostConfirmedCopy === true ? { capabilities: { hostConfirmedCopy: true } } : {}),
    });
    mounts.set(id, { view, deliver: (message) => listener?.(message) });
  },
  receive(id, message) {
    mounts.get(id)?.deliver(message);
  },
  dispose(id) {
    mounts.get(id)?.view.dispose();
    mounts.delete(id);
  },
  reset(id) {
    if (id === undefined) {
      for (const key of Object.keys(sentByMount)) delete sentByMount[key];
    } else {
      delete sentByMount[id];
    }
  },
  sent(id) {
    return sentByMount[id] ?? [];
  },
};

window.__chatFixture = fixture;
