// 54-03: real-Chromium fixture that mounts the SHARED chat renderer with the
// standalone browser capability split (hostConfirmedCopy). The production
// webapp shell sets the same capability; the native panel bundle omits it.
import { mountChatView, type ChatBridge } from "../../../src/webview/chatMount";

declare global {
  interface Window {
    mountCopyFixture?(): void;
    receiveCopyFixture?(message: unknown): void;
    sentCopyFixture?: Record<string, unknown>[];
  }
}

const sent: Record<string, unknown>[] = [];
let listener: ((message: unknown) => void) | undefined;
let view: ReturnType<typeof mountChatView> | undefined;

window.mountCopyFixture = () => {
  view?.dispose();
  sent.length = 0;
  const bridge: ChatBridge = {
    post: message => { sent.push(JSON.parse(JSON.stringify(message)) as Record<string, unknown>); },
    subscribe: (fn) => { listener = fn; return () => { listener = undefined; }; },
    ready: () => undefined,
  };
  view = mountChatView({ root: document.getElementById("app")!, bridge, capabilities: { hostConfirmedCopy: true, enableDiffViewer: true } });
};
window.receiveCopyFixture = (message) => listener?.(message);
window.sentCopyFixture = sent;
