// The shell-owned `Failed to send` surface as a
// standalone view. It renders host rows, the per-row full detail, the inline
// Replace/Append/Cancel conflict and the inline discard confirmation.
//
// Privacy: the item id and the recovery id live only in this module's
// closures. The DOM carries the chat id and the host sequence, never an id that
// could be replayed from another tab. Text is rendered through `textContent`
// only, so host text and reasons are never parsed as markup.

import { formatSize } from "../util/format.js";
import { h } from "../webview/dom.js";
import { BYTES_UNAVAILABLE_SENTENCE } from "./uploadCopy.js";

export type FailedWorkOutcome = "failed" | "uncertain";

export type FailedWorkAttachment = {
  readonly id: string;
  readonly name: string;
  readonly kind: string;
  readonly size?: number;
};

/** The wire-safe row projection (no action, project or agent identity). */
export type FailedWorkRow = {
  itemId: string;
  sequence: number;
  text: string;
  attachments: readonly FailedWorkAttachment[];
  outcome: FailedWorkOutcome;
  reason?: string;
  /** True only when a held byte handle cannot be handed back. */
  bytesUnavailable?: true;
};

export type RecoverTarget = {
  chatId: string;
  itemId: string;
  recoveryId: string;
  resolution?: "replace" | "append";
  expectedRevision?: number;
};

export type DiscardTarget = { chatId: string; itemId: string; recoveryId: string };

/** V9 (D6c): an explicit resend of one uncertain row. */
export type RetryTarget = { chatId: string; itemId: string; recoveryId: string };

/** The one answer a host sends for an accepted recovery or discard. */
export type FailedWorkOutcomeFrame =
  | {
      kind: "recovered";
      itemId: string;
      recoveryId?: string;
      destination?: "draft" | "retained";
      resolution?: "direct" | "replace" | "append";
    }
  | { kind: "discarded"; itemId: string; recoveryId?: string }
  | { kind: "retried"; itemId: string; recoveryId?: string }
  | { kind: "pending"; itemId: string; recoveryId?: string }
  | {
      kind: "conflict";
      itemId: string;
      recoveryId?: string;
      destination?: "draft" | "retained";
      destinationRevision?: number;
    }
  | { kind: "failed"; itemId: string; reason: string; recoveryId?: string }
  | { kind: "refused"; itemId: string; reason: string; recoveryId?: string }
  | { kind: "unknown"; itemId: string; recoveryId?: string };

export type FailedWorkViewOptions = {
  section: HTMLElement;
  list: HTMLElement;
  overflow: HTMLElement;
  status: HTMLElement;
  /** Mints one recovery id per activation; retries reuse it. */
  mintId: () => string;
  isLive: () => boolean;
  onRecover(target: RecoverTarget): void;
  onDiscard(target: DiscardTarget): void;
  /** V9: present only when the host offers Retry for this chat. */
  onRetry?(target: RetryTarget): void;
  /** Registers the inline decision with the composition root's Escape stack. */
  registerEscape?(handler: () => boolean): () => void;
  focusFallback(): HTMLElement | null;
};

export type RenderOptions = {
  announceInsertedItemId?: string;
  insertedOutcome?: FailedWorkOutcome;
  /** V9 (D6c): host gate — a live, established v2 connection for this chat. */
  retry?: boolean;
};

export type PendingRecovery = { itemId: string; recoveryId: string };

export type FailedWorkView = {
  render(chatId: string, rows: readonly FailedWorkRow[], options?: RenderOptions): void;
  applyOutcome(outcome: FailedWorkOutcomeFrame): void;
  openConflict(itemId: string, variant: "draft" | "retained", destinationRevision?: number): void;
  /** Re-apply the live-connection gate without touching rows or focus. */
  refreshGating(): void;
  recoveryNotConfirmed(itemId: string): void;
  /** V9: a failed retry keeps the row and names the new reason once. */
  retryFailed(itemId: string, reason: string): void;
  pendingRecoveries(): PendingRecovery[];
  announce(text: string): void;
  clear(): void;
};

// --- UI-SPEC §13 copy, declared once --------------------------------------

/** §13 #14. */
const OUTCOME_FAILED = "Not delivered";
/** §13 #15. */
const OUTCOME_UNCERTAIN = "Delivery uncertain";
/** §13 #16. */
const MEANING_FAILED = "The agent did not run this message.";
/** §13 #17. */
const MEANING_UNCERTAIN = "The agent may have run this message. It was not sent again.";
/** §13 #19. */
const PREVIEW_ONE_ATTACHMENT = "1 attachment";
/** §13 #20. */
const PREVIEW_NO_TEXT = "No message text";
/** §13 #21/#22. */
const DETAIL_SHOW = "Show full message";
const DETAIL_HIDE = "Hide full message";
/** §13 #24. */
const RECOVER_LABEL = "Recover";
/** V9 §13 (D6c): resend an uncertain message with its stored key. */
const RETRY_LABEL = "Retry";
/** §13 #27. */
const DISCARD_LABEL = "Discard";
/** §13 #30. */
const DISCARD_PROMPT = "Discard this message? It cannot be recovered.";
/** §13 #33/#34. */
const CONFLICT_HEADING_DRAFT = "This tab already has a draft";
const CONFLICT_HEADING_RETAINED = "This tab already has retained unsent work";
/** §13 #35. */
const CONFLICT_BODY = "Choose how to recover the failed message.";
/** §13 #37-#39. */
const CONFLICT_REPLACE = "Replace";
const CONFLICT_APPEND = "Append";
const CONFLICT_CANCEL = "Cancel";
/** §13 #40-#43. */
export const RECOVERED_DRAFT = "Recovered the failed message into this tab's draft. It is not sent.";
export const RECOVERED_RETAINED = "Recovered the failed message into this tab's retained unsent work. It is not sent.";
export const REPLACED_DRAFT = "Replaced this tab's draft with the failed message. It is not sent.";
export const APPENDED_DRAFT = "Appended the failed message to this tab's draft. It is not sent.";
/** §13 #44. */
const RECOVERY_NOT_CONFIRMED = "Recovery was not confirmed. The failed message is still listed.";
/** V9: a successful retry consumed the row. */
export const RETRIED_SENTENCE = "Sent the failed message again.";
/** §13 #48. */
export const DISCARDED_SENTENCE = "Discarded the failed message.";
/** §13 #50. */
const DISCARD_CANCELLED = "Discard cancelled. The failed message is still listed.";
/** §13 #53/#54. */
const INSERTED_FAILED = "A message failed to send. It is under Failed to send.";
const INSERTED_UNCERTAIN = "A message's delivery is uncertain. It is under Failed to send.";

/** §13 #45, with the host's inert reason before the final period. */
export function couldntRecover(reason: string): string {
  return `Couldn't recover this message: ${reason}. It is still listed.`;
}

/** §13 #49. */
export function couldntDiscard(reason: string): string {
  return `Couldn't discard this message: ${reason}. It is still listed.`;
}

/** V9: a failed retry keeps the row with the new reason. */
export function couldntRetry(reason: string): string {
  return `Couldn't send this message again: ${reason}. It is still listed.`;
}

/** §13 #47: the conflict's own cancellation, never the discard sentence. */
function conflictCancelled(variant: "draft" | "retained"): string {
  const destination = variant === "retained" ? "retained unsent work" : "draft";
  return `Recovery cancelled. The failed message and this tab's ${destination} were not changed.`;
}

/** §13 #36. */
function conflictOpened(variant: "draft" | "retained"): string {
  return `${variant === "retained" ? CONFLICT_HEADING_RETAINED : CONFLICT_HEADING_DRAFT}. Choose Replace, Append or Cancel.`;
}

/** §13 #37-#39: the accessible names, stopped-work variant substituted. */
function conflictNames(variant: "draft" | "retained"): {
  replace: string;
  append: string;
  cancel: string;
} {
  const destination = variant === "retained" ? "retained unsent work" : "draft";
  return {
    replace: `Replace this tab's ${destination} with the failed message`,
    append: `Append the failed message to this tab's ${destination}`,
    cancel: "Cancel recovery and keep both",
  };
}

// --- row state -------------------------------------------------------------

type Mode = "actions" | "conflict" | "confirm";

type RowState = {
  chatId: string;
  row: FailedWorkRow;
  item: HTMLElement;
  outcome: HTMLElement;
  preview: HTMLElement;
  actions: HTMLElement;
  detail: HTMLButtonElement;
  recover: HTMLButtonElement;
  discard: HTMLButtonElement;
  /** V9: created lazily — v1 rows and definite failures never carry it. */
  retry?: HTMLButtonElement;
  detailBody: HTMLElement;
  conflict: HTMLElement;
  confirm: HTMLElement;
  expanded: boolean;
  busy: boolean;
  mode: Mode;
  recoveryId?: string;
  releaseEscape?: () => void;
  variant?: "draft" | "retained";
  destinationRevision?: number;
  /** True once an intent left this view, so the whole answer can be re-looked up. */
  emitted: boolean;
  conflictHeading: HTMLElement;
  replace: HTMLButtonElement;
  append: HTMLButtonElement;
  cancel: HTMLButtonElement;
  confirmPrompt: HTMLElement;
  confirmDiscard: HTMLButtonElement;
  confirmKeep: HTMLButtonElement;
};

function button(cls: string, label: string): HTMLButtonElement {
  const node = h("button", cls);
  node.type = "button";
  node.textContent = label;
  return node;
}

function previewOf(row: FailedWorkRow): string {
  if (row.text !== "") return row.text.split(/\r?\n/, 1)[0] ?? "";
  if (row.attachments.length > 0) {
    return row.attachments.length === 1 ? PREVIEW_ONE_ATTACHMENT : `${row.attachments.length} attachments`;
  }
  return PREVIEW_NO_TEXT;
}

function activeElement(): HTMLElement | null {
  if (typeof document === "undefined") return null;
  return (document.activeElement as HTMLElement | null) ?? null;
}

export function createFailedWorkView(opts: FailedWorkViewOptions): FailedWorkView {
  const states = new Map<string, RowState>();
  /** DOM order, always equal to the host's row order. */
  let order: string[] = [];
  let currentChatId: string | undefined;
  /** V9 (D6c): the host's Retry gate for the rendered chat. */
  let retryAllowed = false;
  let detailSeq = 0;
  let groupSeq = 0;

  const live = (): boolean => {
    try {
      return opts.isLive();
    } catch {
      return false;
    }
  };

  function announce(text: string): void {
    opts.status.textContent = text;
  }

  /** Inert controls carry `aria-disabled` plus a capture-time refusal; the
   * native `disabled` property is never set on a focusable control. */
  function setInert(node: HTMLElement, inert: boolean): void {
    if (inert) node.setAttribute("aria-disabled", "true");
    else node.removeAttribute("aria-disabled");
  }

  function applyInert(st: RowState): void {
    const gate = !live() || st.busy;
    setInert(st.recover, gate || st.mode !== "actions");
    if (st.retry !== undefined) setInert(st.retry, gate || st.mode !== "actions");
    setInert(st.discard, gate || st.mode !== "actions");
    for (const node of [st.replace, st.append] as HTMLElement[]) setInert(node, gate || st.mode !== "conflict");
    // A commit is not cancellable, but Cancel stays local until then.
    setInert(st.cancel, st.busy || st.mode !== "conflict");
    for (const node of [st.confirmDiscard, st.confirmKeep] as HTMLElement[]) setInert(node, gate || st.mode !== "confirm");
  }

  function setBusy(st: RowState, busy: boolean): void {
    st.busy = busy;
    if (busy) {
      st.item.setAttribute("aria-busy", "true");
      st.item.setAttribute("aria-disabled", "true");
    } else {
      st.item.removeAttribute("aria-busy");
      st.item.removeAttribute("aria-disabled");
    }
    applyInert(st);
  }

  // --- detail --------------------------------------------------------------

  function buildDetail(st: RowState): void {
    const body = st.detailBody;
    body.replaceChildren();
    const row = st.row;
    if (row.text !== "") {
      const text = h("div", "failed-work-text");
      text.textContent = row.text;
      body.append(text);
    }
    if (row.attachments.length > 0) {
      const list = h("ul", "failed-work-attachments");
      list.setAttribute("role", "list");
      for (const attachment of row.attachments) {
        const line = h("li");
        const size = attachment.size !== undefined ? `, ${formatSize(attachment.size)}` : "";
        line.textContent = `${attachment.name} (${attachment.kind}${size})`;
        list.append(line);
      }
      if (row.bytesUnavailable === true) {
        const unavailable = h("li", "failed-work-bytes-unavailable");
        unavailable.textContent = BYTES_UNAVAILABLE_SENTENCE;
        list.append(unavailable);
      }
      body.append(list);
    }
    if (row.reason !== undefined) {
      const reason = h("p", "failed-work-reason");
      reason.textContent = `Reason: ${row.reason}`;
      body.append(reason);
    }
    const meaning = h("p", "failed-work-meaning");
    meaning.textContent = row.outcome === "uncertain" ? MEANING_UNCERTAIN : MEANING_FAILED;
    body.append(meaning);
  }

  function applyExpanded(st: RowState): void {
    st.detailBody.hidden = !st.expanded;
    st.detail.setAttribute("aria-expanded", String(st.expanded));
    st.detail.textContent = st.expanded ? DETAIL_HIDE : DETAIL_SHOW;
  }

  // --- row DOM -------------------------------------------------------------

  function createRow(chatId: string, input: FailedWorkRow): RowState {
    const item = h("li", "failed-work-row");
    item.dataset.chatId = chatId;

    const summary = h("div", "failed-work-summary");
    const outcome = h("span", "failed-work-outcome");
    const preview = h("span", "failed-work-preview");
    summary.append(outcome, preview);

    const actions = h("div", "failed-work-actions");
    const detail = button("failed-work-detail", DETAIL_SHOW);
    const recover = button("failed-work-recover", RECOVER_LABEL);
    const discard = button("failed-work-discard", DISCARD_LABEL);
    actions.append(detail, recover, discard);

    const detailBody = h("div", "failed-work-detail-body");
    detailBody.id = `failed-work-detail-${++detailSeq}`;
    detailBody.hidden = true;
    detail.setAttribute("aria-controls", detailBody.id);
    detail.setAttribute("aria-expanded", "false");

    const conflict = h("div", "failed-work-conflict");
    conflict.setAttribute("role", "group");
    conflict.hidden = true;

    const confirm = h("div", "failed-work-confirm");
    confirm.setAttribute("role", "group");
    confirm.hidden = true;

    item.append(summary, actions, detailBody, conflict, confirm);

    detail.addEventListener("click", () => {
      // Local view state, no command, no host call.
      st.expanded = !st.expanded;
      applyExpanded(st);
      const index = order.indexOf(st.row.itemId);
      if (index >= 0) updateNames(st, index + 1, order.length);
    });
    recover.addEventListener("click", () => recoverRow(st));
    discard.addEventListener("click", () => requestDiscard(st));

    const st: RowState = {
      chatId,
      row: input,
      item,
      outcome,
      preview,
      actions,
      detail,
      recover,
      discard,
      detailBody,
      conflict,
      confirm,
      expanded: false,
      busy: false,
      mode: "actions",
      emitted: false,
      conflictHeading: h("p", "failed-work-conflict-heading"),
      replace: button("failed-work-replace", CONFLICT_REPLACE),
      append: button("failed-work-append", CONFLICT_APPEND),
      cancel: button("failed-work-cancel", CONFLICT_CANCEL),
      confirmPrompt: h("p", "failed-work-confirm-prompt"),
      confirmDiscard: button("failed-work-discard", DISCARD_LABEL),
      confirmKeep: button("failed-work-keep", "Keep"),
    };
    buildConflict(st);
    buildConfirm(st);
    return st;
  }

  function buildConflict(st: RowState): void {
    const group = st.conflict;
    group.id = `failed-work-conflict-${++groupSeq}`;
    st.conflictHeading.id = `${group.id}-heading`;
    group.setAttribute("aria-labelledby", st.conflictHeading.id);
    const body = h("p", "failed-work-conflict-body");
    body.textContent = CONFLICT_BODY;
    const actions = h("div", "failed-work-conflict-actions");
    actions.append(st.replace, st.append, st.cancel);
    group.append(st.conflictHeading, body, actions);
    st.replace.addEventListener("click", () => chooseResolution(st, "replace"));
    st.append.addEventListener("click", () => chooseResolution(st, "append"));
    st.cancel.addEventListener("click", () => cancelConflict(st));
  }

  function buildConfirm(st: RowState): void {
    const group = st.confirm;
    group.id = `failed-work-confirm-${++groupSeq}`;
    st.confirmPrompt.id = `${group.id}-prompt`;
    group.setAttribute("aria-labelledby", st.confirmPrompt.id);
    st.confirmPrompt.textContent = DISCARD_PROMPT;
    const actions = h("div", "failed-work-confirm-actions");
    actions.append(st.confirmDiscard, st.confirmKeep);
    group.append(st.confirmPrompt, actions);
    st.confirmDiscard.addEventListener("click", () => doDiscard(st));
    st.confirmKeep.addEventListener("click", () => cancelConfirm(st));
  }

  function patchRow(st: RowState, input: FailedWorkRow): void {
    st.row = input;
    st.item.dataset.sequence = String(input.sequence);
    st.item.dataset.outcome = input.outcome;
    st.outcome.dataset.outcome = input.outcome;
    st.outcome.textContent = input.outcome === "uncertain" ? OUTCOME_UNCERTAIN : OUTCOME_FAILED;
    st.preview.textContent = previewOf(input);
    buildDetail(st);
    applyExpanded(st);
    ensureRetry(st);
    applyInert(st);
  }

  /** V9 (D6c): the host says this chat can retry and this row is uncertain.
   * Definite failures and v1 chats never grow the button (INV-A DOM). */
  function ensureRetry(st: RowState): void {
    const offered = retryAllowed && st.row.outcome === "uncertain" && opts.onRetry !== undefined;
    if (!offered) {
      if (st.retry !== undefined) {
        st.retry.remove();
        st.retry = undefined;
      }
      return;
    }
    if (st.retry !== undefined) return;
    const retry = button("failed-work-retry", RETRY_LABEL);
    retry.addEventListener("click", () => retryRow(st));
    st.actions.insertBefore(retry, st.discard);
    st.retry = retry;
  }

  // --- ordering and the section -------------------------------------------

  function updateNames(st: RowState, index: number, total: number): void {
    const ordinal = total > 1;
    st.detail.textContent = st.expanded ? DETAIL_HIDE : DETAIL_SHOW;
    if (ordinal) st.detail.setAttribute("aria-label", `${st.detail.textContent} ${index} of ${total}`);
    else st.detail.removeAttribute("aria-label");
    st.recover.setAttribute("aria-label", ordinal ? `Recover failed message ${index} of ${total}` : "Recover failed message");
    st.retry?.setAttribute("aria-label", ordinal ? `Retry failed message ${index} of ${total}` : "Retry failed message");
    st.discard.setAttribute("aria-label", ordinal ? `Discard failed message ${index} of ${total}` : "Discard failed message");
  }

  function syncSection(): void {
    opts.section.dataset.count = String(order.length);
    opts.section.hidden = order.length === 0;
    order.forEach((itemId, index) => {
      const st = states.get(itemId);
      if (st !== undefined) updateNames(st, index + 1, order.length);
    });
    // Measured, never count-derived, so it is right at both breakpoints.
    const overflowing = opts.list.scrollHeight > opts.list.clientHeight;
    opts.section.dataset.overflow = String(overflowing);
    opts.overflow.hidden = !overflowing;
  }

  function focusNeighbour(index: number): void {
    const target = order[index] ?? order[index - 1];
    const st = target !== undefined ? states.get(target) : undefined;
    if (st !== undefined) st.recover.focus();
    else opts.focusFallback()?.focus();
  }

  function releaseEscape(st: RowState): void {
    st.releaseEscape?.();
    st.releaseEscape = undefined;
  }

  function dropRow(st: RowState, moveFocus: boolean): void {
    const index = order.indexOf(st.row.itemId);
    releaseEscape(st);
    const focused = st.item.contains(activeElement());
    st.item.remove();
    states.delete(st.row.itemId);
    if (index >= 0) order.splice(index, 1);
    if (moveFocus || focused) focusNeighbour(Math.max(index, 0));
    syncSection();
  }

  // --- actions -------------------------------------------------------------

  function recoverRow(st: RowState): void {
    if (!live() || st.busy || st.mode !== "actions") return;
    st.recoveryId = opts.mintId();
    st.emitted = true;
    setBusy(st, true);
    opts.onRecover({ chatId: st.chatId, itemId: st.row.itemId, recoveryId: st.recoveryId });
  }

  function requestDiscard(st: RowState): void {
    if (!live() || st.busy || st.mode !== "actions") return;
    openConfirm(st);
  }

  /** V9 (D6c): single-winner like Recover — the row stays busy until the
   * host answers, and only an accepted send drops it. */
  function retryRow(st: RowState): void {
    if (!live() || st.busy || st.mode !== "actions" || opts.onRetry === undefined) return;
    st.recoveryId = opts.mintId();
    st.emitted = true;
    setBusy(st, true);
    opts.onRetry({ chatId: st.chatId, itemId: st.row.itemId, recoveryId: st.recoveryId });
  }

  // --- the two inline decisions -------------------------------------------

  function registerEscape(st: RowState): void {
    releaseEscape(st);
    st.releaseEscape = opts.registerEscape?.(() => {
      // Consumed while a decision is open; a commit in flight is
      // not cancellable, so Escape consumes and changes nothing.
      if (st.busy) return true;
      if (st.mode === "conflict") cancelConflict(st);
      else if (st.mode === "confirm") cancelConfirm(st);
      return true;
    });
  }

  function openConflictState(st: RowState, variant: "draft" | "retained", destinationRevision?: number): void {
    // Only one conflict is open at a time; the other closes silently.
    for (const other of states.values()) {
      if (other !== st && other.mode === "conflict") closeConflict(other, false);
    }
    st.mode = "conflict";
    st.variant = variant;
    st.destinationRevision = destinationRevision;
    if (st.recoveryId === undefined) {
      st.recoveryId = opts.mintId();
      st.emitted = true;
    }
    if (st.conflict.id === "") buildConflict(st);
    st.conflictHeading.textContent = variant === "retained" ? CONFLICT_HEADING_RETAINED : CONFLICT_HEADING_DRAFT;
    const names = conflictNames(variant);
    st.replace.setAttribute("aria-label", names.replace);
    st.append.setAttribute("aria-label", names.append);
    st.cancel.setAttribute("aria-label", names.cancel);
    st.confirm.hidden = true;
    st.actions.hidden = true;
    st.conflict.hidden = false;
    setBusy(st, false);
    registerEscape(st);
    applyInert(st);
    st.replace.focus();
    announce(conflictOpened(variant));
  }

  function closeConflict(st: RowState, announceCancel: boolean): void {
    st.conflict.hidden = true;
    st.mode = "actions";
    st.actions.hidden = false;
    st.replace.removeAttribute("aria-busy");
    st.append.removeAttribute("aria-busy");
    releaseEscape(st);
    setBusy(st, false);
    if (announceCancel) {
      st.recover.focus();
      announce(conflictCancelled(st.variant ?? "draft"));
    }
  }

  function cancelConflict(st: RowState): void {
    if (st.busy) return;
    closeConflict(st, true);
  }

  function chooseResolution(st: RowState, resolution: "replace" | "append"): void {
    if (!live() || st.busy || st.mode !== "conflict" || st.recoveryId === undefined) return;
    const chosen = resolution === "replace" ? st.replace : st.append;
    st.emitted = true;
    setBusy(st, true);
    chosen.setAttribute("aria-busy", "true");
    opts.onRecover({
      chatId: st.chatId,
      itemId: st.row.itemId,
      recoveryId: st.recoveryId,
      resolution,
      ...(st.destinationRevision !== undefined ? { expectedRevision: st.destinationRevision } : {}),
    });
  }

  function openConfirm(st: RowState): void {
    st.mode = "confirm";
    st.actions.hidden = true;
    const index = order.indexOf(st.row.itemId);
    const ordinal = `${index + 1} of ${order.length}`;
    st.confirmDiscard.setAttribute("aria-label", `Confirm discard of failed message ${ordinal}`);
    st.confirmKeep.setAttribute("aria-label", `Keep failed message ${ordinal}`);
    if (st.confirm.id === "") buildConfirm(st);
    st.confirm.hidden = false;
    registerEscape(st);
    applyInert(st);
    st.confirmKeep.focus();
  }

  function closeConfirm(st: RowState): void {
    st.confirm.hidden = true;
    st.mode = "actions";
    st.actions.hidden = false;
    st.confirmDiscard.removeAttribute("aria-busy");
    releaseEscape(st);
    setBusy(st, false);
  }

  function cancelConfirm(st: RowState): void {
    if (st.busy) return;
    closeConfirm(st);
    st.discard.focus();
    announce(DISCARD_CANCELLED);
  }

  /** Keep the row, clear busy and return focus to the decision's first choice. */
  function recoverFailed(st: RowState): void {
    setBusy(st, false);
    if (st.mode === "conflict") {
      st.replace.removeAttribute("aria-busy");
      st.append.removeAttribute("aria-busy");
      st.replace.focus();
    } else {
      st.recover.focus();
    }
  }

  function doDiscard(st: RowState): void {
    if (!live() || st.busy || st.mode !== "confirm") return;
    st.recoveryId = opts.mintId();
    st.emitted = true;
    setBusy(st, true);
    st.confirmDiscard.setAttribute("aria-busy", "true");
    opts.onDiscard({ chatId: st.chatId, itemId: st.row.itemId, recoveryId: st.recoveryId });
  }

  return {
    render(chatId, rows, options) {
      if (chatId !== currentChatId) {
        for (const st of [...states.values()]) dropRow(st, false);
        currentChatId = chatId;
      }
      retryAllowed = options?.retry === true;
      const seen = new Set<string>();
      for (const input of rows) {
        seen.add(input.itemId);
        let st = states.get(input.itemId);
        if (st === undefined) {
          st = createRow(chatId, input);
          states.set(input.itemId, st);
          patchRow(st, input);
        } else {
          patchRow(st, input);
        }
        st.chatId = chatId;
      }
      for (const [itemId, st] of [...states]) {
        if (!seen.has(itemId)) dropRow(st, false);
      }
      order = rows.map((input) => input.itemId);
      order.forEach((itemId, index) => {
        const st = states.get(itemId);
        if (st === undefined) return;
        if (opts.list.children[index] !== st.item) opts.list.insertBefore(st.item, opts.list.children[index] ?? null);
      });
      syncSection();
      if (options?.announceInsertedItemId !== undefined && states.has(options.announceInsertedItemId)) {
        announce(options.insertedOutcome === "uncertain" ? INSERTED_UNCERTAIN : INSERTED_FAILED);
      }
    },

    applyOutcome(outcome) {
      const st = states.get(outcome.itemId);
      if (st === undefined) return;
      switch (outcome.kind) {
        case "recovered": {
          const text = outcome.destination === "retained"
            ? RECOVERED_RETAINED
            : outcome.resolution === "replace"
              ? REPLACED_DRAFT
              : outcome.resolution === "append"
                ? APPENDED_DRAFT
                : RECOVERED_DRAFT;
          dropRow(st, false);
          announce(text);
          return;
        }
        case "discarded":
          dropRow(st, true);
          announce(DISCARDED_SENTENCE);
          return;
        case "retried":
          dropRow(st, false);
          announce(RETRIED_SENTENCE);
          return;
        case "pending":
          setBusy(st, false);
          return;
        case "conflict":
          openConflictState(st, outcome.destination === "retained" ? "retained" : "draft", outcome.destinationRevision);
          return;
        case "failed":
          if (st.mode === "confirm") {
            closeConfirm(st);
            st.discard.focus();
            announce(couldntDiscard(outcome.reason));
            return;
          }
          recoverFailed(st);
          announce(outcome.reason === "bytes-unavailable" ? BYTES_UNAVAILABLE_SENTENCE : couldntRecover(outcome.reason));
          return;
        case "refused":
          // The composition root maps the refusal reason to its own sentence.
          if (st.mode === "confirm") {
            closeConfirm(st);
            st.discard.focus();
            return;
          }
          recoverFailed(st);
          return;
        case "unknown":
          // A live round trip answered `unknown`: the host no longer holds the
          // item (another tab consumed it, or the store was reset), so the row
          // is stale. Drop it without claiming this tab recovered anything.
          if (st.mode === "confirm") closeConfirm(st);
          dropRow(st, false);
          return;
      }
    },

    openConflict(itemId, variant, destinationRevision) {
      const st = states.get(itemId);
      if (st === undefined) return;
      openConflictState(st, variant, destinationRevision);
    },

    /** Re-apply the connection gate after it changed;
     * rows, labels and expanded detail stay visible and focusable. */
    refreshGating() {
      for (const st of states.values()) applyInert(st);
    },

    recoveryNotConfirmed(itemId) {
      const st = states.get(itemId);
      if (st === undefined) return;
      setBusy(st, false);
      announce(RECOVERY_NOT_CONFIRMED);
    },

    retryFailed(itemId, reason) {
      const st = states.get(itemId);
      if (st === undefined) return;
      setBusy(st, false);
      announce(couldntRetry(reason));
    },

    pendingRecoveries() {
      const pending: PendingRecovery[] = [];
      for (const st of states.values()) {
        if (st.emitted && st.recoveryId !== undefined) pending.push({ itemId: st.row.itemId, recoveryId: st.recoveryId });
      }
      return pending;
    },

    announce(text) {
      announce(text);
    },

    clear() {
      for (const st of [...states.values()]) dropRow(st, false);
      currentChatId = undefined;
      order = [];
      syncSection();
    },
  };
}
