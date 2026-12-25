// "This chat" in the right column: context use, the plan, and what runs. The
// content comes from `client/chatSidebar.ts`; host text goes in as text only.

import { SIDEBAR_COPY, type ChatSidebar, type SidebarTarget } from "../client/chatSidebar.js";
import { h } from "../webview/dom.js";

export type ChatSidebarHandlers = {
  onOpen(target: SidebarTarget): void;
  onStop(rowId: string): void;
};

export type ChatSidebarView = {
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

  function section(name: string, label: string, fact: string, ...content: HTMLElement[]): HTMLElement {
    const node = h("section", "chat-sidebar-section");
    node.dataset.section = name;
    node.setAttribute("aria-label", label);
    const head = h("div", "chat-sidebar-heading");
    head.append(text("h3", "", label), text("span", "chat-sidebar-fact", fact));
    node.append(head, ...content);
    return node;
  }

  function context({ share, tokens, cost, full }: NonNullable<ChatSidebar["context"]>): HTMLElement {
    const lines: HTMLElement[] = [];
    if (share !== undefined) {
      const meter = h("div", "chat-sidebar-meter");
      const fill = h("div", "chat-sidebar-meter-fill");
      fill.style.width = `${Math.min(100, Math.round(share * 100))}%`;
      meter.setAttribute("aria-hidden", "true");
      meter.append(fill);
      lines.push(meter);
    }
    const facts = [tokens, cost].filter(fact => fact !== "").join(" · ");
    lines.push(text("div", "chat-sidebar-about", facts));
    if (full) lines.push(text("div", "chat-sidebar-warning", SIDEBAR_COPY.full));
    const node = section("context", SIDEBAR_COPY.context, share === undefined ? "" : `${Math.round(share * 100)}%`, ...lines);
    if (full) node.dataset.full = "true";
    return node;
  }

  function plan({ rowId, progress, entries, text: words }: NonNullable<ChatSidebar["plan"]>): HTMLElement {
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
    return section("plan", SIDEBAR_COPY.plan, progress, open);
  }

  function running(work: ChatSidebar["running"]): HTMLElement {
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
        stop.textContent = SIDEBAR_COPY.stop;
        stop.setAttribute("aria-label", `${SIDEBAR_COPY.stop} ${label}`);
        row.append(stop);
      }
      list.append(row);
    }
    return section("running", SIDEBAR_COPY.running, String(work.length), list);
  }

  return {
    note(words) { note.textContent = words; },
    update(content) {
      // Most frames of a turn change nothing here.
      const next = JSON.stringify(content ?? null);
      if (next === drawn) return;
      drawn = next;
      note.textContent = "";
      const active = document.activeElement as HTMLElement | null;
      const focused = active !== null && sections.contains(active) ? active.dataset.key : undefined;
      if (content === undefined) {
        sections.replaceChildren(text("div", "chat-sidebar-empty", "No chat is open."));
        return;
      }
      const head = h("div", "chat-sidebar-head");
      const title = text("div", "chat-sidebar-title", content.title);
      title.title = content.title;
      head.append(title, text("div", "chat-sidebar-about", content.facts.join(" · ")));
      const parts = [
        ...(content.context === undefined ? [] : [context(content.context)]),
        ...(content.plan === undefined ? [] : [plan(content.plan)]),
        ...(content.running.length === 0 ? [] : [running(content.running)]),
      ];
      sections.replaceChildren(head, ...(parts.length > 0 ? parts : [text("div", "chat-sidebar-empty", SIDEBAR_COPY.empty)]));
      if (focused === undefined) return;
      const buttons = [...sections.querySelectorAll<HTMLElement>("button")];
      // The work can have ended under the keyboard focus.
      (buttons.find(node => node.dataset.key === focused) ?? buttons[0] ?? root).focus();
    },
  };
}
