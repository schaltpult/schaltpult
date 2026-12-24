// Card and child-row builders of the overview component, split out of
// overviewComponent.ts. The factory takes the component's mutable UI state
// record and the inner functions the builders call; nothing is owned here.
// Shared by both hosts (VS Code overview webview and the browser rail).

import type {
  CardSummary,
  ChildRowSummary,
  OverviewPermittedAction,
  OverviewSnapshot,
} from "../agentOverview/contract.js";
import { PRIMARY_STATE_LABELS } from "../agentOverview/projection.js";
import { backgroundTaskText } from "../presentation/backgroundText.js";
import { queuedBadgeLabel } from "../presentation/queueText.js";
import { createActionMenu, type ActionMenu } from "./actionMenu.js";
import { icon } from "./icons.js";
import { h, setText, toggleHidden } from "./dom.js";
import { reconcileKeyed } from "./reconcile.js";
import type { OverviewIntents } from "./overviewComponent.js";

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
};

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
};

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
  /** Chat whose Stop-and-close approval was sent and not yet settled. */
  confirmStopPending: string | null;
  /** `chatId/childId` of the row with an open cancel confirmation. */
  childConfirmKey: string | null;
  /** Is any overview-local UI (menu/rename/confirm) open? */
  localUiOpen: boolean;
  /** The snapshot currently being applied (menu actions read permitted hints). */
  pendingCards: readonly CardSummary[];
  disposed: boolean;
}

export interface OverviewCardsPort {
  readonly ui: OverviewUiState;
  readonly intents: OverviewIntents;
  readonly cards: Map<string, CardEls>;
  refreshLocalUi(): void;
  walkKeys(e: KeyboardEvent, el: HTMLElement): boolean;
  activationKeys(e: KeyboardEvent, chatId: string, el: HTMLElement): void;
  focusChainEl(el: HTMLElement): void;
  startRename(chatId: string): void;
  closeMenu(): void;
  cardAriaLabel(card: CardSummary, selected: boolean, healthVisible: boolean): string;
  healthText(health: CardSummary["health"]): string;
  /** Browser-only: current project directory for the card's agent line. */
  currentProjectDirectory?: () => string | undefined;
}

export interface OverviewCards {
  buildCard(card: CardSummary, selected: boolean): CardEls;
  renderChildren(els: CardEls, card: CardSummary): void;
}

/** The card's agent line; the browser option omits the project label when the
 * card's directory IS the current project. */
export function cardAgentLineText(
  card: CardSummary,
  currentProjectDirectory?: () => string | undefined,
): string {
  const currentProject = currentProjectDirectory?.()?.trim();
  const sameProject = currentProject !== undefined && currentProject !== "" && card.directoryFull === currentProject;
  return sameProject ? card.agentDisplayName : `${card.agentDisplayName} · ${card.directoryLabel}`;
}

export function createOverviewCards(port: OverviewCardsPort): OverviewCards {
  const {
    ui, intents, cards, refreshLocalUi, walkKeys, activationKeys, focusChainEl, startRename, closeMenu,
    cardAriaLabel, healthText, currentProjectDirectory,
  } = port;

  function buildCard(card: CardSummary, selected: boolean): CardEls {
    const item = h("div", "card");
    item.setAttribute("role", "listitem");
    item.dataset.chatId = card.chatId;
    if (selected) item.classList.add("selected");

    const button = h("button", "card-main") as HTMLButtonElement;
    button.type = "button";
    button.setAttribute("tabindex", "-1");
    button.setAttribute("aria-label", cardAriaLabel(card, selected, !!card.health && !card.health.dismissed));
    const title = h("span", "card-title");
    title.textContent = card.title;
    const agentLine = h("span", "card-agent");
    agentLine.textContent = cardAgentLineText(card, currentProjectDirectory);
    agentLine.title = card.directoryFull; // full path survives the ellipsis
    const unreadDot = h("span", "unread-dot");
    unreadDot.setAttribute("aria-hidden", "true");
    toggleHidden(unreadDot, !card.unread);
    const state = h("span", "card-state");
    state.textContent = PRIMARY_STATE_LABELS[card.primary];
    state.dataset.primary = card.primary;
    const unreadText = h("span", "sr-only");
    unreadText.textContent = card.unread ? "New activity" : "";
    const pinnedText = h("span", "card-pinned");
    pinnedText.textContent = "Pinned";
    toggleHidden(pinnedText, card.pinned !== true);
    const draftText = h("span", "card-draft");
    draftText.textContent = card.draft ? "Draft" : "";
    toggleHidden(draftText, !card.draft);
    const statusRow = h("span", "card-status");
    // The queued badge joins after the [Draft] slot.
    const queuedText = h("span", "card-queued");
    const queuedLabel = queuedBadgeLabel(card.queued ?? 0);
    queuedText.textContent = queuedLabel ?? "";
    toggleHidden(queuedText, queuedLabel === undefined);
    const backgroundText = h("span", "card-background");
    backgroundText.textContent = backgroundTaskText(card.background ?? 0);
    toggleHidden(backgroundText, (card.background ?? 0) === 0);
    statusRow.append(unreadDot, unreadText, state, pinnedText, draftText, queuedText, backgroundText);
    const detail = h("span", "card-detail");
    detail.textContent = card.detail ?? "";
    toggleHidden(detail, !(card.detail ?? ""));
    const health = h("span", "card-health");
    health.textContent = healthText(card.health);
    toggleHidden(health, !card.health);
    const descSummary = h("span", "card-descendant");
    toggleHidden(descSummary, true);
    button.append(title, agentLine, statusRow, detail, descSummary);
    if (ui.appliedSurface !== "browser") {
      // Native mount: byte-identical to the pre-refresh card.
      button.insertBefore(health, descSummary);
    }
    // Activation is an intent; the renderer never speculates selection.
    button.addEventListener("click", () => intents.activate(card.chatId));
    button.addEventListener("keydown", (e) => activationKeys(e, card.chatId, button));

    // The disclosure chevron — a SIBLING of the
    // activation button (never a nested interactive); only when children
    // exist. Whole-card click never toggles.
    let disclosure: HTMLButtonElement | undefined;
    if ((card.children?.length ?? 0) > 0) {
      disclosure = buildDisclosure(card, button);
    }

    const menuButton = h("button", "card-menu") as HTMLButtonElement;
    menuButton.type = "button";
    menuButton.setAttribute("aria-label", `More actions for ${card.title}`);
    menuButton.setAttribute("aria-haspopup", "true");
    menuButton.setAttribute("aria-expanded", "false");
    menuButton.setAttribute("tabindex", "0"); // §14.3: menu follows in the tab sequence
    menuButton.textContent = "⋯";
    menuButton.addEventListener("click", () => openMenu(card.chatId));
    // Head row: the activation control, disclosure, and menu are siblings —
    // never nested interactives.
    const head = h("div", "card-head");
    head.append(button, ...(disclosure !== undefined ? [disclosure] : []), menuButton);
    item.appendChild(head);

    let alert: HTMLElement | undefined;
    let alertDismiss: HTMLButtonElement | undefined;
    if (ui.appliedSurface === "browser") {
      // The activation control is a button, so the warning row (with its own
      // X) is a SIBLING after the head — never a nested interactive.
      alert = h("div", "card-alert");
      alert.dataset.role = "card-health-alert";
      alertDismiss = h("button", "card-alert-dismiss") as HTMLButtonElement;
      alertDismiss.type = "button";
      alertDismiss.textContent = "×";
      alertDismiss.title = "Dismiss inactivity warning";
      alertDismiss.setAttribute("aria-label", `Dismiss inactivity warning for ${card.title}`);
      alertDismiss.addEventListener("click", () => dismissCardHealth(card.chatId));
      alert.append(health, alertDismiss);
      toggleHidden(alert, true);
      item.appendChild(alert);
    }

    const local = h("div", "card-local");
    item.appendChild(local);

    const children = h("div", "card-children");
    item.appendChild(children);
    // The browser mount exposes the rows as a list and lets its
    // disclosures point at this container. Native stays byte-identical.
    let childrenId = "";
    if (ui.appliedSurface === "browser") {
      childrenId = `card-children-${++ui.childrenSeq}`;
      children.id = childrenId;
      children.setAttribute("role", "list");
      if (disclosure !== undefined) disclosure.setAttribute("aria-controls", childrenId);
    }

    return {
      item, head, children, childrenId, button, title, agentLine, statusRow, state, unreadDot, detail, health,
      unreadText, pinnedText, draftText, queuedText, backgroundText, menuButton, disclosure, descSummary, alert, alertDismiss,
      childRows: new Map(), local,
    };
  }

  /** The card-level chevron — toggling posts one overview/toggle-expand
   * per IMMEDIATE child branch (host-owned state; the snapshot is the truth). */
  function buildDisclosure(card: CardSummary, activation: HTMLButtonElement): HTMLButtonElement {
    const disclosure = h("button", "card-disclosure") as HTMLButtonElement;
    disclosure.type = "button";
    disclosure.setAttribute("tabindex", "-1");
    disclosure.setAttribute("aria-label", `Subagents of ${card.title}`);
    disclosure.setAttribute("aria-expanded", "true");
    disclosure.textContent = "⌄";
    const toggleBranches = (): void => {
      const current = ui.pendingCards.find((c) => c.chatId === card.chatId);
      // Only real immediate branches are branch targets — an idle-group
      // row is toggled by its own disclosure, and the host refuses a branch
      // toggle for its `ig:` id.
      const immediate = (current?.children ?? []).filter((r) => r.depth === 1 && r.idleGroup === undefined);
      const visible = immediate.filter((r) => !r.hidden);
      const targets = visible.length > 0 ? visible : immediate.filter((r) => r.hidden);
      for (const row of targets) intents.toggleExpand(card.chatId, row.childId);
    };
    // ArrowRight expands, ArrowLeft collapses — the
    // renderer posts the same toggle intents; the snapshot stays the truth.
    const setBranches = (expand: boolean): void => {
      const current = ui.pendingCards.find((c) => c.chatId === card.chatId);
      const immediate = (current?.children ?? []).filter((r) => r.depth === 1 && r.idleGroup === undefined);
      for (const row of immediate) {
        if (expand ? row.hidden : !row.hidden) intents.toggleExpand(card.chatId, row.childId);
      }
    };
    disclosure.addEventListener("click", toggleBranches);
    disclosure.addEventListener("keydown", (e) => {
      if (ui.renamingChatId !== null) return;
      if (walkKeys(e, disclosure)) return;
      if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
        e.preventDefault();
        setBranches(e.key === "ArrowRight");
        return;
      }
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        toggleBranches();
      }
    });
    void activation; // the chevron is a sibling, never inside the activation control
    return disclosure;
  }

  function childAriaLabel(row: ChildRowSummary): string {
    const parts = [...row.ancestorTitles, row.title];
    if (row.stateLabel !== undefined) parts.push(row.stateLabel);
    if (row.unread) parts.push("new activity");
    if (row.needsInput) parts.push("needs input");
    return parts.join(", ");
  }

  /** Cancel-button factory shared by buildChildRow and the
   * update path — a click only opens the inline confirmation; the
   * destructive intent fires from the confirmation's Cancel button. */
  function buildChildCancel(chatId: string, childId: string): HTMLButtonElement {
    const cancel = h("button", "child-cancel") as HTMLButtonElement;
    cancel.type = "button";
    cancel.textContent = "Cancel current work";
    cancel.addEventListener("click", () => {
      if (ui.disposed) return;
      const row = cards.get(chatId)?.childRows.get(childId);
      if (row === undefined || row.cancel === undefined) return;
      if (ui.childConfirmKey !== null) closeChildConfirm(ui.childConfirmKey);
      ui.childConfirmKey = `${chatId}/${childId}`;
      const btn = row.cancel;
      row.cancel = undefined;
      btn.replaceWith(buildChildConfirm(chatId, childId));
      refreshLocalUi();
    });
    return cancel;
  }

  /** The inline confirmation (§10.4 pattern at child scope). */
  function buildChildConfirm(chatId: string, childId: string): HTMLElement {
    const box = h("div", "child-cancel-confirm");
    const text = h("div", "child-cancel-confirm-text");
    text.textContent = "Cancel current work?";
    const stop = h("button", "child-cancel-confirm-stop") as HTMLButtonElement;
    stop.type = "button";
    stop.textContent = "Cancel";
    stop.addEventListener("click", () => {
      const key = `${chatId}/${childId}`;
      if (ui.childConfirmKey === key) closeChildConfirm(key);
      intents.cancelChild(chatId, childId);
    });
    const keep = h("button", "child-cancel-confirm-keep") as HTMLButtonElement;
    keep.type = "button";
    keep.textContent = "Keep";
    keep.addEventListener("click", () => {
      const key = `${chatId}/${childId}`;
      if (ui.childConfirmKey === key) closeChildConfirm(key);
    });
    box.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        const key = `${chatId}/${childId}`;
        if (ui.childConfirmKey === key) closeChildConfirm(key);
      }
    });
    box.append(text, stop, keep);
    return box;
  }

  /** Closes the confirmation named by `key` and restores the cancel button. */
  function closeChildConfirm(key: string): void {
    const slash = key.indexOf("/");
    const chatId = key.slice(0, slash);
    const childId = key.slice(slash + 1);
    ui.childConfirmKey = null;
    const row = cards.get(chatId)?.childRows.get(childId);
    const box = row?.item.querySelector(".child-cancel-confirm");
    if (box) {
      const btn = buildChildCancel(chatId, childId);
      box.replaceWith(btn);
      if (row) row.cancel = btn;
    }
    refreshLocalUi();
  }

  /** One compact indented row — role=listitem in the SAME
   * list; text/labels arrive precomputed on the wire (never composed here). */
  function buildChildRow(chatId: string, row: ChildRowSummary): ChildRowEls {
    const item = h("div", `child-row indent-${Math.min(row.depth, 3)}${row.errorTag ? " error" : ""}${row.historical ? " historical" : ""}`);
    item.setAttribute("role", "listitem");
    item.dataset.childId = row.childId;
    item.setAttribute("aria-level", String(row.depth + 1));
    // Tooltip + accessible description: the full ancestor path.
    const path = [...row.ancestorTitles, row.title].join(" › ");
    item.title = path;
    item.setAttribute("aria-description", path);

    const button = h("button", "child-row-main") as HTMLButtonElement;
    button.type = "button";
    button.setAttribute("tabindex", "-1");
    button.setAttribute("aria-label", childAriaLabel(row));
    const unreadDot = h("span", "unread-dot");
    unreadDot.setAttribute("aria-hidden", "true");
    toggleHidden(unreadDot, !row.unread);
    const inputDot = h("span", "child-input-dot");
    inputDot.setAttribute("aria-hidden", "true");
    toggleHidden(inputDot, !row.needsInput);
    const title = h("span", "child-title");
    title.textContent = row.title;
    let state: HTMLElement | undefined;
    if (row.stateLabel !== undefined) {
      state = h("span", "child-state");
      state.textContent = row.stateLabel;
      button.append(unreadDot, inputDot, title, state);
    } else {
      button.append(unreadDot, inputDot, title);
    }
    // The group row's main button toggles the group (Enter/Space
    // parity with the chevron); an ordinary child row selects the child.
    // The dispatch reads the pending snapshot so a row that regroups
    // (idleGroup dropped) selects like any child — no stale closure.
    const activateRow = (): void => {
      const k = ui.pendingCards.find((c) => c.chatId === chatId)
        ?.children?.find((r) => r.childId === row.childId);
      if (k?.idleGroup !== undefined) intents.toggleIdleGroup(chatId, row.childId);
      else intents.selectChild(chatId, row.childId);
    };
    button.addEventListener("click", activateRow);
    button.addEventListener("keydown", (e) => {
      if (ui.renamingChatId !== null) return;
      if (walkKeys(e, button)) return;
      // The roving row also owns ArrowRight/ArrowLeft —
      // expand/collapse the focused branch (or the focused idle group) through
      // the one host toggle intent. Nothing is expanded renderer-side.
      if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
        const rows = ui.pendingCards.find((c) => c.chatId === chatId)?.children ?? [];
        const self = rows.find((r) => r.childId === row.childId);
        if (self === undefined) return;
        const expand = e.key === "ArrowRight";
        if (self.idleGroup !== undefined) {
          const grouped = rows.filter((r) => r.idleGroupId === self.idleGroup!.groupId && r.idleGroup === undefined);
          const expanded = grouped.some((g) => !g.hidden);
          if (expand !== expanded) {
            e.preventDefault();
            intents.toggleIdleGroup(chatId, row.childId);
          }
          return;
        }
        const kids = rows.filter((r) => (r.ancestorIds ?? []).slice(-1)[0] === row.childId);
        if (kids.length === 0) return;
        const expanded = kids.some((k) => !k.hidden);
        if (expand !== expanded) {
          e.preventDefault();
          intents.toggleExpand(chatId, row.childId);
        }
        return;
      }
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        activateRow();
      }
    });
    item.append(button);

    let cancel: HTMLButtonElement | undefined;
    if (row.cancelPermitted && ui.appliedSurface !== "browser") {
      // Authorized-only: no cancel button is rendered without the host hint
      // (the aggregate chain still revalidates fresh — hiding is not auth).
      cancel = buildChildCancel(chatId, row.childId);
      item.append(cancel);
    }
    return { item, button, title, state, unreadDot, inputDot, cancel };
  }

  /** The per-parent idle disclosure — a real tree
   * row with its own chevron. The label arrives host-computed (count only)
   * and is carried verbatim; expanded state comes from the snapshot's
   * grouped-row hidden facts, never renderer state. */
  function buildGroupDisclosure(chatId: string, row: ChildRowSummary): HTMLButtonElement {
    const chevron = h("button", "child-row-disclosure") as HTMLButtonElement;
    chevron.type = "button";
    chevron.setAttribute("tabindex", "-1");
    chevron.setAttribute("aria-label", row.idleGroup?.label ?? row.title);
    chevron.setAttribute("aria-expanded", "false");
    const glyph = icon("chevron-right", 16);
    glyph.setAttribute("stroke-width", "1.5"); // matches the Agents pane's chevron
    chevron.append(glyph);
    const toggle = (): void => intents.toggleIdleGroup(chatId, row.childId);
    chevron.addEventListener("click", toggle);
    chevron.addEventListener("keydown", (e) => {
      if (ui.renamingChatId !== null) return;
      if (walkKeys(e, chevron)) return;
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        toggle();
      }
    });
    return chevron;
  }

  /** The X asks the host to dismiss the episode; the snapshot is authoritative.
   * Focus stays on the activation control when the row collapses. */
  function dismissCardHealth(chatId: string): void {
    if (ui.disposed) return;
    const card = ui.pendingCards.find((c) => c.chatId === chatId);
    if (card === undefined || !card.health) return;
    intents.dismissHealth(chatId, card.health.generation, card.health.turnToken);
    const els = cards.get(chatId);
    if (els !== undefined) focusChainEl(els.button);
  }

  function openMenu(chatId: string): void {
    if (ui.disposed) return;
    const els = cards.get(chatId);
    if (!els) return;
    closeMenu();
    const card = ui.pendingCards.find((c) => c.chatId === chatId);
    if (!card) return;
    const permitted: readonly OverviewPermittedAction[] = card.permittedActions;
    const actions: { label: string; run(): void }[] = [];
    if (permitted.includes("rename")) actions.push({ label: "Rename conversation", run: () => startRename(chatId) });
    if (permitted.includes("mark-unread") && !card.unread) {
      actions.push({ label: "Mark as unread", run: () => intents.markUnread(chatId) });
    }
    if (permitted.includes("pin")) {
      const pinned = card.pinned === true;
      actions.push({ label: pinned ? "Unpin conversation" : "Pin conversation to the top", run: () => intents.pin(chatId, !pinned) });
    }
    if (permitted.includes("cancel-turn")) {
      actions.push({ label: "Cancel turn", run: () => intents.cancelTurn(chatId) });
    }
    if (permitted.includes("restart-request")) {
      actions.push({ label: "Restart conversation…", run: () => intents.restartRequest(chatId) });
    }
    if (permitted.includes("stop-and-close")) {
      actions.push({ label: "Stop and close conversation", run: () => intents.closeRequest(chatId) });
    }
    if (permitted.includes("new-with-agent")) {
      actions.push({ label: "New conversation with this agent", run: () => intents.start(chatId) });
    }
    actions.push({ label: "Go to next conversation needing input", run: () => intents.nextInput(chatId) });

    ui.openActionMenu = createActionMenu({
      opener: els.menuButton,
      host: els.item,
      items: actions,
      className: "card-menu-popup",
      itemClassName: "card-menu-item",
      menuFor: chatId,
      canFocus: () => !ui.disposed,
      onClose: () => {
        ui.openActionMenu = null;
        ui.menuOpener = null;
        refreshLocalUi();
      },
    });
    ui.menuOpener = els.menuButton;
    refreshLocalUi();
  }

  /** Keyed in-place patch of the card's child rows — collapsed rows
   * use the hidden attribute, never node removal (identity survives). */
  function renderChildren(els: CardEls, card: CardSummary): void {
    const kids = card.children ?? [];
    // Disclosure existence follows the snapshot (a card may gain children).
    if (kids.length > 0 && els.disclosure === undefined) {
      els.disclosure = buildDisclosure(card, els.button);
      els.head.insertBefore(els.disclosure, els.menuButton);
      // A disclosure that appears after the card was built still names
      // its rows container (browser only).
      if (ui.appliedSurface === "browser") els.disclosure.setAttribute("aria-controls", els.childrenId);
    } else if (kids.length === 0 && els.disclosure !== undefined) {
      els.disclosure.remove();
      els.disclosure = undefined;
    }
    reconcileKeyed<ChildRowEls, ChildRowSummary>({
      container: els.children,
      items: kids,
      key: (k) => k.childId,
      entries: els.childRows,
      build: (k) => buildChildRow(card.chatId, k),
      patch: (row, k, isNew) => {
        if (!isNew) {
          setText(row.title, k.title);
          // Group rows carry no state slot; a row that changes kind gains or
          // drops one without losing its DOM identity.
          if (k.stateLabel !== undefined) {
            if (row.state === undefined) {
              row.state = h("span", "child-state");
              row.button.append(row.state);
            }
            setText(row.state, k.stateLabel);
          } else if (row.state !== undefined) {
            row.state.remove();
            row.state = undefined;
          }
          row.button.setAttribute("aria-label", childAriaLabel(k));
          const path = [...k.ancestorTitles, k.title].join(" › ");
          row.item.title = path;
          row.item.setAttribute("aria-description", path);
          row.item.setAttribute("aria-level", String(k.depth + 1));
          row.item.className = `child-row indent-${Math.min(k.depth, 3)}${k.errorTag ? " error" : ""}${k.historical ? " historical" : ""}`;
          // dm5: cancelPermitted gates BOTH the button and any lingering
          // confirmation; an open confirmation survives an unchanged snapshot.
          const key = `${card.chatId}/${k.childId}`;
          if (k.cancelPermitted && ui.appliedSurface !== "browser") {
            if (row.cancel === undefined && ui.childConfirmKey !== key) {
              row.cancel = buildChildCancel(card.chatId, k.childId);
              const box = row.item.querySelector(".child-cancel-confirm");
              if (box) box.replaceWith(row.cancel); // stale confirm (key cleared elsewhere)
              else row.item.append(row.cancel);
            }
          } else {
            // Browser surface (or a withdrawn grant): no control may survive; an
            // open confirmation for the row goes with it.
            if (row.cancel !== undefined) {
              row.cancel.remove();
              row.cancel = undefined;
            }
            const box = row.item.querySelector(".child-cancel-confirm");
            if (box) {
              box.remove();
              if (ui.childConfirmKey === key) {
                ui.childConfirmKey = null;
                refreshLocalUi();
              }
            }
          }
        }
        // The idle-group row carries the host's group summary — it owns
        // a chevron (aria-expanded from the grouped rows' hidden facts) and
        // posts toggle-idle-group; never select-child, never a cancel button.
        if (k.idleGroup !== undefined) {
          if (row.disclosure === undefined) {
            row.disclosure = buildGroupDisclosure(card.chatId, k);
            row.item.insertBefore(row.disclosure, row.item.firstChild);
            // The group chevron names the container that holds its rows.
            if (ui.appliedSurface === "browser") row.disclosure.setAttribute("aria-controls", els.childrenId);
          } else {
            row.disclosure.setAttribute("aria-label", k.idleGroup.label);
          }
          const grouped = kids.filter((g) => g.idleGroupId === k.idleGroupId
            && g.idleGroup === undefined);
          const expanded = grouped.some((g) => !g.hidden);
          row.disclosure.setAttribute("aria-expanded", expanded ? "true" : "false");
        } else if (row.disclosure !== undefined) {
          // The row left the group shape (regroup): drop the chevron.
          row.disclosure.remove();
          row.disclosure = undefined;
        }
        toggleHidden(row.unreadDot, !k.unread);
        toggleHidden(row.inputDot, !k.needsInput);
        toggleHidden(row.item, k.hidden);
      },
      placement: "reposition-every-row",
      // Wire order is authoritative — a regroup genuinely reorders
      // rows, so reposition EVERY row (new or existing) each pass.
      placeFirst: (row) => els.children.appendChild(row.item),
      placeAfter: (row, previous) => previous.item.after(row.item),
      removeStale: "before-pass",
      onRemove: (stale) => {
        for (const cid of stale) {
          const row = els.childRows.get(cid);
          if (row === undefined) continue;
          // dm5: the child left the snapshot — its open confirmation goes too.
          if (ui.childConfirmKey === `${card.chatId}/${cid}`) {
            ui.childConfirmKey = null;
            refreshLocalUi();
          }
          row.item.remove();
          els.childRows.delete(cid);
        }
        // The chevron's state describes real branches only (the same set
        // its click toggles); an idle-group row has its own disclosure.
        const immediate = kids.filter((r) => r.depth === 1 && r.idleGroup === undefined);
        if (els.disclosure !== undefined) {
          const expanded = immediate.some((r) => !r.hidden);
          els.disclosure.setAttribute("aria-expanded", expanded ? "true" : "false");
          // Sighted cue stays in lockstep with aria-expanded (same block).
          els.disclosure.textContent = expanded ? "⌄" : "›";
        }
      },
    });
    applyChildSelection(els, card.chatId);
  }

  /** The displayed child is exactly the host-committed
   * browser-selection fact — applied on every pass so a moved/unknown/empty
   * selection leaves no stale class or `aria-current` behind. Native does
   * nothing (byte-identical). */
  function applyChildSelection(els: CardEls, chatId: string): void {
    if (ui.appliedSurface !== "browser") return;
    const sel = ui.lastSelection;
    const selectedChildId = sel.t === "child" && sel.chatId === chatId ? sel.childId : null;
    for (const [childId, row] of els.childRows) {
      const on = childId === selectedChildId;
      row.item.classList.toggle("selected", on);
      if (on) row.button.setAttribute("aria-current", "true");
      else row.button.removeAttribute("aria-current");
    }
  }

  return { buildCard, renderChildren };
}
