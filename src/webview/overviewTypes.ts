// Shared contracts of the overview component and its card/child builders.
// Leaf module: no DOM construction, no host imports.

import type { CardSummary, OverviewSnapshot } from "../agentOverview/contract.js";
import type { ActionMenu } from "./actionMenu.js";

export interface OverviewIntents {
  ready(): void;
  /** §14.4 belt 2: local UI (menu/rename/confirm) open state — the host
   * mirrors it into a keybinding context key so the global Escape cannot
   * cancel an unrelated turn while local UI is open. */
  localUi(open: boolean): void;
  activate(chatId: string): void;
  find(): void;
  /** The card-menu variant names its card (launcher prefill source). */
  start(fromChatId?: string): void;
  nextInput(chatId?: string): void;
  rename(chatId: string, title: string): void;
  pin(chatId: string, pinned: boolean): void;
  markUnread(chatId: string): void;
  markAllRead(): void;
  cancelTurn(chatId: string): void;
  /** Request the host-owned Restart confirmation for the named chat. */
  restartRequest(chatId: string): void;
  closeRequest(chatId: string): void;
  closeConfirm(chatId: string): void;
  closeCancel(chatId: string): void;
  /** Select a child session. */
  selectChild(chatId: string, childId: string): void;
  /** Toggle a host-owned branch (the snapshot is the sole truth). */
  toggleExpand(chatId: string, childId: string): void;
  /** Toggle a host-owned idle group (the snapshot is the sole truth). */
  toggleIdleGroup(chatId: string, childId: string): void;
  /** Cancel a child's work through the host authorization chain. */
  cancelChild(chatId: string, childId: string): void;
  /** Dismiss the named chat's current stall (browser alert only). */
  dismissHealth(chatId: string, generation: number, turnToken: number): void;
}

/** Injectable clock and interval scheduler; production uses Date.now/setInterval. */
export type OverviewClock = {
  now?(): number;
  setInterval?(run: () => void, ms: number): unknown;
  clearInterval?(handle: unknown): void;
};

/** Card layout: `compact` (VS Code Running agents) or the default stacked card. */
export type OverviewLayout = "default" | "compact";

export type ChildRowEls = {
  item: HTMLElement;
  button: HTMLButtonElement;
  title: HTMLElement;
  /** Absent on the idle-group row (it has no separate work state). */
  state?: HTMLElement;
  unreadDot: HTMLElement;
  inputDot: HTMLElement;
  /** The idle-group row's own chevron (absent on ordinary rows). */
  disclosure?: HTMLButtonElement;
  cancel?: HTMLButtonElement;
  /** The row's open cancel confirmation, while it replaces `cancel`. */
  confirmBox?: HTMLElement;
};

export type CardEls = {
  item: HTMLElement;
  /** Head flex row wrapping the activation button, disclosure, and menu. */
  head: HTMLElement;
  button: HTMLButtonElement;
  title: HTMLElement;
  agentLine: HTMLElement;
  /** Compact `[dot] state [Draft]` row wrapping the state cluster. */
  statusRow: HTMLElement;
  state: HTMLElement;
  /** Conditional unread dot — hidden unless card.unread (identity stable). */
  unreadDot: HTMLElement;
  detail: HTMLElement;
  /** Independent "possibly stalled" health text; empty when healthy. */
  health: HTMLElement;
  /** Browser-only bordered alert row holding `.card-health` + its X; absent
   * on the native mount, where health stays inside the activation button. */
  alert?: HTMLElement;
  alertDismiss?: HTMLButtonElement;
  /** sr-only "New activity" text; empty when not unread. */
  unreadText: HTMLElement;
  /** "Draft" badge text; empty when no draft. */
  pinnedText: HTMLElement;
  draftText: HTMLElement;
  /** "N queued" badge; empty/hidden at 0. */
  queuedText: HTMLElement;
  /** "N background tasks" badge; empty/hidden at 0. */
  backgroundText: HTMLElement;
  menuButton: HTMLButtonElement;
  /** The card-level disclosure chevron — only when children exist. */
  disclosure?: HTMLButtonElement;
  /** Nested child rows, keyed by childId (identity survives snapshots). */
  childRows: Map<string, ChildRowEls>;
  /** The card-owned container the child rows render into. */
  children: HTMLElement;
  /** Browser-only stable id for `aria-controls` (per-component
   * counter; never host-derived). Empty on the native mount. */
  childrenId: string;
  /** The additive descendant-summary detail line. */
  descSummary: HTMLElement;
  /** The card's absolute activity time; absent when no truthful stamp. */
  time?: HTMLTimeElement;
  local: HTMLElement;
  /** The question `local` shows, as data; undefined: none. */
  localDrawn?: string | undefined;
};

export type ChildConfirmKey = { readonly chatId: string; readonly childId: string };

export function childConfirmKey(chatId: string, childId: string): ChildConfirmKey {
  return { chatId, childId };
}

export function matchesChildConfirm(
  key: ChildConfirmKey | null,
  chatId: string,
  childId?: string,
): boolean {
  if (key === null || key.chatId !== chatId) return false;
  return childId === undefined || key.childId === childId;
}

/** Mutable state of one overview component; owned by createOverview. */
export interface OverviewUiState {
  /** Per-component counter for browser-only children-container ids. */
  childrenSeq: number;
  lastRev: number;
  lastSnapshotJson: string;
  /** Selection of the snapshot currently applied (click-time reveal source). */
  lastSelection: OverviewSnapshot["selection"];
  /** Host surface of the applied snapshot; "browser" suppresses every
   * row-level cancel (the browser authority refuses overview/child-cancel). */
  appliedSurface: OverviewSnapshot["surface"];
  /** One-shot reveal: the click-time selection JSON, bounded to the next
   * non-stale snapshot that still reports an input target. */
  revealRequest: string | null;
  /** The card with an open rename input; its focus/value survive snapshots. */
  renamingChatId: string | null;
  menuOpener: HTMLButtonElement | null;
  openActionMenu: ActionMenu | null;
  /** Confirmation whose Stop-and-close approval was sent and not yet settled. */
  confirmStopPending: { chatId: string; identity: string } | null;
  /** The row whose cancel confirmation is open. */
  childConfirmKey: ChildConfirmKey | null;
  /** Cards whose stop confirmation is currently rendered. */
  confirmedCards: Set<string>;
  /** Is any overview-local UI (menu/rename/confirm) open? */
  localUiOpen: boolean;
  /** The snapshot currently being applied (menu actions read permitted hints). */
  pendingCards: readonly CardSummary[];
  disposed: boolean;
}

export interface OverviewCardsCallbacks {
  refreshLocalUi(): void;
  walkKeys(e: KeyboardEvent, el: HTMLElement): boolean;
  activationKeys(e: KeyboardEvent, chatId: string, el: HTMLElement): void;
  focusChainEl(el: HTMLElement): void;
  focusCard(chatId: string): void;
  startRename(chatId: string): void;
  closeMenu(): void;
  cardAriaLabel(card: CardSummary, selected: boolean, healthVisible: boolean): string;
  healthText(health: CardSummary["health"]): string;
  announceTransition(card: CardSummary, from: CardSummary["primary"] | undefined): void;
  now(): number;
  ensureTimeRefresh(): void;
}

export interface OverviewCardsPort {
  readonly ui: OverviewUiState;
  readonly intents: OverviewIntents;
  readonly cards: Map<string, CardEls>;
  readonly callbacks: OverviewCardsCallbacks;
  /** Browser-only: current project directory for the card's agent line. */
  readonly currentProjectDirectory?: () => string | undefined;
}
