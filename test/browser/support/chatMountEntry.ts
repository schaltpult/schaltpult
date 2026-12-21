import { mountChatView, type ChatBridge } from "../../../src/webview/chatMount";

const mounts = new Map<string, ReturnType<typeof mountChatView>>();
const listeners = new Map<string, (message: unknown) => void>();
const sent: Record<string, unknown[]> = {};

Object.assign(window, {
  mountFixture(id: string) {
    sent[id] ??= [];
    const bridge: ChatBridge = {
      post: message => sent[id].push(message),
      subscribe: listener => { listeners.set(id, listener); return () => { listeners.delete(id); }; },
      ready: () => undefined,
    };
    mounts.set(id, mountChatView({ root: document.getElementById(id)!, bridge }));
  },
  receiveFixture(id: string, message: unknown) { listeners.get(id)?.(message); },
  disposeFixture(id: string) { mounts.get(id)?.dispose(); mounts.delete(id); },
  sentFixture: sent,
});
