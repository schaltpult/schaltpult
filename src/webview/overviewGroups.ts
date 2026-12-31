// The project groups around the overview's own list: one section per project.
// The open project's section holds the list that the overview renders itself;
// the others show what the project feed told, and can only be opened.
// All text goes through textContent and attributes.

import { COMMAND_COPY, SHARED_TERMS } from "../presentation/commandCopy.js";
import type { AgentGroup, AgentGroupsModel, OtherRow } from "../agentOverview/agentGroups.js";
import type { ProjectChildRow } from "../agentOverview/projectFeed.js";
import { isWaitingState, PRIMARY_STATE_LABELS } from "../agentOverview/projection.js";
import { filterChat } from "../agentOverview/search.js";
import { matchesTokens } from "../presentation/textFilter.js";
import { backgroundTaskText } from "../presentation/backgroundText.js";
import { queuedBadgeLabel } from "../presentation/queueText.js";
import { h, setText, setTitle, toggleHidden } from "./dom.js";
import { icon } from "./icons.js";
import { dropMissing, placeInOrder } from "./reconcile.js";

export type OtherTarget = { readonly projectId: string; readonly chatId: string; readonly childId?: string };

export type OverviewGroupsOptions = {
  model(): AgentGroupsModel;
  /** Calls back after each change of `model`. */
  subscribe(listener: () => void): () => void;
  /** The address of a chat of another project, for a new tab. */
  hrefOf(target: OtherTarget): string;
  open(target: OtherTarget): void;
  newChat(projectId: string): void;
  setCollapsed(projectId: string, collapsed: boolean): void;
};

type RowEls = {
  item: HTMLElement;
  main: HTMLAnchorElement;
  title: HTMLElement;
  agent: HTMLElement;
  state: HTMLElement;
  unreadDot: HTMLElement;
  unreadText: HTMLElement;
  badges: HTMLElement;
  detail: HTMLElement;
  more: HTMLElement;
  children: HTMLElement;
  childRows: Map<string, ChildEls>;
};
type ChildEls = { item: HTMLElement; main: HTMLAnchorElement; unreadDot: HTMLElement; inputDot: HTMLElement; title: HTMLElement; state: HTMLElement };
type GroupEls = {
  section: HTMLElement;
  head: HTMLElement;
  toggle: HTMLButtonElement;
  name: HTMLElement;
  hint: HTMLElement;
  mark: HTMLElement;
  count: HTMLElement;
  state: HTMLElement;
  add: HTMLButtonElement;
  body: HTMLElement;
  rows: Map<string, RowEls>;
};

type OverviewGroups = {
  readonly root: HTMLElement;
  /** The words to filter by from the next `update` on. */
  setFilter(tokens: readonly string[]): void;
  /** What else the chats of the open project are found by. */
  wordsAroundOwn(): readonly string[];
  update(): void;
  /** Every element the arrow keys reach, with those of the open project between. */
  chain(own: readonly HTMLElement[]): HTMLElement[];
};

export function createOverviewGroups(options: OverviewGroupsOptions, port: {
  /** The open project's own elements. */
  readonly own: readonly HTMLElement[];
  walkKeys(event: KeyboardEvent, element: HTMLElement): boolean;
  announce(text: string): void;
  /** Has the filter found a chat of the open project? */
  ownFound(): boolean;
  timeOf(at: number): { label: string; title: string; iso: string } | undefined;
}): OverviewGroups {
  const root = h("div", "overview-groups");
  root.dataset.role = "overview-groups";
  const groups = new Map<string, GroupEls>();
  /** Requests waiting per chat and subagent, to announce a new one once. */
  let waiting: ReadonlySet<string> | undefined;
  let tokens: readonly string[] = [];

  // One section for the open project, whichever that is: its list never moves.
  const openGroup = buildGroup(() => options.model().groups.find(group => group.open)?.projectId);
  openGroup.body.append(...port.own);
  openGroup.section.classList.add("agent-group-open");
  openGroup.body.classList.add("agent-group-own");

  function buildGroup(projectId: () => string | undefined): GroupEls {
    const section = h("section", "agent-group");
    section.dataset.role = "agent-group";
    const head = h("div", "agent-group-head");
    head.dataset.role = "agent-group-head";
    const toggle = h("button", "agent-group-toggle");
    toggle.dataset.role = "agent-group-toggle";
    toggle.type = "button";
    toggle.setAttribute("tabindex", "-1");
    const chevron = icon("chevron-right", 16);
    const name = h("span", "agent-group-name");
    name.dataset.role = "agent-group-name";
    const hint = h("span", "agent-group-hint");
    hint.dataset.role = "agent-group-hint";
    const mark = h("span", "agent-group-mark");
    mark.dataset.role = "agent-group-mark";
    mark.textContent = "Current";
    const state = h("span", "card-state agent-group-state");
    state.dataset.role = "card-state";
    state.dataset.groupState = "true";
    const count = h("span", "agent-group-count");
    count.dataset.role = "agent-group-count";
    toggle.append(chevron, name, hint, mark, state, count);
    const collapse = (collapsed: boolean): void => {
      const id = projectId();
      // While filtering, a group shows what was found in it.
      if (id !== undefined && tokens.length === 0) options.setCollapsed(id, collapsed);
    };
    const expanded = (): boolean => toggle.getAttribute("aria-expanded") === "true";
    toggle.addEventListener("click", () => collapse(expanded()));
    toggle.addEventListener("keydown", event => {
      if (port.walkKeys(event, toggle)) return;
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      collapse(event.key === "ArrowLeft");
    });
    const add = h("button", "agent-group-new");
    add.dataset.role = "agent-group-new";
    add.type = "button";
    add.append(icon("plus", 16));
    add.addEventListener("click", () => {
      const id = projectId();
      if (id !== undefined && add.getAttribute("aria-disabled") !== "true") options.newChat(id);
    });
    head.append(toggle, add);
    const body = h("div", "agent-group-body");
    body.dataset.role = "agent-group-body";
    section.append(head, body);
    return { section, head, toggle, name, hint, mark, count, state, add, body, rows: new Map() };
  }

  /** A link, so that the browser's own ways to open a new tab work. */
  function buildLink(className: string, target: OtherTarget): HTMLAnchorElement {
    const link = h("a", className);
    link.setAttribute("href", options.hrefOf(target));
    link.setAttribute("tabindex", "-1");
    const open = (): void => { if (options.model().current) options.open(target); };
    link.addEventListener("click", event => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      open();
    });
    link.addEventListener("keydown", event => {
      if (port.walkKeys(event, link)) return;
      if (event.key !== " ") return; // Enter clicks a link
      event.preventDefault();
      open();
    });
    return link;
  }

  function buildRow(target: OtherTarget): RowEls {
    const item = h("div", "card other-card");
    item.setAttribute("role", "listitem");
    item.dataset.role = "running-card";
    // Not `chatId`: another project may use the same one.
    item.dataset.otherChatId = target.chatId;
    const main = buildLink("card-main", target);
    main.dataset.role = "card-main";
    const title = h("span", "card-title");
    title.dataset.role = "card-title";
    const agent = h("span", "card-agent");
    agent.dataset.role = "card-agent";
    const status = h("span", "card-status");
    status.dataset.role = "card-status";
    const unreadDot = h("span", "unread-dot");
    unreadDot.dataset.role = "unread-dot";
    unreadDot.setAttribute("aria-hidden", "true");
    const unreadText = h("span", "sr-only");
    unreadText.textContent = "";
    const state = h("span", "card-state");
    state.dataset.role = "card-state";
    const badges = h("span", "other-badges");
    badges.dataset.role = "other-badges";
    status.append(unreadDot, unreadText, state, badges);
    const detail = h("span", "card-detail");
    detail.dataset.role = "card-detail";
    const more = h("span", "card-descendant");
    more.dataset.role = "card-descendant";
    main.append(title, agent, status, detail, more);
    const head = h("div", "card-head");
    head.append(main);
    const children = h("div", "card-children");
    children.dataset.role = "card-children";
    children.setAttribute("role", "list");
    item.append(head, children);
    return { item, main, title, agent, state, unreadDot, unreadText, badges, detail, more, children, childRows: new Map() };
  }

  function buildChild(target: OtherTarget): ChildEls {
    const item = h("div", "child-row");
    item.setAttribute("role", "listitem");
    item.dataset.role = "child-row";
    item.dataset.otherChildId = target.childId;
    const main = buildLink("child-row-main", target);
    main.dataset.role = "child-row-main";
    const unreadDot = h("span", "unread-dot");
    unreadDot.dataset.role = "unread-dot";
    unreadDot.setAttribute("aria-hidden", "true");
    const inputDot = h("span", "child-input-dot");
    inputDot.setAttribute("aria-hidden", "true");
    const title = h("span", "child-title");
    title.dataset.role = "child-title";
    const state = h("span", "child-state");
    state.dataset.role = "child-state";
    main.append(unreadDot, inputDot, title, state);
    item.append(main);
    return { item, main, unreadDot, inputDot, title, state };
  }

  const childWord = (child: ProjectChildRow): string => child.needsInput ? SHARED_TERMS.needsInput : child.stateLabel ?? "";
  const setCurrent = (element: HTMLElement, current: boolean): void => {
    if (current) element.removeAttribute("aria-disabled");
    else element.setAttribute("aria-disabled", "true");
  };

  function patchRow(els: RowEls, row: OtherRow, group: AgentGroup, current: boolean): void {
    const { card } = row;
    const word = PRIMARY_STATE_LABELS[card.primary];
    setText(els.title, card.title);
    setText(els.agent, card.agentDisplayName);
    setText(els.state, word);
    els.state.dataset.primary = card.primary;
    toggleHidden(els.unreadDot, card.unread !== true);
    setText(els.unreadText, card.unread === true ? "New activity" : "");
    setText(els.detail, card.detail ?? "");
    toggleHidden(els.detail, card.detail === undefined);
    // While an agent works its last activity is now.
    const time = card.primary === "working" || card.lastActivityAt === undefined ? undefined : port.timeOf(card.lastActivityAt);
    const badges = [
      card.pinned === true ? "Pinned" : undefined,
      queuedBadgeLabel(card.queued ?? 0),
      (card.background ?? 0) > 0 ? backgroundTaskText(card.background!) : undefined,
      card.stalled === true ? "Possibly stalled" : undefined,
    ].filter((text): text is string => text !== undefined);
    const wanted = JSON.stringify([badges, time?.label]);
    if (els.badges.dataset.shown !== wanted) {
      els.badges.dataset.shown = wanted;
      els.badges.replaceChildren(...badges.map(text => {
        const badge = h("span", "card-queued");
        badge.textContent = text;
        return badge;
      }));
      if (time !== undefined) {
        const label = h("time", "card-time");
        label.setAttribute("datetime", time.iso);
        label.title = time.title;
        label.textContent = time.label;
        els.badges.append(label);
      }
    }
    const count = row.hiddenChildren;
    setText(els.more, count === 0 ? "" : count === 1 ? "1 active subagent" : `${count} active subagents`);
    toggleHidden(els.more, count === 0);
    const facts = [card.title, word, ...(card.unread === true ? ["new activity"] : []), ...badges, ...(count === 0 ? [] : [els.more.textContent ?? ""]), `project ${group.name}`];
    els.main.setAttribute("aria-label", `${facts.join(", ")}. Opens the project.`);
    setCurrent(els.main, current);

    dropMissing(els.childRows, new Set(row.children.map(child => child.childId)), child => child.item.remove());
    placeInOrder(els.children, row.children.map(child => {
      let childEls = els.childRows.get(child.childId);
      if (childEls === undefined) {
        childEls = buildChild({ projectId: group.projectId, chatId: card.chatId, childId: child.childId });
        els.childRows.set(child.childId, childEls);
      }
      const state = childWord(child);
      childEls.item.dataset.depth = String(child.depth);
      childEls.item.className = `child-row indent-${Math.min(child.depth, 3)}`;
      childEls.item.setAttribute("aria-level", String(child.depth + 1));
      setText(childEls.title, child.title);
      setTitle(childEls.item, child.title);
      setText(childEls.state, state);
      toggleHidden(childEls.unreadDot, child.unread !== true);
      toggleHidden(childEls.inputDot, !child.needsInput);
      childEls.main.setAttribute("aria-label", `${[card.title, child.title, state, child.unread === true ? "new activity" : ""].filter(text => text !== "").join(", ")}, project ${group.name}. Opens the project.`);
      setCurrent(childEls.main, current);
      return childEls.item;
    }));
  }

  const labelOf = (group: AgentGroup): string => group.directoryHint === undefined ? group.name : `${group.name}, ${group.directoryHint}`;

  /** The rows that the filter leaves of another project's group. */
  function filterRows(rows: readonly OtherRow[], around: readonly string[]): { rows: OtherRow[]; forChildren: Set<OtherRow> } {
    const forChildren = new Set<OtherRow>();
    const kept = rows.flatMap((row): OtherRow[] => {
      const active = row.card.activeChildren ?? [];
      const found = filterChat(row.card, active, around, tokens);
      if (found === undefined) return [];
      if (found === "whole") return [row];
      const children = active.filter(child => found.has(child.childId));
      const kept = { ...row, children, hiddenChildren: active.length - children.length };
      forChildren.add(kept);
      return [kept];
    });
    return { rows: kept, forChildren };
  }

  function patchGroup(els: GroupEls, group: AgentGroup, model: AgentGroupsModel): void {
    const { summary } = group;
    const filtering = tokens.length > 0;
    const collapsed = group.collapsed && !filtering;
    els.section.dataset.projectId = group.projectId;
    els.section.dataset.open = String(group.open);
    const label = labelOf(group);
    if (model.showHeaders) {
      els.section.setAttribute("role", "group");
      els.section.setAttribute("aria-label", `Project ${label}`);
    } else {
      els.section.removeAttribute("role");
      els.section.removeAttribute("aria-label");
    }
    toggleHidden(els.head, !model.showHeaders);
    setText(els.name, group.name);
    setTitle(els.toggle, group.directory);
    setText(els.hint, group.directoryHint ?? "");
    toggleHidden(els.hint, group.directoryHint === undefined);
    toggleHidden(els.mark, !group.open);
    setText(els.count, String(summary.chats));
    // An expanded group says only what must not be missed.
    const state = summary.state !== undefined && (collapsed || isWaitingState(summary.state)) ? summary.state : undefined;
    setText(els.state, state === undefined ? "" : PRIMARY_STATE_LABELS[state]);
    if (state !== undefined) els.state.dataset.primary = state;
    toggleHidden(els.state, state === undefined);
    els.toggle.setAttribute("aria-expanded", String(!collapsed));
    els.toggle.setAttribute("aria-label", [
      `Project ${label}`, ...(group.open ? ["current"] : []), summary.chats === 1 ? "1 chat" : `${summary.chats} chats`,
      ...(state === undefined ? [] : [PRIMARY_STATE_LABELS[state]]), ...(group.open || model.current ? [] : ["not current"]),
    ].join(", "));
    const addLabel = COMMAND_COPY["chat.new"].withTarget({ target: label });
    els.add.setAttribute("aria-label", addLabel);
    els.add.title = addLabel;
    setCurrent(els.add, group.open || model.current);
    els.section.classList.toggle("agent-group-stale", !group.open && !model.current);
    toggleHidden(els.body, collapsed);
    const named = filtering && model.showHeaders && matchesTokens([label], tokens);
    if (group.open) {
      toggleHidden(els.section, filtering && !named && !port.ownFound());
      return;
    }
    const { rows, forChildren } = filtering ? filterRows(group.rows, [label]) : { rows: group.rows, forChildren: undefined };
    toggleHidden(els.section, filtering && !named && rows.length === 0);
    dropMissing(els.rows, new Set(rows.map(row => row.card.chatId)), row => row.item.remove());
    placeInOrder(els.body, rows.map(row => {
      let rowEls = els.rows.get(row.card.chatId);
      if (rowEls === undefined) {
        rowEls = buildRow({ projectId: group.projectId, chatId: row.card.chatId });
        els.rows.set(row.card.chatId, rowEls);
      }
      patchRow(rowEls, row, group, model.current);
      rowEls.main.dataset.around = String(forChildren?.has(row) === true);
      return rowEls.item;
    }));
  }

  /** Say once that a chat or subagent of another project began to wait. */
  function announceNew(model: AgentGroupsModel): void {
    const now = new Map<string, string>();
    for (const group of model.groups) {
      if (group.open) continue;
      for (const { card } of group.rows) {
        if (isWaitingState(card.primary)) now.set(JSON.stringify([group.projectId, card.chatId]), `${card.title}: ${PRIMARY_STATE_LABELS[card.primary]}, project ${group.name}`);
        for (const child of card.activeChildren ?? []) {
          if (child.needsInput) now.set(JSON.stringify([group.projectId, card.chatId, child.childId]), `${child.title}: ${SHARED_TERMS.needsInput}, project ${group.name}`);
        }
      }
    }
    const news = waiting === undefined ? [] : [...now].filter(([key]) => !waiting!.has(key)).map(([, text]) => text);
    waiting = new Set(now.keys());
    if (news.length > 0) port.announce(news.join(". "));
  }

  function update(): void {
    const model = options.model();
    root.classList.toggle("grouped", model.showHeaders);
    dropMissing(groups, new Set(model.groups.filter(group => !group.open).map(group => group.projectId)), els => els.section.remove());
    let openShown = false;
    placeInOrder(root, model.groups.map(group => {
      if (group.open) {
        openShown = true;
        patchGroup(openGroup, group, model);
        return openGroup.section;
      }
      let els = groups.get(group.projectId);
      if (els === undefined) {
        els = buildGroup(() => group.projectId);
        els.body.setAttribute("role", "list");
        els.body.setAttribute("aria-label", SHARED_TERMS.panels.chats);
        groups.set(group.projectId, els);
      }
      patchGroup(els, group, model);
      return els.section;
    }));
    // Before a project is open there is only what the feed knows.
    if (!openShown) {
      toggleHidden(openGroup.head, true);
      if (openGroup.section.parentElement !== root) root.append(openGroup.section);
    }
    if (!openShown) toggleHidden(openGroup.section, model.groups.length > 0);
    if (model.current) announceNew(model);
  }

  return {
    root,
    update,
    setFilter(next) { tokens = next; },
    wordsAroundOwn() {
      const model = options.model();
      const own = model.groups.find(group => group.open);
      return own === undefined || !model.showHeaders ? [] : [labelOf(own)];
    },
    chain(own) {
      const out: HTMLElement[] = [];
      for (const section of Array.from(root.children) as HTMLElement[]) {
        if (section.hasAttribute("hidden")) continue;
        const els = section === openGroup.section ? openGroup : groups.get(section.dataset.projectId ?? "");
        if (els === undefined) continue;
        if (!els.head.hasAttribute("hidden")) out.push(els.toggle);
        if (els.body.hasAttribute("hidden")) continue;
        if (els === openGroup) out.push(...own);
        for (const item of Array.from(els.body.children) as HTMLElement[]) {
          const row = els.rows.get(item.dataset.otherChatId ?? "");
          if (row === undefined) continue;
          out.push(row.main);
          for (const child of Array.from(row.children.children) as HTMLElement[]) {
            const childEls = row.childRows.get(child.dataset.otherChildId ?? "");
            if (childEls !== undefined) out.push(childEls.main);
          }
        }
      }
      return out;
    },
  };
}
