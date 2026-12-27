// The message bar: the one message area of a surface (proposal 3.5-3.7).
// Browser-safe: no vscode, no node imports. Every string reaches the DOM through
// `textContent` (never innerHTML) and every id comes from one local counter.
// The DOM and class names follow the 2A contract in `src/webview/styles.ts`.
//
// Shape: a root `div.mbar` that always reserves one line (counts, the selected
// line, the toggle), an overlay list (Current / Recent) that is only ever opened
// by the user or by `open()`, and two sr-only live regions.

import type { FieldRef, MessageAnchor, Severity, UserMessage } from "../messages/model.js";
import { SEVERITY_RANK, compareForLine } from "../messages/model.js";
import { TRANSIENT_MS, counts, isCurrentEntry, mayTakeLine, scopeLabel, selectLine } from "../presentation/messagePlacement.js";
import type { BarView, ScopeNames } from "../presentation/messagePlacement.js";
import { h } from "./dom.js";
import { icon } from "./icons.js";
import type { IconName } from "./icons.js";

/** A new warning or error tints the bar for this long. */
export const TINT_MS = 1500;
/** Recent keeps this many entries (newest first, this session only). */
export const RECENT_CAP = 50;
/** Detail longer than this is clamped behind "Show more". */
const DETAIL_CLAMP_LINES = 8;
const DETAIL_CLAMP_CHARS = 480;

const SEVERITY_ICON: Record<Severity, IconName> = {
  error: "circle-x",
  warning: "triangle-alert",
  info: "circle-dot",
  success: "check",
};

const SEVERITY_WORD: Record<Severity, string> = {
  error: "Error",
  warning: "Warning",
  info: "Information",
  success: "Success",
};

export type MessageBarTab = "current" | "recent";

export type MessageBarOptions = {
  mount: HTMLElement;
  /** What the surface currently shows; read on every render. */
  view(): BarView;
  names: ScopeNames;
  /** A message button was pressed; "details" is the reserved id for Details. */
  onAction(message: UserMessage, actionId: string): void;
  onDismiss(message: UserMessage): void;
  /** A field message was activated (its entry or the marker's entry). */
  focusField?(field: FieldRef): void;
  /** "Jump to" for a timeline anchor. */
  jumpTo?(anchor: Extract<MessageAnchor, { kind: "timeline" }>, message: UserMessage): void;
  /** "Go to" for a card anchor. */
  goTo?(anchor: Extract<MessageAnchor, { kind: "card" }>): void;
  /** Injectable clock and scheduling ports; production defaults below. */
  now?(): number;
  setTimer?(run: () => void, ms: number): unknown;
  clearTimer?(handle: unknown): void;
  queueTask?(run: () => void): void;
  doc?: Document;
  /** The overlay list opened or closed (the web shell registers it on its Escape stack). */
  onOpenChange?(open: boolean): void;
  /** The set of messages or the line changed (pointer glyphs elsewhere follow it). */
  onChange?(): void;
};

export type MessageBar = {
  /** The bar's root element, so a host that rebuilds its container can re-attach it. */
  readonly element: HTMLElement;
  /** Add a message, or replace the one with the same key in place. */
  set(message: UserMessage): void;
  /** Withdraw a message; it moves to Recent. */
  clear(key: string): void;
  /** Make exactly these messages the live set; the others move to Recent. */
  replaceAll(messages: UserMessage[]): void;
  /** The live messages (Current), in insertion order. */
  entries(): UserMessage[];
  /** The view (current chat, project) changed: re-evaluate labels and the line. */
  refresh(): void;
  /**
   * The marker for the most severe current message of one field, or null when
   * the field has none. The element is stable while the field has a message and
   * is detached when it has none, so callers ask again after set/clear/refresh.
   */
  markerFor(field: FieldRef): HTMLElement | null;
  open(tab?: MessageBarTab): void;
  close(): void;
  isOpen(): boolean;
  dispose(): void;
};

let idCounter = 0;
function nextId(): string {
  idCounter += 1;
  return `mbar-${idCounter}`;
}

/** The field a message is about, from its scope or its anchor. */
function fieldOf(message: UserMessage): FieldRef | undefined {
  if (message.scope.kind === "field") return message.scope.field;
  if (message.anchor?.kind === "field") return message.anchor.field;
  return undefined;
}

function displayText(message: UserMessage): string {
  const count = message.count ?? 1;
  return count > 1 ? `${message.text} (×${count})` : message.text;
}

function isLongDetail(detail: string): boolean {
  return detail.split("\n").length > DETAIL_CLAMP_LINES || detail.length > DETAIL_CLAMP_CHARS;
}

type Announcer = { say(text: string): void; dispose(): void };

/** One write per task carrying the newest text. */
function createAnnouncer(region: HTMLElement, queueTask: (run: () => void) => void): Announcer {
  let pending: string | null = null;
  let queued = false;
  let disposed = false;
  return {
    say(text) {
      if (disposed) return;
      pending = text;
      if (queued) return;
      queued = true;
      queueTask(() => {
        queued = false;
        const next = pending;
        pending = null;
        if (disposed || next === null) return;
        region.textContent = next;
      });
    },
    dispose() {
      disposed = true;
      region.textContent = "";
    },
  };
}

export function createMessageBar(options: MessageBarOptions): MessageBar {
  const doc = options.doc ?? document;
  const now = options.now ?? (() => Date.now());
  // The renderer test harness runs without timers (toolRow and timelineView
  // feature-detect them the same way): no timer means no expiry, and a task
  // runs at once.
  const setTimer = options.setTimer ?? ((run, ms) => (typeof setTimeout === "function" ? setTimeout(run, ms) : undefined));
  const clearTimer = options.clearTimer ?? ((handle) => {
    if (typeof clearTimeout === "function") clearTimeout(handle as ReturnType<typeof setTimeout>);
  });
  const queueTask = options.queueTask ?? ((run) => {
    if (typeof queueMicrotask === "function") queueMicrotask(run);
    else run();
  });

  function button(cls: string, label: string): HTMLButtonElement {
    const node = h("button", cls, doc);
    node.setAttribute("type", "button");
    node.textContent = label;
    return node;
  }

  function glyph(severity: Severity): HTMLElement {
    const node = h("span", "mbar-glyph", doc);
    node.dataset.severity = severity;
    node.setAttribute("role", "img");
    node.setAttribute("aria-label", SEVERITY_WORD[severity]);
    node.append(icon(SEVERITY_ICON[severity], 14, doc));
    return node;
  }

  // ---- state -------------------------------------------------------------

  /** Live messages by key; Map order is first-insertion order, so a replace stays in place. */
  const entries = new Map<string, UserMessage>();
  /** Expired, cleared and dismissed messages, newest first. */
  let recent: UserMessage[] = [];
  const transientTimers = new Map<string, unknown>();
  const entryIds = new Map<string, string>();
  const expandedDetail = new Set<string>();
  const markers = new Map<FieldRef, HTMLElement>();
  let tab: MessageBarTab = "current";
  let opened = false;
  let disposed = false;
  let tintTimer: unknown;

  // ---- static skeleton ---------------------------------------------------

  const root = h("div", "mbar", doc);
  root.dataset.role = "message-bar";

  const countsButton = h("button", "mbar-counts", doc);
  countsButton.setAttribute("type", "button");
  const countNodes: Record<"error" | "warning" | "info", { box: HTMLElement; number: HTMLElement }> = {
    error: makeCount("error"),
    warning: makeCount("warning"),
    info: makeCount("info"),
  };
  function makeCount(severity: "error" | "warning" | "info"): { box: HTMLElement; number: HTMLElement } {
    const box = h("span", "mbar-count", doc);
    box.dataset.severity = severity;
    const number = h("span", undefined, doc);
    box.append(icon(SEVERITY_ICON[severity], 12, doc), number);
    box.hidden = true;
    countsButton.append(box);
    return { box, number };
  }
  countsButton.hidden = true;

  const lineBox = h("div", "mbar-line", doc);

  const toggle = h("button", "mbar-toggle", doc);
  toggle.setAttribute("type", "button");
  toggle.append(icon("chevron-down", 14, doc));

  const listId = nextId();
  const list = h("div", "mbar-list", doc);
  list.id = listId;
  list.dataset.role = "message-list";
  list.setAttribute("role", "dialog");
  list.setAttribute("aria-label", "Messages");
  list.hidden = true;
  const tabs = h("div", "mbar-tabs", doc);
  tabs.setAttribute("role", "tablist");
  const currentTab = button("mbar-tab", "Current");
  const recentTab = button("mbar-tab", "Recent");
  for (const node of [currentTab, recentTab]) node.setAttribute("role", "tab");
  tabs.append(currentTab, recentTab);
  const entriesList = h("ul", "mbar-entries", doc);
  list.append(tabs, entriesList);

  const polite = h("p", "sr-only", doc);
  polite.setAttribute("aria-live", "polite");
  polite.setAttribute("role", "status");
  const assertive = h("p", "sr-only", doc);
  assertive.setAttribute("aria-live", "assertive");
  assertive.setAttribute("role", "alert");
  const politeAnnouncer = createAnnouncer(polite, queueTask);
  const assertiveAnnouncer = createAnnouncer(assertive, queueTask);

  toggle.setAttribute("aria-controls", listId);
  countsButton.setAttribute("aria-controls", listId);
  root.append(countsButton, lineBox, toggle, list, polite, assertive);
  options.mount.append(root);

  // ---- helpers -----------------------------------------------------------

  function idFor(key: string): string {
    let id = entryIds.get(key);
    if (id === undefined) {
      id = nextId();
      entryIds.set(key, id);
    }
    return id;
  }

  function isExpired(message: UserMessage, at: number): boolean {
    return message.lifetime === "transient" && message.createdAt + TRANSIENT_MS <= at;
  }

  function toRecent(message: UserMessage): void {
    recent.unshift(message);
    if (recent.length > RECENT_CAP) recent = recent.slice(0, RECENT_CAP);
  }

  function dropTimer(key: string): void {
    const handle = transientTimers.get(key);
    if (handle !== undefined) clearTimer(handle);
    transientTimers.delete(key);
  }

  /** Move every expired transient to Recent. */
  function sweep(): void {
    const at = now();
    for (const [key, message] of [...entries]) {
      if (!isExpired(message, at)) continue;
      dropTimer(key);
      entries.delete(key);
      toRecent(message);
    }
  }

  function scheduleExpiry(message: UserMessage): void {
    dropTimer(message.key);
    if (message.lifetime !== "transient") return;
    const wait = Math.max(0, message.createdAt + TRANSIENT_MS - now());
    transientTimers.set(
      message.key,
      setTimer(() => {
        transientTimers.delete(message.key);
        if (disposed) return;
        render();
      }, wait),
    );
  }

  function labelOf(message: UserMessage): string | undefined {
    return scopeLabel(message, options.view(), options.names);
  }

  function announceText(message: UserMessage): string {
    const label = labelOf(message);
    return `${SEVERITY_WORD[message.severity]}: ${label === undefined ? "" : `${label}: `}${displayText(message)}`;
  }

  function tint(severity: Severity): void {
    const current = root.dataset.tint as Severity | undefined;
    if (current !== undefined && SEVERITY_RANK[current] > SEVERITY_RANK[severity]) return;
    root.dataset.tint = severity;
    if (tintTimer !== undefined) clearTimer(tintTimer);
    tintTimer = setTimer(() => {
      tintTimer = undefined;
      delete root.dataset.tint;
    }, TINT_MS);
  }

  function activateField(message: UserMessage): void {
    const field = fieldOf(message);
    if (field === undefined) return;
    closeList(false);
    options.focusField?.(field);
  }

  // ---- rendering ---------------------------------------------------------

  function appendActions(
    into: HTMLElement,
    message: UserMessage,
    where: "line" | "entry",
    live: boolean,
  ): void {
    const fid = (id: string): string => `${where}:${message.key}:${id}`;
    const add = (label: string, id: string, run: () => void): void => {
      const node = button("mbar-action", label);
      node.dataset.fid = fid(id);
      node.dataset.action = id;
      node.addEventListener("click", (event) => {
        event.stopPropagation();
        run();
      });
      into.append(node);
    };
    const anchor = message.anchor;
    if (live && anchor?.kind === "timeline" && options.jumpTo !== undefined) {
      const jumpTo = options.jumpTo;
      add("Jump to", "jump", () => { closeList(false); jumpTo(anchor, message); });
    }
    if (live && anchor?.kind === "card" && options.goTo !== undefined) {
      const goTo = options.goTo;
      add("Go to", "go", () => { closeList(false); goTo(anchor); });
    }
    if (live) {
      for (const action of message.actions ?? []) {
        add(action.label, `action:${action.id}`, () => options.onAction(message, action.id));
      }
    }
    if (message.diagnosticRef !== undefined && !(message.actions ?? []).some((action) => action.id === "details")) {
      add("Details", "details", () => options.onAction(message, "details"));
    }
  }

  function dismissButton(message: UserMessage, where: "line" | "entry"): HTMLElement {
    const node = h("button", "mbar-dismiss", doc);
    node.setAttribute("type", "button");
    node.setAttribute("aria-label", "Dismiss");
    node.title = "Dismiss";
    node.dataset.fid = `${where}:${message.key}:dismiss`;
    node.append(icon("x", 14, doc));
    node.addEventListener("click", (event) => {
      event.stopPropagation();
      dismiss(message.key);
    });
    return node;
  }

  /** The glyph, scope, text, actions and dismiss of one message, in order. */
  function headParts(message: UserMessage, where: "line" | "entry", live: boolean): HTMLElement[] {
    const label = labelOf(message);
    const text = h("span", "mbar-text", doc);
    text.textContent = displayText(message);
    const parts: HTMLElement[] = [glyph(message.severity)];
    if (label !== undefined) {
      const scope = h("span", "mbar-scope", doc);
      scope.textContent = `${label} · `;
      parts.push(scope);
    }
    parts.push(text);
    const actions = h("span", "mbar-actions", doc);
    appendActions(actions, message, where, live);
    parts.push(actions);
    if (live && message.dismissible) parts.push(dismissButton(message, where));

    if (live && fieldOf(message) !== undefined) {
      const activate = (): void => activateField(message);
      text.addEventListener("click", activate);
      text.setAttribute("role", "button");
      text.setAttribute("tabindex", "0");
      text.dataset.fid = `${where}:${message.key}:field`;
      text.addEventListener("keydown", (event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        activate();
      });
    }
    return parts;
  }

  function renderLine(): void {
    const view = options.view();
    const all = [...entries.values()];
    const total = counts(all);
    for (const severity of ["error", "warning", "info"] as const) {
      const node = countNodes[severity];
      node.box.hidden = total[severity] === 0;
      node.number.textContent = String(total[severity]);
    }
    const noMessages = total.error + total.warning + total.info === 0;
    countsButton.hidden = noMessages;
    countsButton.setAttribute(
      "aria-label",
      `Messages: ${total.error} errors, ${total.warning} warnings, ${total.info} info`,
    );

    // The open list owns the message content; keeping the line empty avoids
    // showing the same message (or quiet sentence) twice.
    if (opened) {
      lineBox.replaceChildren();
      return;
    }

    const shown = selectLine(all, now(), view);
    if (shown === undefined) {
      const quiet = h("span", "mbar-text mbar-quiet", doc);
      quiet.textContent = "No current messages";
      lineBox.replaceChildren(quiet);
      return;
    }
    lineBox.replaceChildren(...headParts(shown, "line", true));
  }

  function renderDetail(message: UserMessage, item: HTMLElement): void {
    if (message.detail === undefined) return;
    const detail = h("pre", "mbar-detail", doc);
    const detailId = `${idFor(message.key)}-detail`;
    detail.id = detailId;
    detail.textContent = message.detail;
    const long = isLongDetail(message.detail);
    detail.dataset.expanded = long && expandedDetail.has(message.key) ? "true" : "false";
    item.append(detail);
    if (!long) return;
    const more = button("mbar-more", detail.dataset.expanded === "true" ? "Show less" : "Show more");
    more.dataset.fid = `entry:${message.key}:more`;
    more.setAttribute("aria-controls", detailId);
    more.setAttribute("aria-expanded", detail.dataset.expanded);
    more.addEventListener("click", (event) => {
      event.stopPropagation();
      if (expandedDetail.has(message.key)) expandedDetail.delete(message.key);
      else expandedDetail.add(message.key);
      render();
    });
    item.append(more);
  }

  function renderEntry(message: UserMessage, live: boolean): HTMLElement {
    const item = h("li", "mbar-entry", doc);
    item.id = idFor(message.key);
    item.dataset.severity = message.severity;
    item.dataset.key = message.key;
    const head = h("div", "mbar-entry-head", doc);
    head.append(...headParts(message, "entry", live));
    item.append(head);
    renderDetail(message, item);
    return item;
  }

  function emptyItem(text: string): HTMLElement {
    const item = h("li", "mbar-entry", doc);
    const head = h("div", "mbar-entry-head", doc);
    const quiet = h("span", "mbar-text mbar-quiet", doc);
    quiet.textContent = text;
    head.append(quiet);
    item.append(head);
    return item;
  }

  /** Current entries, grouped by scope label with the unlabelled group first. */
  function currentEntries(): UserMessage[] {
    const groups = new Map<string, UserMessage[]>();
    for (const message of entries.values()) {
      if (!isCurrentEntry(message)) continue;
      const label = labelOf(message) ?? "";
      const group = groups.get(label);
      if (group === undefined) groups.set(label, [message]);
      else group.push(message);
    }
    for (const group of groups.values()) group.sort(compareForLine);
    const ordered = [...groups.entries()].sort(([labelA, a], [labelB, b]) => {
      if (labelA === "" || labelB === "") return labelA === "" ? (labelB === "" ? 0 : -1) : 1;
      return compareForLine(a[0]!, b[0]!) || (labelA < labelB ? -1 : labelA > labelB ? 1 : 0);
    });
    return ordered.flatMap(([, group]) => group);
  }

  function renderList(): void {
    currentTab.setAttribute("aria-selected", String(tab === "current"));
    recentTab.setAttribute("aria-selected", String(tab === "recent"));
    currentTab.setAttribute("tabindex", tab === "current" ? "0" : "-1");
    recentTab.setAttribute("tabindex", tab === "recent" ? "0" : "-1");
    list.hidden = !opened;
    toggle.setAttribute("aria-expanded", String(opened));
    countsButton.setAttribute("aria-expanded", String(opened));
    const label = opened ? "Hide messages" : "Show messages";
    toggle.setAttribute("aria-label", label);
    toggle.title = label;

    if (tab === "current") {
      const current = currentEntries();
      entriesList.replaceChildren(
        ...(current.length === 0 ? [emptyItem("No current messages")] : current.map((m) => renderEntry(m, true))),
      );
    } else {
      entriesList.replaceChildren(
        ...(recent.length === 0 ? [emptyItem("No recent messages")] : recent.map((m) => renderEntry(m, false))),
      );
    }
  }

  /** The most severe current message about one field of the view, newest first on a tie. */
  function topFieldMessage(field: FieldRef): UserMessage | undefined {
    let best: UserMessage | undefined;
    for (const message of entries.values()) {
      // A field of another chat is listed, never marked on this view's picker.
      if (!isCurrentEntry(message) || fieldOf(message) !== field || !mayTakeLine(message, options.view())) continue;
      if (best === undefined || compareForLine(message, best) < 0) best = message;
    }
    return best;
  }

  function paintMarker(marker: HTMLElement, message: UserMessage): void {
    if (marker.dataset.severity !== message.severity) {
      marker.dataset.severity = message.severity;
      marker.replaceChildren(icon(SEVERITY_ICON[message.severity], 14, doc));
    }
    marker.setAttribute("aria-label", `${SEVERITY_WORD[message.severity]}: ${message.text}`);
    marker.setAttribute("aria-describedby", idFor(message.key));
  }

  function syncMarkers(): void {
    for (const [field, marker] of [...markers]) {
      const message = topFieldMessage(field);
      if (message === undefined) {
        marker.remove();
        markers.delete(field);
      } else {
        paintMarker(marker, message);
      }
    }
  }

  /** Remove bookkeeping for keys that are in neither Current nor Recent. */
  function pruneBookkeeping(): void {
    const live = new Set<string>([...entries.keys(), ...recent.map((m) => m.key)]);
    for (const key of [...entryIds.keys()]) if (!live.has(key)) entryIds.delete(key);
    for (const key of [...expandedDetail]) if (!live.has(key)) expandedDetail.delete(key);
  }

  function render(): void {
    if (disposed) return;
    sweep();
    // Buttons are rebuilt, so keep keyboard focus on the same logical control.
    const active = doc.activeElement as HTMLElement | null;
    const focusId = active !== null && root.contains(active) ? active.dataset?.fid : undefined;
    pruneBookkeeping();
    renderLine();
    renderList();
    syncMarkers();
    if (focusId !== undefined) {
      const target = Array.from(root.querySelectorAll("button, span")).find(
        (node) => (node as HTMLElement).dataset.fid === focusId,
      ) as HTMLElement | undefined;
      target?.focus();
    }
    options.onChange?.();
  }

  // ---- mutation ----------------------------------------------------------

  /** Store one message; returns whether it is news (new or visibly changed). */
  function put(input: UserMessage): void {
    // Success is only ever short-lived and never a current entry.
    const message: UserMessage =
      input.severity === "success" && input.lifetime !== "transient" ? { ...input, lifetime: "transient" } : input;
    const previous = entries.get(message.key);
    const news =
      previous === undefined ||
      previous.text !== message.text ||
      previous.severity !== message.severity ||
      (previous.count ?? 1) !== (message.count ?? 1);

    if (isExpired(message, now())) {
      // Already past its line time: it only ever lives in Recent.
      if (previous !== undefined) {
        dropTimer(message.key);
        entries.delete(message.key);
      }
      toRecent(message);
      return;
    }
    entries.set(message.key, message);
    scheduleExpiry(message);
    if (!news) return;

    if (message.severity === "warning" || message.severity === "error") tint(message.severity);
    if (message.silent === true) return;
    if (message.severity === "error" && message.needsAction === true) assertiveAnnouncer.say(announceText(message));
    else politeAnnouncer.say(announceText(message));
  }

  function withdraw(key: string): void {
    const previous = entries.get(key);
    if (previous === undefined) return;
    dropTimer(key);
    entries.delete(key);
    toRecent(previous);
  }

  function dismiss(key: string): void {
    const message = entries.get(key);
    if (message === undefined) return;
    withdraw(key);
    render();
    options.onDismiss(message);
  }

  // ---- list open/close ---------------------------------------------------

  function openList(next: MessageBarTab, focusTab: boolean): void {
    if (disposed) return;
    const wasOpen = opened;
    tab = next;
    opened = true;
    render();
    if (!wasOpen) options.onOpenChange?.(true);
    if (focusTab) (tab === "current" ? currentTab : recentTab).focus();
  }

  function closeList(restoreFocus: boolean): void {
    if (disposed || !opened) return;
    opened = false;
    tab = "current";
    render();
    options.onOpenChange?.(false);
    if (restoreFocus) toggle.focus();
  }

  function toggleList(): void {
    if (opened) closeList(true);
    else openList("current", true);
  }

  toggle.addEventListener("click", toggleList);
  countsButton.addEventListener("click", toggleList);
  // The whole row toggles the list too; interactive children keep their own
  // action and never double-toggle, and the open list owns its clicks.
  root.addEventListener("click", (event) => {
    if ((event.button ?? 0) !== 0) return;
    const target = event.target as (Element & { closest?: (selector: string) => Element | null }) | null;
    if (target !== null && typeof target.closest === "function"
      && target.closest("button, a, [role=button], input, select, textarea, .mbar-list") !== null) return;
    toggleList();
  });
  currentTab.addEventListener("click", () => { tab = "current"; render(); });
  recentTab.addEventListener("click", () => { tab = "recent"; render(); });
  tabs.addEventListener("keydown", (event) => {
    const other = tab === "current" ? "recent" : "current";
    const next = event.key === "ArrowLeft" || event.key === "ArrowRight" ? other
      : event.key === "Home" ? "current" : event.key === "End" ? "recent" : undefined;
    if (next === undefined) return;
    event.preventDefault();
    openList(next, true);
  });
  root.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !opened) return;
    event.preventDefault();
    event.stopPropagation();
    closeList(true);
  });

  render();

  return {
    element: root,
    set(message) {
      if (disposed) return;
      put(message);
      render();
    },
    clear(key) {
      if (disposed) return;
      withdraw(key);
      render();
    },
    replaceAll(messages) {
      if (disposed) return;
      const keep = new Set(messages.map((m) => m.key));
      for (const key of [...entries.keys()]) if (!keep.has(key)) withdraw(key);
      for (const message of messages) put(message);
      render();
    },
    refresh() {
      render();
    },
    entries() {
      return [...entries.values()];
    },
    markerFor(field) {
      if (disposed) return null;
      const message = topFieldMessage(field);
      if (message === undefined) return null;
      let marker = markers.get(field);
      if (marker === undefined) {
        marker = h("span", "mbar-marker", doc);
        marker.setAttribute("role", "button");
        marker.setAttribute("tabindex", "0");
        const open = (): void => {
          const top = topFieldMessage(field);
          openList("current", false);
          if (top === undefined) return;
          const entry = Array.from(entriesList.querySelectorAll("li")).find((node) => node.id === idFor(top.key));
          entry?.scrollIntoView({ block: "nearest" });
        };
        marker.addEventListener("click", open);
        marker.addEventListener("keydown", (event) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          open();
        });
        markers.set(field, marker);
      }
      paintMarker(marker, message);
      return marker;
    },
    open(next = "current") {
      openList(next, true);
    },
    close() {
      closeList(false);
    },
    isOpen() {
      return opened;
    },
    dispose() {
      if (disposed) return;
      for (const handle of transientTimers.values()) clearTimer(handle);
      transientTimers.clear();
      if (tintTimer !== undefined) clearTimer(tintTimer);
      tintTimer = undefined;
      politeAnnouncer.dispose();
      assertiveAnnouncer.dispose();
      for (const marker of markers.values()) marker.remove();
      markers.clear();
      disposed = true;
      root.remove();
    },
  };
}

/**
 * What a mounted surface supplies to a bar it does not own: the same callbacks
 * `createMessageBar` takes, bound after creation. The shell creates one bar for
 * the whole window and binds its own layer; each chat view binds a second layer
 * while it is mounted. Layers stack: `view` merges (a later layer overrides what
 * it names), `names` come from the topmost layer that supplies each one, and an
 * action, dismiss or focus callback reaches every layer, topmost first, so each
 * layer acts only on the messages it owns.
 */
export type MessageBarBinding = Pick<MessageBarOptions, "view" | "onAction" | "onDismiss" | "focusField" | "jumpTo" | "goTo"> & {
  names: Partial<ScopeNames>;
};

/** A bar whose callbacks are bound by whoever is mounted over it. */
export type MessageBarHandle = MessageBar & {
  /** Add a layer of callbacks; the returned function removes exactly that layer. */
  bind(binding: MessageBarBinding): () => void;
};

const UNBOUND_NAMES: ScopeNames = {
  project: (projectId) => projectId,
  chat: (chatId) => chatId,
  child: (_chatId, childId) => childId,
  field: (field) => field,
};

/** `createMessageBar` with layered, late-bound callbacks (see `MessageBarHandle`). */
export function createMessageBarHandle(
  options: Pick<MessageBarOptions, "mount" | "now" | "setTimer" | "clearTimer" | "queueTask" | "doc" | "onOpenChange" | "onChange">,
): MessageBarHandle {
  const layers: MessageBarBinding[] = [];
  const top = (): MessageBarBinding[] => [...layers].reverse();
  const bar = createMessageBar({
    ...options,
    view: () => Object.assign({}, ...layers.map((layer) => layer.view())) as BarView,
    names: {
      project: (projectId) => (top().find((l) => l.names.project)?.names.project ?? UNBOUND_NAMES.project)(projectId),
      chat: (chatId) => (top().find((l) => l.names.chat)?.names.chat ?? UNBOUND_NAMES.chat)(chatId),
      child: (chatId, childId) => (top().find((l) => l.names.child)?.names.child ?? UNBOUND_NAMES.child)(chatId, childId),
      field: (field) => (top().find((l) => l.names.field)?.names.field ?? UNBOUND_NAMES.field)(field),
    },
    onAction: (message, actionId) => { for (const layer of top()) layer.onAction(message, actionId); },
    onDismiss: (message) => { for (const layer of top()) layer.onDismiss(message); },
    focusField: (field) => { for (const layer of top()) layer.focusField?.(field); },
    jumpTo: (anchor, message) => { for (const layer of top()) layer.jumpTo?.(anchor, message); },
    goTo: (anchor) => { for (const layer of top()) layer.goTo?.(anchor); },
  });
  return {
    ...bar,
    bind(next) {
      layers.push(next);
      bar.refresh();
      return () => {
        const at = layers.indexOf(next);
        if (at < 0) return;
        layers.splice(at, 1);
        bar.refresh();
      };
    },
  };
}
