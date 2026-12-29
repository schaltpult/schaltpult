// Shared DOM helpers for interaction and permission cards: raw-input summary,
// URL text, scrollable-region tagging, host-composed card messages, option
// classes and the card-level Escape consumer. Leaf module (no card builder
// imports back here).

import { h } from "./dom.js";
import { isImeComposing } from "./ime.js";

const RAW_INPUT_DISPLAY_CAP = 240; // UI-SPEC rawInput summary cap

export function rawSummary(raw: string): string {
  return raw.length > RAW_INPUT_DISPLAY_CAP
    ? `${raw.slice(0, RAW_INPUT_DISPLAY_CAP)}… (Details for full input)`
    : raw;
}

/** Full URL as one text run with the host wrapped in the emphasis span
 * (600 + link color); textContent only — userinfo etc. is inert text. */
export function appendUrlText(card: HTMLElement, url: string, host: string | undefined): void {
  const line = h("div", "mono url");
  line.setAttribute("title", url); // the full URL survives break-all
  if (host !== undefined && host.length > 0 && url.includes(host)) {
    const at = url.indexOf(host);
    const before = h("span");
    before.textContent = url.slice(0, at);
    const hostEl = h("span", "url-host");
    hostEl.textContent = host;
    const after = h("span");
    after.textContent = url.slice(at + host.length);
    line.append(before, hostEl, after);
  } else {
    line.textContent = url;
  }
  card.appendChild(line);
}

/** Only regions that actually overflow are tab
 * stops. Must run after the card is attached so `scrollWidth`/`clientWidth`
 * are real; the fake DOM reports no scrollWidth, so
 * `test/browser/questionMarkdown.spec.ts` owns this contract. */
export function tagScrollableRegions(card: HTMLElement): void {
  card.querySelectorAll<HTMLElement>("pre, table").forEach((el) => {
    if (el.scrollWidth > el.clientWidth) el.setAttribute("tabindex", "0");
    else el.removeAttribute("tabindex");
  });
}

/** Question body: host-rendered HTML from src/timeline/markdown.ts (the only
 * producer of webview HTML) — never parsed or constructed here. */
function hasCardMessage(messageHtml: string | undefined, message: string): boolean {
  return (messageHtml !== undefined && messageHtml.length > 0) || message.trim().length > 0;
}

export function applyCardMessage(el: HTMLElement, messageHtml: string | undefined, message: string): void {
  if (messageHtml !== undefined && messageHtml.length > 0) {
    // The host body is immutable for a given interactionId, so every
    // push repeats identical markup. Re-assigning innerHTML would re-parse the
    // subtree and drop focus / horizontal scroll inside it; only write on a
    // real change. Same sink policy as the agent row either way.
    if (el.dataset.messageHtml !== messageHtml) {
      el.textContent = ""; // drop a previous plain fallback before assigning markup
      el.innerHTML = messageHtml;
      el.dataset.messageHtml = messageHtml;
    }
    return;
  }
  if (el.dataset.messageHtml !== undefined) {
    delete el.dataset.messageHtml; // clear markup before the plain fallback
    el.innerHTML = "";
  }
  if (el.textContent !== message) el.textContent = message; // byte-identical to the legacy message div
}

export function mountCardMessage(card: HTMLElement, messageHtml: string | undefined, message: string): void {
  if (!hasCardMessage(messageHtml, message)) return; // empty body mounts nothing
  const el = h("div", "card-message");
  applyCardMessage(el, messageHtml, message);
  card.appendChild(el);
}

/** Style ACP permission options by kind: the first allow_once is the filled
 * primary action, allow_always and unknown kinds stay neutral, reject_* keeps
 * the destructive outline. */
export function optionClass(kind: string, primaryAllowOnce = false): string {
  if (kind.startsWith("reject")) return "opt opt-reject";
  if (kind === "allow_once" && primaryAllowOnce) return "opt opt-allow";
  return "opt opt-secondary";
}

export function consumeEscape(card: HTMLElement): void {
  card.addEventListener("keydown", (e) => {
    if (isImeComposing(e)) return;
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation(); // The card owns the interaction
  });
}

// --- Open-question reveal ---------------------------------------------------
// The interaction cards' class/data-attribute vocabulary lives here, beside
// the builders, so revealing one never re-declares card markup.

const tagOf = (el: Element): string => {
  const tag = (el as { tagName?: string }).tagName ?? (el as unknown as { tag?: string }).tag;
  return typeof tag === "string" ? tag.toLowerCase() : "";
};

const isControlDisabled = (el: Element): boolean =>
  (el as HTMLButtonElement).disabled === true || el.hasAttribute("disabled") || el.getAttribute("aria-disabled") === "true";

const isHiddenNode = (el: Element): boolean =>
  el.hasAttribute("hidden") || (el as HTMLElement).hidden === true;

const isPendingCard = (el: Element): el is HTMLElement =>
  (el.classList.contains("permission-card") || el.classList.contains("elicitation-card"))
  && !el.classList.contains("frozen") && !isHiddenNode(el)
  && (el.hasAttribute("data-interaction-id") || (el as HTMLElement).dataset.interactionId !== undefined);

const findPendingCard = (parent: Element): HTMLElement | null => {
  for (const child of Array.from(parent.children) as Element[]) {
    if (isPendingCard(child)) return child;
    const nested = findPendingCard(child);
    if (nested !== null) return nested;
  }
  return null;
};

const firstControlOf = (card: Element): HTMLElement | null => {
  for (const child of Array.from(card.children) as Element[]) {
    const tag = tagOf(child);
    if ((tag === "button" || tag === "input" || tag === "select" || tag === "textarea" || tag === "a")
      && !isControlDisabled(child) && !isHiddenNode(child)) {
      return child as HTMLElement;
    }
    const nested = firstControlOf(child);
    if (nested !== null) return nested;
  }
  return null;
};

/** Scroll the first open request card under `scope` into view and focus its
 * first usable control. */
export function revealPendingCard(scope: Element): void {
  const card = findPendingCard(scope);
  if (card === null) return;
  if (typeof card.scrollIntoView === "function") card.scrollIntoView({ block: "center" });
  firstControlOf(card)?.focus();
}

