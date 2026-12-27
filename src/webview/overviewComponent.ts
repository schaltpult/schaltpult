// Import-pure overview component, extracted from the fused webview entry.
// No host API acquisition, no module-scope window listener, no
// document-global ids: the host supplies the root and the snapshot, the adapter
// owns the bridge. The component still reads document.activeElement (focus
// capture/restore) — that is shared DOM, not host acquisition.
// card-local close confirmation, and the §6.4 summary counts line.
// The renderer is a pure display: selection follows the committed
// snapshot, stale/duplicate revs are ignored, and every user action leaves as
// a validated OverviewIntent — no state authority lives here. All
// agent-derived text is assigned via textContent/attributes only.

import type {
  CardConfirmation,
  CardSummary,
  OverviewSnapshot,
  CardPrimaryState,
} from "../agentOverview/contract.js";
import { PRIMARY_STATE_LABELS } from "../agentOverview/projection.js";
import { backgroundRunningText, backgroundTaskText, queuedLossText } from "../presentation/backgroundText.js";
import { queuedBadgeLabel } from "../presentation/queueText.js";
import { relativeTime } from "../util/format.js";
import { otherCounts } from "../agentOverview/agentGroups.js";
import { createOverviewGroups, type OverviewGroupsOptions } from "./overviewGroups.js";
import { h, setText, toggleHidden } from "./dom.js";
import { isImeComposing } from "./ime.js";
import { isNavigationKey, stepIndex } from "./keyNav.js";
import { reconcileKeyed } from "./reconcile.js";
import { pressed } from "./shortcuts.js";
import { cardAgentLineText, createOverviewCards, type CardEls, type OverviewUiState } from "./overviewCards.js";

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

export interface OverviewComponent {
  readonly root: HTMLElement;
  update(snapshot: OverviewSnapshot): void;
  dispose(): void;
}

/** Polite announcements only for meaningful transitions. */
const ATTENTION_STATES: readonly CardPrimaryState[] = ["needs-input", "crashed"];
const RENAME_CAP = 1000; // Matches the host validator bound
const OVERVIEW_EMPTY_BODY = "Open conversations appear here. Earlier sessions live in Agents.";
const NEXT_INPUT_LABEL = "Next needing input";
const NEXT_INPUT_NAME = "Next needing input — go to the next conversation needing input";
/** How often the relative card labels are refreshed. */
const TIME_REFRESH_MS = 30_000;

/** The card's activity label: relative to `now` ("5m ago"), with the absolute
 *  local timestamp in `title` and the ISO stamp in `datetime`. Pure, so the
 *  boundaries are unit-tested without a DOM. Invalid input renders nothing. */
export function formatActivityTime(at: number, now: number): { label: string; title: string; iso: string } | undefined {
  if (!Number.isFinite(at)) return undefined;
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return undefined;
  const pad = (n: number): string => String(n).padStart(2, "0");
  const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
  return {
    label: relativeTime(at, now),
    title: `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${clock}`,
    iso: date.toISOString(),
  };
}

/** Injectable clock and interval scheduler; production uses Date.now/setInterval. */
export type OverviewClock = {
  now?(): number;
  setInterval?(run: () => void, ms: number): unknown;
  clearInterval?(handle: unknown): void;
};

/** Card layout: `compact` (VS Code Running agents) or the default stacked card. */
export type OverviewLayout = "default" | "compact";

export function createOverview(opts: {
  intents: OverviewIntents;
  layout?: OverviewLayout;
  /** Browser-only: the current project's directory; a card whose directory
   * matches omits the redundant project label from its agent line. */
  currentProjectDirectory?: () => string | undefined;
  /** Browser-only: the chats of the other projects, one group per project. */
  groups?: OverviewGroupsOptions;
} & OverviewClock): OverviewComponent {
  const { intents } = opts;
  const now = opts.now ?? (() => Date.now());
  const startInterval = opts.setInterval
    ?? ((run: () => void, ms: number) => (typeof setInterval === "function" ? setInterval(run, ms) : undefined));
  const stopInterval = opts.clearInterval ?? ((handle: unknown) => {
    if (typeof clearInterval === "function") clearInterval(handle as ReturnType<typeof setInterval>);
  });

  const root = h("div", opts.layout === "compact" ? "overview overview-compact" : "overview");
  const countsLine = h("div", "overview-counts");
  countsLine.dataset.role = "overview-counts";
  const countsText = h("span", "overview-counts-text");
  const nextInputButton = h("button", "overview-next-input") as HTMLButtonElement;
  nextInputButton.setAttribute("type", "button");
  nextInputButton.textContent = NEXT_INPUT_LABEL;
  nextInputButton.setAttribute("aria-label", NEXT_INPUT_NAME);
  nextInputButton.setAttribute("hidden", "");
  nextInputButton.addEventListener("click", () => {
    ui.revealRequest = JSON.stringify(ui.lastSelection);
    revealSelectedNeedsInput();
    intents.nextInput();
  });
  countsLine.append(countsText, nextInputButton);
  const status = h("div", "sr-only");
  status.dataset.role = "overview-status";
  status.setAttribute("aria-live", "polite");
  const list = h("div", "overview-list");
  list.dataset.role = "overview-list";
  list.setAttribute("role", "list");
  list.setAttribute("aria-label", "Conversations");
  const empty = h("div", "overview-empty");
  empty.dataset.role = "overview-empty";
  const groups = opts.groups === undefined ? undefined : createOverviewGroups(opts.groups, {
    own: [list, empty],
    walkKeys: (event, element) => walkKeys(event, element),
    announce: text => { status.textContent = text; },
    timeOf: at => formatActivityTime(at, now()),
  });
  if (groups === undefined) root.append(countsLine, status, list, empty);
  else root.append(countsLine, status, groups.root);

  const cards = new Map<string, CardEls>();
  const ui: OverviewUiState = {
    childrenSeq: 0,
    lastRev: -1,
    lastSnapshotJson: "",
    lastSelection: { t: "none" },
    appliedSurface: undefined,
    revealRequest: null,
    renamingChatId: null,
    menuOpener: null,
    openActionMenu: null,
    confirmStopPending: null,
    childConfirmKey: null,
    localUiOpen: false,
    pendingCards: [],
    disposed: false,
  };
  let lastCounts: OverviewSnapshot["counts"] = { open: 0 };
  let timeRefresh: unknown;
  let timeRefreshStarted = false;

  function setLocalUi(open: boolean): void {
    if (ui.localUiOpen === open || ui.disposed) return;
    ui.localUiOpen = open;
    intents.localUi(open);
  }

  function refreshLocalUi(): void {
    // Menu + rename are renderer-local; the close confirmation rides the
    // snapshot (its presence is still local UI consuming Escape).
    const confirmationOpen = root.querySelector(".card-confirm") != null; // real DOM: null; fakeDom: undefined
    setLocalUi(ui.menuOpener !== null || ui.renamingChatId !== null || confirmationOpen || ui.childConfirmKey !== null);
  }

  const { buildCard, renderChildren } = createOverviewCards({
    ui, intents, cards, refreshLocalUi, walkKeys, activationKeys, focusChainEl, startRename, closeMenu,
    cardAriaLabel, healthText, currentProjectDirectory: opts.currentProjectDirectory,
  });

  renderEmpty("loading");

  /** Rows of other projects changed: the open project's rows, the focus and an
   * open rename field stay as they are. */
  function updateGroups(): void {
    if (groups === undefined || ui.disposed) return;
    const active = document.activeElement as HTMLElement | null;
    const before = chain();
    const at = active === null ? -1 : before.indexOf(active);
    const home = at < 0 ? null : active!.closest(".agent-group");
    groups.update();
    renderCounts(lastCounts);
    const after = chain();
    if (at < 0) {
      if (!after.some(element => element.getAttribute("tabindex") === "0")) setRovingFocus(after[0] ?? null);
      return;
    }
    if (after.includes(active!)) {
      setRovingFocus(active);
      if (document.activeElement !== active) active!.focus(); // its row was moved
      return;
    }
    // Next in the group, then before it, which ends at the group's header.
    const left = [...before.slice(at + 1), ...before.slice(0, at).reverse()].filter(element => after.includes(element));
    const next = left.find(element => element.closest(".agent-group") === home) ?? left[0];
    if (next !== undefined) focusChainEl(next);
  }
  const offGroups = opts.groups?.subscribe(updateGroups);
  updateGroups();

  function orderIds(): string[] {
    return [...cards.keys()];
  }

  function cardAriaLabel(card: CardSummary, selected: boolean, healthVisible: boolean): string {
    const parts = [card.title, card.agentDisplayName, card.directoryFull, PRIMARY_STATE_LABELS[card.primary]];
    if (card.health && healthVisible) parts.push("possibly stalled");
    if (card.unread) parts.push("new activity");
    if (card.pinned === true) parts.push("pinned");
    if (card.draft) parts.push("draft");
    if ((card.background ?? 0) > 0) parts.push(backgroundTaskText(card.background ?? 0));
    if (selected) parts.push("current conversation");
    return parts.join(", ");
  }

  function announceTransition(card: CardSummary, from: CardPrimaryState | undefined): void {
    if (from === undefined || from === card.primary) return;
    if (ATTENTION_STATES.includes(card.primary)) {
      status.textContent = `${card.title}: ${PRIMARY_STATE_LABELS[card.primary]}`;
    }
  }

  function focusCard(chatId: string): void {
    const els = cards.get(chatId);
    if (!els) return;
    focusChainEl(els.button);
  }

  function chain(): HTMLElement[] {
    return groups === undefined ? ownChain() : groups.chain(ownChain());
  }

  /** The flattened roving chain — card → disclosure → visible child
   * rows → next card (§14.3 interleave). */
  function ownChain(): HTMLElement[] {
    const out: HTMLElement[] = [];
    for (const els of cards.values()) {
      out.push(els.button);
      if (els.disclosure !== undefined) out.push(els.disclosure);
      for (const row of els.childRows.values()) {
        if (!row.item.hasAttribute("hidden")) out.push(row.button);
      }
    }
    return out;
  }

  function setRovingFocus(el: HTMLElement | null): void {
    const c = chain();
    for (const e of c) e.setAttribute("tabindex", e === el ? "0" : "-1");
    if (el === null && c[0] !== undefined) c[0].setAttribute("tabindex", "0");
  }

  function focusChainEl(el: HTMLElement): void {
    setRovingFocus(el);
    el.focus();
  }

  function walkKeys(e: KeyboardEvent, el: HTMLElement): boolean {
    if (!isNavigationKey(e.key)) return false;
    // Navigation moves the roving focus but never activates.
    e.preventDefault();
    const order = chain();
    const cur = order.indexOf(el);
    const next = stepIndex(e.key, cur, order.length, { wrap: false });
    if (next !== undefined && order[next] !== undefined && order[next] !== el) focusChainEl(order[next]);
    return true;
  }

  function activationKeys(e: KeyboardEvent, chatId: string, el: HTMLElement): void {
    if (ui.renamingChatId !== null) return; // the rename input owns key handling
    if (walkKeys(e, el)) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      intents.activate(chatId);
    } else if (pressed("renameChat", e)) {
      e.preventDefault();
      startRename(chatId);
    } else if (e.key === "Delete" || e.key === "Backspace") {
      // Closing is an explicit menu action — never a silent key.
      e.preventDefault();
    }
  }


  /** Text-only explanation of the independent inactivity heuristic —
   * never a state replacement, never an automatic action. */
  function healthText(health: CardSummary["health"]): string {
    if (!health) return "";
    return `Possibly stalled · no agent progress for ${health.secondsSinceProgress}s (threshold ${health.thresholdSeconds}s)`;
  }

  /** The host's dismissed fact keeps the row (and its X) out of view. */
  function applyHealth(els: CardEls, card: CardSummary): void {
    const visible = !!card.health && !card.health.dismissed;
    setText(els.health, healthText(card.health));
    toggleHidden(els.health, !visible);
    if (els.alert !== undefined) toggleHidden(els.alert, !visible);
  }


  function closeMenu(): void {
    if (ui.openActionMenu !== null) ui.openActionMenu.close();
    else refreshLocalUi();
  }

  function startRename(chatId: string): void {
    if (ui.disposed) return;
    const els = cards.get(chatId);
    if (!els) return;
    if (ui.renamingChatId !== null) cancelRename();
    ui.renamingChatId = chatId;
    const input = h("input", "card-rename") as HTMLInputElement;
    input.type = "text";
    input.value = els.title.textContent ?? "";
    input.setAttribute("aria-label", `Rename ${els.title.textContent ?? ""}`);
    const commit = (): void => {
      const raw = input.value.trim().slice(0, RENAME_CAP);
      cancelRename();
      // Empty/whitespace preserves the existing title — no intent.
      if (raw !== "") intents.rename(chatId, raw);
    };
    input.addEventListener("keydown", (e) => {
      if (isImeComposing(e)) return;
      if (e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        commit();
      } else if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        cancelRename();
      }
    });
    els.button.style.display = "none"; // §10.2: the input replaces the title row
    els.head.insertBefore(input, els.button);
    input.focus();
    refreshLocalUi();
  }

  function cancelRename(): void {
    if (ui.renamingChatId === null) return;
    const els = cards.get(ui.renamingChatId);
    ui.renamingChatId = null;
    if (!els) return;
    const input = els.item.querySelector(".card-rename");
    if (input) input.remove();
    els.button.style.display = "";
    els.button.focus();
    refreshLocalUi();
  }

  /** The line counts what the pane shows: every project. */
  function allCounts(own: OverviewSnapshot["counts"]): OverviewSnapshot["counts"] {
    if (opts.groups === undefined) return own;
    const others = otherCounts(opts.groups.model());
    return {
      ...own,
      open: own.open + others.open,
      working: (own.working ?? 0) + others.working,
      needsInput: (own.needsInput ?? 0) + others.needsInput,
      errors: (own.errors ?? 0) + others.errors,
      subagents: (own.subagents ?? 0) + others.subagents,
    };
  }

  function renderCounts(own: OverviewSnapshot["counts"]): void {
    lastCounts = own;
    const counts = allCounts(own);
    // Open always visible; zero optional categories omitted.
    const parts = [`${counts.open} open`];
    if (counts.working) parts.push(`${counts.working} working`);
    if (counts.needsInput) parts.push(`${counts.needsInput} needs input`);
    if (counts.errors) parts.push(`${counts.errors} errors`);
    if (counts.closing) parts.push(`${counts.closing} closing`);
    if (counts.subagents) parts.push(`${counts.subagents} subagents`);
    setText(countsText, parts.join(" · "));
    toggleHidden(nextInputButton, !(counts.needsInput ?? 0));
  }

  function renderEmpty(mode: "loading" | "empty" | "none", bodyText?: string): void {
    empty.textContent = "";
    if (mode === "loading") {
      empty.textContent = "Loading open conversations";
      return;
    }
    if (mode === "empty") {
      const title = h("div", "overview-empty-title");
      title.textContent = "No open conversations";
      const body = h("div", "overview-empty-body");
      // 47-CR: the host-carried empty copy wins; the native literal
      // stays the renderer default when no snapshot carried one.
      body.textContent = bodyText ?? OVERVIEW_EMPTY_BODY;
      const start = h("button", "overview-start") as HTMLButtonElement;
      start.setAttribute("type", "button");
      start.textContent = "New conversation";
      start.addEventListener("click", () => intents.start());
      empty.append(title, body, start);
    }
  }

  function renderConfirmation(els: CardEls, card: CardSummary, conf: CardConfirmation | undefined): void {
    // Conversation-scoped, inside the affected card only. An unchanged question
    // stays as it is, with the focus.
    const drawn = conf === undefined ? undefined
      : JSON.stringify([card.title, card.agentDisplayName, conf, ui.confirmStopPending === card.chatId]);
    if (drawn !== undefined && els.localDrawn === drawn) return;
    els.localDrawn = drawn;
    const focusedButton = Array.from(els.local.querySelectorAll("button")).findIndex(button => button === document.activeElement);
    els.local.textContent = "";
    if (!conf) {
      if (ui.confirmStopPending === card.chatId) ui.confirmStopPending = null; // settled host-side
      refreshLocalUi();
      return;
    }
    const box = h("div", "card-confirm");
    const text = h("div", "card-confirm-text");
    const running = backgroundRunningText(conf.background ?? 0);
    const queued = queuedLossText(conf.queued ?? 0, conf.queueNext ?? 0);
    text.textContent = (conf.hasDraft
      ? `Stop ${card.title} (${card.agentDisplayName})? The unsent draft will be lost.`
      : `Stop ${card.title} (${card.agentDisplayName})? The agent process will be terminated.`)
      + (queued !== undefined ? ` ${queued}` : "")
      + (running !== undefined ? ` ${running}.` : "");
    const stop = h("button", "card-confirm-stop") as HTMLButtonElement;
    stop.type = "button";
    stop.textContent = "Stop and close";
    // Once approval was sent, repeat destructive clicks stay disabled
    // until the host clears the confirmation (teardown complete / kept open).
    stop.disabled = ui.confirmStopPending === card.chatId;
    stop.addEventListener("click", () => {
      ui.confirmStopPending = card.chatId;
      intents.closeConfirm(card.chatId);
    });
    const keep = h("button", "card-confirm-keep") as HTMLButtonElement;
    keep.type = "button";
    keep.textContent = "Keep open";
    keep.addEventListener("click", () => intents.closeCancel(card.chatId));
    box.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        intents.closeCancel(card.chatId); // one host-owned confirmation decision
      }
    });
    box.append(text, stop, keep);
    els.local.appendChild(box);
    if (focusedButton >= 0) (stop.disabled ? keep : [stop, keep][focusedButton])?.focus();
    refreshLocalUi();
  }

  function chatIdOfActiveElement(): string | null {
    const active = document.activeElement;
    if (!active) return null;
    for (const [id, els] of cards) {
      if (els.item.contains(active)) return id;
    }
    return null;
  }

  /** The card's relative activity time ("5m ago") is a sibling inside the
   * shared status line (never inside `.card-state`); the absolute local stamp
   * stays in `title` and `datetime`. A dedicated class keeps the existing
   * `.card-detail`/`.card-health` locators unambiguous; the standalone sheet
   * owns its muted styling. The overview refresh timer starts with the first
   * truthful stamp. Invalid or absent stamps render nothing — never a
   * restore/creation time. */
  function applyCardTime(els: CardEls, card: CardSummary): void {
    const at = card.lastActivityAt;
    const formatted = at === undefined ? undefined : formatActivityTime(at, now());
    if (formatted === undefined) {
      if (els.time !== undefined) {
        els.time.remove();
        els.time = undefined;
      }
      return;
    }
    ensureTimeRefresh();
    if (els.time === undefined) {
      els.time = h("time", "card-time") as HTMLTimeElement;
      els.statusRow.appendChild(els.time);
    }
    els.time.setAttribute("datetime", formatted.iso);
    els.time.setAttribute("title", formatted.title);
    setText(els.time, formatted.label);
  }

  function ensureTimeRefresh(): void {
    if (timeRefreshStarted || ui.disposed) return;
    timeRefreshStarted = true;
    timeRefresh = startInterval(refreshCardTimes, TIME_REFRESH_MS);
  }

  function refreshCardTimes(): void {
    if (ui.disposed) return;
    for (const card of ui.pendingCards) {
      const els = cards.get(card.chatId);
      if (els !== undefined) applyCardTime(els, card);
    }
  }

  /** 38 reveal: scroll the selected card (then child row) into view only —
   * no focus, no tabindex, no expansion, no intent. */
  function serviceReveal(selection: OverviewSnapshot["selection"]): boolean {
    if (selection.t === "none") return false;
    const els = cards.get(selection.chatId);
    if (els === undefined) return false;
    els.item.scrollIntoView({ block: "nearest" });
    if (selection.t === "child") {
      els.childRows.get(selection.childId)?.item.scrollIntoView({ block: "nearest" });
    }
    return true;
  }

  /** The click-time reveal only fires when the committed selection's card
   * already needs input — otherwise the next snapshot services the request. */
  function revealSelectedNeedsInput(): boolean {
    const selection = ui.lastSelection;
    if (selection.t === "none") return false;
    const card = ui.pendingCards.find((c) => c.chatId === selection.chatId);
    if (card === undefined) return false;
    if (card.primary !== "needs-input" && card.primary !== "sign-in-required") return false;
    return serviceReveal(selection);
  }

  function update(snapshot: OverviewSnapshot): void {
    if (ui.disposed) return;
    // Full-array snapshots with equality dedup + host-monotonic rev
    // gate — older or byte-equal snapshots leave the DOM (and focus) untouched.
    const json = JSON.stringify(snapshot);
    if (snapshot.overviewRev < ui.lastRev) return;
    // One reveal verdict per snapshot — computed before the byte-equal
    // return so a request never survives past the snapshot that services it.
    const selectionJson = JSON.stringify(snapshot.selection);
    ui.lastSelection = snapshot.selection;
    ui.appliedSurface = snapshot.surface;
    let serviceAfterPatch = false;
    if (ui.revealRequest !== null) {
      // Bounded: a failed/zero-target activation publishes no snapshot, so
      // the request never outlives the next snapshot — and an unrelated
      // snapshot with no target (or the click-time selection, already covered
      // by the immediate reveal) clears it instead of scrolling.
      const hasTarget = (snapshot.counts.needsInput ?? 0) > 0;
      if (snapshot.selection.t === "none" || !hasTarget || selectionJson === ui.revealRequest) {
        ui.revealRequest = null;
      } else {
        serviceAfterPatch = true;
      }
    }
    if (json === ui.lastSnapshotJson) return;
    ui.lastRev = snapshot.overviewRev;
    ui.lastSnapshotJson = json;
    ui.pendingCards = snapshot.cards;

    renderCounts(snapshot.counts);
    const selectedId = snapshot.selection.t === "conversation" ? snapshot.selection.chatId : null;
    const activeBefore = document.activeElement as HTMLElement | null;
    const chainBefore = chain();

    // Keyed in-place patch: keep element identity, creation
    // order, focus, open menus, and an active rename input across snapshots.
    reconcileKeyed<CardEls, CardSummary>({
      container: list,
      items: snapshot.cards,
      key: (card) => card.chatId,
      entries: cards,
      build: (card) => buildCard(card, card.chatId === selectedId),
      patch: (els, card, isNew) => {
        const selected = card.chatId === selectedId;
        if (!isNew) {
          const prevPrimary = els.state.dataset.primary as CardPrimaryState | undefined;
          announceTransition(card, prevPrimary);
          setText(els.title, card.title);
          setText(els.agentLine, cardAgentLineText(card, opts.currentProjectDirectory));
          els.agentLine.title = card.directoryFull;
          setText(els.state, PRIMARY_STATE_LABELS[card.primary]);
          els.state.dataset.primary = card.primary;
          els.menuButton.setAttribute("aria-label", `More actions for ${card.title}`);
          els.alertDismiss?.setAttribute("aria-label", `Dismiss inactivity warning for ${card.title}`);
          els.item.classList.toggle("selected", selected);
        }
        applyCardTime(els, card);
        toggleHidden(els.unreadDot, !card.unread);
        setText(els.detail, card.detail ?? "");
        toggleHidden(els.detail, !(card.detail ?? ""));
        applyHealth(els, card);
        els.button.setAttribute(
          "aria-label",
          cardAriaLabel(card, selected, !!card.health && !card.health.dismissed),
        );
        setText(els.unreadText, card.unread ? "New activity" : "");
        toggleHidden(els.pinnedText, card.pinned !== true);
        setText(els.draftText, card.draft ? "Draft" : "");
        toggleHidden(els.draftText, !card.draft);
        // Host-computed count only — never renderer-derived.
        const queuedLabel = queuedBadgeLabel(card.queued ?? 0);
        setText(els.queuedText, queuedLabel ?? "");
        toggleHidden(els.queuedText, queuedLabel === undefined);
        setText(els.backgroundText, backgroundTaskText(card.background ?? 0));
        toggleHidden(els.backgroundText, (card.background ?? 0) === 0);
        setText(els.descSummary, card.descendantSummary ?? "");
        toggleHidden(els.descSummary, !card.descendantSummary);
        // The full counts ride the accessible
        // description; nothing stale survives the collapse.
        if (card.descendantSummary !== undefined) {
          els.descSummary.setAttribute("aria-description", card.descendantSummary);
        } else {
          els.descSummary.removeAttribute("aria-description");
        }
        renderConfirmation(els, card, snapshot.confirmations?.find((c) => c.chatId === card.chatId));
        renderChildren(els, card);
      },
      element: (els) => els.item,
      removeStale: "after-pass",
      onRemove: (removed) => {
        // §14.3 focus fallback: removing the focused card moves focus to the
        // next surviving card in creation order, else the preceding — never
        // activates.
        const focusedBefore = chatIdOfActiveElement();
        if (removed.length === 0) return;
        const before = orderIds();
        for (const id of removed) {
          const gone = cards.get(id);
          if (gone !== undefined) {
            for (const row of gone.childRows.values()) row.item.remove();
            gone.item.remove();
            // The menu dies with its card; its button cannot take the focus back.
            if (ui.menuOpener === gone.menuButton) ui.openActionMenu?.close(false);
          }
          // dm5: the card's open child confirmation dies with the card.
          if (ui.childConfirmKey !== null && ui.childConfirmKey.startsWith(`${id}/`)) {
            ui.childConfirmKey = null;
            refreshLocalUi();
          }
          cards.delete(id);
        }
        if (ui.renamingChatId !== null && removed.includes(ui.renamingChatId)) {
          ui.renamingChatId = null;
          refreshLocalUi();
        }
        if (focusedBefore !== null && removed.includes(focusedBefore)) {
          const at = before.indexOf(focusedBefore);
          const survivor = before.slice(at + 1).find((id) => cards.has(id))
            ?? [...before.slice(0, at)].reverse().find((id) => cards.has(id));
          if (survivor !== undefined) focusCard(survivor);
        }
      },
    });

    // Exactly one element in the roving chain owns tabindex=0; a
    // collapse/removal that hides the focused element applies the survivor
    // rule (next in the old chain order, else the preceding).
    const chainAfter = chain();
    if (activeBefore !== null && chainBefore.includes(activeBefore) && !chainAfter.includes(activeBefore)) {
      const at = chainBefore.indexOf(activeBefore);
      const survivor = chainAfter[at] ?? chainAfter.slice(0, Math.max(at, 0)).at(-1) ?? chainAfter[0];
      if (survivor !== undefined) focusChainEl(survivor);
    } else if (activeBefore !== null && chainAfter.includes(activeBefore)) {
      setRovingFocus(activeBefore);
    } else if (!chainAfter.some((e) => e.getAttribute("tabindex") === "0")) {
      setRovingFocus(chainAfter[0] ?? null);
    }

    // First-appearance targets exist only after the patch — service here.
    if (serviceAfterPatch) {
      serviceReveal(snapshot.selection);
      ui.revealRequest = null;
    }

    renderEmpty(snapshot.cards.length === 0 ? "empty" : "none", snapshot.emptyBody);
  }


  function dispose(): void {
    if (ui.localUiOpen) intents.localUi(false); // never leave the host context key stale
    ui.disposed = true;
    offGroups?.();
    if (timeRefreshStarted && timeRefresh !== undefined) stopInterval(timeRefresh);
    timeRefresh = undefined;
    timeRefreshStarted = false;
    cards.clear();
    root.remove();
  }

  return { root, update, dispose };
}
