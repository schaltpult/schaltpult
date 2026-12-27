// Q-8: the three recovery cards out of chatMount.ts. The moved bodies are the
// pre-split text; the mount-scope state they read and write is the shared
// `ctx.viewState` record (N-2), the rest are services of the mount.

import type { EmitCommand } from "../wire/clientCommands.js";
import type { ChatViewState } from "./chatViewState.js";
import { h } from "./dom.js";
import { recoveryChoices, recoveryConsequences, recoveryCopy, RESTART_DETAIL, restartCopy, STALLED_DETAIL, STALLED_RESTART_DETAIL, stalledCopy } from "../presentation/recoveryCopy.js";

/** What the recovery cards read from the mount. */
export type RecoveryCardsCtx = {
  viewState: ChatViewState;
  byId(id: string): HTMLElement | null;
  readonly emit: EmitCommand;
  composerUpdate(): void;
  focusComposerOrNew(): void;
  focusRestartOpener(): void;
  dismissStalled(refocus: boolean): void;
};

export type RecoveryCards = {
  renderRecoveryCard(): void;
  renderRestartCard(): void;
  renderStalledCard(): void;
};

export function createRecoveryCards(ctx: RecoveryCardsCtx): RecoveryCards {
function renderRecoveryCard(): void {
  const existing = ctx.byId("recovery-card");
  existing?.remove();
  const active = ctx.viewState.recovery.recoveryCard !== null && ctx.viewState.recovery.recoveryCard.chatId === ctx.viewState.session.currentChatId && ctx.viewState.recovery.recoveryCard.kind !== "none";
  if (!active || ctx.viewState.recovery.recoveryCard === null) {
    ctx.composerUpdate();
    // A removed card changes geometry with no scroll event or burst.
    if (existing) ctx.viewState.handles.timelineView?.refreshViewport();
    return;
  }
  const card = h("div");
  card.dataset.role = "recovery-card";
  const msg = h("div", "msg");
  msg.textContent = recoveryCopy(ctx.viewState.recovery.recoveryCard);
  card.appendChild(msg);
  const consequences = recoveryConsequences(ctx.viewState.recovery.recoveryCard);
  if (consequences.length > 0) {
    const block = h("div", "recovery-consequences");
    for (const sentence of consequences) {
      const line = h("div", "recovery-consequence");
      line.textContent = sentence;
      block.appendChild(line);
    }
    card.appendChild(block);
  }
  const detail = h("div", "detail");
  detail.textContent = `${ctx.viewState.recovery.recoveryCard.agentDisplayName || ctx.viewState.recovery.recoveryCard.agentName} — ${ctx.viewState.recovery.recoveryCard.cwd}`;
  detail.title = ctx.viewState.recovery.recoveryCard.cwd; // full folder path beyond the label
  card.appendChild(detail);
  const actions = h("div", "btn-row");
  for (const choice of recoveryChoices(ctx.viewState.recovery.recoveryCard)) {
    const button = h("button", choice.primary === true ? "btn-primary" : "btn-secondary");
    button.textContent = choice.label;
    button.addEventListener("click", () => {
      if (choice.command === "recovery/new-session-cancel") ctx.viewState.recovery.recoveryFocusPending = "dismiss";
      ctx.emit(choice.command, { chatId: ctx.viewState.session.currentChatId });
    });
    actions.appendChild(button);
  }
  card.appendChild(actions);
  ctx.byId("timeline")?.appendChild(card);
  ctx.viewState.handles.timelineView?.refreshViewport(); // Card growth precedes any scroll
  if (ctx.viewState.recovery.recoveryFocusPending !== undefined) {
    // The armed confirmation focuses its primary once; a
    // dismissal returns focus to the card's non-confirm Start button.
    const target = ctx.viewState.recovery.recoveryFocusPending === "confirm"
      ? card.querySelector<HTMLElement>(".btn-primary")
      : actions.querySelector<HTMLElement>(".btn-secondary:last-of-type");
    ctx.viewState.recovery.recoveryFocusPending = undefined;
    target?.focus();
  }
  ctx.composerUpdate();
}

// --- Explicit Restart confirmation ---------------------------
//
// The standing offer lives on the stalled warning and the agent overview;
// the timeline hosts ONLY the host-armed confirmation lease. It names the
// agent/cwd; Escape dismisses it without cancelling anything else.

const focusedButtonOf = (card: HTMLElement | null | undefined): number =>
  card == null ? -1 : [...card.querySelectorAll("button")].findIndex(button => button === document.activeElement);

function renderRestartCard(): void {
  const existing = ctx.byId("restart-card");
  const focusedButton = focusedButtonOf(existing);
  // A focused control that this render removes falls to the composer.
  if (existing != null && document.activeElement != null && existing.contains(document.activeElement)) ctx.viewState.recovery.restartFallbackFocus = true;
  existing?.remove();
  const recoveryOwns =
    ctx.viewState.recovery.recoveryCard !== null && ctx.viewState.recovery.recoveryCard.chatId === ctx.viewState.session.currentChatId && ctx.viewState.recovery.recoveryCard.kind !== "none";
  const active =
    ctx.viewState.recovery.restartState !== null &&
    ctx.viewState.recovery.restartState.chatId === ctx.viewState.session.currentChatId &&
    (ctx.viewState.session.turnPhase === "running" || ctx.viewState.session.turnPhase === "cancelRequested") &&
    !recoveryOwns;
  if (!active || ctx.viewState.recovery.restartState === null) {
    const fallback = ctx.viewState.recovery.restartFallbackFocus;
    ctx.viewState.recovery.restartFallbackFocus = false;
    ctx.viewState.recovery.restartFocusPending = false;
    ctx.composerUpdate();
    if (existing) ctx.viewState.handles.timelineView?.refreshViewport();
    if (fallback) ctx.focusComposerOrNew();
    return;
  }
  const card = h("div", "consent");
  card.dataset.role = "restart-card";
  const msg = h("div", "msg");
  msg.textContent = restartCopy(ctx.viewState.recovery.restartState);
  card.appendChild(msg);
  const detail = h("div", "detail");
  detail.textContent = RESTART_DETAIL;
  card.appendChild(detail);
  const actions = h("div", "btn-row");
  const now = h("button", "btn-primary");
  now.textContent = "Restart now";
  now.addEventListener("click", () => ctx.emit("recovery/restart-confirm", { chatId: ctx.viewState.session.currentChatId }));
  const keep = h("button", "btn-secondary");
  keep.textContent = "Keep waiting";
  keep.addEventListener("click", () => {
    ctx.emit("recovery/restart-cancel", { chatId: ctx.viewState.session.currentChatId });
    ctx.focusRestartOpener(); // §7.2: opener when actionable, else composer
  });
  actions.append(now, keep);
  card.appendChild(actions);
  // Escape dismisses the CONFIRMATION only (a no-effect cancel) and never
  // bubbles into the composer's turn cancellation.
  card.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      ctx.emit("recovery/restart-cancel", { chatId: ctx.viewState.session.currentChatId });
      ctx.focusRestartOpener(); // restoration — never a turn cancellation
    }
  });
  ctx.byId("timeline")?.appendChild(card);
  ctx.viewState.handles.timelineView?.refreshViewport(); // Card growth precedes any scroll
  if (ctx.viewState.recovery.restartFocusPending) {
    ctx.viewState.recovery.restartFocusPending = false;
    now.focus();
  } else {
    // A turn update draws the card again under the user's hands.
    [now, keep][focusedButton]?.focus();
  }
  ctx.viewState.recovery.restartFallbackFocus = false;
  ctx.composerUpdate();
}

function renderStalledCard(): void {
  const existing = ctx.byId("stalled-card");
  const focusedButton = focusedButtonOf(existing);
  existing?.remove();
  const recoveryOwns =
    ctx.viewState.recovery.recoveryCard !== null && ctx.viewState.recovery.recoveryCard.chatId === ctx.viewState.session.currentChatId && ctx.viewState.recovery.recoveryCard.kind !== "none";
  const active =
    ctx.viewState.recovery.stalledHealth !== null &&
    ctx.viewState.recovery.stalledHealth.chatId === ctx.viewState.session.currentChatId &&
    (ctx.viewState.session.turnPhase === "running" || ctx.viewState.session.turnPhase === "cancelRequested") &&
    !recoveryOwns &&
    !ctx.viewState.recovery.stalledHealth.dismissed;
  if (!active || ctx.viewState.recovery.stalledHealth === null) {
    ctx.composerUpdate();
    if (existing) ctx.viewState.handles.timelineView?.refreshViewport();
    return;
  }
  const card = h("div", "consent");
  card.dataset.role = "stalled-card";
  const msg = h("div", "msg");
  msg.textContent = stalledCopy(ctx.viewState.recovery.stalledHealth);
  card.appendChild(msg);
  const detail = h("div", "detail stalled-inactivity-detail");
  detail.textContent = STALLED_DETAIL;
  card.appendChild(detail);
  const restartDetail = h("div", "detail stalled-restart-detail");
  restartDetail.textContent = STALLED_RESTART_DETAIL;
  card.appendChild(restartDetail);
  const actions = h("div", "btn-row");
  const cancel = h("button", "btn-secondary");
  cancel.textContent = "Cancel turn";
  cancel.addEventListener("click", () => ctx.emit("chat/cancel-turn", { chatId: ctx.viewState.session.currentChatId, ...(ctx.viewState.session.turnIdentity !== null ? { generation: ctx.viewState.session.turnIdentity.generation, turnToken: ctx.viewState.session.turnIdentity.turnToken } : {}) }));
  const restart = h("button", "btn-secondary");
  restart.classList.add("stalled-restart");
  restart.textContent = "Restart…";
  restart.addEventListener("click", () => ctx.emit("recovery/restart-request", { chatId: ctx.viewState.session.currentChatId }));
  const settings = h("button", "btn-secondary");
  settings.type = "button";
  settings.textContent = "Warning settings";
  settings.setAttribute("aria-label", "Inactivity warning settings");
  settings.title = "Open the inactivity warning setting";
  settings.addEventListener("click", () => ctx.emit("chat/open-inactivity-settings", { chatId: ctx.viewState.session.currentChatId }));
  actions.append(cancel, restart, settings);
  card.appendChild(actions);
  // The host owns the dismissal; the click hides optimistically and
  // the authoritative frame corrects it.
  const dismiss = h("button", "stalled-dismiss") as HTMLButtonElement;
  dismiss.type = "button";
  dismiss.textContent = "×";
  dismiss.title = "Dismiss inactivity warning";
  dismiss.setAttribute("aria-label", "Dismiss inactivity warning");
  dismiss.addEventListener("click", () => ctx.dismissStalled(true));
  card.appendChild(dismiss);
  ctx.byId("timeline")?.appendChild(card);
  ctx.viewState.handles.timelineView?.refreshViewport(); // Card growth precedes any scroll
  // A turn update draws the card again under the user's hands.
  [cancel, restart, settings, dismiss][focusedButton]?.focus();
  ctx.composerUpdate();
}

return { renderRecoveryCard, renderRestartCard, renderStalledCard };
}
