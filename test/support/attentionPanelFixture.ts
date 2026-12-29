// Typed ports for `createPanelAttention` tests: the panel wiring reads only a
// narrow surface of the registry and the coordinator, so the full production
// interfaces are narrowed once here instead of at every fixture.
import type { ChatRegistry, ChatRegistryEntry } from "../../src/chat/chatRegistry.js";
import type { OverviewCoordinator } from "../../src/agentOverview/coordinator.js";
import type { createPanelAttention } from "../../src/vscode/panelAttention.js";
import { noopLog, type Log } from "../../src/util/log.js";

export type PanelAttentionPort = Parameters<typeof createPanelAttention>[0];
export type AttentionPanelDeps = PanelAttentionPort["deps"];
export type AttentionCoordinator = Pick<OverviewCoordinator, "subscribe" | "isDisplayed" | "activate" | "activateChild">;

export type AttentionPanelDepsOptions = {
  entries: readonly ChatRegistryEntry[];
  showAttentionNotification?: AttentionPanelDeps["showAttentionNotification"];
  chatRecreatable?: AttentionPanelDeps["chatRecreatable"];
  log?: Log;
};

/** Only `all` and `get` are read by the attention channel. */
export function attentionRegistry(entries: readonly ChatRegistryEntry[]): ChatRegistry {
  const registry: Pick<ChatRegistry, "all" | "get"> = {
    all: () => [...entries],
    get: (chatId) => entries.find((entry) => entry.chatId === chatId),
  };
  return registry as ChatRegistry;
}

/** Only `subscribe`, `isDisplayed`, `activate` and `activateChild` are read. */
export function attentionCoordinator(coordinator: AttentionCoordinator): OverviewCoordinator {
  return coordinator as OverviewCoordinator;
}

export function attentionPanelDeps(options: AttentionPanelDepsOptions): AttentionPanelDeps {
  return {
    registry: attentionRegistry(options.entries),
    ...(options.showAttentionNotification === undefined
      ? {}
      : { showAttentionNotification: options.showAttentionNotification }),
    ...(options.chatRecreatable === undefined ? {} : { chatRecreatable: options.chatRecreatable }),
    log: options.log ?? noopLog,
  };
}
