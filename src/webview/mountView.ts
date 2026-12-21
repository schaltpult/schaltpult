// Shared mount lifecycle for the extracted renderer components: create the
// view, attach it, subscribe through the bridge, signal readiness, and dispose
// in exactly one order (unsubscribe, then the view). Webview-safe — type-only
// imports, no host globals.

import type { ViewBridge } from "./viewBridge.js";

export type MountedView<V> = { readonly view: V; dispose(): void };

export function mountView<Intent, Snapshot, V extends { root: HTMLElement; update(snapshot: Snapshot): void; dispose(): void }>(args: {
  root: HTMLElement;
  bridge: ViewBridge<Intent, Snapshot>;
  create: () => V;
}): MountedView<V> {
  const { root, bridge, create } = args;
  let disposed = false;

  const view = create();
  root.appendChild(view.root);
  const unsubscribe = bridge.subscribe((snapshot) => {
    if (!disposed) view.update(snapshot);
  });
  bridge.ready();

  return {
    view,
    dispose() {
      if (disposed) return;
      disposed = true;
      unsubscribe();
      view.dispose();
    },
  };
}
