// Host adapter for the shared Agents/history component. Both the native
// webview entry and the browser shell mount through this factory — the
// component itself never subscribes and never acquires host globals.

import type { AgentsIntent, AgentsPermittedAction, AgentsSnapshot } from "../agentsView/contract.js";
import { defined } from "../util/defined.js";
import { createAgentsView, type AgentsComponent } from "./agentsComponent.js";
import type { AgentsIntents, ScopeBadges } from "./agentsRows.js";
import { mountView } from "./mountView.js";
import type { ViewBridge } from "./viewBridge.js";

export type AgentsCapabilities = {
  /** Fallback when a snapshot predates the additive `permittedActions` field. */
  permittedActions?: readonly AgentsPermittedAction[];
};

export function mountAgentsView(args: {
  root: HTMLElement;
  bridge: ViewBridge<AgentsIntent, AgentsSnapshot>;
  capabilities?: AgentsCapabilities;
  scopeBadges?: ScopeBadges;
  /** What the view scrolls in, when that is not its own list. */
  scrollHost?: HTMLElement;
  label?: string;
  /** False: the host has a filter box of its own. */
  filterBox?: boolean;
}): { readonly view: AgentsComponent; dispose(): void } {
  const { root, bridge, capabilities, scopeBadges, scrollHost, label, filterBox } = args;

  const intents: AgentsIntents = {
    ready: () => bridge.ready(),
    toggleExpand: (agentName) => bridge.post({ command: "agents/toggle-expand", agentName }),
    refresh: (agentName) => bridge.post({ command: "agents/refresh", agentName }),
    chooseFolder: () => bridge.post({ command: "agents/choose-folder" }),
    add: () => bridge.post({ command: "agents/add" }),
    edit: (agentName) => bridge.post({ command: "agents/edit", agentName }),
    remove: (agentName) => bridge.post({ command: "agents/remove", agentName }),
    copySessionId: (sessionId, agentName, cwd) => bridge.post({
      command: "agents/copy-session-id",
      sessionId,
      ...defined({ agentName, cwd }),
    }),
    forgetSession: (sessionId, agentName, cwd) => bridge.post({
      command: "agents/forget-session",
      sessionId,
      ...defined({ agentName, cwd }),
    }),
    deleteSession: (agentName, cwd, sessionId) => bridge.post({ command: "agents/delete-session", agentName, cwd, sessionId }),
    loadMore: (agentName) => bridge.post({ command: "agents/load-more", agentName }),
    openSession: (agentName, cwd, sessionId) => bridge.post({ command: "agents/open-session", agentName, cwd, sessionId }),
    consent: (agentName, revision) => bridge.post({
      command: "agents/consent",
      agentName,
      ...defined({ revision }),
    }),
    authenticate: (agentName, methodId) => bridge.post({
      command: "agents/authenticate",
      agentName,
      ...defined({ methodId }),
    }),
    retry: (agentName) => bridge.post({ command: "agents/retry", agentName }),
    chooseFolderHint: (agentName) => bridge.post({ command: "agents/choose-folder-hint", agentName }),
  };

  return mountView({ root, bridge, create: () => createAgentsView({ intents, capabilities, scopeBadges, scrollHost, label, filterBox }) });
}
