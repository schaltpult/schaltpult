// Shared overview-provider fixture: the real compiled provider under the
// shared vscode stub, with inert default deps and the shared fake WebviewView.

import { noopLog } from "../../src/util/log.js";
import type { OverviewSnapshot } from "../../src/agentOverview/contract.js";
import { fakeWebviewView, resolveView, type FakeWebviewView } from "./fakeWebviewView.js";
import { loadProviderModule } from "./providerModule.js";

export type OverviewProviderModule = typeof import("../../src/agentOverview/provider.js");
export type OverviewProviderDeps = Parameters<OverviewProviderModule["createOverviewProvider"]>[0];

const EMPTY_SNAPSHOT: OverviewSnapshot = {
  overviewRev: 0,
  selection: { t: "none" },
  cards: [],
  counts: { open: 0 },
};

export function overviewProviderActions() {
  return {
    start: () => undefined,
    find: () => undefined,
    nextInput: () => undefined,
    rename: () => undefined,
    pin: () => undefined,
    markUnread: () => undefined,
    markAllRead: () => undefined,
    cancelTurn: () => undefined,
    restartRequest: () => undefined,
    closeRequest: () => undefined,
    closeConfirm: () => undefined,
    closeCancel: () => undefined,
  };
}

export function overviewProviderDeps(overrides: Partial<OverviewProviderDeps> = {}): OverviewProviderDeps {
  return {
    extensionUri: { toString: () => "file:///ext" } as never,
    subscribe: () => () => undefined,
    snapshot: () => EMPTY_SNAPSHOT,
    openChatIds: () => [],
    restartOfferedChatIds: () => [],
    activate: () => undefined,
    actions: overviewProviderActions(),
    setLocalUiOpen: () => undefined,
    log: noopLog,
    ...overrides,
  };
}

export function loadOverviewProvider(overrides: Partial<OverviewProviderDeps> = {}) {
  const providerModule = loadProviderModule<OverviewProviderModule>(
    require.resolve("../../src/agentOverview/provider.js"),
  );
  return providerModule.createOverviewProvider(overviewProviderDeps(overrides));
}

export function resolveOverviewView(
  handle: ReturnType<OverviewProviderModule["createOverviewProvider"]>,
  viewType = "schaltpult.overview.view",
): FakeWebviewView {
  const fake = fakeWebviewView(viewType);
  resolveView(handle.provider, fake);
  return fake;
}
