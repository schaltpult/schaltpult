// The tool row as a self-contained component with a
// mount/update/dispose lifecycle and a narrow typed intent emitter. Patches
// update the SAME logical controls in place — the host html lands only in the
// content sink, raw text stays host-escaped and capped — so the user's open
// disclosures and focused action survive streaming updates. Disclosure
// state lives in ViewPreferences keyed by chat/item/kind (per-chat,
// view-only, never persisted).

import type { DisclosureKey } from "./viewPreferences.js";
import { allocateDomId } from "./domId.js";
import { createDisclosureGlyph } from "./disclosureGlyph.js";
import { applyDisclosureOpen } from "./disclosure.js";
import { icon, type IconName } from "./icons.js";
import { h } from "./dom.js";
import { basename } from "../util/format.js";
import { fieldsOf, isObjectLike } from "../util/guards.js";
import type { VisibilityMode } from "../wire/visibilityMode.js";
import { CAPTURED_PENDING_DEADLINE_MS, mountDisclosure, type CopyOutcome, type Disclosure } from "./toolDisclosure.js";
import { mountTerminalBlock, terminalViews, type TerminalBlockHandle } from "./toolTerminal.js";
import { diffTotals } from "../presentation/diffView.js";
import { DIFF_LOCAL_TIMEOUT, applyDiffState, diffAt, mountDiffRow, type DiffSurface } from "./toolDiff.js";
import type { ToolRowItem, DiffViewState, ToolRowEnv, ToolRowHandle } from "./toolRowTypes.js";




/** Stage 3b: the kind glyph a refreshed tool row leads with. Unknown kinds
 * (the protocol allows extensions) fall back to the generic tool icon. */
const KIND_ICONS: Record<string, IconName> = {
  read: "file-search",
  edit: "file-pen",
  delete: "trash-2",
  move: "move",
  search: "search",
  execute: "terminal",
  think: "brain",
  fetch: "globe",
};

export function kindIconName(kind: string): IconName {
  return KIND_ICONS[kind] ?? "wrench";
}

interface StatusChip {
  tone: "ok" | "bad" | "info" | null;
  text: string;
  spinner: boolean;
}

/** Stage 3b: the native row's status words, moved into a chip. The timeline
 * maps protocol statuses to done/failed/running/cancel-requested before they
 * reach the row; the raw spellings stay here so a direct mount keeps its word. */
function statusChip(status: string): StatusChip {
  switch (status) {
    case "done":
    case "completed":
      return { tone: "ok", text: "done", spinner: false };
    case "failed":
      return { tone: "bad", text: "failed", spinner: false };
    case "running":
    case "in_progress":
      return { tone: "info", text: "running", spinner: true };
    case "pending":
      return { tone: null, text: "pending", spinner: false };
    case "cancelled":
    case "cancel-requested":
      return { tone: null, text: status, spinner: false };
    default:
      return { tone: null, text: status, spinner: false };
  }
}

/** Success never draws a pill: the kind icon carries the ok colour and the
 * state word stays in the row as visually hidden text (D-32). */
export function isSuccessStatus(status: string): boolean {
  return status === "done" || status === "completed";
}






/** Signature of the dynamic zone — changed shape/content rebuilds it, pure
 * streaming html/status patches never touch it. */
function dynSignature(item: ToolRowItem, diff: DiffSurface, refreshed: boolean): string {
  const parts: string[] = [];
  const blocks = Array.isArray(item.blocks) ? item.blocks : [];
  for (const block of blocks) {
    if (isObjectLike(block) && block.kind === "label") {
      parts.push(`label:${String(block.label ?? "")}`);
    } else if (isObjectLike(block)) {
      const index = Number(block.index ?? 0);
      const d = fieldsOf(diffAt(item, index));
      const view = diff.states.get(index);
      // Loading is intentionally omitted: activation must not rebuild the
      // dynamic zone, or the focused Review button loses node identity.
      const viewTerm = view === undefined || view.state === "loading" ? "none"
        : `${view.state}:${view.state === "ready" ? `${view.oldText ?? "null"}:${view.newText}:${view.displayPath ?? ""}` : view.reason}`;
      // Refreshed rows render the whole body inline, but the preview only
      // covers the first 2000 chars of newText, so the full (host-capped)
      // newText joins the signature; oldHtml above already covers the old side.
      // A length alone would miss a same-length rewrite past the preview.
      const textTerm = refreshed
        ? `:${d.oldText === null ? "null" : "old"}:${String(d.newText ?? "")}`
        : "";
      // v2 blocks rebuild when their authoritative change list or parsed
      // patch changes; the raw patch is the last-resort body.
      const structuredTerm = Array.isArray(d.changes)
        ? `:structured:${JSON.stringify(d.changes)}:${JSON.stringify(d.files ?? [])}:${String(d.patchText ?? "").length}:${d.patchInvalid === true}:${d.patchTruncated === true}`
        : "";
      parts.push(`diff:${index}:${String(d.path ?? "")}:${String(d.previewHtml ?? "")}:${String(d.oldHtml ?? "")}:${d.oldTruncated === true}:${d.newTruncated === true}:${typeof d.newText}:${viewTerm}${textTerm}${structuredTerm}`);
    }
  }
  const locs = Array.isArray(item.locations) ? item.locations : [];
  for (const l of locs) {
    const loc = fieldsOf(l);
    parts.push(`loc:${String(loc.path ?? "")}:${String(loc.line ?? "")}`);
  }
  return parts.join("|");
}

export function mountToolRow(item: ToolRowItem, env: ToolRowEnv): ToolRowHandle {
  const id = typeof item.id === "string" ? item.id : "";
  const toolKey = (): DisclosureKey => ({ chatId: env.chatId(), scope: env.scope(), itemId: id, kind: "tool" });
  const toolMode = (): VisibilityMode =>
    env.visibility?.toolMode({ chatId: env.chatId(), scope: env.scope() }) ?? "auto";
  const toolCallId = (): string => String(item.toolCallId ?? "");
  const refreshed = env.presentation === "refreshed";

  const root = h("div", "row tool");
  root.dataset.id = id;
  root.dataset.toolCallId = String(item.toolCallId ?? "");
  if (refreshed) root.dataset.presentation = "refreshed";

  const bodyId = allocateDomId("tool-body");
  const toggle = h("button", "tool-toggle");
  toggle.setAttribute("aria-label", "Toggle tool output");
  toggle.setAttribute("aria-controls", bodyId);
  const glyph = createDisclosureGlyph(refreshed ? 12 : 14);
  const title = h("span");
  const statusEl = h("span");
  let kindEl: SVGSVGElement | null = null;
  let kindName: IconName | null = null;
  let kindSpan: HTMLElement | null = null;
  let diffStat: HTMLElement | null = null;
  let diffStatAdd: HTMLElement | null = null;
  let diffStatDel: HTMLElement | null = null;
  if (refreshed) {
    kindName = kindIconName(String(item.kind ?? "other"));
    kindEl = icon(kindName, 16);
    title.className = "tool-target";
    kindSpan = h("span", "sr-only");
    statusEl.className = "acp-chip";
    // The two counts sit before the chip. `role="img"` gives the computed
    // label a role to hang on; a bare span's aria-label is not exposed.
    diffStat = h("span", "tool-diffstat");
    diffStat.setAttribute("role", "img");
    diffStat.hidden = true;
    diffStatAdd = h("span", "diffstat-add tnum");
    diffStatDel = h("span", "diffstat-del tnum");
    diffStat.append(diffStatAdd, diffStatDel);
    toggle.append(glyph.el, kindEl, title, kindSpan, diffStat, statusEl);
  } else {
    toggle.append(glyph.el, title, statusEl);
  }
  const body = h("div", "tool-body");
  body.id = bodyId;
  const content = h("div", "content");
  const dyn = h("div", "tool-dyn");
  body.append(content, dyn);

  const applyOpen = (open: boolean): void => {
    applyDisclosureOpen(open, root, toggle, glyph, body);
  };
  const resolveOpen = (): boolean => {
    // An explicit per-row choice always wins; the mode applies only
    // to rows without one. `show` opens everything, `collapsed` folds
    // everything, `auto` keeps the row's own default (folded, a failure
    // opened once). `hide` is the timeline's mount filter and never
    // reaches a mounted row.
    if (env.prefs.hasExplicitChoice(toolKey())) return env.prefs.isOpen(toolKey());
    const mode = toolMode();
    if (mode === "show") return true;
    if (mode === "collapsed") return false;
    return env.prefs.isOpen(toolKey());
  };
  const chooseOpen = (open: boolean): void => {
    env.prefs.setExplicit(toolKey(), open);
    applyOpen(open);
  };
  toggle.addEventListener("click", () => chooseOpen(!resolveOpen()));

  root.append(toggle, body);

  let inputDisc: Disclosure | null = null;
  let outputDisc: Disclosure | null = null;
  /** v2: terminal blocks update in place, outside the dyn rebuild. */
  const terminalBlocks = new Map<string, TerminalBlockHandle>();
  let terminalZone: HTMLElement | null = null;
  let toolStop: HTMLButtonElement | null = null;
  let signature = "";
  let chipSignature = "";
  let disposed = false;
  const diff: DiffSurface = {
    states: new Map(),
    viewers: new Map(),
    deadlines: new Map(),
    apply(index, state) {
      const raw = diffAt(item, index);
      if (raw === undefined) return;
      const d = fieldsOf(raw);
      const row = root.querySelector<HTMLElement>(`[data-diff-index="${index}"]`);
      if (row === null || row === undefined) return;
      applyDiffState(row, index, d, state, diff);
      // Resync after every transition: a refused-to-loading retry used to
      // leave the stored signature on the refused term, so the next patch
      // rebuilt the zone and replaced the focused Review button.
      signature = dynSignature(item, diff, refreshed);
      const armed = diff.deadlines.get(index);
      if (state.state === "loading") {
        // A host loading frame (captured/answer) never extends the bound.
        if (armed === undefined && typeof setTimeout === "function") {
          const handle = setTimeout(() => {
            diff.deadlines.delete(index);
            const current = diff.states.get(index);
            if (disposed || current === undefined || current.state !== "loading") return;
            diff.apply(index, { state: "refused", reason: DIFF_LOCAL_TIMEOUT });
          }, CAPTURED_PENDING_DEADLINE_MS);
          diff.deadlines.set(index, handle);
        }
      } else if (armed !== undefined) {
        if (typeof clearTimeout === "function") clearTimeout(armed);
        diff.deadlines.delete(index);
      }
    },
  };

  const syncDisclosure = (
    field: "rawInputHtml" | "rawOutputHtml",
    flag: "rawInputTruncated" | "rawOutputTruncated",
    kind: "raw-input" | "raw-output",
    current: Disclosure | null,
  ): Disclosure | null => {
    const html = typeof item[field] === "string" ? (item[field] as string) : "";
    if (html.length === 0) {
      if (current !== null) { current.dispose(); current.wrap.remove(); }
      return null;
    }
    if (current === null) {
      const key: DisclosureKey = { chatId: env.chatId(), scope: env.scope(), itemId: id, kind };
      const copyField = kind === "raw-input" ? "input" : "output";
      const disc = mountDisclosure(
        `Details — raw ${copyField}`, html, key, env, copyField, toolCallId,
        () => item[flag] === true,
      );
      disc.setOpen(env.prefs.isOpen(key));
      return disc;
    }
    if (current.detail.innerHTML !== html) current.detail.innerHTML = html;
    current.copy?.setTruncated(item[flag] === true);
    return current;
  };

  const renderDyn = (): void => {
    const next = dynSignature(item, diff, refreshed);
    if (next === signature && dyn.children.length > 0) return; // untouched — focus identity preserved
    signature = next;
    dyn.textContent = "";
    const blocks = Array.isArray(item.blocks) ? item.blocks : [];
    for (const block of blocks) {
      if (isObjectLike(block) && block.kind === "label") {
        const label = h("div", "tool-label");
        label.textContent = String(block.label ?? "");
        dyn.appendChild(label);
      } else if (isObjectLike(block)) {
        dyn.appendChild(mountDiffRow(item, Number(block.index ?? 0), env, diff));
      }
    }
    for (const [i, loc] of (Array.isArray(item.locations) ? item.locations : []).entries()) {
      const l = fieldsOf(loc);
      if (typeof l.path !== "string") continue;
      const btn = h("button", "loc");
      btn.textContent = `Open file — ${basename(l.path)}${typeof l.line === "number" ? `:${l.line}` : ""}`;
      btn.title = l.path;
      btn.addEventListener("click", () => {
        env.emit({ t: "open-location", toolCallId: toolCallId(), locationIndex: i });
      });
      dyn.appendChild(btn);
    }
  };

  /** Mount/update/remove the terminal zone. No node is created for an item
   *  that never had terminal content or a tool-call cancel marker, so v1's
   *  DOM stays untouched. */
  const syncTerminalZone = (): void => {
    const views = terminalViews(item);
    const toolCancel = item.canCancel === true && !views.some((view) => view.canCancel);
    if (views.length === 0 && !toolCancel) {
      if (terminalZone !== null) {
        terminalZone.remove();
        terminalZone = null;
      }
      terminalBlocks.clear();
      toolStop = null;
      return;
    }
    if (terminalZone === null) {
      terminalZone = h("div", "tool-terminals");
      body.insertBefore(terminalZone, dyn);
    }
    const seen = new Set<string>();
    for (const view of views) {
      seen.add(view.terminalId);
      let block = terminalBlocks.get(view.terminalId);
      if (block === undefined) {
        block = mountTerminalBlock(view, () => env.emit({ t: "cancel-item", toolRowId: id }));
        terminalBlocks.set(view.terminalId, block);
        terminalZone.appendChild(block.root);
      } else {
        block.update(view);
      }
    }
    for (const [terminalId, block] of [...terminalBlocks]) {
      if (seen.has(terminalId)) continue;
      block.root.remove();
      terminalBlocks.delete(terminalId);
    }
    if (toolCancel && toolStop === null) {
      toolStop = h("button", "tool-cancel-item");
      toolStop.type = "button";
      toolStop.setAttribute("aria-label", "Stop this tool call");
      toolStop.textContent = "Stop";
      toolStop.addEventListener("click", () => env.emit({ t: "cancel-item", toolRowId: id }));
      terminalZone.appendChild(toolStop);
    } else if (!toolCancel && toolStop !== null) {
      toolStop.remove();
      toolStop = null;
    }
  };

  const handle: ToolRowHandle = {
    root,
    setCopyOutcome(field, outcome) {
      if (field === "input") inputDisc?.copy?.setOutcome(outcome);
      else outputDisc?.copy?.setOutcome(outcome);
    },
    setDiffState(index, state) {
      if (env.enableDiffViewer !== true) return;
      diff.apply(index, state);
    },
    update(next: ToolRowItem) {
      if (disposed) return;
      Object.assign(item, next); // full snapshots; the row keeps one item view
      const status = String(item.status ?? "running");
      // Transition policy: under Auto-collapse the first failure opens
      // once, absent an explicit user choice; it never re-forces after the
      // user toggles. A failure under Collapsed or Show never consumes the
      // one-shot — those modes decide openness on their own.
      if (status === "failed" && toolMode() === "auto") env.prefs.autoOpenOnFailure(toolKey());
      applyOpen(resolveOpen());
      const titleText = String(item.title ?? "");
      const kind = String(item.kind ?? "other");
      if (refreshed) {
        const success = isSuccessStatus(status);
        const nextKind = kindIconName(kind);
        if (kindEl !== null && nextKind !== kindName) {
          const replaced = icon(nextKind, 16);
          kindEl.replaceWith(replaced);
          kindEl = replaced;
          kindName = nextKind;
        }
        kindEl?.classList.toggle("kind-ok", success);
        title.textContent = titleText;
        toggle.title = titleText;
        if (kindSpan !== null) kindSpan.textContent = `(${kind})`;
        const chip = statusChip(status);
        if (success) {
          statusEl.className = `status-${status} sr-only`;
          statusEl.removeAttribute("data-tone");
          const nextChip = `success|${chip.text}`;
          if (nextChip !== chipSignature) {
            chipSignature = nextChip;
            statusEl.textContent = chip.text;
          }
        } else {
          statusEl.className = `acp-chip status-${status}`;
          const nextChip = `${chip.tone ?? ""}|${chip.spinner}|${chip.text}`;
          if (nextChip !== chipSignature) {
            chipSignature = nextChip;
            if (chip.tone === null) statusEl.removeAttribute("data-tone");
            else statusEl.dataset.tone = chip.tone;
            statusEl.textContent = "";
            if (chip.spinner) statusEl.append(icon("loader", 12));
            statusEl.append(document.createTextNode(chip.text));
          }
        }
        if (diffStat !== null && diffStatAdd !== null && diffStatDel !== null) {
          const totals = diffTotals(item);
          diffStat.hidden = totals.added === 0 && totals.removed === 0;
          diffStatAdd.textContent = `+${totals.added}`;
          diffStatDel.textContent = `−${totals.removed}`;
          if (diffStat.hidden) diffStat.removeAttribute("aria-label");
          else diffStat.setAttribute(
            "aria-label",
            `${totals.added} line${totals.added === 1 ? "" : "s"} added, ${totals.removed} removed`,
          );
        }
      } else {
        title.textContent = `${titleText} (${kind})`;
        statusEl.className = `status-${status}`;
        statusEl.textContent = ` — ${status}`;
      }
      // The ONLY html sinks — host-rendered, never parsed here.
      content.innerHTML = String(item.html ?? "");
      const nextInput = syncDisclosure("rawInputHtml", "rawInputTruncated", "raw-input", inputDisc);
      const nextOutput = syncDisclosure("rawOutputHtml", "rawOutputTruncated", "raw-output", outputDisc);
      if (nextInput !== inputDisc || nextOutput !== outputDisc) {
        // Re-slot the fixed disclosure order: input then output, after content.
        nextInput?.wrap.remove();
        nextOutput?.wrap.remove();
        if (nextInput !== null) body.insertBefore(nextInput.wrap, dyn);
        if (nextOutput !== null) body.insertBefore(nextOutput.wrap, dyn);
      }
      inputDisc = nextInput;
      outputDisc = nextOutput;
      syncTerminalZone();
      renderDyn();
    },
    open() { chooseOpen(true); },
    reResolve() {
      if (disposed) return;
      applyOpen(resolveOpen());
    },
    dispose() {
      disposed = true;
      inputDisc?.dispose();
      outputDisc?.dispose();
      for (const handle of diff.deadlines.values()) {
        if (typeof clearTimeout === "function") clearTimeout(handle);
      }
      diff.deadlines.clear();
      for (const viewer of diff.viewers.values()) viewer.root.remove();
      diff.viewers.clear();
      diff.states.clear();
      terminalBlocks.clear();
      terminalZone = null;
      toolStop = null;
    },
  };

  // Initial mount runs the same path as an update (one writer, no drift).
  handle.update({ ...item });
  return handle;
}

/** Chat/item keyed registry the coordinator (main.ts) routes patches into. */
export function createToolRowHost(env: ToolRowEnv): {
  build(item: ToolRowItem): HTMLElement;
  /** In-place keyed update; false when no mounted row owns the id. */
  update(id: string, item: ToolRowItem): boolean;
  /** Re-resolve every mounted row's openness from the current display mode
   * (the timeline's visibility seam) — never a rebuilt row. */
  open(id: string): void;
  reResolveAll(): void;
  /** Dispose one keyed handle — the hide path unmounts tool
   * rows individually and must release their disclosure timers with them. */
  dispose(id: string): boolean;
  /** Host-confirmed copy outcome, chat-scoped and toolCallId-keyed.
   * Returns false when the chat or row is not presented. */
  copyOutcome(chatId: string, toolCallId: string, field: "input" | "output", outcome: CopyOutcome): boolean;
  /** Chat-scoped captured diff state, keyed by call and diff index. */
  diffOutcome(chatId: string, toolCallId: string, diffIndex: number, state: DiffViewState): boolean;
  disposeAll(): void;
} {
  const handles = new Map<string, ToolRowHandle>();
  function withHandle(chatId: string, toolCallId: string, fn: (handle: ToolRowHandle) => boolean): boolean {
    if (chatId !== env.chatId()) return false;
    for (const handle of handles.values()) {
      if (handle.root.dataset.toolCallId === toolCallId) return fn(handle);
    }
    return false;
  }
  return {
    build(item) {
      const handle = mountToolRow(item, env);
      const id = typeof item.id === "string" ? item.id : "";
      handles.get(id)?.dispose();
      if (id !== "") handles.set(id, handle);
      return handle.root;
    },
    update(id, item) {
      const handle = handles.get(id);
      if (handle === undefined) return false;
      handle.update(item);
      return true;
    },
    open(id) {
      handles.get(id)?.open();
    },
    reResolveAll() {
      for (const handle of handles.values()) handle.reResolve();
    },
    copyOutcome(chatId, toolCallId, field, outcome) {
      return withHandle(chatId, toolCallId, (handle) => {
        handle.setCopyOutcome(field, outcome);
        return true;
      });
    },
    diffOutcome(chatId, toolCallId, diffIndex, state) {
      return withHandle(chatId, toolCallId, (handle) => {
        if (handle.root.querySelector(`[data-diff-index="${diffIndex}"]`) == null) return false;
        handle.setDiffState(diffIndex, state);
        return true;
      });
    },
    dispose(id) {
      const handle = handles.get(id);
      if (handle === undefined) return false;
      handle.dispose();
      handles.delete(id);
      return true;
    },
    disposeAll() {
      for (const handle of handles.values()) handle.dispose();
      handles.clear();
    },
  };
}
