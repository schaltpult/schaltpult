// Card and child-row builders of the overview component, split out of
// overviewComponent.ts. The factory takes the component's mutable UI state
// record and its callbacks; nothing is owned here.
// Shared by both hosts (VS Code overview webview and the browser rail).

import type {
  CardConfirmation,
  CardSummary,
  ChildRowSummary,
} from "../agentOverview/contract.js";
import { cardActions, type CardActionId } from "../agentOverview/cardActions.js";
import { cardFolderLabel, PRIMARY_STATE_LABELS } from "../agentOverview/projection.js";
import { backgroundRunningText, backgroundTaskText, queuedLossText } from "../presentation/backgroundText.js";
import { COMMAND_COPY, SHARED_TERMS } from "../presentation/commandCopy.js";
import { queuedBadgeLabel } from "../presentation/queueText.js";
import { relativeTime } from "../util/format.js";
import { createActionMenu } from "./actionMenu.js";
import { icon } from "./icons.js";
import { h, setText, toggleHidden } from "./dom.js";
import { reconcileKeyed } from "./reconcile.js";
import {
  childConfirmKey,
  matchesChildConfirm,
  type CardEls,
  type ChildConfirmKey,
  type ChildRowEls,
  type OverviewCardsPort,
} from "./overviewTypes.js";

export type { CardEls, ChildRowEls, OverviewCardsPort, OverviewUiState } from "./overviewTypes.js";

export interface CardPatchContext {
  readonly isNew: boolean;
  readonly confirmation?: CardConfirmation;
}

export interface OverviewCards {
  buildCard(card: CardSummary, selected: boolean): CardEls;
  patchCard(els: CardEls, card: CardSummary, selected: boolean, ctx: CardPatchContext): void;
  patchCardTime(els: CardEls, card: CardSummary): void;
  renderChildren(els: CardEls, card: CardSummary): void;
  renderConfirmation(els: CardEls, card: CardSummary, conf: CardConfirmation | undefined): void;
}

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

/** The card's agent line; the browser option omits the project label when the
 * card's directory IS the current project. */
export function cardAgentLineText(
  card: CardSummary,
  currentProjectDirectory?: () => string | undefined,
): string {
  const folder = cardFolderLabel(card, currentProjectDirectory?.());
  return folder === undefined ? card.agentDisplayName : `${card.agentDisplayName} · ${folder}`;
}

export function createOverviewCards(port: OverviewCardsPort): OverviewCards {
  const { ui, intents, cards, callbacks, currentProjectDirectory } = port;
  const {
    refreshLocalUi, walkKeys, activationKeys, focusChainEl, focusCard, startRename, closeMenu,
    cardAriaLabel, healthText, announceTransition, now, ensureTimeRefresh,
  } = callbacks;

  function buildCard(card: CardSummary, selected: boolean): CardEls {
    const item = h("div", "card");
    item.setAttribute("role", "listitem");
    item.dataset.role = "running-card";
    item.dataset.chatId = card.chatId;
    item.dataset.selected = selected ? "true" : "false";
    if (selected) item.classList.add("selected");

    const button = h("button", "card-main") as HTMLButtonElement;
    button.dataset.role = "card-main";
    button.type = "button";
    button.setAttribute("tabindex", "-1");
    button.setAttribute("aria-label", cardAriaLabel(card, selected, !!card.health && !card.health.dismissed));
    const title = h("span", "card-title");
    title.dataset.role = "card-title";
    title.textContent = card.title;
    const agentLine = h("span", "card-agent");
    agentLine.dataset.role = "card-agent";
    agentLine.textContent = cardAgentLineText(card, currentProjectDirectory);
    agentLine.title = card.directoryFull; // full path survives the ellipsis
    const unreadDot = h("span", "unread-dot");
    unreadDot.dataset.role = "unread-dot";
    unreadDot.setAttribute("aria-hidden", "true");
    toggleHidden(unreadDot, !card.unread);
    const state = h("span", "card-state");
    state.dataset.role = "card-state";
    state.textContent = PRIMARY_STATE_LABELS[card.primary];
    state.dataset.primary = card.primary;
    const unreadText = h("span", "sr-only");
    unreadText.textContent = card.unread ? "New activity" : "";
    const pinnedText = h("span", "card-pinned");
    pinnedText.dataset.role = "card-pinned";
    pinnedText.textContent = "Pinned";
    toggleHidden(pinnedText, card.pinned !== true);
    const draftText = h("span", "card-draft");
    draftText.dataset.role = "card-draft";
    draftText.textContent = card.draft ? "Draft" : "";
    toggleHidden(draftText, !card.draft);
    const statusRow = h("span", "card-status");
    statusRow.dataset.role = "card-status";
    // The queued badge joins after the [Draft] slot.
    const queuedText = h("span", "card-queued");
    queuedText.dataset.role = "card-queued";
    const queuedLabel = queuedBadgeLabel(card.queued ?? 0);
    queuedText.textContent = queuedLabel ?? "";
    toggleHidden(queuedText, queuedLabel === undefined);
    const backgroundText = h("span", "card-background");
    backgroundText.dataset.role = "card-background";
    backgroundText.textContent = backgroundTaskText(card.background ?? 0);
    toggleHidden(backgroundText, (card.background ?? 0) === 0);
    statusRow.append(unreadDot, unreadText, state, pinnedText, draftText, queuedText, backgroundText);
    const detail = h("span", "card-detail");
    detail.dataset.role = "card-detail";
    detail.textContent = card.detail ?? "";
    toggleHidden(detail, !(card.detail ?? ""));
    const health = h("span", "card-health");
    health.dataset.role = "card-health";
    health.textContent = healthText(card.health);
    toggleHidden(health, !card.health);
    const descSummary = h("span", "card-descendant");
    descSummary.dataset.role = "card-descendant";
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
    menuButton.dataset.role = "card-menu";
    menuButton.type = "button";
    menuButton.setAttribute("aria-label", SHARED_TERMS.moreActionsFor({ title: card.title }));
    menuButton.setAttribute("aria-haspopup", "true");
    menuButton.setAttribute("aria-expanded", "false");
    menuButton.setAttribute("tabindex", "0"); // §14.3: menu follows in the tab sequence
    menuButton.textContent = "⋯";
    menuButton.addEventListener("click", (event) => {
      event.stopPropagation(); // the click that opens the menu is not one outside it
      openMenu(card.chatId);
    });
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
      alertDismiss.title = COMMAND_COPY["recovery.dismissInactivityWarning"].label;
      alertDismiss.setAttribute("aria-label", COMMAND_COPY["recovery.dismissInactivityWarning"].forTitle({ title: card.title }));
      alertDismiss.addEventListener("click", () => dismissCardHealth(card.chatId));
      alert.append(health, alertDismiss);
      toggleHidden(alert, true);
      item.appendChild(alert);
    }

    const local = h("div", "card-local");
    item.appendChild(local);

    const children = h("div", "card-children");
    children.dataset.role = "card-children";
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

  function applyHealth(els: CardEls, card: CardSummary): void {
    const visible = !!card.health && !card.health.dismissed;
    setText(els.health, healthText(card.health));
    toggleHidden(els.health, !visible);
    if (els.alert !== undefined) toggleHidden(els.alert, !visible);
  }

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

  function patchCard(els: CardEls, card: CardSummary, selected: boolean, ctx: CardPatchContext): void {
    if (!ctx.isNew) {
      const prevPrimary = els.state.dataset.primary as CardSummary["primary"] | undefined;
      announceTransition(card, prevPrimary);
      setText(els.title, card.title);
      setText(els.agentLine, cardAgentLineText(card, currentProjectDirectory));
      els.agentLine.title = card.directoryFull;
      setText(els.state, PRIMARY_STATE_LABELS[card.primary]);
      els.state.dataset.primary = card.primary;
      els.menuButton.setAttribute("aria-label", SHARED_TERMS.moreActionsFor({ title: card.title }));
      els.alertDismiss?.setAttribute("aria-label", COMMAND_COPY["recovery.dismissInactivityWarning"].forTitle({ title: card.title }));
      els.item.classList.toggle("selected", selected);
      els.item.dataset.selected = selected ? "true" : "false";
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
    renderConfirmation(els, card, ctx.confirmation);
  }

  function renderConfirmation(els: CardEls, card: CardSummary, conf: CardConfirmation | undefined): void {
    // Conversation-scoped, inside the affected card only. An unchanged question
    // stays as it is, with the focus.
    const content = conf === undefined ? undefined
      : JSON.stringify([
        card.chatId, card.title, card.agentDisplayName, conf.hasDraft,
        conf.background ?? 0, conf.queued ?? 0, conf.queueNext ?? 0,
      ]);
    // Prefer the host's question number; older snapshots fall back to content.
    const identity = conf === undefined ? undefined
      : conf.question !== undefined ? `question:${conf.question}` : `content:${content}`;
    const pending = ui.confirmStopPending?.chatId === card.chatId ? ui.confirmStopPending : null;
    // A settled question (confirmation gone) or a changed one needs a fresh approval.
    if (pending !== null && pending.identity !== identity) ui.confirmStopPending = null;
    const approved = identity !== undefined
      && ui.confirmStopPending?.chatId === card.chatId
      && ui.confirmStopPending.identity === identity;
    const drawn = conf === undefined ? undefined
      : JSON.stringify([content, identity, approved]);
    if (drawn !== undefined && els.localDrawn === drawn) return;
    els.localDrawn = drawn;
    const focusedButton = Array.from(els.local.querySelectorAll("button")).findIndex(button => button === document.activeElement);
    els.local.textContent = "";
    if (!conf) {
      ui.confirmedCards.delete(card.chatId);
      // Focus returns to the card only when it was inside the removed confirmation.
      if (focusedButton >= 0 && !ui.disposed) focusCard(card.chatId);
      refreshLocalUi();
      return;
    }
    ui.confirmedCards.add(card.chatId);
    const box = h("div", "card-confirm");
    const text = h("div", "card-confirm-text");
    const running = backgroundRunningText(conf.background ?? 0);
    const queued = queuedLossText(conf.queued ?? 0, conf.queueNext ?? 0);
    const question = COMMAND_COPY["chat.stopAndClose"].questionWithAgent({ title: card.title, agent: card.agentDisplayName });
    text.textContent = (conf.hasDraft
      ? `${question} The unsent draft will be lost.`
      : `${question} The agent process will be terminated.`)
      + (queued !== undefined ? ` ${queued}` : "")
      + (running !== undefined ? ` ${running}.` : "");
    const stop = h("button", "card-confirm-stop") as HTMLButtonElement;
    stop.dataset.role = "card-confirm-stop";
    stop.type = "button";
    stop.textContent = COMMAND_COPY["chat.stopAndClose"].confirm;
    // Once approval was sent, repeat destructive clicks stay disabled
    // for the same question; a renewed question is usable again.
    stop.disabled = approved;
    stop.addEventListener("click", () => {
      ui.confirmStopPending = { chatId: card.chatId, identity: identity! };
      intents.closeConfirm(card.chatId);
    });
    const keep = h("button", "card-confirm-keep") as HTMLButtonElement;
    keep.type = "button";
    keep.textContent = COMMAND_COPY["chat.stopAndClose"].cancel;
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

  /** The card-level chevron — toggling posts one overview/toggle-expand
   * per IMMEDIATE child branch (host-owned state; the snapshot is the truth). */
  function buildDisclosure(card: CardSummary, activation: HTMLButtonElement): HTMLButtonElement {
    const disclosure = h("button", "card-disclosure") as HTMLButtonElement;
    disclosure.dataset.role = "card-disclosure";
    disclosure.type = "button";
    disclosure.setAttribute("tabindex", "-1");
    disclosure.setAttribute("aria-label", SHARED_TERMS.subagentsOf({ title: card.title }));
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
    if (row.needsInput) parts.push(SHARED_TERMS.needsInput);
    return parts.join(", ");
  }

  /** Cancel-button factory shared by buildChildRow and the
   * update path — a click only opens the inline confirmation; the
   * destructive intent fires from the confirmation's Cancel button. */
  function buildChildCancel(chatId: string, childId: string): HTMLButtonElement {
    const cancel = h("button", "child-cancel") as HTMLButtonElement;
    cancel.dataset.role = "child-cancel";
    cancel.type = "button";
    cancel.textContent = COMMAND_COPY["child.stop"].label;
    cancel.addEventListener("click", () => {
      if (ui.disposed) return;
      const row = cards.get(chatId)?.childRows.get(childId);
      if (row === undefined || row.cancel === undefined) return;
      if (ui.childConfirmKey !== null) closeChildConfirm(ui.childConfirmKey);
      ui.childConfirmKey = childConfirmKey(chatId, childId);
      const btn = row.cancel;
      row.cancel = undefined;
      const box = buildChildConfirm(chatId, childId);
      btn.replaceWith(box);
      row.confirmBox = box;
      refreshLocalUi();
    });
    return cancel;
  }

  /** The inline confirmation (§10.4 pattern at child scope). */
  function buildChildConfirm(chatId: string, childId: string): HTMLElement {
    const box = h("div", "child-cancel-confirm");
    box.dataset.role = "child-cancel-confirm";
    const text = h("div", "child-cancel-confirm-text");
    text.dataset.role = "child-cancel-confirm-text";
    text.textContent = COMMAND_COPY["child.stop"].question;
    const stop = h("button", "child-cancel-confirm-stop") as HTMLButtonElement;
    stop.dataset.role = "child-cancel-confirm-stop";
    stop.type = "button";
    stop.textContent = COMMAND_COPY["child.stop"].confirm;
    stop.addEventListener("click", () => {
      if (matchesChildConfirm(ui.childConfirmKey, chatId, childId)) closeChildConfirm(childConfirmKey(chatId, childId));
      intents.cancelChild(chatId, childId);
    });
    const keep = h("button", "child-cancel-confirm-keep") as HTMLButtonElement;
    keep.dataset.role = "child-cancel-confirm-keep";
    keep.type = "button";
    keep.textContent = COMMAND_COPY["child.stop"].cancel;
    keep.addEventListener("click", () => {
      if (matchesChildConfirm(ui.childConfirmKey, chatId, childId)) closeChildConfirm(childConfirmKey(chatId, childId));
    });
    box.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (matchesChildConfirm(ui.childConfirmKey, chatId, childId)) closeChildConfirm(childConfirmKey(chatId, childId));
      }
    });
    box.append(text, stop, keep);
    return box;
  }

  /** Closes the confirmation named by `key` and restores the cancel button. */
  function closeChildConfirm(key: ChildConfirmKey): void {
    ui.childConfirmKey = null;
    const row = cards.get(key.chatId)?.childRows.get(key.childId);
    const box = row?.confirmBox;
    if (box !== undefined) {
      const btn = buildChildCancel(key.chatId, key.childId);
      box.replaceWith(btn);
      if (row !== undefined) {
        row.cancel = btn;
        row.confirmBox = undefined;
      }
    }
    refreshLocalUi();
  }

  /** One compact indented row — role=listitem in the SAME
   * list; text/labels arrive precomputed on the wire (never composed here). */
  function buildChildRow(chatId: string, row: ChildRowSummary): ChildRowEls {
    const item = h("div", `child-row indent-${Math.min(row.depth, 3)}${row.errorTag ? " error" : ""}${row.historical ? " historical" : ""}`);
    item.setAttribute("role", "listitem");
    item.dataset.role = "child-row";
    item.dataset.childId = row.childId;
    item.dataset.depth = String(row.depth);
    if (row.errorTag) item.dataset.error = "true";
    if (row.historical) item.dataset.historical = "true";
    item.setAttribute("aria-level", String(row.depth + 1));
    // Tooltip + accessible description: the full ancestor path.
    const path = [...row.ancestorTitles, row.title].join(" › ");
    item.title = path;
    item.setAttribute("aria-description", path);

    const button = h("button", "child-row-main") as HTMLButtonElement;
    button.dataset.role = "child-row-main";
    button.type = "button";
    button.setAttribute("tabindex", "-1");
    button.setAttribute("aria-label", childAriaLabel(row));
    const unreadDot = h("span", "unread-dot");
    unreadDot.dataset.role = "unread-dot";
    unreadDot.setAttribute("aria-hidden", "true");
    toggleHidden(unreadDot, !row.unread);
    const inputDot = h("span", "child-input-dot");
    inputDot.dataset.role = "child-input-dot";
    inputDot.setAttribute("aria-hidden", "true");
    toggleHidden(inputDot, !row.needsInput);
    const title = h("span", "child-title");
    title.dataset.role = "child-title";
    title.textContent = row.title;
    let state: HTMLElement | undefined;
    if (row.stateLabel !== undefined) {
      state = h("span", "child-state");
      state.dataset.role = "child-state";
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
    chevron.dataset.role = "child-row-disclosure";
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
    const runs: Readonly<Record<CardActionId, () => void>> = {
      rename: () => startRename(chatId),
      "mark-unread": () => intents.markUnread(chatId),
      pin: () => intents.pin(chatId, card.pinned !== true),
      "cancel-turn": () => intents.cancelTurn(chatId),
      "restart-request": () => intents.restartRequest(chatId),
      "stop-and-close": () => intents.closeRequest(chatId),
      "new-with-agent": () => intents.start(chatId),
      "next-input": () => intents.nextInput(chatId),
    };
    const actions = cardActions(card).map(({ id, label }) => ({ label, run: runs[id] }));

    ui.openActionMenu = createActionMenu({
      opener: els.menuButton,
      host: els.item,
      items: actions,
      className: "card-menu-popup",
      itemClassName: "card-menu-item",
      menuFor: chatId,
      outsideClickHost: document.body,
      restoreFocusOnOutsideClick: false, // the click chose where to go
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
              row.state.dataset.role = "child-state";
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
          row.item.dataset.depth = String(k.depth);
          if (k.errorTag) row.item.dataset.error = "true";
          else delete row.item.dataset.error;
          if (k.historical) row.item.dataset.historical = "true";
          else delete row.item.dataset.historical;
          row.item.className = `child-row indent-${Math.min(k.depth, 3)}${k.errorTag ? " error" : ""}${k.historical ? " historical" : ""}`;
          // dm5: cancelPermitted gates BOTH the button and any lingering
          // confirmation; an open confirmation survives an unchanged snapshot.
          if (k.cancelPermitted && ui.appliedSurface !== "browser") {
            if (row.cancel === undefined && !matchesChildConfirm(ui.childConfirmKey, card.chatId, k.childId)) {
              row.cancel = buildChildCancel(card.chatId, k.childId);
              if (row.confirmBox !== undefined && row.item.contains(row.confirmBox)) {
                row.confirmBox.replaceWith(row.cancel); // stale confirm (key cleared elsewhere)
              } else {
                row.item.append(row.cancel);
              }
              row.confirmBox = undefined;
            }
          } else {
            // Browser surface (or a withdrawn grant): no control may survive; an
            // open confirmation for the row goes with it.
            if (row.cancel !== undefined) {
              row.cancel.remove();
              row.cancel = undefined;
            }
            if (row.confirmBox !== undefined) {
              const attached = row.item.contains(row.confirmBox);
              row.confirmBox.remove();
              row.confirmBox = undefined;
              if (attached && matchesChildConfirm(ui.childConfirmKey, card.chatId, k.childId)) {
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
      element: (row) => row.item,
      removeStale: "before-pass",
      onRemove: (stale) => {
        for (const cid of stale) {
          const row = els.childRows.get(cid);
          if (row === undefined) continue;
          // dm5: the child left the snapshot — its open confirmation goes too.
          if (matchesChildConfirm(ui.childConfirmKey, card.chatId, cid)) {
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
      row.item.dataset.selected = on ? "true" : "false";
      if (on) row.button.setAttribute("aria-current", "true");
      else row.button.removeAttribute("aria-current");
    }
  }

  return { buildCard, patchCard, patchCardTime: applyCardTime, renderChildren, renderConfirmation };
}
