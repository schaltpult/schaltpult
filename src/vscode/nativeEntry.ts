// Native webview entry adapter shared by the Agents and Running agents
// documents. This is the ONLY module in those bundles that acquires the VS
// Code API and adds the window message listener; the components and mount
// adapters stay import-pure for the browser bundle.

import type { ViewBridge } from "../webview/viewBridge.js";
import { fieldsOf } from "../util/guards.js";

interface VsCodeApi {
  postMessage(message: unknown): void;
}

declare function acquireVsCodeApi(): VsCodeApi;

export function mountNativeEntry<Intent, Snapshot>(args: {
  /** Snapshot message discriminator and entry name (`agents` → agentsEntry). */
  messageType: "agents" | "overview";
  ready: Intent;
  mount(root: HTMLElement, bridge: ViewBridge<Intent, Snapshot>): void;
}): void {
  const vscode = acquireVsCodeApi();
  const root = document.getElementById("app");
  if (!root) throw new Error(`${args.messageType}Entry: missing #app mount`);

  args.mount(root, {
    post: (intent) => vscode.postMessage(intent),
    subscribe: (listener) => {
      const handler = (event: MessageEvent): void => {
        const data = fieldsOf(event.data);
        if (data.t !== args.messageType) return;
        listener(data.snapshot as Snapshot);
      };
      window.addEventListener("message", handler);
      return () => window.removeEventListener("message", handler);
    },
    ready: () => vscode.postMessage(args.ready),
  });
}
