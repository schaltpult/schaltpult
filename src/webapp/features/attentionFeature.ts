// 8F2: the attention button and the interaction-authority state out of
// main.ts. The moved bodies are the pre-split text; only module-scope reads
// became `ctx.*`. No module-scope mutable state.

import { icon } from "../../webview/icons.js";
import type { ShellController } from "../shell.js";
import type { ShellNavigation } from "../navigation.js";
import { recordList } from "../../util/guards.js";
import type { ViewSessionState } from "../viewSessionState.js";
// Answer authority learned from the host's interaction facts — the
// typed wire owner id and the owning generation, echoed verbatim on answer.
// The same facts carry the host-pushed URL target for the gesture-bound
// opener; a URL is never sent back to the host.
export type UrlOpenTarget = { url: string; openable: boolean };
export type PendingAuthority = {
  generation: number;
  requestIds: Map<string, string | number>;
  urlCards: Map<string, UrlOpenTarget>;
  /** The frozen child owner of each answerable card, echoed
   * on the answer so the host can resolve the typed original owner. */
  childIds: Map<string, string>;
};

/** Reassigned shell state is read through functions so the call site sees the
 * live value. `pendingAuthority` is the one shell-owned map: the interactions
 * frame writes it; main reads one chat's record through `authorityFor`. */
export type AttentionFeatureCtx = {
  readonly shell: ShellController;
  readonly pendingAuthority: Map<string, PendingAuthority>;
  
  readonly session: Pick<ViewSessionState, "selection" | "awaitingNextInput">;postToHost(message: Record<string, unknown>): void;
  navigation: Pick<ShellNavigation, "release">;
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
    // Each chat counts unique interaction ids: a URL elicitation has both a
    // request id and a URL target but is one pending interaction.
    let count = 0;
    for (const authority of ctx.pendingAuthority.values()) {
      count += new Set([...authority.requestIds.keys(), ...authority.urlCards.keys()]).size;
    }
    const pending = count > 0;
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
    const chatId = message.chatId;
    if (typeof chatId !== "string") return;
    const cards = recordList(message.interactions);
    const requestIds = new Map<string, string | number>();
    const urlCards = new Map<string, UrlOpenTarget>();
    const childIds = new Map<string, string>();
    for (const card of cards) {
      if (typeof card.interactionId !== "string") continue;
      const requestId = card.requestId;
      const hasRequestId = typeof requestId === "string" || typeof requestId === "number";
      // A child-owned card keeps its frozen owner so the answer
      // names it back; the host still resolves and authorizes it.
      if (typeof card.childId === "string" && card.childId.length > 0) childIds.set(card.interactionId, card.childId);
      if (card.kind === "permission") {
        if (hasRequestId) requestIds.set(card.interactionId, requestId);
        continue;
      }
      if (card.kind !== "elicitation") continue;
      // Elicitation cards are answer targets too; a pending elicitation
      // alone must not drop the authority record. Child-owned ones the
      // browser supports are explicit answer targets as well.
      if (hasRequestId) requestIds.set(card.interactionId, requestId);
      // The gesture opener reads the host-pushed target, never a URL the
      // browser sends back.
      if (card.mode === "url" && typeof card.url === "string") {
        urlCards.set(card.interactionId, { url: card.url, openable: card.urlOpenable === true });
      }
    }
    // The generation is recorded whenever the host pushes facts for this chat;
    // only an empty push (nothing answerable left) drops the record.
    if (requestIds.size === 0 && urlCards.size === 0) ctx.pendingAuthority.delete(chatId);
    else ctx.pendingAuthority.set(chatId, { generation: typeof message.generation === "number" ? message.generation : 0, requestIds, urlCards, childIds });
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
  };
}
