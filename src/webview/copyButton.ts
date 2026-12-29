// Copy feedback shared by the code-block chrome, the auth card and the tool row.
// A bridge-driven button reports the bridge's own outcome; the tool row's
// host-confirmed control keeps its keyed outcome API over the same primitives.

import { h } from "./dom.js";

/** How long the "Copied" label lives on a bridge-driven button. */
export const COPY_LABEL_MS = 1500;
/** How long a host-confirmed "Copied" state lives before it returns to idle. */
export const COPY_CONFIRMED_MS = 1000;

export type CopyResult = "copied" | "copy-failed";
export type CopyOutcome = "copied" | "missing" | "no-adapter" | "failed";

export interface CopyButtonOptions {
  label?: string;
  ariaLabel?: string;
  className?: string;
  attributes?: Record<string, string>;
  /** Text read at click time, so a rebuilt body is never copied stale. */
  getText: () => string;
  /** Copy the text; a rejected promise or a synchronous throw is "copy-failed". */
  copy: (text: string) => Promise<CopyResult>;
  /** The label after a confirmed copy; omitted keeps the label unchanged. */
  copiedLabel?: string;
  /** How long before the label returns to `label`; 0 keeps it. */
  feedbackMs?: number;
  doc?: Document;
  onOutcome?(outcome: CopyResult): void;
}

export interface CopyButton {
  readonly button: HTMLButtonElement;
  dispose(): void;
}

/** The bridge-driven Copy button: press invokes the copy bridge and reports its
 * own outcome; failures never claim success. */
export function mountCopyButton(options: CopyButtonOptions): CopyButton {
  const doc = options.doc ?? document;
  const button = h("button", options.className, doc);
  button.setAttribute("type", "button");
  button.textContent = options.label ?? "Copy";
  if (options.ariaLabel !== undefined) button.setAttribute("aria-label", options.ariaLabel);
  for (const [name, value] of Object.entries(options.attributes ?? {})) button.setAttribute(name, value);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  const clearTimer = (): void => {
    if (timer === undefined) return;
    if (typeof clearTimeout === "function") clearTimeout(timer);
    timer = undefined;
  };
  const settle = (outcome: CopyResult): void => {
    if (disposed) return;
    options.onOutcome?.(outcome);
    if (outcome !== "copied" || options.copiedLabel === undefined) return;
    button.textContent = options.copiedLabel;
    const ms = options.feedbackMs ?? COPY_LABEL_MS;
    if (ms <= 0 || typeof setTimeout !== "function") return;
    clearTimer();
    timer = setTimeout(() => {
      timer = undefined;
      if (!disposed) button.textContent = options.label ?? "Copy";
    }, ms);
  };
  button.addEventListener("click", () => {
    let pending: Promise<CopyResult>;
    try {
      pending = Promise.resolve(options.copy(options.getText()));
    } catch {
      settle("copy-failed");
      return;
    }
    void pending.then(settle, () => settle("copy-failed"));
  });
  return {
    button,
    dispose() {
      disposed = true;
      clearTimer();
    },
  };
}

export interface HostCopyControlOptions {
  field: "input" | "output";
  hostConfirmedCopy: boolean;
  truncated(): boolean;
  toolCallId(): string;
  emit(intent: { t: "copy-raw"; toolCallId: string; field: "input" | "output" }): void;
}

export interface HostCopyControl {
  button: HTMLButtonElement;
  status: HTMLElement;
  setOutcome(outcome: CopyOutcome): void;
  setTruncated(truncated: boolean): void;
  dispose(): void;
}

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

/** The tool row's keyed Copy control: browser rows wait for a host outcome
 * (with a bounded pending deadline), VSIX rows keep immediate feedback. */
export function mountHostCopyControl(options: HostCopyControlOptions): HostCopyControl {
  const { field, hostConfirmedCopy } = options;
  const button = h("button", "copy-btn");
  button.dataset.role = "copy-btn";
  button.dataset.copyField = field;
  button.textContent = "Copy";
  button.setAttribute("aria-label", `Copy raw ${field}`);
  // The button label is the only visible failure indicator; the polite live
  // region stays in the DOM for assistive tech.
  const status = h("div", "copy-status sr-only");
  status.dataset.role = "copy-status";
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
    if (!hostConfirmedCopy) {
      // VSIX path: immediate feedback, no status carrier and no timer-driven
      // host promise. Kept byte-for-byte in behavior.
      options.emit({ t: "copy-raw", toolCallId: options.toolCallId(), field });
      button.textContent = "Copied";
      if (typeof setTimeout === "function") {
        if (timer !== undefined) clearTimeout(timer);
        timer = setTimeout(() => { button.textContent = "Copy"; }, COPY_CONFIRMED_MS);
      }
      return;
    }
    // State and deadline land BEFORE the emit, so an outcome the
    // emitter reports synchronously is never overwritten or stranded.
    state = "pending";
    status.textContent = "";
    apply();
    armDeadline();
    options.emit({ t: "copy-raw", toolCallId: options.toolCallId(), field });
  });
  apply();
  return {
    button,
    status,
    setOutcome(outcome) {
      if (!hostConfirmedCopy) return;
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
        }, COPY_CONFIRMED_MS);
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
