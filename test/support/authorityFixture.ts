import type { AuthorityFacts } from "../../src/server/authority/types.js";
import type { PanelHostState } from "../../src/wire/intentValidator.js";
import { panelHostState } from "./panelHostState.js";

export { panelHostState };

export const DEFAULT_TAB_ID = "0123456789abcdef";

/** Inert AuthorityFacts: one live project p1 with chat c1. Tests state only
 *  the facts their authority scenario actually relies on. */
export function authorityFacts(overrides: Partial<AuthorityFacts> = {}): AuthorityFacts {
  return {
    lease: () => "active",
    tabId: () => DEFAULT_TAB_ID,
    boundProjectId: () => undefined,
    projectExists: (projectId) => projectId === "p1",
    chatExists: (projectId, chatId) => projectId === "p1" && chatId === "c1",
    generationOf: (projectId, chatId) => (projectId === "p1" && chatId === "c1" ? 3 : undefined),
    turnTokenOf: () => undefined,
    requestOwnerOf: () => "unknown",
    authRetryable: () => false,
    authFlowState: () => undefined,
    restartOfferedChatIds: () => [],
    ...overrides,
  };
}

/** Named helper for a project set in authority facts. */
export function allowingProjects(projectIds: readonly string[]): Pick<AuthorityFacts, "projectExists"> {
  return { projectExists: (projectId) => projectIds.includes(projectId) };
}

export function rootViewState(over: Partial<PanelHostState> = {}): PanelHostState {
  return panelHostState({ view: "show-chat", live: true, openChatIds: ["c1"], ...over });
}

export function childViewState(over: Partial<PanelHostState> = {}): PanelHostState {
  return panelHostState({ view: "show-child", live: false, openChatIds: ["c1"], ...over });
}

/** Typed call counter for authority lookups: one key per method name. */
export function countCalls<K extends string>(keys: readonly K[]): {
  calls: Record<K, number>;
  hit(key: K): void;
} {
  const calls = Object.fromEntries(keys.map((key) => [key, 0])) as Record<K, number>;
  return {
    calls,
    hit(key) { calls[key] += 1; },
  };
}
