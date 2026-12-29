// Host adapter for the shared Running agents (overview) component. Both
// the native webview entry and the browser shell mount through this factory —
// the component itself never subscribes and never acquires host globals.
//
// Per 47-OPEN-ITEMS there is no capability object: the authoritative browser
// gate is each card's host-computed `permittedActions`, which the renderer
// already honours. Only add capabilities here if a non-per-card affordance
// ever needs hiding.

import type { OverviewIntent, OverviewSnapshot } from "../agentOverview/contract.js";
import { createOverview, type OverviewClock, type OverviewComponent, type OverviewIntents, type OverviewLayout } from "./overviewComponent.js";
import type { OverviewGroupsOptions } from "./overviewGroups.js";
import { mountView } from "./mountView.js";
import type { ViewBridge } from "./viewBridge.js";

/** The shared component's health dismissal joins the overview
 * surface's intents; only the browser mount renders the alert. */
export type OverviewMountIntent =
  | OverviewIntent
  | { command: "chat/dismiss-health"; chatId: string; generation: number; turnToken: number };

export function mountOverviewView(args: {
  root: HTMLElement;
  bridge: ViewBridge<OverviewMountIntent, OverviewSnapshot>;
  /** Injectable clock and scheduler for the relative card times. */
  clock?: OverviewClock;
  /** Host card layout; the VS Code view uses `compact`, the browser stack is the default. */
  layout?: OverviewLayout;
  /** Browser-only: current project directory for the card's agent line. */
  currentProjectDirectory?: () => string | undefined;
  /** Browser-only: the other projects of the pane. */
  groups?: OverviewGroupsOptions;
}): { readonly view: OverviewComponent; dispose(): void } {
  const { root, bridge } = args;

  const intents: OverviewIntents = {
    ready: () => bridge.ready(),
    localUi: (open) => bridge.post({ command: "overview/local-ui", open }),
    activate: (chatId) => bridge.post({ command: "overview/activate", chatId }),
    find: () => bridge.post({ command: "overview/find" }),
    start: (fromChatId) => bridge.post(
      fromChatId !== undefined
        ? { command: "overview/start", chatId: fromChatId }
        : { command: "overview/start" },
    ),
    nextInput: (chatId) => bridge.post(
      chatId !== undefined
        ? { command: "overview/next-input", chatId }
        : { command: "overview/next-input" },
    ),
    rename: (chatId, title) => bridge.post({ command: "overview/rename", chatId, title }),
    markUnread: chatId => bridge.post({ command: "overview/mark-unread", chatId }),
    markAllRead: () => bridge.post({ command: "overview/mark-all-read" }),
    pin: (chatId, pinned) => bridge.post({ command: "overview/pin", chatId, pinned }),
    cancelTurn: (chatId) => bridge.post({ command: "overview/cancel-turn", chatId }),
    restartRequest: (chatId) => bridge.post({ command: "overview/restart-request", chatId }),
    closeRequest: (chatId) => bridge.post({ command: "overview/close-request", chatId }),
    closeConfirm: (chatId) => bridge.post({ command: "overview/close-confirm", chatId }),
    closeCancel: (chatId) => bridge.post({ command: "overview/close-cancel", chatId }),
    selectChild: (chatId, childId) => bridge.post({ command: "overview/select-child", chatId, childId }),
    toggleExpand: (chatId, childId) => bridge.post({ command: "overview/toggle-expand", chatId, childId }),
    toggleIdleGroup: (chatId, childId) => bridge.post({ command: "overview/toggle-idle-group", chatId, childId }),
    cancelChild: (chatId, childId) => bridge.post({ command: "overview/child-cancel", chatId, childId }),
    dismissHealth: (chatId, generation, turnToken) =>
      bridge.post({ command: "chat/dismiss-health", chatId, generation, turnToken }),
  };

  return mountView({
    root,
    bridge,
    create: () => createOverview({
      intents,
      layout: args.layout,
      currentProjectDirectory: args.currentProjectDirectory,
      ...(args.groups === undefined ? {} : { groups: args.groups }),
      ...(args.clock ?? {}),
    }),
  });
}
