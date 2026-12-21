// 06.1 BRIEF step 2: the bottom status bar — compact session controls
// (one shared editable picker per option + Options opener) and context
// statistics. Pure render module: no vscode import, state in → DOM out.
// All agent-supplied labels/values/cost strings render via
// textContent/attribute assignment only.

import type { UsageView } from "../wire/protocol.js";
import { getOwnValue } from "../storage/dictionary.js";
import { costString } from "../presentation/backgroundText.js";
import { buildOptionsPanel } from "../presentation/sessionOptions.js";
import type { OptionsCategory, PanelPicker } from "../presentation/sessionOptions.js";
import { createOptionPicker, disposeOptionPicker, updateOptionPicker } from "./optionPicker.js";
import { icon } from "./icons.js";
import type { FieldRef } from "../messages/model.js";
import type {
  SessionOptionsView,
} from "../domain/acpProjection.js";
import { activeElement, h } from "./dom.js";

// --- Wire shapes: the Lite aliases now point at the one
// canonical pure projection — no forked browser semantics, and the runtime
// dependency graph stays browser-side pure. ---

export type SessionOptionsLite = SessionOptionsView;

/** Thin alias over the canonical buildOptionsPanel (one home for the
 * view-model projection; main.ts imports this). */
export function buildPanelLite(view: SessionOptionsLite | null): ReturnType<typeof buildOptionsPanel> {
  return buildOptionsPanel(view);
}

// --- Context statistics (text is the primary representation) ---

/** Human-readable token counts: 950 → "950", 42000 → "42k", 1500000 → "1.5m". */
function abbrevTokens(n: number): string {
  if (n >= 1000000) return `${(n / 1000000).toFixed(1).replace(/\.0$/, "")}m`;
  return n >= 1000 ? `${Math.round(n / 1000)}k` : `${n}`;
}

/** `used`/`size` once both are held; null → no percentage, no meter. */
function windowOf(u: UsageView): { used: number; size: number } | null {
  return u.used !== undefined && u.size !== undefined ? { used: u.used, size: u.size } : null;
}

/** The context numbers alone: `Context used/total (P%)`, a bare token
 * count, or nothing when no number is held. Never an invented percentage. */
function contextNumbers(u: UsageView): string {
  if (u.used === undefined) return "";
  const w = windowOf(u);
  if (w === null || w.size <= 0) return `${abbrevTokens(u.used)} tokens`;
  const pct = Math.round((w.used / w.size) * 100);
  return `Context ${abbrevTokens(w.used)}/${abbrevTokens(w.size)} (${pct}%)`;
}

/** Whether a footer has anything to show (a record may hold no values). */
function hasUsageText(u: UsageView): boolean {
  return contextNumbers(u) !== "" || u.cost !== undefined;
}

/** Exported for the child view's read-only usage footer — one
 * formatter, never a forked copy of the context text. */
export function contextText(u: UsageView): string {
  const numbers = contextNumbers(u);
  const cost = u.cost !== undefined ? costString(u.cost) : "";
  return [numbers, cost].filter((part) => part !== "").join(" · ");
}

/** Tooltip detail: used/capacity/pct (+ cost) — the full data behind the
 * compact text. Threshold states keep their paired text as the prefix. */
export function contextTitle(u: UsageView): string {
  const w = windowOf(u);
  if (w !== null && w.size > 0) return contextText(u);
  const numbers = u.used === undefined ? "" : `${abbrevTokens(u.used)} tokens used`;
  const cost = u.cost !== undefined ? costString(u.cost) : "";
  return [numbers, cost].filter((part) => part !== "").join(" · ");
}

/** The field refs a picker's messages may use: its config id, or the option
 * name the host reports on `option-error`. */
function pickerFields(picker: PanelPicker): FieldRef[] {
  return [`option:${picker.id}`, `option:${picker.name}`];
}

/** Put each current field marker right after its picker's control, in place.
 * The bar owns the marker elements (they move, never copy) and detaches one
 * when its message goes, so this runs after every build and patch. */
function syncMarkers(
  pickers: readonly PanelPicker[],
  controlEls: readonly HTMLElement[],
  cb: StatusBarCallbacks,
): void {
  if (cb.markerFor === undefined) return;
  for (let i = 0; i < pickers.length; i++) {
    const picker = pickers[i];
    const control = controlEls[i];
    if (picker === undefined || control === undefined) continue;
    let anchor: HTMLElement = controlHost(control);
    for (const field of pickerFields(picker)) {
      const marker = cb.markerFor(field);
      if (marker === null) continue;
      if (anchor.nextElementSibling !== marker) anchor.after(marker);
      anchor = marker;
    }
  }
}

/** Add/patch/remove the v2 background indicator without rebuilding the bar. */
function syncBackgroundText(bar: HTMLElement, text: string | undefined): void {
  const value = text ?? "";
  const existing = bar.querySelector("[data-role='status-background']");
  if (value.length === 0) {
    existing?.remove();
    return;
  }
  if (existing == null) {
    const el = h("span", "status-background");
    el.dataset.role = "status-background";
    el.textContent = value;
    bar.appendChild(el);
    return;
  }
  existing.textContent = value;
}

/** Mount one session control with the shared picker. Only Model carries
 * favorites; every other category omits the capability (no stars/group). */
function buildControl(
  category: OptionsCategory,
  picker: PanelPicker,
  state: StatusBarState,
  cb: StatusBarCallbacks,
): HTMLElement {
  const favorites = category === "Model"
    ? { values: getOwnValue(state.favorites, picker.id) ?? [], toggle: cb.onToggleFavorite }
    : undefined;
  const root = createOptionPicker({
    picker,
    pendingValue: getOwnValue(state.pendingPicks, picker.id),
    intents: { select: cb.onSelect },
    ...(favorites !== undefined ? { favorites } : {}),
    variant: "overlay",
    emptyLabel: category === "Model" ? "No models match" : "No matching options",
  }).root;
  root.classList.add("session-control");
  return root;
}

/** A short visible prefix from the host's own picker name, so a
 * bare value like "On" never stands without what it is. Refreshed only; the
 * native bar stays byte-identical. */
function buildControlGroup(name: string, control: HTMLElement): HTMLElement {
  const group = h("span", "session-control-group");
  const label = h("span", "session-control-label");
  label.textContent = name;
  label.title = name;
  label.setAttribute("aria-hidden", "true"); // the control keeps its own name
  group.append(label, control);
  return group;
}

/** The group a control was mounted in, so adjacent chrome (the favorite
 * carrier) lands after the pair rather than inside it. */
function controlHost(control: HTMLElement): HTMLElement {
  const parent = control.parentElement;
  return parent !== null && parent.classList.contains("session-control-group") ? parent : control;
}

/** Apply the context stats (footer text/title/state + meter fill) to an
 * existing footer/meter pair. Reset-first so it is idempotent — used by both
 * the bar build and the usage-only in-place refresh. `refreshed` is
 * the UI refresh stage 4 browser surface; the native bar keeps its DOM. */
function applyStats(footer: HTMLElement, meter: HTMLElement, reported: UsageView | null, refreshed: boolean): void {
  // A report that holds no values shows exactly what no report shows.
  const usage = reported !== null && hasUsageText(reported) ? reported : null;
  const ctx = usage === null ? null : windowOf(usage);
  const hasWindow = ctx !== null && ctx.size > 0;
  const pct = hasWindow && ctx !== null ? Math.round((ctx.used / ctx.size) * 100) : 0;
  const fill = meter.children[0] as HTMLElement | undefined;
  footer.className = "ctx-footer";
  if (refreshed) {
    footer.dataset.state = usage === null ? "unavailable" : "available";
    // No "Context unavailable" chip before the first report; the
    // sentence stays in the tree for assistive tech.
    footer.classList.toggle("sr-only", usage === null);
  }
  footer.title = "";
  meter.classList.remove("hot", "warn");
  if (usage === null) {
    footer.textContent = "Context unavailable"; // before the first report
  } else {
    footer.textContent = contextText(usage);
    const title = contextTitle(usage);
    // Text-plus-color, never color alone: titles carry the state.
    if (hasWindow && pct >= 85) {
      footer.className = "ctx-footer hot";
      footer.title = `Context window is nearly full — ${title}`;
      meter.classList.add("hot");
    } else if (hasWindow && pct >= 65) {
      footer.className = "ctx-footer warn";
      footer.title = `Context window is filling up — ${title}`;
      meter.classList.add("warn");
    } else {
      footer.title = title;
    }
    if (hasWindow && fill) fill.style.width = `${Math.min(pct, 100)}%`;
  }
  meter.style.display = hasWindow ? "" : "none";
}

/** Usage-only refresh of a rendered bar: updates values/text in place
 * instead of rebuilding, so focus and open pickers survive. */
export function updateStatusBarStats(bar: HTMLElement, usage: UsageView | null): void {
  const footer = bar.querySelector("[data-role='ctx-footer']");
  const meter = bar.querySelector(".ctx-meter");
  if (footer && meter) {
    applyStats(footer as HTMLElement, meter as HTMLElement, usage, bar.dataset.presentation === "refreshed");
  }
}

function pickerCategory(
  blocks: ReturnType<typeof buildPanelLite>["blocks"],
  configId: string,
): OptionsCategory | undefined {
  return blocks.find((b) => b.pickers.some((p) => p.id === configId))?.category;
}

/** Patch the session controls in place from new metadata: pickers keep their
 * DOM identity while the config set is unchanged; structural changes (pending
 * toggle, config set change, opener-availability flip, error-line toggle)
 * rebuild the bar — and a genuinely removed focused picker hands focus to the
 * next control, else the opener. */
export function updateStatusBarControls(bar: HTMLElement, state: StatusBarState, cb: StatusBarCallbacks): void {
  // The background text is a live count that can change while the
  // turn stays idle; it must not be gated on the controls cluster.
  syncBackgroundText(bar, state.backgroundText);
  // A capability-narrowed host renders no session-controls cluster; the
  // context stats are refreshed separately by updateStatusBarStats.
  if (state.sessionControls === false) return;
  const controls = bar.querySelector(".status-controls") as HTMLElement | null;
  if (controls === null) return;
  const { blocks, pending } = buildPanelLite(state.sessionOptions);
  const pickers = pending ? [] : blocks.flatMap((b) => b.pickers);
  const controlEls = Array.from(controls.querySelectorAll(".session-control")) as HTMLElement[];
  const opener = controls.querySelector("[data-role='options-opener']") as HTMLButtonElement | null;
  const hasPendingNote = controls.querySelector(".pending-note") != null;
  // The suppressed pending state has no note and no opener.
  const suppressedPending = state.presentation === "refreshed" && state.sessionReady === true && pending;
  const structural =
    (hasPendingNote !== (pending && !suppressedPending))
    || controlEls.length !== pickers.length
    || controlEls.some((c, i) => c.dataset.configId !== pickers[i].id)
    || (suppressedPending ? opener != null : opener == null)
    || (opener != null && opener.disabled === (blocks.length > 0 && !pending));
  if (structural) {
    // Focus fallback: only when focus sat inside a control that vanishes.
    const active = activeElement();
    const focusedId = controlEls.find((c) => active !== null && active !== undefined && c.contains(active))?.dataset.configId;
    const removed = focusedId !== undefined && !pickers.some((p) => p.id === focusedId);
    // Drop the mounted pickers with the bar they belong to.
    for (const control of controlEls) disposeOptionPicker(control);
    const fresh = buildStatusBar(state, cb);
    bar.replaceWith(fresh);
    if (removed) {
      const next = fresh.querySelector(".session-control")?.querySelector(".model-picker-input") as HTMLElement | null | undefined;
      if (next != null) next.focus();
      else (fresh.querySelector("[data-role='options-opener']") as HTMLElement | null)?.focus();
    }
    return;
  }
  for (let i = 0; i < pickers.length; i++) {
    const control = controlEls[i];
    const picker = pickers[i];
    if (control === undefined || picker === undefined) continue;
    // The host may rename a picker without a structural change.
    const group = control.parentElement;
    const label = group !== null && group.classList.contains("session-control-group")
      ? group.querySelector(".session-control-label")
      : null;
    if (label !== null) {
      label.textContent = picker.name;
      label.setAttribute("title", picker.name);
    }
    const category = pickerCategory(blocks, picker.id);
    const favorites = category === "Model"
      ? { values: getOwnValue(state.favorites, picker.id) ?? [], toggle: cb.onToggleFavorite }
      : undefined;
    updateOptionPicker(control, {
      picker,
      pendingValue: getOwnValue(state.pendingPicks, picker.id),
      intents: { select: cb.onSelect },
      ...(favorites !== undefined ? { favorites } : {}),
      variant: "overlay",
      emptyLabel: category === "Model" ? "No models match" : "No matching options",
    });
  }
  syncMarkers(pickers, controlEls, cb);
}

// --- Bar builder -------------------------------------------------------------

export type StatusBarState = {
  sessionOptions: SessionOptionsLite | null;
  usage: UsageView | null;
  pendingPicks: Record<string, string>;
  /** Per configId favorite values pushed by the host. */
  favorites: Record<string, readonly string[]>;
  /** Omitted = offered (native). `false` omits the whole session-controls
   * cluster while the context stats stay. */
  sessionControls?: boolean;
  /** The browser-only composer card's toolbar. Omitted for
   * the native VSIX mount, whose bar and DOM stay byte-identical. */
  presentation?: "refreshed";
  /** The host's session-ready fact. In the refreshed bar a ready
   * session with no advertised options renders nothing instead of a pill that
   * shimmers for ever. Omitted = not known (native keeps the pending pill). */
  sessionReady?: boolean;
  /** v2: host-built "N background tasks"; empty/absent = no indicator. */
  backgroundText?: string;
};
export type StatusBarCallbacks = {
  onSelect: (configId: string, value: string) => void;
  onToggleFavorite: (configId: string, value: string, favorite: boolean) => void;
  onOpenOptions: () => void;
  /** The message bar's field marker for one field, or null when it has no
   * current message. Asked again on every build and patch. */
  markerFor?: (field: FieldRef) => HTMLElement | null;
};

/** One bar: session-controls cluster (pickers + Options opener) left, context
 * stats right. `[data-role='options-opener']` and `[data-role='ctx-footer']` ids are preserved (focus
 * restoration and footer tests target them). */
export function buildStatusBar(state: StatusBarState, cb: StatusBarCallbacks): HTMLElement {
  const bar = h("div", "status-bar");
  bar.dataset.role = "status-bar";
  bar.setAttribute("aria-label", "Session status");
  const refreshed = state.presentation === "refreshed";
  if (refreshed) bar.dataset.presentation = "refreshed";

  if (state.sessionControls !== false) {
    const controls = h("div", "status-controls");
    const { blocks, pending } = buildPanelLite(state.sessionOptions);
    // Ready + null options = the agent advertises none. Render
    // nothing rather than a skeleton that implies a pending answer.
    const suppressedPending = refreshed && state.sessionReady === true && pending;
    if (pending && !suppressedPending) {
      // Provisional chat: compact pending state, never disabled controls.
      const note = h("span", refreshed ? "pending-note acp-skeleton" : "pending-note");
      if (refreshed) {
        // Stage 4: the pill is the visible form; the sentence stays as content
        // for AT and for the specs that assert the text.
        const text = h("span", "sr-only");
        text.textContent = "Session options — pending";
        note.appendChild(text);
      } else {
        note.textContent = "Session options — pending";
      }
      controls.appendChild(note);
    } else if (!pending) {
      const built: { picker: PanelPicker; control: HTMLElement }[] = [];
      for (const block of blocks) {
        for (const picker of block.pickers) {
          const control = buildControl(block.category, picker, state, cb);
          const host = refreshed ? buildControlGroup(picker.name, control) : control;
          controls.appendChild(host);
          built.push({ picker, control });
        }
      }
      const opener = h("button", refreshed ? "options-opener acp-icon-btn" : "options-opener");
      opener.dataset.role = "options-opener";
      if (refreshed) {
        // An icon with an accessible name and a tooltip — a text
        // button in a row of icons reads as status, not as an action.
        opener.append(icon("sliders-horizontal", 16));
        const label = h("span", "sr-only");
        label.textContent = "Session options";
        opener.append(label);
        opener.setAttribute("aria-label", "Session options");
        opener.title = "Open session options";
      } else {
        opener.textContent = "Session options";
        opener.setAttribute("aria-label", "Open session options");
      }
      if (blocks.length === 0) {
        // Opener visible but disabled with an accessible explanation.
        opener.disabled = true;
        opener.setAttribute("aria-disabled", "true");
        opener.title = "This agent has no session options";
      } else {
        opener.addEventListener("click", () => cb.onOpenOptions());
      }
      controls.appendChild(opener);
      // Failures about a picker are message-bar entries; the picker carries a marker.
      syncMarkers(built.map((b) => b.picker), built.map((b) => b.control), cb);
    }
    bar.appendChild(controls);
  }

  const stats = h("div", "status-stats");
  const footer = h("div", "ctx-footer");
  footer.dataset.role = "ctx-footer";
  // A small inline meter supplements the text, never replaces it.
  const meter = h("div", "ctx-meter");
  meter.setAttribute("aria-hidden", "true");
  const fill = h("div", "ctx-meter-fill");
  meter.appendChild(fill);
  applyStats(footer, meter, state.usage, refreshed); // capacity unavailable → no meter
  stats.append(footer, meter);
  bar.appendChild(stats);
  // v2 only: the v1 bar has no backgroundText and stays byte-identical.
  const backgroundText = state.backgroundText ?? "";
  if (backgroundText.length > 0) {
    const background = h("span", "status-background");
    background.dataset.role = "status-background";
    background.textContent = backgroundText;
    bar.appendChild(background);
  }
  return bar;
}
