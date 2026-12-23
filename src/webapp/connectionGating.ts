// The shell's read-only connection
// gating. The shared renderer is untouched: this module marks the command
// controls, owns the one capture-phase activation guard on #app and restores
// exactly the attributes it added. `disabled` is never set — Chromium would
// drop the focus the contract keeps.

import type { ConnectionState } from "../client/reconnect.js";
import { isImeComposing } from "../webview/ime.js";

/** The inert carrier §7.3 names. Presentation only; the guard below enforces. */
const CONNECTION_INERT_ATTRIBUTE = "data-connection-inert";

/** A rejected-work Restore is a command control. It is built
 * with its own class, so the composition root adds this one selector to the
 * §7.3 list; the row's text and the slot itself stay ungated. */
export const REJECTED_RESTORE_CONTROL_SELECTOR = ".rejected-work-restore";

export type ConnectionGatingOptions = {
  root: HTMLElement;
  /** Every control that emits a host command, read at apply time. */
  controls: () => readonly HTMLElement[];
  /** The presented chat's composer, when one is mounted. */
  composerInput: () => HTMLElement | null;
};

export type ConnectionGating = {
  apply(state: ConnectionState): void;
  dispose(): void;
};

/** Reconnecting keeps the composer editable; only the two
 * terminal read-only states freeze its text. */
const composerFrozen = (state: ConnectionState): boolean => state === "superseded" || state === "stale";

/** §7.3 gates every control that emits a command once a connection exists.
 * `connecting` is the pre-bind boot state: no view is installed, no chat is
 * mounted, and the project form's routes are ordinary session HTTP calls.
 * Gating there would deadlock project selection before the first base ever
 * installs (and therefore before `live` is reachable). */
const inertState = (state: ConnectionState): boolean => state !== "live" && state !== "connecting";

type PriorAria = { ariaDisabled: string | null };
type PriorReadOnly = { readOnly: boolean; ariaReadOnly: string | null };

export function createConnectionGating(options: ConnectionGatingOptions): ConnectionGating {
  const { root } = options;
  const marked = new Map<HTMLElement, PriorAria>();
  const frozenInputs = new Map<HTMLElement, PriorReadOnly>();
  let state: ConnectionState = "live";
  let observer: MutationObserver | undefined;

  const gated = (target: EventTarget | null): boolean =>
    target instanceof Element && target.closest(`[${CONNECTION_INERT_ATTRIBUTE}="true"]`) !== null;

  const mark = (control: HTMLElement): void => {
    if (marked.has(control)) return;
    marked.set(control, { ariaDisabled: control.getAttribute("aria-disabled") });
    control.setAttribute("aria-disabled", "true");
    control.setAttribute(CONNECTION_INERT_ATTRIBUTE, "true");
  };

  const markAll = (): void => {
    for (const control of options.controls()) mark(control);
  };

  const unmarkAll = (): void => {
    for (const [control, prior] of marked) {
      if (control.isConnected) {
        if (prior.ariaDisabled === null) control.removeAttribute("aria-disabled");
        else control.setAttribute("aria-disabled", prior.ariaDisabled);
        control.removeAttribute(CONNECTION_INERT_ATTRIBUTE);
      }
    }
    marked.clear();
  };

  const freezeComposer = (): void => {
    const input = options.composerInput();
    if (input === null) return;
    if (!frozenInputs.has(input)) {
      frozenInputs.set(input, { readOnly: input.hasAttribute("readonly"), ariaReadOnly: input.getAttribute("aria-readonly") });
    }
    input.setAttribute("readonly", "");
    input.setAttribute("aria-readonly", "true");
  };

  const thawComposer = (): void => {
    for (const [input, prior] of frozenInputs) {
      if (input.isConnected) {
        if (prior.readOnly) input.setAttribute("readonly", "");
        else input.removeAttribute("readonly");
        if (prior.ariaReadOnly === null) input.removeAttribute("aria-readonly");
        else input.setAttribute("aria-readonly", prior.ariaReadOnly);
      }
    }
    frozenInputs.clear();
  };

  /** A control rendered after the last apply (a buffered frame) is marked on
   * the mutation tick, not when the user finally reaches it. */
  const observe = (): void => {
    if (observer !== undefined || typeof MutationObserver !== "function") return;
    observer = new MutationObserver(() => {
      if (!inertState(state)) return;
      markAll();
      if (composerFrozen(state)) freezeComposer();
    });
    observer.observe(root, { childList: true, subtree: true });
  };

  const stopObserving = (): void => {
    observer?.disconnect();
    observer = undefined;
  };

  const swallow = (event: Event): void => {
    event.preventDefault();
    event.stopImmediatePropagation();
  };

  /** The marked attribute is the fast path; a control that appeared since the
   * last apply is marked synchronously so one tick of drift cannot emit. */
  const inert = (event: Event): boolean => {
    if (gated(event.target)) return true;
    markAll();
    return gated(event.target);
  };

  const onClick = (event: Event): void => {
    if (!inertState(state)) return;
    if (inert(event)) swallow(event);
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    if (isImeComposing(event)) return;
    if (!inertState(state)) return;
    const key = event.key;
    if (key !== "Enter" && key !== " " && key !== "Spacebar") return;
    if (inert(event)) {
      swallow(event);
      return;
    }
    // Typing stays possible in every state; only Enter-to-send is a
    // command. Shift+Enter is a newline, never a send.
    const input = options.composerInput();
    if (key === "Enter" && !event.shiftKey && input !== null && event.target instanceof Node && input.contains(event.target)) {
      swallow(event);
    }
  };

  root.addEventListener("click", onClick, true);
  root.addEventListener("keydown", onKeyDown as EventListener, true);

  return {
    apply(next) {
      state = next;
      if (!inertState(next)) {
        unmarkAll();
        thawComposer();
        stopObserving();
        return;
      }
      markAll();
      if (composerFrozen(next)) freezeComposer();
      else thawComposer();
      observe();
    },
    dispose() {
      root.removeEventListener("click", onClick, true);
      root.removeEventListener("keydown", onKeyDown as EventListener, true);
      stopObserving();
      unmarkAll();
      thawComposer();
    },
  };
}
