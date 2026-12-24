// The transient chat cards out of mountChatView: remove-confirm, replacement
// catalog/dismiss, the load overlay and the close-confirm card. They read no
// closure let; state and DOM access come through the port.

import type { HostMessage } from "../wire/protocol.js";
import type { InteractionCapabilities } from "./interactionForms.js";
import type { ChatViewState } from "./chatViewState.js";
import { h } from "./dom.js";
import { El } from "./chatElements.js";

export type ChatCardsPort = {
  readonly root: HTMLElement;
  readonly viewState: ChatViewState;
  readonly capabilities: InteractionCapabilities;
  byId(id: string): HTMLElement | null;
  emit(command: string, extra?: Record<string, unknown>): void;
  composerUpdate(): void;
};

export function createChatCards(port: ChatCardsPort) {
  const { root, viewState, capabilities, byId, emit, composerUpdate } = port;

const LOAD_ESCAPE_HINT = "Esc cancels opening";

/** Pinned removal confirmation card on the welcome view —
 * confirm/cancel emit host-validated intents; never a VS Code modal. */
function renderRemoveConfirmCard(m: { agentName: string; liveChats: number }): void {
  byId("remove-confirm-card")?.remove();
  const app = byId(El.App)!;
  const card = h("div", "consent");
  card.dataset.role = "remove-confirm-card";
  const text = h("div");
  text.textContent = m.liveChats > 0
    ? `Removing ${m.agentName} stops its ${m.liveChats} running chat${m.liveChats === 1 ? "" : "s"}.`
    : `Remove agent ${m.agentName}?`;
  const actions = h("div", "btn-row");
  const confirm = h("button", "btn-secondary");
  confirm.textContent = "Remove agent";
  confirm.addEventListener("click", () => emit("welcome/remove-confirm", { agentName: m.agentName }));
  const cancel = h("button", "btn-secondary");
  cancel.textContent = "Cancel";
  cancel.addEventListener("click", () => emit("welcome/remove-cancel", { agentName: m.agentName }));
  actions.append(confirm, cancel);
  card.append(text, actions);
  app.appendChild(card);
}

function replacementContainer(): HTMLElement {
  byId("replacement")?.remove();
  const container = h("div", "consent");
  container.dataset.role = "replacement";
  const explanation = h("div");
  explanation.textContent = "Composer actions resume after Keep or Cancel selection; you can keep editing your draft.";
  container.appendChild(explanation);
  byId(El.App)!.appendChild(container);
  return container;
}

function renderReplacementCatalog(m: Extract<HostMessage, { t: "replacement/catalog" }>): void {
  if (m.liveChatId !== viewState.session.currentChatId) return;
  viewState.compose.owner = "replacement-selection";
  composerUpdate();
  const container = replacementContainer();
  for (const entry of m.catalog) {
    const agentDefinition = h("button", "btn-secondary");
    agentDefinition.textContent = entry.displayName;
    agentDefinition.addEventListener("click", () => emit("welcome/click", { name: entry.name, chatId: viewState.session.currentChatId }));
    container.appendChild(agentDefinition);
  }
  const cancel = h("button", "btn-secondary");
  cancel.textContent = "Cancel selection";
  cancel.addEventListener("click", () => emit("chat/replacement-dismiss", { chatId: viewState.session.currentChatId }));
  container.appendChild(cancel);
}

function dismissReplacement(m: Extract<HostMessage, { t: "replacement/dismiss" }>): void {
  if (m.liveChatId !== viewState.session.currentChatId || viewState.compose.owner === "active-chat") return;
  byId("replacement")?.remove();
  viewState.session.turnPhase = m.phase;
  viewState.handles.timelineView?.setTurnRunning(m.phase !== "idle");
  viewState.session.cancelling = m.phase === "cancelRequested";
  viewState.session.crashed = !m.ready;
  viewState.session.sessionReady = m.ready === true;
  viewState.compose.owner = "active-chat";
  composerUpdate();
  if (capabilities.presentation === "refreshed") viewState.handles.timelineView?.refreshEmpty();
}

/** The load overlay — host-owned state, rendered as a
 * text-plus-spinner block over the timeline surface. Focus moves to Cancel
 * Load on appearance and back to the composer on lift. */
function renderLoadOverlay(): void {
  byId("load-overlay")?.remove();
  if (!viewState.session.loadOverlay.up) {
    composerUpdate();
    return;
  }
  const overlay = h("div", "load-overlay");
  overlay.dataset.role = "load-overlay";
  overlay.setAttribute("role", "status");
  overlay.setAttribute("aria-live", "polite");
  const spinner = h("span", "load-spinner");
  spinner.textContent = "◐"; // static glyph under prefers-reduced-motion (CSS)
  const title = h("div", "load-title");
  title.textContent = "Loading session…";
  const sub = h("div", "load-sub");
  sub.textContent = viewState.session.loadOverlay.label;
  const hint = h("div", "load-hint");
  hint.textContent = LOAD_ESCAPE_HINT;
  const cancel = h("button", "cancel-load");
  cancel.textContent = "Cancel Load";
  cancel.addEventListener("click", () => emit("chat/cancel-load", { chatId: viewState.session.currentChatId }));
  cancel.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation(); // consumed — never the turn
    emit("chat/cancel-load", { chatId: viewState.session.currentChatId });
  });
  overlay.append(spinner, title, sub, hint, cancel);
  const timeline = byId(El.Timeline);
  const host = (timeline as { parentElement?: HTMLElement } | null)?.parentElement;
  if (timeline && host) host.insertBefore(overlay, timeline);
  else byId(El.App)?.appendChild(overlay);
  cancel.focus();
  composerUpdate();
}

/** Inline chat-scoped Stop/Keep card anchored above the composer —
 * never a VS Code modal. */
function renderCloseConfirm(m: { chatId: string; text?: string }): void {
  root.querySelectorAll(".close-confirm").forEach((el) => el.remove());
  const card = h("div", "consent close-confirm");
  card.dataset.chatId = m.chatId;
  const text = h("div");
  text.textContent = m.text ?? "This chat has a running turn or an unsent draft.";
  const actions = h("div", "btn-row");
  const stopBtn = h("button", "btn-secondary");
  stopBtn.textContent = "Stop & close";
  stopBtn.addEventListener("click", () => { card.remove(); emit("chat/close-stop", { chatId: m.chatId }); });
  const keepBtn = h("button", "btn-secondary");
  keepBtn.textContent = "Keep chat";
  keepBtn.addEventListener("click", () => { card.remove(); emit("chat/close-keep", { chatId: m.chatId }); });
  actions.append(stopBtn, keepBtn);
  card.append(text, actions);
  // No strip to anchor under — the focused chat shows the card in
  // the [data-role='bottom'] interactions slot (never a global modal); other chats'
  // confirmations live on their overview cards.
  if (m.chatId !== viewState.session.currentChatId) return;
  const slot = byId("interaction-slot");
  if (slot) slot.appendChild(card);
  else byId(El.App)?.appendChild(card);
}

  return {
    renderRemoveConfirmCard,
    renderReplacementCatalog,
    dismissReplacement,
    renderLoadOverlay,
    renderCloseConfirm,
  };
}
