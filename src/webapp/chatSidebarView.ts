// "This chat" in the right column: context use, the plan, what
// runs, what waits to be sent, and the uncommitted changes. The content comes from `client/chatSidebar.ts`; host text goes in as text only.

import { sidebarSections, type ChatSidebar, type SidebarSection, type SidebarSectionId, type SidebarTarget } from "../client/chatSidebar.js";
import { SHARED_TERMS } from "../presentation/commandCopy.js";
import type { QueueAction } from "../presentation/queueActions.js";
import { h } from "../webview/dom.js";
import { foldHeadingButton } from "./foldHeading.js";

type ChatSidebarHandlers = {
  onOpen(target: SidebarTarget): void;
  onStop(rowId: string): void;
  onQueue(run: QueueAction["run"]): void;
  /** Show the whole text of a queued message. */
  onShowQueued(id: string): void;
  /** Which sections are folded now. */
  folded(): ReadonlySet<string>;
  onToggleFold(id: string): void;
};

type ChatSidebarView = {
  /** Undefined: no chat is shown. */
  update(content: ChatSidebar | undefined): void;
  /** Said below the sections until the next click. */
  note(text: string): void;
};

const text = (tag: "div" | "span" | "h3", cls: string, value: string): HTMLElement => {
  const node = h(tag, cls);
  node.textContent = value;
  return node;
};

export function createChatSidebarView(root: HTMLElement, on: ChatSidebarHandlers): ChatSidebarView {
  const sections = h("div", "chat-sidebar-sections");
  const note = h("div", "chat-sidebar-note");
  note.setAttribute("role", "status");
  root.append(sections, note);
  let drawn: string | undefined;

  /** `key` finds the button again after an update. */
  function button(cls: string, key: string, run: () => void): HTMLButtonElement {
    const node = h("button", cls);
    node.type = "button";
    node.dataset.key = key;
    node.addEventListener("click", () => { note.textContent = ""; run(); });
    return node;
  }

  function section(heading: SidebarSection, folded: boolean, ...content: HTMLElement[]): HTMLElement {
    const node = h("section", "chat-sidebar-section");
    node.dataset.section = heading.id;
    node.setAttribute("aria-label", heading.label);
    const head = h("div", "chat-sidebar-heading");
    const title = h("h3", "");
    if (heading.bare === true) {
      const line = h("span", "chat-sidebar-bare");
      line.append(text("span", "fold-toggle-label", heading.label), text("span", "chat-sidebar-fact", heading.fact));
      title.append(line);
      head.append(title);
      node.append(head);
      return node;
    }
    const bodyId = `chat-sidebar-${heading.id}-body`;
    title.append(foldHeadingButton({
      key: `fold:${heading.id}`, label: heading.label, expanded: !folded, controls: bodyId,
      fact: heading.fact,
      ...(folded && heading.warning !== undefined ? { warning: heading.warning } : {}),
      onToggle: () => { note.textContent = ""; on.onToggleFold(heading.id); },
    }));
    head.append(title);
    const body = h("div", "chat-sidebar-body");
    body.id = bodyId;
    if (folded) body.setAttribute("hidden", "");
    else body.append(...content);
    node.append(head, body);
    return node;
  }

  function meterOf(share: number): HTMLElement {
    const meter = h("div", "chat-sidebar-meter");
    const fill = h("div", "chat-sidebar-meter-fill");
    fill.style.width = `${Math.min(100, Math.round(share * 100))}%`;
    meter.setAttribute("aria-hidden", "true");
    meter.append(fill);
    return meter;
  }

  function contextBody({ share, tokens, cost, full }: NonNullable<ChatSidebar["context"]>): HTMLElement[] {
    const lines: HTMLElement[] = [];
    if (share !== undefined) lines.push(meterOf(share));
    const facts = [tokens, cost].filter(fact => fact !== "").join(" · ");
    lines.push(text("div", "chat-sidebar-about", facts));
    if (full) lines.push(text("div", "chat-sidebar-warning", SHARED_TERMS.sidebar.nearlyFull));
    return lines;
  }

  function quotaBody(limits: NonNullable<ChatSidebar["quota"]>): HTMLElement[] {
    const list = h("ul", "chat-sidebar-work chat-sidebar-quota");
    for (const { label, percent, share, about, warn } of limits) {
      const row = h("li", "");
      if (warn) row.dataset.full = "true";
      const line = h("div", "chat-sidebar-quota-line");
      line.append(text("span", "", label), text("span", "chat-sidebar-fact", percent));
      row.append(line);
      if (share !== undefined) row.append(meterOf(share));
      if (about !== "") row.append(text("div", "chat-sidebar-about", about));
      list.append(row);
    }
    return [list];
  }

  function planBody({ rowId, entries, text: words }: NonNullable<ChatSidebar["plan"]>): HTMLElement[] {
    const open = button("chat-sidebar-plan", "plan", () => on.onOpen({ kind: "row", rowId }));
    if (words !== undefined) open.append(text("span", "chat-sidebar-entry", words));
    for (const { content, status, glyph, statusLabel } of entries) {
      const entry = h("span", "chat-sidebar-entry");
      entry.dataset.status = status;
      const sign = text("span", "chat-sidebar-glyph", glyph);
      sign.setAttribute("aria-hidden", "true");
      entry.append(sign, text("span", "", content), text("span", "sr-only", ` (${statusLabel})`));
      open.append(entry);
    }
    return [open];
  }

  function runningBody(work: ChatSidebar["running"]): HTMLElement[] {
    const list = h("ul", "chat-sidebar-work");
    for (const { key, label, about, depth, needsInput, target, stopRowId } of work) {
      const row = h("li", "");
      row.style.paddingInlineStart = `${Math.min(depth, 3) * 12}px`;
      const main = target === undefined ? h("div", "chat-sidebar-job") : button("chat-sidebar-job", key, () => on.onOpen(target));
      const name = text("span", "chat-sidebar-job-name", label);
      name.title = label;
      const meta = text("span", "chat-sidebar-job-about", about);
      meta.title = about;
      if (needsInput) meta.dataset.needsInput = "true";
      main.append(name, meta);
      row.append(main);
      if (stopRowId !== undefined) {
        const stop = button("acp-btn", `stop:${key}`, () => on.onStop(stopRowId));
        stop.textContent = SHARED_TERMS.stop;
        stop.setAttribute("aria-label", `${SHARED_TERMS.stop} ${label}`);
        row.append(stop);
      }
      list.append(row);
    }
    return [list];
  }

  function queueBody({ actions, rows }: NonNullable<ChatSidebar["queue"]>): HTMLElement[] {
    const named = (key: string, label: string, about: string, run: () => void): HTMLElement => {
      const node = button("acp-btn", key, run);
      node.textContent = label;
      node.setAttribute("aria-label", about);
      return node;
    };
    const bar = (...nodes: HTMLElement[]): HTMLElement => {
      const node = h("div", "chat-sidebar-actions");
      node.append(...nodes);
      return node;
    };
    const list = h("ul", "chat-sidebar-work chat-sidebar-queue");
    for (const { id, text: words, truncated, state, held, actions: own } of rows) {
      const row = h("li", "");
      const name = text("div", "chat-sidebar-queued", words);
      name.title = words;
      row.append(name);
      if (state !== "") {
        const about = text("div", "chat-sidebar-about", state);
        if (held) about.dataset.needsInput = "true";
        row.append(about);
      }
      row.append(bar(
        ...own.map(({ label, run }) => named(`queued:${id}:${label}`, label, `${label}: ${words}`, () => on.onQueue(run))),
        ...(truncated ? [named(`queued:${id}:all`, SHARED_TERMS.sidebar.showAll, `${SHARED_TERMS.sidebar.showAll}: ${words}`, () => on.onShowQueued(id))] : []),
      ));
      list.append(row);
    }
    return [
      ...(actions.length === 0 ? [] : [bar(...actions.map(({ label, run }) => named(`queue:${label}`, label, `${label} (${SHARED_TERMS.sidebar.queued})`, () => on.onQueue(run))))]),
      list,
    ];
  }

  function changesBody({ files, more, worktrees = [] }: NonNullable<ChatSidebar["changes"]>): HTMLElement[] {
    const list = h("ul", "chat-sidebar-work chat-sidebar-changes");
    const add = (node: HTMLElement): void => { const row = h("li", ""); row.append(node); list.append(row); };
    for (const { path, name, about, letter, kind } of files) {
      const open = button("chat-sidebar-file", `change:${path}`, () => on.onOpen({ kind: "changes", path }));
      open.title = `${path} (${kind})`;
      const sign = text("span", "chat-sidebar-glyph mono", letter);
      sign.setAttribute("aria-hidden", "true");
      open.append(sign, text("span", "chat-sidebar-file-name", name), text("span", "chat-sidebar-job-about", about), text("span", "sr-only", ` (${kind})`));
      add(open);
    }
    if (more > 0) {
      const all = button("chat-sidebar-file", "changes:more", () => on.onOpen({ kind: "changes" }));
      all.textContent = SHARED_TERMS.sidebar.moreFiles({ count: more });
      add(all);
    }
    for (const { name, path, fact, first } of worktrees) {
      const open = button("chat-sidebar-file", `worktree:${path}`, () => on.onOpen({ kind: "changes", ...(first === undefined ? {} : { path: first }) }));
      open.dataset.role = "worktree";
      open.title = path;
      open.append(text("span", "chat-sidebar-file-name", SHARED_TERMS.worktreeNamed({ name })), text("span", "chat-sidebar-job-about", fact));
      add(open);
    }
    return [text("div", "chat-sidebar-about", SHARED_TERMS.sidebar.changesScope), list];
  }

  return {
    note(words) { note.textContent = words; },
    update(content) {
      const folded = on.folded();
      // Most frames of a turn change nothing here; a fold changes only the drawing.
      const next = JSON.stringify([content ?? null, [...folded].sort()]);
      if (next === drawn) return;
      drawn = next;
      note.textContent = "";
      const active = document.activeElement as HTMLElement | null;
      const focused = active !== null && sections.contains(active) ? active.dataset.key : undefined;
      if (content === undefined) {
        sections.replaceChildren(text("div", "chat-sidebar-empty", SHARED_TERMS.emptyStates.noChatOpen));
        return;
      }
      const shown = content;
      const head = h("div", "chat-sidebar-head");
      const title = text("div", "chat-sidebar-title", shown.title);
      title.title = shown.title;
      head.append(title, text("div", "chat-sidebar-about", shown.facts.join(" · ")));
      const bodies: Record<SidebarSectionId, () => HTMLElement[]> = {
        context: () => contextBody(shown.context!),
        quota: () => quotaBody(shown.quota!),
        queue: () => queueBody(shown.queue!),
        plan: () => planBody(shown.plan!),
        running: () => runningBody(shown.running),
        changes: () => changesBody(shown.changes!),
      };
      const parts = sidebarSections(shown).map(heading => {
        const isFolded = folded.has(heading.id);
        const node = section(heading, isFolded, ...(isFolded || heading.bare === true ? [] : bodies[heading.id]()));
        if (heading.id === "context" && shown.context?.full === true) node.dataset.full = "true";
        return node;
      });
      sections.replaceChildren(head, ...(parts.length > 0 ? parts : [text("div", "chat-sidebar-empty", SHARED_TERMS.sidebar.empty)]));
      if (focused === undefined) return;
      const buttons = [...sections.querySelectorAll<HTMLElement>("button")];
      // The work can have ended under the keyboard focus.
      (buttons.find(node => node.dataset.key === focused) ?? buttons[0] ?? root).focus();
    },
  };
}
