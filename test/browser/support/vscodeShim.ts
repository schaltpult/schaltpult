import type { BrowserContext, Page } from "@playwright/test";

/** Global the acquireVsCodeApi shim records posted messages into. */
export const MESSAGES_KEY = "__messages";

/** The classic VS Code webview host default body padding; injected before the
 *  production stylesheet so tests prove it overrides the host gutter. */
export const VSCODE_WEBVIEW_DEFAULT_BODY_STYLE = "body { padding: 0 20px; }";

/** Read the messages the shim captured in `page`. */
export function readMessages(page: Page): Promise<Record<string, unknown>[]> {
  return page.evaluate((key) => (window as unknown as Record<string, unknown>)[key], MESSAGES_KEY) as Promise<Record<string, unknown>[]>;
}

/** Install the `acquireVsCodeApi` shim the webview bundles boot against: every
 *  posted message lands in `window.__messages`, and state round-trips in memory. */
export async function installVsCodeShim(context: BrowserContext): Promise<void> {
  await context.addInitScript((key) => {
    const messages: unknown[] = [];
    let state: unknown;
    (window as unknown as Record<string, unknown>).acquireVsCodeApi = () => ({
      postMessage: (msg: unknown) => { messages.push(msg); },
      getState: () => state,
      setState: (s: unknown) => { state = s; },
    });
    Object.defineProperty(window, key, { value: messages, enumerable: true });
  }, MESSAGES_KEY);
}
