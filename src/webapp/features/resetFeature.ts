// Reset-all dialog and restart choreography for the web app (spec 10.3, 10.4,
// 10.6.3). The browser check is UX only: the confirm button is disabled until the
// field matches exactly, but the SERVER re-checks the phrase from the intent.
// No module-scope mutable state.

import { APP_RESET_ALL_COMMAND, buildResetCopy, isResetPhrase, RESET_PHRASE } from "../../wire/resetPhrase.js";
import { isImeComposing } from "../../webview/ime.js";
import { framesOf, type ShellFrameHandler } from "../frameHandler.js";
import type { HostMessage } from "../../wire/protocol.js";
import { clearResetBrowserKeys, RESET_NOTICE_KEY } from "../resetKeys.js";

export const RESET_COMMAND_TITLE = "Schaltpult: Reset Settings and State...";
const RESET_PROBE_TIMEOUT_MS = 15_000;
const RESET_PROBE_INTERVAL_MS = 500;

export const WEB_RESET_COPY = buildResetCopy({
  title: "Reset Schaltpult settings and state",
  upFront: ["The Schaltpult server restarts at the end. If the restart fails, the server stops and you have to start it again."],
  removes: [
    "Removes Schaltpult settings, agent definitions and stored state for every project on this server.",
    "Browser preferences are cleared in connected tabs only. The project list is kept.",
  ],
  keeps: [],
  endsWith: ["Open chats and unsaved edits in every connected tab are lost and their agents are terminated."],
});

export type ResetFeatureCtx = {
  /** Send one raw frame on the live socket; false when it is not open. */
  sendRaw(frame: Record<string, unknown>): boolean;
  /** Stop the reconnect machine and close the socket: no reconnect loop after a reset. */
  haltConnection(): void;
  localStorage: Pick<Storage, "removeItem">;
  sessionStorage: Pick<Storage, "removeItem" | "setItem" | "getItem">;
  /** One probe of the same origin: whether a server answered, and the serving
   * process's tag when it names one (RUNTIME_TAG_HEADER). */
  probe(): Promise<{ ok: boolean; runtime?: string }>;
  reload(): void;
  sleep(ms: number): Promise<void>;
  now(): number;
};

export type ResetFeature = {
  open(): void;
  readonly frames: ReadonlyMap<string, ShellFrameHandler>;
  /** Show the one-line notice a reloaded tab owes, if any. */
  showBootNotice(): void;
  isOpen(): boolean;
  connectionLost(): void;
};

export function createResetFeature(ctx: ResetFeatureCtx): ResetFeature {
  let backdrop: HTMLElement | undefined;
  let invoker: Element | null = null;
  /** A reset request of this tab is sent and unanswered: only then is an
   * `app/reset-refused` a verdict on it (anything else is not this tab's). */
  let awaitingVerdict = false;
  /** Releases the pending dialog when the socket that sent the request drops. */
  let releasePendingReset: (() => void) | undefined;

  function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...children: (Node | string)[]): HTMLElementTagNameMap[K] {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children);
    return node;
  }

  function modal(label: string): { backdrop: HTMLElement; dialog: HTMLElement } {
    const back = el("div", { className: "reset-backdrop" });
    back.dataset.role = "reset-dialog";
    const dialog = el("div", { className: "reset-dialog" });
    dialog.setAttribute("role", "alertdialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-label", label);
    back.append(dialog);
    return { backdrop: back, dialog };
  }

  function close(): void {
    releasePendingReset = undefined;
    backdrop?.remove();
    backdrop = undefined;
    if (invoker instanceof HTMLElement) invoker.focus();
    invoker = null;
  }

  function open(): void {
    if (backdrop !== undefined) return;
    invoker = document.activeElement;
    const copy = WEB_RESET_COPY;
    const { backdrop: back, dialog } = modal(copy.title);
    const heading = el("h2", { textContent: copy.title });
    heading.id = "reset-heading";
    dialog.setAttribute("aria-labelledby", "reset-heading");
    const paragraphs = copy.body.split("\n").filter((line) => line !== "" && !line.startsWith("To confirm") && !line.startsWith("The phrase has"));
    const list = paragraphs.map((text) => el("p", { textContent: text }));
    const phrase = el("code", { className: "reset-phrase", textContent: RESET_PHRASE });
    phrase.style.whiteSpace = "pre";
    const phraseLine = el("p", {}, "To confirm, type: ", phrase);
    const note = el("p", { className: "settings-hint", textContent: 'The phrase has two spaces between "want" and "to". Type it exactly, including capitals and punctuation.' });
    const input = el("input", { type: "text", autocomplete: "off", spellcheck: false });
    input.setAttribute("aria-label", "Confirmation phrase");
    input.setAttribute("autocomplete", "off");
    input.setAttribute("spellcheck", "false");
    input.value = "";
    const status = el("p", { className: "reset-status" });
    status.setAttribute("role", "status");
    const cancel = el("button", { type: "button", textContent: "Cancel" });
    const confirm = el("button", { type: "button", textContent: "Reset settings and state", className: "reset-confirm" });
    confirm.disabled = true;
    const actions = el("div", { className: "reset-actions" }, cancel, confirm);
    dialog.append(heading, ...list, phraseLine, note, input, status, actions);
    let sent = false;
    let outcomeUnknown = false;
    const sync = (): void => { confirm.disabled = sent || !isResetPhrase(input.value); };
    input.addEventListener("input", sync);
    const releaseLost = (): void => {
      if (backdrop !== back) return;
      outcomeUnknown = true;
      cancel.disabled = false;
      sync();
      status.textContent = "Connection lost. The reset result is unknown.";
      cancel.focus();
    };
    const submit = (): void => {
      if (sent || !isResetPhrase(input.value)) return;
      if (!ctx.sendRaw({ command: APP_RESET_ALL_COMMAND, phrase: input.value })) {
        status.textContent = "Not connected to the server. Nothing was reset.";
        return;
      }
      sent = true;
      awaitingVerdict = true;
      releasePendingReset = releaseLost;
      sync();
      cancel.disabled = true;
      input.disabled = true;
      status.textContent = "Resetting…";
    };
    confirm.addEventListener("click", submit);
    input.addEventListener("keydown", (event) => {
      if (isImeComposing(event)) return;
      if (event.key === "Enter") { event.preventDefault(); submit(); }
    });
    const dismiss = (): void => { if (!sent || outcomeUnknown) close(); };
    cancel.addEventListener("click", dismiss);
    back.addEventListener("click", (event) => { if (event.target === back) dismiss(); });
    back.addEventListener("keydown", (event) => {
      if (isImeComposing(event)) return;
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); dismiss(); }
    });
    backdrop = back;
    document.body.append(back);
    input.focus();
  }

  function setScreen(text: string, detail?: string): HTMLElement {
    backdrop?.remove();
    const { backdrop: back, dialog } = modal("Schaltpult reset");
    back.classList.add("reset-screen");
    dialog.append(el("h2", { textContent: text }));
    if (detail !== undefined) dialog.append(el("p", { textContent: detail }));
    backdrop = back;
    document.body.append(back);
    return dialog;
  }

  async function blockingFailures(failures: readonly { path: string; reason: string }[]): Promise<void> {
    await new Promise<void>((resolve) => {
      backdrop?.remove();
      const { backdrop: back, dialog } = modal("Schaltpult reset failed");
      dialog.append(el("h2", { textContent: "Reset finished with errors" }));
      dialog.append(el("p", { textContent: "These items could not be removed. The server restarts anyway; run the reset again to retry." }));
      const list = el("ul");
      for (const failure of failures) list.append(el("li", { textContent: `${failure.path}: ${failure.reason}` }));
      dialog.append(list);
      const ok = el("button", { type: "button", textContent: "OK" });
      ok.addEventListener("click", () => { back.remove(); resolve(); });
      dialog.append(el("div", { className: "reset-actions" }, ok));
      backdrop = back;
      document.body.append(back);
      ok.focus();
    });
  }

  async function onDone(frame: Extract<HostMessage, { t: "app/reset-done" }>): Promise<void> {
    const failures = Array.isArray(frame.failures)
      ? frame.failures.map((f) => ({ path: String(f.path), reason: String(f.reason) }))
      : [];
    const initiator = frame.initiator === true;
    awaitingVerdict = false;
    releasePendingReset = undefined;
    ctx.haltConnection();
    clearResetBrowserKeys(ctx.localStorage, ctx.sessionStorage);
    if (initiator && failures.length > 0) await blockingFailures(failures);
    setScreen("Restarting Schaltpult…");
    // The dying server keeps answering while the broadcast drains: only a server
    // that names a different process counts as restarted. A frame or answer
    // without a tag cannot be compared and falls back to any answer; the
    // deadline below ends the wait either way.
    const dying = typeof frame.runtime === "string" ? frame.runtime : undefined;
    const deadline = ctx.now() + RESET_PROBE_TIMEOUT_MS;
    for (;;) {
      const answer = await ctx.probe();
      if (answer.ok && (dying === undefined || answer.runtime === undefined || answer.runtime !== dying)) {
        ctx.sessionStorage.setItem(RESET_NOTICE_KEY, initiator ? "initiator" : "other");
        ctx.reload();
        return;
      }
      if (ctx.now() >= deadline) break;
      await ctx.sleep(RESET_PROBE_INTERVAL_MS);
    }
    setScreen("Schaltpult was reset and the server has stopped.", "Start it again, then reload this page.");
  }

  function onRefused(frame: Extract<HostMessage, { t: "app/reset-refused" }>): void {
    const reason = String(frame.reason);
    if (!awaitingVerdict || backdrop === undefined) return;
    awaitingVerdict = false;
    releasePendingReset = undefined;
    backdrop.remove();
    const { backdrop: back, dialog } = modal("Schaltpult reset refused");
    dialog.append(el("h2", { textContent: "Reset refused" }), el("p", { textContent: `Nothing was changed: ${reason}.` }));
    const ok = el("button", { type: "button", textContent: "OK" });
    ok.addEventListener("click", () => { back.remove(); backdrop = undefined; });
    dialog.append(el("div", { className: "reset-actions" }, ok));
    backdrop = back;
    document.body.append(back);
    ok.focus();
  }

  const frames: ReadonlyMap<string, ShellFrameHandler> = framesOf(
    "first",
    (frame: Extract<HostMessage, { t: "app/reset-done" | "app/reset-refused" }>) => {
      if (frame.t === "app/reset-done") void onDone(frame);
      else onRefused(frame);
    },
    ["app/reset-done", "app/reset-refused"],
  );

  function showBootNotice(): void {
    let notice: string | null = null;
    try { notice = ctx.sessionStorage.getItem(RESET_NOTICE_KEY); } catch { notice = null; }
    if (notice === null) return;
    try { (ctx.sessionStorage as Storage).removeItem(RESET_NOTICE_KEY); } catch { /* ignore */ }
    if (notice !== "other") return;
    const bar = el("div", { className: "reset-notice", textContent: "Schaltpult was reset from another tab" });
    bar.setAttribute("role", "status");
    bar.addEventListener("click", () => bar.remove());
    document.body.append(bar);
  }

  function connectionLost(): void {
    if (!awaitingVerdict) return;
    awaitingVerdict = false;
    const release = releasePendingReset;
    releasePendingReset = undefined;
    release?.();
  }

  return { open, frames, showBootNotice, isOpen: () => backdrop !== undefined, connectionLost };
}
