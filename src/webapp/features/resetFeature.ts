// Reset-all dialog and restart choreography for the web app (spec 10.3, 10.4,
// 10.6.3). The browser check is UX only: the confirm button is disabled until the
// field matches exactly, but the SERVER re-checks the phrase from the intent.
// No module-scope mutable state.

import { APP_RESET_ALL_COMMAND, isResetPhrase, RESET_PHRASE } from "../../wire/resetPhrase.js";
import { COMMAND_COPY } from "../../presentation/commandCopy.js";
import { WEB_RESET_COPY } from "../../presentation/standaloneResetCopy.js";
import { isImeComposing } from "../../webview/ime.js";
import { element } from "../../webview/dom.js";
import { framesOf, type ShellFrames } from "../../client/frameHandler.js";
import type { HostMessage } from "../../wire/protocol.js";
import { clearResetBrowserKeys, RESET_NOTICE_KEY } from "../resetKeys.js";
import { safeGet, safeRemove } from "../safeStorage.js";

const RESET_PROBE_TIMEOUT_MS = 15_000;
const RESET_PROBE_INTERVAL_MS = 500;

type ResetFeatureCtx = {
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
  readonly frames: ShellFrames;
  /** Show the one-line notice a reloaded tab owes, if any. */
  showBootNotice(): void;
  isOpen(): boolean;
  connectionLost(): void;
  dispose(): void;
};

export function createResetFeature(ctx: ResetFeatureCtx): ResetFeature {
  let backdrop: HTMLElement | undefined;
  let noticeBar: HTMLElement | undefined;
  let invoker: Element | null = null;
  /** A reset request of this tab is sent and unanswered: only then is an
   * `app/reset-refused` a verdict on it (anything else is not this tab's). */
  let awaitingVerdict = false;
  /** Releases the pending dialog when the socket that sent the request drops. */
  let releasePendingReset: (() => void) | undefined;

  /** One reset dialog: backdrop + alertdialog, a heading, text lines, optional
   * extra content and the action row. */
  function dialog(
    label: string,
    title: string,
    lines: readonly string[],
    actions: readonly HTMLButtonElement[],
    options: { screen?: boolean; extra?: readonly Node[]; headingId?: string } = {},
  ): { backdrop: HTMLElement; dialog: HTMLElement; heading: HTMLElement } {
    const back = element("div", { className: options.screen === true ? "reset-backdrop reset-screen" : "reset-backdrop" });
    back.dataset.role = "reset-dialog";
    const shell = element("div", { className: "reset-dialog" });
    shell.setAttribute("role", "alertdialog");
    shell.setAttribute("aria-modal", "true");
    shell.setAttribute("aria-label", label);
    back.append(shell);
    const heading = element("h2", { textContent: title });
    if (options.headingId !== undefined) {
      heading.id = options.headingId;
      shell.setAttribute("aria-labelledby", options.headingId);
    }
    shell.append(
      heading,
      ...lines.map(text => element("p", { textContent: text })),
      ...(options.extra ?? []),
    );
    if (actions.length > 0) shell.append(element("div", { className: "reset-actions" }, ...actions));
    return { backdrop: back, dialog: shell, heading };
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
    const paragraphs = copy.body.split("\n").filter((line) => line !== "" && !line.startsWith("To confirm") && !line.startsWith("The phrase has"));
    const phrase = element("code", { className: "reset-phrase", textContent: RESET_PHRASE });
    phrase.style.whiteSpace = "pre";
    const phraseLine = element("p", {}, "To confirm, type: ", phrase);
    const note = element("p", { className: "settings-hint", textContent: 'The phrase has two spaces between "want" and "to". Type it exactly, including capitals and punctuation.' });
    const input = element("input", { type: "text", autocomplete: "off", spellcheck: false });
    input.setAttribute("aria-label", "Confirmation phrase");
    input.setAttribute("autocomplete", "off");
    input.setAttribute("spellcheck", "false");
    input.value = "";
    const status = element("p", { className: "reset-status" });
    status.setAttribute("role", "status");
    const cancel = element("button", { type: "button", textContent: "Cancel" });
    const confirm = element("button", { type: "button", textContent: COMMAND_COPY["panel.resetSettings"].label, className: "reset-confirm" });
    confirm.disabled = true;
    const { backdrop: back } = dialog(copy.title, copy.title, paragraphs, [cancel, confirm], {
      extra: [phraseLine, note, input, status],
      headingId: "reset-heading",
    });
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
    const { backdrop: back, dialog: shell } = dialog("Schaltpult reset", text, detail === undefined ? [] : [detail], [], { screen: true });
    backdrop = back;
    document.body.append(back);
    return shell;
  }

  async function blockingFailures(failures: readonly { path: string; reason: string }[]): Promise<void> {
    await new Promise<void>((resolve) => {
      backdrop?.remove();
      const ok = element("button", { type: "button", textContent: "OK" });
      ok.addEventListener("click", () => { back.remove(); resolve(); });
      const list = element("ul");
      for (const failure of failures) list.append(element("li", { textContent: `${failure.path}: ${failure.reason}` }));
      const { backdrop: back } = dialog(
        "Schaltpult reset failed",
        "Reset finished with errors",
        ["These items could not be removed. The server restarts anyway; run the reset again to retry."],
        [ok],
        { extra: [list] },
      );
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
    const ok = element("button", { type: "button", textContent: "OK" });
    ok.addEventListener("click", () => { back.remove(); backdrop = undefined; });
    const { backdrop: back } = dialog("Schaltpult reset refused", "Reset refused", [`Nothing was changed: ${reason}.`], [ok]);
    backdrop = back;
    document.body.append(back);
    ok.focus();
  }

  const frames: ShellFrames = framesOf(
    "first",
    (frame: Extract<HostMessage, { t: "app/reset-done" | "app/reset-refused" }>) => {
      if (frame.t === "app/reset-done") void onDone(frame);
      else onRefused(frame);
    },
    ["app/reset-done", "app/reset-refused"],
  );

  function showBootNotice(): void {
    const notice = safeGet(ctx.sessionStorage, RESET_NOTICE_KEY);
    if (notice === null) return;
    safeRemove(ctx.sessionStorage, RESET_NOTICE_KEY);
    if (notice !== "other") return;
    const bar = element("div", { className: "reset-notice", textContent: "Schaltpult was reset from another tab" });
    bar.setAttribute("role", "status");
    bar.addEventListener("click", () => bar.remove());
    document.body.append(bar);
    noticeBar = bar;
  }

  function connectionLost(): void {
    if (!awaitingVerdict) return;
    awaitingVerdict = false;
    const release = releasePendingReset;
    releasePendingReset = undefined;
    release?.();
  }

  /** Both live outside the shell. */
  function dispose(): void {
    invoker = null;
    close();
    noticeBar?.remove();
  }

  return { open, frames, showBootNotice, isOpen: () => backdrop !== undefined, connectionLost, dispose };
}
