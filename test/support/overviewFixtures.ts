// Shared overview card/snapshot fixtures; a new required CardSummary field is
// added here once instead of in every overview suite.
import type { CardSummary, OverviewSnapshot } from "../../src/agentOverview/contract.js";

/** A ready card with the contract's baseline defaults; `overrides` wins. */
export function card(overrides: Partial<CardSummary> & { chatId: string }): CardSummary {
  return {
    title: "Conversation",
    agentDisplayName: "demo-agent",
    agentKey: "demo-agent",
    directoryLabel: "project",
    directoryFull: "/work/project",
    primary: "ready",
    unread: false,
    draft: false,
    permittedActions: [],
    ...overrides,
  };
}

/** The actionable card the renderer suites exercise (`Conversation <id>`). */
export function workingCard(chatId: string, extra: Partial<CardSummary> = {}): CardSummary {
  return card({
    chatId,
    title: `Conversation ${chatId}`,
    directoryLabel: "ws",
    directoryFull: "/home/buz/code/ws",
    primary: "working",
    permittedActions: ["rename", "cancel-turn", "stop-and-close"],
    ...extra,
  });
}

/** An overview snapshot with `counts` derived from the cards unless overridden. */
export function overviewSnapshot(overrides: Partial<OverviewSnapshot> = {}): OverviewSnapshot {
  const cards = overrides.cards ?? [];
  return {
    overviewRev: 1,
    selection: { t: "none" },
    cards,
    counts: { open: cards.length },
    ...overrides,
  };
}

/** A snapshot at `rev` carrying `cards`; `extra` overrides any snapshot field. */
export function snapshotOf(
  rev: number,
  cards: readonly CardSummary[],
  extra: Partial<OverviewSnapshot> = {},
): OverviewSnapshot {
  return overviewSnapshot({ overviewRev: rev, cards: [...cards], ...extra });
}
