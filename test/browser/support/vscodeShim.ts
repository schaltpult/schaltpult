import type { BrowserContext } from "@playwright/test";

/** The classic VS Code webview host default body padding; injected before the
 *  production stylesheet so tests prove it overrides the host gutter. */
export const VSCODE_WEBVIEW_DEFAULT_BODY_STYLE = "body { padding: 0 20px; }";

/** Install the `acquireVsCodeApi` shim the webview bundles boot against: every
 *  posted message lands in `window.__messages`, and state round-trips in memory. */
export async function installVsCodeShim(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    const messages: unknown[] = [];
    let state: unknown;
    (window as unknown as Record<string, unknown>).acquireVsCodeApi = () => ({
      postMessage: (msg: unknown) => { messages.push(msg); },
      getState: () => state,
      setState: (s: unknown) => { state = s; },
    });
    Object.defineProperty(window, "__messages", { value: messages, enumerable: true });
  });
}
