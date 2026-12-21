// Native Agents webview entry adapter. The shared native entry factory
// is the ONLY place the VS Code API and the window message listener live for
// this view; the component and mount adapter stay import-pure for the browser
// bundle.

import type { AgentsIntent, AgentsSnapshot } from "../agentsView/contract.js";
import { mountAgentsView } from "../webview/agentsMount.js";
import { mountNativeEntry } from "./nativeEntry.js";

mountNativeEntry<AgentsIntent, AgentsSnapshot>({
  messageType: "agents",
  ready: { command: "agents/ready" },
  mount: (root, bridge) => mountAgentsView({ root, bridge }),
});
