// Copy control and disclosure of the tool row: the host-confirmed Copy button
// with its bounded pending state and the keyed raw-detail disclosure. Split
// from toolRow.ts unchanged.

import { type DisclosureKey } from "./viewPreferences.js";
import { allocateDomId } from "./domId.js";
import { createDisclosureGlyph } from "./disclosureGlyph.js";
import { applyDisclosureOpen } from "./disclosure.js";
import { h } from "./dom.js";
import type { ToolRowEnv } from "./toolRowTypes.js";

export type CopyOutcome = "copied" | "missing" | "no-adapter" | "failed";
type CopyState = "idle" | "pending" | "copied" | "failed" | "truncated";

/** A host-confirmed Copy or a Review loading state can never
 * outlive this bound. Three sequential host hops justify the value; a late
 * host frame still wins, so a false timeout is self-correcting. */
export const CAPTURED_PENDING_DEADLINE_MS = 10_000;

const COPY_TRUNCATED_TITLE: Record<"input" | "output", string> = {
  input: "Raw input was truncated at 100 KB and cannot be copied in full.",
  output: "Raw output was truncated at 100 KB and cannot be copied in full.",
};

/** Reason codes never reach the DOM; fixed literals only. */
function copyStatusText(field: "input" | "output", outcome: CopyOutcome): string {
  return outcome === "copied" ? `Copied raw ${field}.` : "Copy failed.";
}

/** A native disclosure: stable button toggle + hidden-excluded detail. */
export interface Disclosure {
  wrap: HTMLElement;
  toggle: HTMLButtonElement;
  detail: HTMLElement;
  copy: CopyControl | null;
  setOpen(open: boolean): void;
  dispose(): void;
}

export interface CopyControl {
  button: HTMLButtonElement;
  status: HTMLElement;
  setOutcome(outcome: CopyOutcome): void;
  setTruncated(truncated: boolean): void;
  dispose(): void;
}

/** One keyed row-local status carrier beside the disclosure head. */
function mountCopyControl(field: "input" | "output", env: ToolRowEnv, toolCallId: () => string): CopyControl {
  const button = h("button", "copy-btn");
  button.textContent = "Copy";
  button.setAttribute("aria-label", `Copy raw ${field}`);
  // The button label is the only visible failure indicator; the polite live
  // region stays in the DOM for assistive tech.
  const status = h("div", "copy-status sr-only");
  status.setAttribute("aria-live", "polite");
  status.dataset.copyStatusKey = field;

  let state: CopyState = "idle";
  let truncated = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  const setDisabled = (value: boolean): void => {
    button.disabled = value;
    if (value) button.setAttribute("aria-disabled", "true");
    else button.removeAttribute("aria-disabled");
  };
  const clearDeadline = (): void => {
    if (deadline === undefined) return;
    if (typeof clearTimeout === "function") clearTimeout(deadline);
    deadline = undefined;
  };
  const apply = (): void => {
    // Pending is the only state with a bound; every other state ends it.
    if (state !== "pending") clearDeadline();
    button.setAttribute("data-copy-state", state);
    if (state === "truncated") {
      button.title = COPY_TRUNCATED_TITLE[field];
    } else if (button.title !== "") {
      // A field that stops being truncated keeps no stale title.
      button.title = "";
      button.removeAttribute("title");
    }
    if (state === "pending") {
      button.textContent = "Copy…";
      setDisabled(true);
    } else if (state === "copied") {
      button.textContent = "Copied";
      setDisabled(false);
    } else if (state === "failed") {
      button.textContent = "Copy failed";
      setDisabled(false);
    } else if (state === "truncated") {
      button.textContent = "Copy";
      setDisabled(true);
    } else {
      button.textContent = "Copy";
      setDisabled(false);
    }
  };
  const armDeadline = (): void => {
    if (typeof setTimeout !== "function") return;
    clearDeadline();
    deadline = setTimeout(() => {
      deadline = undefined;
      if (state !== "pending") return;
      // The same exit a failed host outcome takes: a fixed literal, an
      // enabled control and no host-supplied string or focus move.
      state = "failed";
      apply();
      status.textContent = "Copy failed";
    }, CAPTURED_PENDING_DEADLINE_MS);
  };
  button.addEventListener("click", () => {
    if (button.disabled) return;
    if (env.hostConfirmedCopy !== true) {
      // VSIX path: immediate feedback, no status carrier and no timer-driven
      // host promise. Kept byte-for-byte in behavior.
      env.emit({ t: "copy-raw", toolCallId: toolCallId(), field });
      button.textContent = "Copied";
      if (typeof setTimeout === "function") {
        if (timer !== undefined) clearTimeout(timer);
        timer = setTimeout(() => { button.textContent = "Copy"; }, 1000);
      }
      return;
    }
    // State and deadline land BEFORE the emit, so an outcome the
    // emitter reports synchronously is never overwritten or stranded.
    state = "pending";
    status.textContent = "";
    apply();
    armDeadline();
    env.emit({ t: "copy-raw", toolCallId: toolCallId(), field });
  });
  apply();
  return {
    button, status,
    setOutcome(outcome) {
      if (env.hostConfirmedCopy !== true) return;
      clearDeadline();
      if (timer !== undefined) { clearTimeout(timer); timer = undefined; }
      state = outcome === "copied" ? "copied" : "failed";
      apply();
      // A failure is one chat message in the bar (4F); the button label stays
      // the visible state and the live region carries only the success word.
      status.textContent = outcome === "copied" ? copyStatusText(field, outcome) : "";
      if (outcome === "copied" && typeof setTimeout === "function") {
        timer = setTimeout(() => {
          status.textContent = "";
          if (state === "copied") { state = "idle"; apply(); }
        }, 1000);
      }
    },
    setTruncated(next) {
      truncated = next;
      if (!truncated && (state === "pending" || state === "copied" || state === "failed")) {
        apply();
        return;
      }
      state = truncated ? "truncated" : "idle";
      apply();
    },
    dispose() {
      if (timer !== undefined) clearTimeout(timer);
      clearDeadline();
    },
  };
}

export function mountDisclosure(label: string, html: string, key: DisclosureKey, env: ToolRowEnv, copyField: "input" | "output" | null, toolCallId: () => string, isTruncated: () => boolean = () => false): Disclosure & { copy: CopyControl | null } {
  const wrap = h("div", "disclosure");
  wrap.id = allocateDomId("disclosure");
  const head = h("div", "disclosure-head");
  const toggle = h("button", "toggle") as HTMLButtonElement;
  toggle.setAttribute("aria-label", label);
  toggle.setAttribute("aria-expanded", "false");
  const detail = h("div", "raw-detail");
  detail.id = allocateDomId("disclosure-detail");
  detail.innerHTML = html; // host-built escaped text, never markdown
  toggle.setAttribute("aria-controls", detail.id);
  const glyph = createDisclosureGlyph(env.presentation === "refreshed" ? 12 : 14);
  toggle.appendChild(glyph.el);
  const labelSpan = h("span");
  labelSpan.textContent = label;
  toggle.appendChild(labelSpan);
  let copy: CopyControl | null = null;
  if (copyField !== null) {
    copy = mountCopyControl(copyField, env, toolCallId);
    copy.setTruncated(isTruncated());
    head.append(toggle, copy.button);
  } else {
    head.appendChild(toggle);
  }
  const apply = (open: boolean): void => {
    applyDisclosureOpen(open, wrap, toggle, glyph, detail);
  };
  toggle.addEventListener("click", () => {
    const open = env.prefs.isOpen(key);
    env.prefs.setExplicit(key, !open);
    apply(!open);
  });
  wrap.append(head, detail);
  if (copy !== null && env.hostConfirmedCopy === true) wrap.append(copy.status);
  return {
    wrap, toggle, detail,
    setOpen: apply,
    copy,
    dispose() { copy?.dispose(); },
  };
}
