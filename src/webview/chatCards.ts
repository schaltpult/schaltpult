// The transient chat cards out of mountChatView: remove-confirm,
// the load overlay and the close-confirm card. They read no
// closure let; state and DOM access come through the port.

import type { EmitCommand } from "../wire/clientCommands.js";
import type { ChatViewState } from "./chatViewState.js";
import { h } from "./dom.js";
import { El } from "./chatElements.js";
import { AGENT_MANAGEMENT_COPY, REMOVE_AGENT_LABEL, removalConfirmText } from "../presentation/agentManagement.js";
import { COMMAND_COPY } from "../presentation/commandCopy.js";

type ChatCardsPort = {
  readonly root: HTMLElement;
  readonly viewState: ChatViewState;
  byId(id: string): HTMLElement | null;
  readonly emit: EmitCommand;
  composerUpdate(): void;
};

export function createChatCards(port: ChatCardsPort) {
  const { root, viewState, byId, emit, composerUpdate } = port;

const LOAD_ESCAPE_HINT = "Esc cancels opening";

/** Pinned removal confirmation card on the welcome view —
 * confirm/cancel emit host-validated intents; never a VS Code modal. */
function renderRemoveConfirmCard(m: { agentName: string; liveChats: number }): void {
  byId("remove-confirm-card")?.remove();
  const app = byId(El.App)!;
  const card = h("div", "consent");
  card.dataset.role = "remove-confirm-card";
  const text = h("div");
  text.textContent = removalConfirmText(m.agentName, m.liveChats);
  const actions = h("div", "btn-row");
  const confirm = h("button", "btn-secondary");
  confirm.textContent = REMOVE_AGENT_LABEL;
  confirm.addEventListener("click", () => emit("welcome/remove-confirm", { agentName: m.agentName }));
  const cancel = h("button", "btn-secondary");
  cancel.textContent = AGENT_MANAGEMENT_COPY.cancel;
  cancel.addEventListener("click", () => emit("welcome/remove-cancel", { agentName: m.agentName }));
  actions.append(confirm, cancel);
  card.append(text, actions);
  app.appendChild(card);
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
  title.dataset.role = "load-title";
  title.textContent = COMMAND_COPY["load.cancel"].progress;
  const sub = h("div", "load-sub");
  sub.dataset.role = "load-sub";
  sub.textContent = viewState.session.loadOverlay.label;
  const hint = h("div", "load-hint");
  hint.textContent = LOAD_ESCAPE_HINT;
  const cancel = h("button", "cancel-load");
  cancel.dataset.role = "cancel-load";
  cancel.textContent = COMMAND_COPY["load.cancel"].label;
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
  text.textContent = m.text ?? COMMAND_COPY["chat.stopAndClose"].closeReason;
  const actions = h("div", "btn-row");
  const stopBtn = h("button", "btn-secondary");
  stopBtn.textContent = COMMAND_COPY["chat.stopAndClose"].confirm;
  stopBtn.addEventListener("click", () => { card.remove(); emit("chat/close-stop", { chatId: m.chatId }); });
  const keepBtn = h("button", "btn-secondary");
  keepBtn.textContent = COMMAND_COPY["chat.stopAndClose"].cancel;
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
    renderLoadOverlay,
    renderCloseConfirm,
  };
}
