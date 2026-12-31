// The Agents pane as one group per project. The open project's group holds the
// pane as it always was; the others get a pane of their own when expanded.

import type { AgentsIntent, AgentsSnapshot } from "../../agentsView/contract.js";
import type { AgentProject, AgentProjects, AgentsMemory } from "../../client/agentProjects.js";
import type { AgentsComponent } from "../../webview/agentsComponent.js";
import { createPaneFilter, type PaneFilter } from "../../webview/paneFilter.js";
import { mountAgentsView } from "../../webview/agentsMount.js";
import { filterTokens, matchesTokens } from "../../presentation/textFilter.js";
import { h, setText, setTitle, toggleHidden } from "../../webview/dom.js";
import { icon } from "../../webview/icons.js";
import { createEmitter } from "../../util/emitter.js";
import { createAgentsBridge } from "../agentsBridge.js";
import type { BrowserActions } from "../browserActions.js";

type AgentProjectsFeatureCtx = {
  readonly root: HTMLElement;
  readonly projects: Pick<AgentProjects, "list" | "own" | "foldOwn" | "setExpanded" | "send">;
  readonly actions: Pick<BrowserActions, "copyText">;
  /** Outlives this page: a switch of project keeps the filter. */
  readonly memory: Pick<AgentsMemory, "query" | "queryHeight">;
  /** Shows the filter box. */
  readonly filterButton: HTMLElement;
  filterChanged(open: boolean): void;
  openProject(): { readonly projectId: string; readonly name: string } | undefined;
};

type AgentProjectsFeature = {
  readonly box: Pick<PaneFilter, "isOpen" | "close">;
  /** Where the open project's own pane goes. */
  readonly own: HTMLElement;
  /** What scrolls once there are groups; the own pane measures against it. */
  readonly scrollHost: HTMLElement;
  render(): void;
  /** The pane that was mounted in `own`; again after each of its updates. */
  filterOwn(view: AgentsComponent): void;
  dispose(): void;
};

type Pane = { readonly view: AgentsComponent; update(snapshot: AgentsSnapshot): void; dispose(): void };
type Group = {
  readonly section: HTMLElement;
  readonly head: HTMLElement;
  readonly toggle: HTMLButtonElement;
  readonly name: HTMLElement;
  readonly hint: HTMLElement;
  readonly mark: HTMLElement;
  readonly body: HTMLElement;
  readonly note: HTMLElement;
  /** What the filter finds the group itself by. */
  title: string;
  pane?: Pane;
};

export function createAgentProjectsFeature(ctx: AgentProjectsFeatureCtx): AgentProjectsFeature {
  const container = h("div", "agents-projects");
  container.dataset.role = "agents-projects";
  let ownView: AgentsComponent | undefined;
  /** The panes from top to bottom. */
  const inOrder = (): { group: Group; view: AgentsComponent | undefined }[] =>
    [own, ...groups.values()].map(group => ({ group, view: group === own ? ownView : group.pane?.view }))
      .sort((a, b) => a.group.section.compareDocumentPosition(b.group.section) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);
  /** The region is as tall as its content. A filter must not move what is below
   * it, so the height from before it stays until it is empty again. */
  function hold(query: string): void {
    const { memory, root } = ctx;
    if (query === "") {
      delete memory.query;
      delete memory.queryHeight;
      root.style.flexBasis = "";
      return;
    }
    memory.query = query;
    memory.queryHeight ??= root.offsetHeight;
    root.style.flexBasis = `${memory.queryHeight}px`;
  }
  const box = createPaneFilter({
    filter(query) {
      hold(query);
      const tokens = filterTokens(query);
      const grouped = groups.size > 0;
      let some = tokens.length === 0;
      for (const { group, view } of inOrder()) {
        const around = grouped ? [group.title] : [];
        const inside = view?.filter(query, around) === true && group.toggle.getAttribute("aria-expanded") === "true";
        const shown = tokens.length === 0 || (grouped ? inside || matchesTokens(around, tokens) : view === undefined || inside);
        toggleHidden(group.section, grouped && !shown);
        some ||= shown;
      }
      return some;
    },
    focusFirst: () => { visibleViews().some(view => view.focusFirst()); },
    activateFirst: () => { visibleViews().some(view => view.activateFirst()); },
    isRow: element => element.dataset.rowId !== undefined || element.classList.contains("agent-group-toggle"),
  }, { name: "agents.filter", toggle: { button: ctx.filterButton, changed: ctx.filterChanged } });
  const visibleViews = (): AgentsComponent[] => inOrder().flatMap(({ group, view }) =>
    view === undefined || group.section.hasAttribute("hidden") || group.body.hasAttribute("hidden") ? [] : [view]);
  box.listen(container);
  ctx.root.append(box.root, container);
  const groups = new Map<string, Group>();

  const own = buildGroup(() => ctx.projects.foldOwn());
  own.note.remove();
  container.append(own.section);

  function buildGroup(toggled: () => void): Group {
    const section = h("section", "agents-project");
    section.dataset.role = "agents-project";
    const head = h("div", "agent-group-head");
    head.dataset.role = "agent-group-head";
    const toggle = h("button", "agent-group-toggle");
    toggle.dataset.role = "agent-group-toggle";
    toggle.type = "button";
    const name = h("span", "agent-group-name");
    name.dataset.role = "agent-group-name";
    const hint = h("span", "agent-group-hint");
    hint.dataset.role = "agent-group-hint";
    const mark = h("span", "agent-group-mark");
    mark.dataset.role = "agent-group-mark";
    mark.textContent = "Current";
    toggle.append(icon("chevron-right", 16), name, hint, mark);
    toggle.addEventListener("click", toggled);
    toggle.addEventListener("keydown", event => {
      const expanded = toggle.getAttribute("aria-expanded") === "true";
      if (event.key !== (expanded ? "ArrowLeft" : "ArrowRight")) return;
      event.preventDefault();
      toggled();
    });
    head.append(toggle);
    const body = h("div", "agents-project-body");
    body.dataset.role = "agents-project-body";
    const note = h("p", "agents-project-note");
    note.dataset.role = "agents-project-note";
    note.setAttribute("role", "status");
    body.append(note);
    section.append(head, body);
    return { section, head, toggle, name, hint, mark, body, note, title: "" };
  }

  function patchHead(group: Group, facts: { projectId: string; name: string; directory?: string; directoryHint?: string; open: boolean; expanded: boolean }): void {
    const label = facts.directoryHint === undefined ? facts.name : `${facts.name}, ${facts.directoryHint}`;
    group.section.dataset.projectId = facts.projectId;
    group.title = label;
    setText(group.name, facts.name);
    setText(group.hint, facts.directoryHint ?? "");
    toggleHidden(group.hint, facts.directoryHint === undefined);
    toggleHidden(group.mark, !facts.open);
    if (facts.directory !== undefined) setTitle(group.toggle, facts.directory);
    group.toggle.setAttribute("aria-expanded", String(facts.expanded));
    group.toggle.setAttribute("aria-label", `Agents of project ${label}${facts.open ? ", current" : ""}`);
    toggleHidden(group.body, !facts.expanded);
  }

  function mountPane(group: Group, project: AgentProject): Pane {
    const { projectId } = project;
    const snapshots = createEmitter<[AgentsSnapshot]>({ snapshot: false });
    const bridge = createAgentsBridge({
      post: message => { ctx.projects.send(projectId, message); },
      actions: ctx.actions,
    });
    const mount = mountAgentsView({
      root: group.body,
      scrollHost: container,
      filterBox: false,
      label: `Agents of ${project.name}`,
      bridge: {
        post: intent => { void bridge.route(intent as AgentsIntent); },
        subscribe: listener => snapshots.on(listener),
        ready: () => {},
      },
    });
    return {
      view: mount.view,
      update: snapshot => snapshots.emit(snapshot),
      dispose: () => { bridge.dispose(); mount.dispose(); },
    };
  }

  function drop(group: Group): void {
    group.pane?.dispose();
    delete group.pane;
  }

  function patchOther(group: Group, project: AgentProject): void {
    patchHead(group, { ...project, open: false });
    const { snapshot, problem } = project;
    setText(group.note, !project.expanded ? "" : problem ?? (snapshot === undefined ? "Loading…" : ""));
    toggleHidden(group.note, group.note.textContent === "");
    // A list that is not current cannot be used. A new connection starts a new
    // pane: it counts its snapshots from one again.
    if (!project.expanded || snapshot === undefined || problem !== undefined) return drop(group);
    group.pane ??= mountPane(group, project);
    group.pane.update(snapshot);
  }

  function render(): void {
    const open = ctx.openProject();
    const others = open === undefined ? [] : ctx.projects.list();
    const grouped = others.length > 0;
    container.classList.toggle("grouped", grouped);
    toggleHidden(own.head, !grouped);
    if (open === undefined) toggleHidden(own.body, false);
    else patchHead(own, { ...open, open: true, expanded: ctx.projects.own().unfolded || !grouped });
    const wanted = new Set(others.map(project => project.projectId));
    for (const [projectId, group] of [...groups]) {
      if (wanted.has(projectId)) continue;
      drop(group);
      group.section.remove();
      groups.delete(projectId);
    }
    // By name, the open one too: going to another project moves nothing.
    const sections: HTMLElement[] = [];
    for (const project of others) {
      const { projectId } = project;
      let group = groups.get(projectId);
      if (group === undefined) {
        group = buildGroup(() => {
          const now = ctx.projects.list().find(candidate => candidate.projectId === projectId);
          if (now !== undefined) ctx.projects.setExpanded(projectId, !now.expanded);
        });
        groups.set(projectId, group);
      }
      patchOther(group, project);
      sections.push(group.section);
    }
    sections.splice(ctx.projects.own().index, 0, own.section);
    sections.forEach((section, index) => {
      const there = container.children[index] as HTMLElement | undefined;
      if (there !== section) container.insertBefore(section, there ?? null);
    });
    if (box.query() !== "") box.apply();
  }
  render();
  box.set(ctx.memory.query ?? "");

  return {
    box,
    own: own.body,
    scrollHost: container,
    render,
    filterOwn(view) {
      ownView = view;
      if (box.query() !== "") box.apply();
    },
    dispose() {
      for (const group of groups.values()) drop(group);
      groups.clear();
      box.root.remove();
      container.remove();
    },
  };
}
