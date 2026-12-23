import { recordList } from "../util/guards.js";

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

/** Record one `interactions` frame; false when it names no chat. */
export function noteAnswerAuthority(pendingAuthority: Map<string, PendingAuthority>, message: Record<string, unknown>): boolean {
  const chatId = message.chatId;
  if (typeof chatId !== "string") return false;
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
  if (requestIds.size === 0 && urlCards.size === 0) pendingAuthority.delete(chatId);
  else pendingAuthority.set(chatId, { generation: typeof message.generation === "number" ? message.generation : 0, requestIds, urlCards, childIds });
  return true;
}

/** Each chat counts unique interaction ids: a URL elicitation has both a
 * request id and a URL target but is one pending interaction. */
export function pendingAnswerCount(pendingAuthority: ReadonlyMap<string, PendingAuthority>): number {
  let count = 0;
  for (const authority of pendingAuthority.values()) {
    count += new Set([...authority.requestIds.keys(), ...authority.urlCards.keys()]).size;
  }
  return count;
}
