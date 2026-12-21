// Native Running agents webview entry adapter. The shared native entry
// factory is the ONLY place the VS Code API and the window message listener
// live for this view; the component and mount adapter stay import-pure for the
// browser bundle.

import type { OverviewSnapshot } from "../agentOverview/contract.js";
import { mountOverviewView, type OverviewMountIntent } from "../webview/overviewMount.js";
import { mountNativeEntry } from "./nativeEntry.js";

mountNativeEntry<OverviewMountIntent, OverviewSnapshot>({
  messageType: "overview",
  ready: { command: "overview/ready" },
  mount: (root, bridge) => mountOverviewView({ root, bridge, layout: "compact" }),
});
