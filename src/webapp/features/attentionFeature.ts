// 8F2: the attention button and the interaction-authority state out of
// main.ts. The moved bodies are the pre-split text; only module-scope reads
// became `ctx.*`. No module-scope mutable state.

import type { ClientCommand } from "../../wire/clientCommands.js";
import { icon } from "../../webview/icons.js";
import type { ShellController } from "../shell.js";
import type { ShellNavigation } from "../../client/navigation.js";
import { noteAnswerAuthority, pendingAnswerCount, type PendingAuthority } from "../../client/answerAuthority.js";
import type { ViewSessionState } from "../../client/viewSessionState.js";
/** The title of the page the server sends. */
export const PAGE_TITLE = "Schaltpult";

/** Reassigned shell state is read through functions so the call site sees the
 * live value. `pendingAuthority` is the one shell-owned map: the interactions
 * frame writes it; main reads one chat's record through `authorityFor`. */
export type AttentionFeatureCtx = {
  readonly shell: ShellController;
  readonly pendingAuthority: Map<string, PendingAuthority>;
  readonly session: Pick<ViewSessionState, "selection" | "awaitingNextInput" | "currentChatId">;
  postToHost(message: ClientCommand): void;
  navigation: Pick<ShellNavigation, "release">;
  /** Chats and subagents that wait: in the open project, and in the others. */
  waiting?(): { readonly own: number; readonly elsewhere: number };
  /** Go to one in another project; false: the host picks one here. */
  nextElsewhere?(): boolean;
};

export type AttentionFeature = {
  mount(): void;
  render(): void;
  /** The interactions frame: update the authority facts, then capture whether
   * focus sat inside the controls before the renderer replaces them. */
  noteFrame(message: Record<string, unknown>): () => void;
  takeFocusAfterOtherAnswer(chatId: string): boolean;
  authorityFor(chatId: string): PendingAuthority | undefined;
  noteOwnAnswer(message: Record<string, unknown>): void;
  focusLosingAnswerTarget(): void;
  /** The removed card left focus nowhere; false when the user moved it. */
  focusIsStranded(): boolean;
};

export function createAttentionFeature(ctx: AttentionFeatureCtx): AttentionFeature {
  const shell = ctx.shell;

  /** Chats this tab posted an answer for and whose settlement
   * has not yet reached an interactions frame. */
  const ownAnswerPending = new Set<string>();
  /** A removal disconnected the focused control while this tab's own
   * answer was in flight. Focus moves only when an answered notice proves the
   * other tab settled it — a winning own answer never moves focus. */
  const focusAfterOtherAnswer = new Set<string>();

  /** Nonblocking project attention — links to the pending root
   * request. Clicking is selection/reveal ONLY; it can never answer. */
  const attention = document.createElement("button");
  attention.id = "attention";
  attention.type = "button";
  attention.className = "acp-icon-btn";
  attention.dataset.state = "none";
  // 47-UI: the action copy, not a state description. UI refresh
  // The visible bell carries it as aria-label + tooltip; the count badge
  // is decorative, so the accessible name never changes with the count.
  const ATTENTION_LABEL = "Go to the next conversation needing input";
  attention.setAttribute("aria-label", ATTENTION_LABEL);
  attention.title = ATTENTION_LABEL;
  const attentionBadge = document.createElement("span");
  attentionBadge.className = "acp-chip";
  attentionBadge.dataset.tone = "warn";
  attentionBadge.setAttribute("aria-hidden", "true");
  attentionBadge.hidden = true;
  /** One derived render: pending state, bell glyph and count badge together. */
  function renderAttention(): void {
    const { own, elsewhere } = ctx.waiting?.() ?? { own: 0, elsewhere: 0 };
    // The server settles requests only for the chat on screen; what the map still
    // has of other chats can be answered long since. The overview counts those.
    const displayed = ctx.session.currentChatId === undefined ? undefined : ctx.pendingAuthority.get(ctx.session.currentChatId);
    const count = Math.max(displayed === undefined ? 0 : pendingAnswerCount(displayed), own) + elsewhere;
    const pending = count > 0;
    // All a tab in the background shows is its title.
    const title = pending ? `(${count}) ${PAGE_TITLE}` : PAGE_TITLE;
    if (document.title !== title) document.title = title;
    attention.dataset.state = pending ? "pending" : "none";
    attention.textContent = "";
    attention.appendChild(icon(pending ? "bell-dot" : "bell", 16));
    if (pending) {
      attentionBadge.textContent = String(count);
      attentionBadge.hidden = false;
      attention.appendChild(attentionBadge);
    } else {
      attentionBadge.hidden = true;
    }
  }

  function mount(): void {
    renderAttention();
    attention.addEventListener("click", () => {
      // Reveal only — the host picks the round-robin owner and
      // presents it; nothing here ever answers a request.
      if (ctx.nextElsewhere?.() === true) return;
      if (ctx.session.selection.kind !== "present") return;
      ctx.session.awaitingNextInput = true;
      ctx.navigation.release();
      ctx.postToHost({ command: "overview/next-input" });
    });
    // Order: palette, bell, then the More menu.
    const more = shell.regions.headerMore;
    if (more !== undefined && more.parentElement === shell.regions.headerActions) {
      shell.regions.headerActions.insertBefore(attention, more);
    } else {
      shell.regions.headerActions.append(attention);
    }
  }

  function observeInteractions(message: Record<string, unknown>): void {
    if (!noteAnswerAuthority(ctx.pendingAuthority, message)) return;
    renderAttention();
    // A pending interaction is visible work; the receipt line
    // yields — the host clears its own `Sending…` entry for the same fact (4C).
  }

  /** The losing tab's one focus fallback. */
  function focusLosingAnswerTarget(): void {
    const target = shell.regions.chatMount.querySelector<HTMLElement>("[data-role='composer-input']")
      ?? document.getElementById("new-conversation");
    target?.focus();
  }

  function focusIsStranded(): boolean {
    const active = document.activeElement;
    return active === null || active === document.body || !(active as HTMLElement).isConnected;
  }

  /** Remember that this tab posted an answer for the chat. */
  function noteOwnAnswer(message: Record<string, unknown>): void {
    const command = message.command;
    if (command !== "chat/permission-answer" && command !== "chat/elicitation-answer" && command !== "chat/url-open-result") return;
    const chatId = message.chatId;
    if (typeof chatId === "string" && chatId.length > 0) ownAnswerPending.add(chatId);
  }

  /** Record whether focus sat inside the interaction controls BEFORE the
   * renderer replaces them, then resolve the one allowed move after forwarding. */
  function interactionFocusCheck(message: Record<string, unknown>): () => void {
    const chatId = message.chatId;
    if (typeof chatId !== "string") return () => {};
    const region = shell.regions.chatMount;
    const active = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
    // A permission card renders in the transcript, an elicitation in the
    // interaction slot — both live in this mount, so the mount is the boundary.
    const inside = active !== undefined && active !== region && region.contains(active);
    return () => {
      const own = ownAnswerPending.delete(chatId);
      if (!inside || active === undefined || active.isConnected) return;
      if (own) {
        // The settlement may be ours or another tab's; only the notice decides.
        focusAfterOtherAnswer.add(chatId);
        return;
      }
      focusLosingAnswerTarget();
    };
  }

  /** The two calls main made back-to-back for an interactions frame. */
  function noteFrame(message: Record<string, unknown>): () => void {
    observeInteractions(message);
    return interactionFocusCheck(message);
  }

  return {
    mount,
    render: renderAttention,
    noteFrame,
    takeFocusAfterOtherAnswer: chatId => focusAfterOtherAnswer.delete(chatId),
    authorityFor: chatId => ctx.pendingAuthority.get(chatId),
    noteOwnAnswer,
    focusLosingAnswerTarget,
    focusIsStranded,
  };
}
