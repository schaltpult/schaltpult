// Copy control and disclosure of the tool row: the host-confirmed Copy button
// with its bounded pending state and the keyed raw-detail disclosure. Split
// from toolRow.ts unchanged.

import { type DisclosureKey } from "./viewPreferences.js";
import { allocateDomId } from "./domId.js";
import { createDisclosureGlyph } from "./disclosureGlyph.js";
import { applyDisclosureOpen } from "./disclosure.js";
import { h } from "./dom.js";
import type { ToolRowEnv } from "./toolRowTypes.js";
import { CAPTURED_PENDING_DEADLINE_MS, mountHostCopyControl, type CopyOutcome, type HostCopyControl } from "./copyButton.js";

export { CAPTURED_PENDING_DEADLINE_MS };
export type { CopyOutcome };

/** A native disclosure: stable button toggle + hidden-excluded detail. */
export interface Disclosure {
  wrap: HTMLElement;
  toggle: HTMLButtonElement;
  detail: HTMLElement;
  copy: CopyControl | null;
  setOpen(open: boolean): void;
  dispose(): void;
}

type CopyControl = HostCopyControl;

/** One keyed row-local status carrier beside the disclosure head. */
function mountCopyControl(field: "input" | "output", env: ToolRowEnv, toolCallId: () => string): CopyControl {
  return mountHostCopyControl({
    field,
    hostConfirmedCopy: env.hostConfirmedCopy === true,
    truncated: () => false,
    toolCallId,
    emit: intent => env.emit(intent),
  });
}

export function mountDisclosure(label: string, html: string, key: DisclosureKey, env: ToolRowEnv, copyField: "input" | "output" | null, toolCallId: () => string, isTruncated: () => boolean = () => false): Disclosure & { copy: CopyControl | null } {
  const wrap = h("div", "disclosure");
  wrap.dataset.role = "tool-disclosure";
  if (copyField !== null) wrap.dataset.field = copyField;
  wrap.id = allocateDomId("disclosure");
  const head = h("div", "disclosure-head");
  const toggle = h("button", "toggle") as HTMLButtonElement;
  toggle.setAttribute("aria-label", label);
  toggle.setAttribute("aria-expanded", "false");
  const detail = h("div", "raw-detail");
  detail.dataset.role = "raw-detail";
  detail.id = allocateDomId("disclosure-detail");
  detail.innerHTML = html; // host-built escaped text, never markdown
  toggle.setAttribute("aria-controls", detail.id);
  const glyph = createDisclosureGlyph(12);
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
