// Settled audit cards (timeline). Pure builders; placement is owned by the
// conversation view. Split from interactionForms.ts; the live form builders
// stay there and the helpers both share are exported from it.

import type { SettledElicitationCard, SettledPermissionCard } from "../wire/protocol.js";
import { icon } from "./icons.js";
import { h } from "./dom.js";
import { appendPermissionBody } from "./permissionCardParts.js";
import { appendUrlText, mountCardMessage } from "./cardParts.js";

// --- Settled audit cards (timeline) ----------------------------------
// Pure builders; placement is owned by the conversation view.

export function buildSettledPermissionCard(
  c: SettledPermissionCard,
  onOpenLocation: (index: number) => void,
  options: { openLocation?: boolean; presentation?: "refreshed" } = {},
): HTMLElement {
  const card = h("div", "permission-card frozen");
  card.dataset.interactionId = c.interactionId;
  if (options.presentation === "refreshed") {
    // The settled card is a one-line receipt; the frozen option
    // buttons and their chosen state stay in the tree (visually hidden).
    card.dataset.presentation = "refreshed";
    card.dataset.kind = String(c.toolKind ?? "other");
    const chosen = c.options.find((option) => option.optionId === c.chosenOptionId);
    const rejected = chosen !== undefined && chosen.kind.startsWith("reject");
    const cancelled = c.outcome === "cancelled";
    card.dataset.outcome = cancelled ? "cancelled" : rejected ? "rejected" : "allowed";
    const receipt = h("div", "permission-receipt");
    receipt.append(icon(cancelled || rejected ? "x" : "check", 16));
    const text = h("span", "permission-receipt-text");
    const verb = cancelled ? "Cancelled" : rejected ? "Rejected" : "Allowed";
    // The option buttons are visually hidden; name the choice when it says
    // more than the verb does ("Allow always").
    const choice = chosen === undefined || /^(allow|reject)$/i.test(chosen.name) ? "" : ` (${chosen.name})`;
    text.textContent = `${verb} · ${c.title}${choice}`;
    receipt.appendChild(text);
    card.appendChild(receipt);
    // The audit keeps what was approved: affected locations and the raw input
    // stay on the card, collapsed so the receipt remains one line.
    appendPermissionBody(card, c, {
      head: "none",
      factsInDetails: true,
      openLocation: options.openLocation,
      onOpenLocation,
      choices: { kind: "settled", chosenOptionId: c.chosenOptionId },
      autoApproval: "settled",
    });
    return card;
  }
  appendPermissionBody(card, c, {
    head: "normal",
    openLocation: options.openLocation,
    onOpenLocation,
    choices: { kind: "settled", chosenOptionId: c.chosenOptionId },
    autoApproval: "settled",
  });
  const footer = h("div", "frozen-line");
  footer.textContent = c.outcome === "cancelled" ? "Cancelled"
    : c.autoPicked ? "Answered — auto-approved" : "Answered";
  card.appendChild(footer);
  return card;
}

export function buildSettledElicitationCard(c: SettledElicitationCard): HTMLElement {
  const card = h("div", "elicitation-card frozen");
  card.dataset.interactionId = c.interactionId;
  if (c.mode === "url" && c.url !== undefined) {
    const heading = h("div", "card-title");
    heading.textContent = "Agent wants to open a website";
    card.appendChild(heading);
    appendUrlText(card, c.url, c.urlHost);
  } else {
    const heading = h("div", "card-title");
    heading.textContent = "Agent asks";
    card.appendChild(heading);
    mountCardMessage(card, c.messageHtml, c.message);
  }
  if (c.mode === "url" && c.outcome === "accept") {
    // A settled URL accept has two distinct states — opened and
    // waiting for the website, then finished when elicitation/complete lands.
    const opened = h("div", "frozen-line");
    opened.textContent = "Opened";
    card.appendChild(opened);
    if (c.finished === true) {
      const done = h("div", "frozen-line");
      done.textContent = "Interaction finished";
      card.appendChild(done);
    } else if (c.elicitationId !== undefined) {
      const waiting = h("div", "frozen-line url-waiting");
      waiting.textContent = "Waiting for the website to finish";
      card.appendChild(waiting);
    }
    return card;
  }
  const footer = h("div", "frozen-line");
  const outcome = c.outcome === "accept" ? "Answered"
    : c.outcome === "decline" ? "Declined"
    : c.outcome === "cancel" ? "Cancelled"
    : "Cancelled";
  footer.textContent = outcome;
  card.appendChild(footer);
  if (c.finished === true) {
    const finished = h("div", "frozen-line");
    finished.textContent = "Interaction finished";
    card.appendChild(finished); // elicitation/complete settle
  }
  return card;
}
