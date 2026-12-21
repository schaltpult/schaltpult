// The collapsible thought row with its mm:ss clock. Moved out of
// createTimelineView; it reads only what its parameters carry.

import { allocateDomId } from "../domId.js";
import { createDisclosureGlyph } from "../disclosureGlyph.js";
import { applyDisclosureOpen } from "../disclosure.js";
import { icon } from "../icons.js";
import { type DisclosureKey } from "../viewPreferences.js";
import { h } from "../dom.js";
import type { DecorateCodeBlocks, Item, ThoughtRowHandle, TimelineEnv } from "../timelineView.js";

/** Collapsible thought row with a truthful mm:ss clock.
 * Running defaults open and ticks; done defaults collapsed and freezes at
 * endedAt − createdAt. An explicit toggle always wins over both defaults. */
export function buildThoughtRow(item: Item, env: TimelineEnv, refreshed: boolean, decorateCodeBlocks: DecorateCodeBlocks, formatElapsed: (ms: number) => string, thoughtRows: Map<string, ThoughtRowHandle>): HTMLElement {
  const id = typeof item.id === "string" ? item.id : "";
  const key = (): DisclosureKey => ({ chatId: env.chatId(), scope: env.scope(), itemId: id, kind: "thought" });
  const row = h("article", "row md thought");
  row.dataset.id = id;
  const bodyId = allocateDomId("thought-body");
  const head = h("div", "thought-head");
  const toggle = h("button", "thought-toggle");
  toggle.setAttribute("type", "button");
  toggle.setAttribute("aria-label", "Toggle reasoning");
  toggle.setAttribute("aria-controls", bodyId);
  const glyph = createDisclosureGlyph(refreshed ? 12 : 14);
  toggle.appendChild(glyph.el);
  const label = h("span", "thought-label");
  label.textContent = "Reasoning";
  if (refreshed) {
    // One card, one leading chevron and the brain kind glyph.
    row.dataset.presentation = "refreshed";
    toggle.appendChild(icon("brain", 14));
  }
  toggle.appendChild(label);
  const body = h("div", "thought-body md");
  body.id = bodyId;
  head.appendChild(toggle);
  row.append(head, body);

  let elapsed: HTMLElement | null = null;
  let timer: ReturnType<typeof setInterval> | undefined;
  // Local item view: never mutate the message object the view was handed.
  let current: Item = { ...item };

  const createdAtOf = (): number | undefined =>
    typeof current.createdAt === "number" && Number.isFinite(current.createdAt) ? current.createdAt : undefined;
  const endedAtOf = (): number | undefined =>
    typeof current.endedAt === "number" && Number.isFinite(current.endedAt) ? current.endedAt : undefined;
  const stopTimer = (): void => {
    if (timer !== undefined && typeof clearInterval === "function") clearInterval(timer);
    timer = undefined;
  };
  const dropElapsed = (): void => {
    elapsed?.remove();
    elapsed = null;
    toggle.removeAttribute("aria-describedby");
  };
  const syncClock = (): void => {
    const created = createdAtOf();
    if (created === undefined) { dropElapsed(); stopTimer(); return; } // no clock without a host createdAt
    const ms = (endedAtOf() ?? Date.now()) - created;
    // A sub-second refreshed run reads as "now"; it never earns
    // a 00:00 chip. The native row keeps its shipped clock.
    if (!refreshed || ms >= 1000) {
      if (elapsed === null) {
        elapsed = h("span", "thought-elapsed");
        elapsed.id = allocateDomId("thought-elapsed");
        // UI review 25: focus on the toggle announces the duration too.
        toggle.setAttribute("aria-describedby", elapsed.id);
        // The chip is a right-aligned sibling of the head control.
        (refreshed ? head : toggle).appendChild(elapsed);
      }
      elapsed.textContent = formatElapsed(ms);
    } else {
      dropElapsed();
    }
    if (endedAtOf() !== undefined) { stopTimer(); return; } // frozen at the run's end
    // One interval per mounted running row; patches only refresh the label.
    // The fake-DOM vm has no host timers: the mounted label is what it shows.
    if (typeof setInterval !== "function" || timer !== undefined) return;
    timer = setInterval(syncClock, 1000);
  };
  const applyOpen = (open: boolean): void => {
    applyDisclosureOpen(open, row, toggle, glyph, body);
  };
  const resolveOpen = (): boolean => {
    // An explicit per-row choice always wins; the
    // mode applies only to rows without one. `show` expands everything,
    // `collapsed` folds everything, `auto` keeps the running/done
    // default; `hide` is the timeline's mount filter and never changes a
    // mounted row's openness here.
    if (env.prefs.hasExplicitChoice(key())) return env.prefs.isOpen(key());
    const mode = env.visibility?.reasoningMode({ chatId: env.chatId(), scope: env.scope() }) ?? "auto";
    if (mode === "show") return true;
    if (mode === "collapsed") return false;
    return endedAtOf() === undefined;
  };
  toggle.addEventListener("click", () => {
    const open = resolveOpen();
    env.prefs.setExplicit(key(), !open);
    applyOpen(!open);
  });

  const handle: ThoughtRowHandle = {
    update(next: Item) {
      const hadEnded = endedAtOf() !== undefined;
      current = { ...next };
      // Finalizing the run auto-collapses once — only without a user choice.
      if (!hadEnded && endedAtOf() !== undefined && !env.prefs.hasExplicitChoice(key())) {
        env.prefs.setDefault(key(), false);
      }
      body.innerHTML = String(current.html ?? "");
      if (refreshed) decorateCodeBlocks(body, env.copyText);
      applyOpen(resolveOpen());
      syncClock();
    },
    reResolve: () => applyOpen(resolveOpen()),
    item: (): Item => ({ ...current }),
    dispose: stopTimer,
  };
  thoughtRows.set(id, handle);
  // Initial mount runs the same path as an update (one writer, no drift).
  handle.update(item);
  return row;
}
