import { mountChatView } from "../webview/chatMount.js";
import { CHAT_FOCUS_COMMAND } from "../wire/chatFocus.js";
import { isResetClearStateFrame, RESET_STATE_CLEARED_COMMAND } from "../wire/resetState.js";
import { CHAT_PRESENTATION, VSCODE_DIFF_REVIEW } from "../webview/presentation.js";

interface VsCodeApi {
  postMessage(message: Record<string, unknown>): void;
  getState?(): unknown;
  setState?(state: unknown): void;
}
declare function acquireVsCodeApi(): VsCodeApi;

const vscode = acquireVsCodeApi();
mountChatView({
  capabilities: { ...CHAT_PRESENTATION, ...VSCODE_DIFF_REVIEW, messageEditor: true },
  root: document.getElementById("app")!,
  bridge: {
    post: (message) => vscode.postMessage(message),
    subscribe: (listener) => {
      const handler = (event: MessageEvent) => {
        // Reset-all: clear the persisted renderer state and acknowledge; the
        // chat mount never sees this frame.
        if (isResetClearStateFrame(event.data)) {
          vscode.setState?.(undefined);
          vscode.postMessage({ command: RESET_STATE_CLEARED_COMMAND, nonce: event.data.nonce });
          return;
        }
        listener(event.data);
      };
      window.addEventListener("message", handler);
      return () => window.removeEventListener("message", handler);
    },
    ready: () => vscode.postMessage({ command: "webview/ready" }),
    getState: () => vscode.getState?.(),
    setState: (state) => vscode.setState?.(state),
  },
});

const reportFocus = (focused: boolean): void => vscode.postMessage({ command: CHAT_FOCUS_COMMAND, focused });
window.addEventListener("focus", () => reportFocus(true));
window.addEventListener("blur", () => reportFocus(false));
if (document.hasFocus()) reportFocus(true); // a document created with focus gets no focus event
