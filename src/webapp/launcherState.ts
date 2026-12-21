// Pure launcher state: captured once when the launcher opens, never touched by the DOM.

import type { OverviewSelection } from "../agentOverview/contract.js";

/** The card fields a launcher prefill may read. */
export type LauncherCard = { readonly chatId: string; readonly agentKey: string; readonly directoryFull: string };

export type LauncherPrefill = {
  readonly agentKey: string;
  readonly directory: string;
  readonly sourceChatId?: string;
};

export type LauncherCatalogEntry = {
  readonly agentKey: string;
  readonly displayName: string;
  /** Truthful argv summary for the option tooltip (host-provided text). */
  readonly title?: string;
  /** One-line card description; unlike `title` it omits the agent key. */
  readonly description?: string;
};

/** Captured once when the launcher opens; later snapshots never move it. */
export type LauncherState = {
  readonly agentKey: string;
  readonly directory: string;
  readonly directoryAvailable: boolean;
  readonly catalog: readonly LauncherCatalogEntry[];
  readonly sourceChatId?: string;
};

export type LauncherMode = "ready" | "zero-agents" | "directory-unavailable";

/** Selected card, else the most recent root in stable creation order, else the
 * bound project's canonical directory. */
export function captureLauncherPrefill(args: {
  cards: readonly LauncherCard[];
  selection: OverviewSelection;
  canonicalDir: string;
}): LauncherPrefill {
  const selection = args.selection;
  const selected = selection.t === "none"
    ? undefined
    : args.cards.find(card => card.chatId === selection.chatId);
  const source = selected ?? args.cards[args.cards.length - 1];
  const directory = source !== undefined && source.directoryFull !== "" ? source.directoryFull : args.canonicalDir;
  return {
    agentKey: source?.agentKey ?? "",
    directory,
    ...(source !== undefined ? { sourceChatId: source.chatId } : {}),
  };
}

export function createLauncherState(prefill: LauncherPrefill, directoryAvailable: boolean): LauncherState {
  return {
    agentKey: prefill.agentKey,
    directory: prefill.directory,
    directoryAvailable,
    catalog: [],
    ...(prefill.sourceChatId !== undefined ? { sourceChatId: prefill.sourceChatId } : {}),
  };
}

/** Apply the loaded catalog: keep the captured agent when it still exists,
 * otherwise preselect the first entry. Directory and source never move. */
export function withLauncherCatalog(state: LauncherState, catalog: readonly LauncherCatalogEntry[]): LauncherState {
  const agentKey = catalog.some(entry => entry.agentKey === state.agentKey)
    ? state.agentKey
    : (catalog[0]?.agentKey ?? "");
  return { ...state, catalog: [...catalog], agentKey };
}

/** Only the pending choice may change; an unknown key is inert. */
export function chooseLauncherAgent(state: LauncherState, agentKey: string): LauncherState {
  return state.catalog.some(entry => entry.agentKey === agentKey) ? { ...state, agentKey } : state;
}

export function launcherMode(state: LauncherState): LauncherMode {
  if (state.catalog.length === 0) return "zero-agents";
  if (!state.directoryAvailable) return "directory-unavailable";
  return "ready";
}

export function launcherCanStart(state: LauncherState): boolean {
  return launcherMode(state) === "ready"
    && state.directory !== ""
    && state.catalog.some(entry => entry.agentKey === state.agentKey);
}

/** Cancel returns to the prior selection: the source conversation when one is
 * still presented, otherwise the no-selection empty surface. */
export function launcherReturnSurface(state: LauncherState, hasPresentedChat: boolean): "chat" | "empty" {
  return state.sourceChatId !== undefined && hasPresentedChat ? "chat" : "empty";
}
