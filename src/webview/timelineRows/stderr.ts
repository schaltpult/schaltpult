// The stderr transcript row (plain and refreshed run-aware). Moved out of
// createTimelineView; it reads only what its parameters carry.

import { allocateDomId } from "../domId.js";
import { createDisclosureGlyph } from "../disclosureGlyph.js";
import { applyDisclosureOpen } from "../disclosure.js";
import { icon } from "../icons.js";
import { type DisclosureKey } from "../viewPreferences.js";
import { h } from "../dom.js";
import type { Item, StderrRunRow, TimelineEnv } from "../timelineView.js";

export const STDERR_CAP = 2000;

/** Last STDERR_CAP characters of raw; cut marks that the start was dropped. */
export function stderrTail(raw: string): { text: string; cut: boolean } {
  if (raw.length <= STDERR_CAP) return { text: raw, cut: false };
  return { text: raw.slice(raw.length - STDERR_CAP), cut: true };
}

/** 3d.5: the run head's visible count word (always a word, never a glyph). */
function stderrCountLabel(count: number): string {
  return `${count} stderr message${count === 1 ? "" : "s"}`;
}

/** Stderr before the first prompt is start-up noise, not
 * transcript content — one quiet row with the same disclosure. */
function startupStderrLabel(count: number): string {
  return `Agent started · ${count} log line${count === 1 ? "" : "s"}`;
}

export function buildStderrRow(item: Item, env: TimelineEnv, refreshed: boolean, restyleStderrRunAround: (node: Element | null | undefined) => void, stderrRows: Map<string, (next: Item) => void>, stderrRunRows: Map<string, StderrRunRow>): HTMLElement {
  const id = typeof item.id === "string" ? item.id : "";
  const key = (): DisclosureKey => ({ chatId: env.chatId(), scope: env.scope(), itemId: id, kind: "stderr" });
  const row = h("div", "row stderr");
  row.dataset.id = id;
  const textEl = h("div", "text");
  textEl.id = allocateDomId("stderr-text");
  // A native button toggle with disclosure wiring — keyboard reachable.
  const toggle = h("button", "toggle");
  toggle.setAttribute("aria-controls", textEl.id);
  if (!refreshed) toggle.setAttribute("aria-label", "Toggle stderr diagnostics");
  const glyph = createDisclosureGlyph(14);
  const label = h("span", "stderr-label");
  label.textContent = refreshed ? stderrCountLabel(1) : "stderr";
  if (refreshed) {
    row.dataset.presentation = "refreshed";
    // A lone chunk is a run of one; the first restyle re-counts it.
    row.dataset.stderrCount = "1";
    toggle.append(icon("terminal", 14), label, glyph.el);
  } else {
    toggle.append(glyph.el, label);
  }
  const applyOpen = (open: boolean): void => {
    applyDisclosureOpen(open, row, toggle, glyph, textEl);
  };
  /** 3d.5: the refreshed head's own body — the icons and the count word stay. */
  const applyHeadBody = (open: boolean): void => {
    row.classList.toggle("open", open);
    toggle.setAttribute("aria-expanded", String(open));
    if (open) textEl.removeAttribute("hidden");
    else textEl.setAttribute("hidden", "");
  };
  let runRole: "head" | "member" = "head";
  toggle.addEventListener("click", () => {
    const open = env.prefs.isOpen(key());
    env.prefs.setExplicit(key(), !open);
    if (refreshed) restyleStderrRunAround(row);
    else applyOpen(!open);
  });
  const render = (): void => {
    const { text, cut } = stderrTail(String(item.text ?? ""));
    textEl.textContent = cut ? `…${text}` : text;
    if (!refreshed) applyOpen(env.prefs.isOpen(key()));
    else if (runRole === "member") {
      // A member's own disclosure is the run's: its text is either hidden
      // with the whole row or shown with the expanded run.
      row.classList.add("open");
      textEl.removeAttribute("hidden");
    } else applyHeadBody(env.prefs.isOpen(key()));
  };
  render();
  row.append(toggle, textEl);
  stderrRows.set(id, (next: Item) => {
    Object.assign(item, next);
    render();
  });
  if (refreshed) {
    stderrRunRows.set(id, {
      row,
      textId: textEl.id,
      applyRun(role, open, count, controls, startup, tail) {
        runRole = role;
        // The tail row sits next to the first user message and
        // carries the tightened margin; hidden members keep that adjacency.
        if (tail) row.dataset.stderrTail = "1";
        else delete row.dataset.stderrTail;
        if (role === "member") {
          // 3d.5: members keep their own text node; only the run's head is a
          // control. The row itself carries the hidden state.
          delete row.dataset.stderrCount;
          delete row.dataset.stderrStartup;
          row.dataset.stderrMember = "1";
          // A row that was briefly a head keeps its own count word, never a
          // stale run label (live and restored transcripts must read alike).
          label.textContent = stderrCountLabel(1);
          toggle.hidden = true;
          row.hidden = !open;
          row.classList.add("open");
          textEl.removeAttribute("hidden");
          return;
        }
        row.hidden = false;
        delete row.dataset.stderrMember;
        row.dataset.stderrCount = String(count);
        if (startup) row.dataset.stderrStartup = "1";
        else delete row.dataset.stderrStartup;
        toggle.hidden = false;
        label.textContent = startup ? startupStderrLabel(count) : stderrCountLabel(count);
        toggle.setAttribute("aria-controls", controls.join(" "));
        glyph.setOpen(open);
        applyHeadBody(open);
      },
    });
  }
  return row;
}
