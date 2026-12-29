// The consent approval screen: the pending launch's card, pinned above the
// composer-less shell.

import type { EmitCommand } from "../wire/clientCommands.js";
import type { HostMessage } from "../wire/protocol.js";
import type { ChatShell } from "./chatShell.js";
import type { ChatViewState } from "./chatViewState.js";
import { icon } from "./icons.js";
import { h } from "./dom.js";
import {
  CONSENT_ARGV_CAPTION,
  CONSENT_ARGV_EMPTY,
  CONSENT_ARGV_SUMMARY,
  CONSENT_ARGV_SUMMARY_UNCOUNTED,
  CONSENT_ARGV_UNAVAILABLE,
} from "../presentation/setupCopy.js";

export type ConsentViewCtx = {
  viewState: ChatViewState;
  chatShell: ChatShell;
  byId(id: string): HTMLElement | null;
  readonly emit: EmitCommand;
};

export function createConsentView(ctx: ConsentViewCtx): (m: Extract<HostMessage, { t: "view" }> & { view: "consent" }) => void {
  return function renderConsent(m): void {
    // The consent screen's `[data-role='timeline']` holds only the approval card, so
    // it is not a transcript scroll region and must never host the return
    // control (a affordance on a safety-critical surface).
    ctx.chatShell.mount(m.chatId, null, null, undefined, undefined, undefined, false);
    const timeline = ctx.byId("timeline")!;
    const card = h("div", "consent");

    // The card names the agent the user chose.
    const title = h("h3", "consent-title");
    const display = m.displayName.trim() === "" ? m.agentName : m.displayName;
    title.textContent = `Run ${display}?`;
    const cmd = h("div", "cwd");
    cmd.textContent = `command: ${m.command}`;
    const dirLine = typeof m.cwd === "string" && m.cwd.length > 0 ? h("div", "cwd") : null;
    if (dirLine !== null) dirLine.textContent = `working directory: ${m.cwd}`;
    const envNames = Array.isArray(m.envKeys) ? m.envKeys.filter((name) => typeof name === "string") : [];
    const envLine = envNames.length > 0 ? h("div", "cwd") : null;
    if (envLine !== null) envLine.textContent = `environment: ${envNames.join(", ")}`;
    const warn = h("div", "consent-warning");
    warn.textContent = m.localCodeWarning;
    // One centred card — icon and heading, the risk sentence, then
    // the literal command/cwd in a muted details block (mono).
    const head = h("div", "consent-head");
    const slot = h("span", "consent-icon");
    slot.setAttribute("aria-hidden", "true");
    slot.append(icon("triangle-alert", 20));
    head.append(slot, title);
    const facts = h("div", "consent-facts");
    facts.append(cmd, ...(dirLine !== null ? [dirLine] : []), ...(envLine !== null ? [envLine] : []));
    card.append(head, warn, facts);
    if (m.npxNote !== null) {
      const note = h("div");
      note.textContent = m.npxNote;
      card.appendChild(note);
    }

    // A: collapsed native disclosure of the exact authorized argv.
    // Values enter the DOM only as textContent; `open` is never set.
    // A missing field must never read as "nothing to authorise".
    const args: string[] | null = Array.isArray(m.args) ? m.args : null;
    const disclosure = h("details", "consent-argv");
    const summary = h("summary");
    summary.textContent = args === null
      ? CONSENT_ARGV_SUMMARY_UNCOUNTED
      : CONSENT_ARGV_SUMMARY.replace("{n}", String(args.length));
    // A chevron replaces the native ▶ marker; the summary's text is unchanged.
    const chevron = h("span", "consent-argv-chevron");
    chevron.setAttribute("aria-hidden", "true");
    chevron.append(icon("chevron-right", 14));
    summary.prepend(chevron);
    const caption = h("div", "consent-argv-caption");
    caption.textContent = CONSENT_ARGV_CAPTION;
    const list = h("pre", "consent-argv-list");
    if (args === null) {
      list.textContent = CONSENT_ARGV_UNAVAILABLE;
    } else if (args.length > 0) {
      list.setAttribute("tabindex", "0");
      args.forEach((value, i) => {
        const line = h("span", "argv-line");
        const index = h("span", "argv-index");
        index.textContent = `${i + 1}.`;
        const valueSpan = h("span", "argv-value");
        valueSpan.textContent = value;
        line.append(index, valueSpan);
        list.appendChild(line);
      });
    } else {
      list.textContent = CONSENT_ARGV_EMPTY;
    }
    disclosure.append(summary, caption, list);
    card.appendChild(disclosure);

    const actions = h("div", "btn-row");
    const accept = h("button", "btn-primary");
    accept.textContent = "Accept";
    accept.addEventListener("click", () => ctx.emit("consent/accept", { chatId: m.chatId }));
    const decline = h("button", "btn-secondary");
    decline.textContent = "Decline";
    decline.addEventListener("click", () => ctx.emit("consent/decline", { chatId: m.chatId }));
    actions.append(accept, decline);
    card.appendChild(actions);
    // Consent owns the surface until it is answered — no composer
    // under a card that must be read first. This shell is keyed by the pending consent,
    // not by the chat Accept creates, so text typed here would be lost.
    if (ctx.viewState.compose.handle !== null) {
      ctx.viewState.compose.handle.root.hidden = true;
      if (ctx.viewState.compose.handle.keyHint !== null) ctx.viewState.compose.handle.keyHint.hidden = true;
    }
    timeline.appendChild(card); // Inline pinned card above the composer
  };
}
