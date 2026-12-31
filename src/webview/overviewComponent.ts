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
  CardSummary,
  OverviewSnapshot,
  CardPrimaryState,
} from "../agentOverview/contract.js";
import { anyUnread } from "../agentOverview/cardActions.js";
import { COMMAND_COPY, SHARED_TERMS, withEllipsis } from "../presentation/commandCopy.js";
import { PRIMARY_STATE_LABELS } from "../agentOverview/projection.js";
import { filterChat } from "../agentOverview/search.js";
import { filterTokens } from "../presentation/textFilter.js";
import { backgroundTaskText } from "../presentation/backgroundText.js";
import { otherCounts } from "../agentOverview/agentGroups.js";
import { createOverviewGroups, type OverviewGroupsOptions } from "./overviewGroups.js";
import { h, setText, toggleHidden } from "./dom.js";
import { isImeComposing } from "./ime.js";
import { isNavigationKey, stepIndex } from "./keyNav.js";
import { reconcileKeyed } from "./reconcile.js";
import { pressed } from "./shortcuts.js";
import {
  createOverviewCards,
  formatActivityTime,
  type CardEls,
} from "./overviewCards.js";
import { survivorAtIndex, survivorInOrder } from "./overviewFocus.js";
import {
  matchesChildConfirm,
  type OverviewCardsCallbacks,
  type OverviewClock,
  type OverviewIntents,
  type OverviewLayout,
  type OverviewUiState,
} from "./overviewTypes.js";

export type { OverviewClock, OverviewIntents, OverviewLayout } from "./overviewTypes.js";
export { formatActivityTime };

export interface OverviewComponent {
  readonly root: HTMLElement;
  update(snapshot: OverviewSnapshot): void;
  /** Hide the chats without these words; false when none has them. */
  filter(query: string): boolean;
  /** The first chat or subagent that the filter found. */
  focusFirst(): void;
  activateFirst(): void;
  /** Does the keyboard go from row to row on this element? */
  isRow(element: HTMLElement): boolean;
  dispose(): void;
}

/** Polite announcements only for meaningful transitions. */
const ATTENTION_STATES: readonly CardPrimaryState[] = ["needs-input", "crashed"];
const RENAME_CAP = 1000; // Matches the host validator bound
const OVERVIEW_EMPTY_BODY = SHARED_TERMS.emptyStates.overviewBody;
const NEXT_INPUT_LABEL = COMMAND_COPY["chat.nextNeedingInput"].short;
const NEXT_INPUT_NAME = COMMAND_COPY["chat.nextNeedingInput"].accessibleName;
/** A new line of the open chat is unread until the host hears that it was shown:
 * the button waits that long, or it would blink with every message. */
const MARK_READ_DELAY_MS = 600;
/** How often the relative card labels are refreshed. */
const TIME_REFRESH_MS = 30_000;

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
  countsText.dataset.role = "overview-counts-text";
  const nextInputButton = h("button", "overview-next-input") as HTMLButtonElement;
  nextInputButton.dataset.role = "overview-next-input";
  nextInputButton.setAttribute("type", "button");
  nextInputButton.textContent = NEXT_INPUT_LABEL;
  nextInputButton.setAttribute("aria-label", NEXT_INPUT_NAME);
  nextInputButton.setAttribute("hidden", "");
  nextInputButton.addEventListener("click", () => {
    ui.revealRequest = JSON.stringify(ui.lastSelection);
    revealSelectedNeedsInput();
    intents.nextInput();
  });
  const markReadButton = h("button", "overview-mark-read") as HTMLButtonElement;
  markReadButton.dataset.role = "overview-mark-read";
  markReadButton.setAttribute("type", "button");
  markReadButton.textContent = COMMAND_COPY["chat.markAllRead"].label;
  markReadButton.setAttribute("hidden", "");
  markReadButton.addEventListener("click", () => intents.markAllRead());
  countsLine.append(countsText, nextInputButton, markReadButton);
  const status = h("div", "sr-only");
  status.dataset.role = "overview-status";
  status.setAttribute("aria-live", "polite");
  const list = h("div", "overview-list");
  list.dataset.role = "overview-list";
  list.setAttribute("role", "list");
  list.setAttribute("aria-label", SHARED_TERMS.panels.chats);
  const empty = h("div", "overview-empty");
  empty.dataset.role = "overview-empty";
  const groups = opts.groups === undefined ? undefined : createOverviewGroups(opts.groups, {
    own: [list, empty],
    walkKeys: (event, element) => walkKeys(event, element),
    announce: text => { status.textContent = text; },
    ownFound: () => ownFound,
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
    confirmedCards: new Set(),
    localUiOpen: false,
    pendingCards: [],
    disposed: false,
  };
  let lastCounts: OverviewSnapshot["counts"] = { open: 0 };
  let timeRefresh: unknown;
  let tokens: readonly string[] = [];
  /** The filter left a chat of the open project. */
  let ownFound = true;
  /** Set from the first unread snapshot until all is read. */
  let markReadTimer: ReturnType<typeof setTimeout> | undefined;
  let timeRefreshStarted = false;

  function setLocalUi(open: boolean): void {
    if (ui.localUiOpen === open || ui.disposed) return;
    ui.localUiOpen = open;
    intents.localUi(open);
  }

  function refreshLocalUi(): void {
    // Menu + rename are renderer-local; the close confirmation rides the
    // snapshot (its presence is still local UI consuming Escape).
    setLocalUi(
      ui.menuOpener !== null
      || ui.renamingChatId !== null
      || ui.confirmedCards.size > 0
      || ui.childConfirmKey !== null,
    );
  }

  const cardCallbacks: OverviewCardsCallbacks = {
    refreshLocalUi, walkKeys, activationKeys, focusChainEl, focusCard, startRename, closeMenu,
    cardAriaLabel, healthText, announceTransition, now, ensureTimeRefresh,
  };
  const { buildCard, patchCard, patchCardTime, renderChildren } = createOverviewCards({
    ui, intents, cards, callbacks: cardCallbacks,
    currentProjectDirectory: opts.currentProjectDirectory,
  });

  renderEmpty("loading");

  /** Rows of other projects or the filter changed: the open project's rows, the focus and an
   * open rename field stay as they are. */
  function updateGroups(): void {
    if (ui.disposed) return;
    const active = document.activeElement as HTMLElement | null;
    const before = chain();
    const at = active === null ? -1 : before.indexOf(active);
    const home = at < 0 ? null : active!.closest(".agent-group");
    filterOwn();
    groups?.update();
    if (groups !== undefined) renderCounts(lastCounts);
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
    const next = survivorInOrder(before, after, active!, element => element.closest(".agent-group") === home);
    if (next !== undefined) focusChainEl(next);
  }
  const offGroups = opts.groups?.subscribe(updateGroups);
  if (groups !== undefined) updateGroups();

  /** Hide the open project's rows that the filter does not find. */
  function filterOwn(): void {
    const around = groups?.wordsAroundOwn() ?? [];
    ownFound = tokens.length === 0;
    for (const card of ui.pendingCards) {
      const els = cards.get(card.chatId);
      if (els === undefined) continue;
      const kids = card.children ?? [];
      const found = tokens.length === 0 ? "whole" : filterChat(card, kids, [card.directoryLabel, ...around], tokens);
      const onlyThese = found === "whole" ? undefined : found;
      ownFound ||= found !== undefined;
      toggleHidden(els.item, found === undefined);
      els.button.dataset.around = String(onlyThese !== undefined);
      // Which subagents show is then up to the filter, not to the fold.
      if (els.disclosure !== undefined) toggleHidden(els.disclosure, onlyThese !== undefined);
      for (const kid of kids) {
        const row = els.childRows.get(kid.childId);
        if (row !== undefined) toggleHidden(row.item, onlyThese === undefined ? kid.hidden : !onlyThese.has(kid.childId));
      }
    }
  }

  /** The entry itself, not a chat that only stands above what was found. */
  function firstFound(): HTMLElement | undefined {
    return chain().find(element => element.dataset.around !== "true"
      && (element.classList.contains("card-main") || element.classList.contains("child-row-main")));
  }

  function filter(query: string): boolean {
    tokens = filterTokens(query);
    groups?.setFilter(tokens);
    updateGroups();
    const first = tokens.length === 0 ? undefined : firstFound();
    if (first !== undefined && !chain().includes(document.activeElement as HTMLElement)) setRovingFocus(first);
    return tokens.length === 0 || chain().length > 0;
  }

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
    if (selected) parts.push("current chat");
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
      if (els.item.hasAttribute("hidden")) continue;
      out.push(els.button);
      if (els.disclosure !== undefined && !els.disclosure.hasAttribute("hidden")) out.push(els.disclosure);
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
    input.setAttribute("aria-label", COMMAND_COPY["chat.rename"].inputAria({ title: els.title.textContent ?? "" }));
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
    if (counts.needsInput) parts.push(SHARED_TERMS.counts.needsInput({ count: counts.needsInput }));
    if (counts.errors) parts.push(`${counts.errors} errors`);
    if (counts.closing) parts.push(`${counts.closing} closing`);
    if (counts.subagents) parts.push(`${counts.subagents} subagents`);
    setText(countsText, parts.join(" · "));
    toggleHidden(nextInputButton, !(counts.needsInput ?? 0));
  }

  /** The button goes with the last unread mark; the keyboard stays in the pane. */
  function renderMarkRead(offered: boolean): void {
    if (offered) {
      markReadTimer ??= setTimeout(() => toggleHidden(markReadButton, false), MARK_READ_DELAY_MS);
      return;
    }
    clearTimeout(markReadTimer);
    markReadTimer = undefined;
    const focused = document.activeElement === markReadButton;
    toggleHidden(markReadButton, true);
    if (!focused) return;
    status.textContent = "All read";
    const next = chain().find(element => element.getAttribute("tabindex") === "0") ?? chain()[0];
    if (next !== undefined) focusChainEl(next);
  }

  function renderEmpty(mode: "loading" | "empty" | "none", bodyText?: string): void {
    empty.textContent = "";
    if (mode === "loading") {
      empty.textContent = SHARED_TERMS.emptyStates.loadingOpenChats;
      return;
    }
    if (mode === "empty") {
      const title = h("div", "overview-empty-title");
      title.textContent = SHARED_TERMS.emptyStates.noOpenChats;
      const body = h("div", "overview-empty-body");
      // 47-CR: the host-carried empty copy wins; the native literal
      // stays the renderer default when no snapshot carried one.
      body.textContent = bodyText ?? OVERVIEW_EMPTY_BODY;
      const start = h("button", "overview-start") as HTMLButtonElement;
      start.setAttribute("type", "button");
      start.textContent = withEllipsis(COMMAND_COPY["chat.new"].label);
      start.addEventListener("click", () => intents.start());
      empty.append(title, body, start);
    }
  }

  function chatIdOfActiveElement(): string | null {
    const active = document.activeElement;
    if (!active) return null;
    for (const [id, els] of cards) {
      if (els.item.contains(active)) return id;
    }
    return null;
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
      if (els !== undefined) patchCardTime(els, card);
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
        patchCard(els, card, card.chatId === selectedId, {
          isNew,
          confirmation: snapshot.confirmations?.find((c) => c.chatId === card.chatId),
        });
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
            ui.confirmedCards.delete(id);
            // The menu dies with its card; its button cannot take the focus back.
            if (ui.menuOpener === gone.menuButton) ui.openActionMenu?.close(false);
          }
          // dm5: the card's open child confirmation dies with the card.
          if (matchesChildConfirm(ui.childConfirmKey, id)) {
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
          const survivor = survivorInOrder(before, orderIds(), focusedBefore);
          if (survivor !== undefined) focusCard(survivor);
        }
      },
    });

    if (tokens.length > 0) {
      filterOwn();
      groups?.update();
    }

    // Exactly one element in the roving chain owns tabindex=0; a
    // collapse/removal that hides the focused element applies the survivor
    // rule (next in the old chain order, else the preceding).
    const chainAfter = chain();
    if (activeBefore !== null && chainBefore.includes(activeBefore) && !chainAfter.includes(activeBefore)) {
      const survivor = survivorAtIndex(chainBefore, chainAfter, activeBefore);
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

    renderMarkRead(anyUnread(snapshot.cards));
    renderEmpty(snapshot.cards.length === 0 ? "empty" : "none", snapshot.emptyBody);
  }


  function dispose(): void {
    if (ui.localUiOpen) intents.localUi(false); // never leave the host context key stale
    ui.disposed = true;
    clearTimeout(markReadTimer);
    offGroups?.();
    if (timeRefreshStarted && timeRefresh !== undefined) stopInterval(timeRefresh);
    timeRefresh = undefined;
    timeRefreshStarted = false;
    cards.clear();
    root.remove();
  }

  return {
    root, update, filter, dispose,
    focusFirst() {
      const first = firstFound() ?? chain()[0];
      if (first !== undefined) focusChainEl(first);
    },
    activateFirst: () => firstFound()?.click(),
    isRow: element => ui.renamingChatId === null && chain().includes(element),
  };
}
