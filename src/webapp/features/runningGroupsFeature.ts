// The other projects in the Running agents pane: what is collapsed, how their
// subagents are shown, and where a click leads.

import { webAppPath } from "../../wire/sessionLink.js";
import {
  buildAgentGroups, DEFAULT_OTHER_SUBAGENTS, OTHER_SUBAGENTS_CHOICES, OTHER_SUBAGENTS_LABEL, parseOtherSubagents,
  type AgentGroupsModel, type OtherSubagents,
} from "../../agentOverview/agentGroups.js";
import type { CardSummary } from "../../agentOverview/contract.js";
import type { KeyValueStore } from "../../client/ports.js";
import type { ProjectFeed } from "../../client/projectFeed.js";
import type { SwitchTarget } from "../../client/switchTarget.js";
import type { ViewSessionState } from "../../client/viewSessionState.js";
import { createEmitter } from "../../util/emitter.js";
import type { OverviewGroupsOptions } from "../../webview/overviewGroups.js";
import type { AppearanceStorage } from "../appearance.js";

export const OTHER_SUBAGENTS_STORAGE_KEY = "schaltpult.otherSubagents";
/** The collapsed projects of this tab. */
export const COLLAPSED_GROUPS_KEY = "schaltpult.collapsedProjects";

export type RunningGroupsFeatureCtx = {
  readonly storage: AppearanceStorage | undefined;
  readonly sessionStorage: KeyValueStore;
  readonly session: Pick<ViewSessionState, "selection" | "restoring">;
  readonly feed: Pick<ProjectFeed, "state">;
  /** Undefined until the server listed the chats of the open project. */
  cards(): readonly CardSummary[] | undefined;
  /** This app follows another one of this page: until the open project has its
   * list, the feed shows that project like the others. */
  readonly follows: boolean;
  projectName(projectId: string, canonicalDir: string): string;
  openLauncher(): void;
  switchProject(target: SwitchTarget): void;
};

export type RunningGroupsFeature = {
  readonly pane: OverviewGroupsOptions;
  model(): AgentGroupsModel;
  /** The feed, the open project or its chats changed. */
  refresh(): void;
  mountPanel(settingsShell: HTMLElement): void;
};

export function createRunningGroupsFeature(ctx: RunningGroupsFeatureCtx): RunningGroupsFeature {
  const changed = createEmitter<[]>({ snapshot: false });
  const collapsed = readCollapsed();
  let subagents = readSubagents();
  let model: AgentGroupsModel = build();

  function readCollapsed(): Set<string> {
    try {
      const stored: unknown = JSON.parse(ctx.sessionStorage.getItem(COLLAPSED_GROUPS_KEY) ?? "[]");
      return new Set(Array.isArray(stored) ? stored.filter((id): id is string => typeof id === "string") : []);
    } catch {
      return new Set();
    }
  }

  function readSubagents(): OtherSubagents {
    try {
      return parseOtherSubagents(ctx.storage?.getItem(OTHER_SUBAGENTS_STORAGE_KEY));
    } catch {
      return DEFAULT_OTHER_SUBAGENTS;
    }
  }

  function build(): AgentGroupsModel {
    const { selection } = ctx.session;
    const { groups, current } = ctx.feed.state();
    const arriving = selection.kind !== "present" && ctx.session.restoring && !ctx.follows;
    const cards = ctx.cards() ?? (ctx.follows ? undefined : []);
    return buildAgentGroups({
      ...(selection.kind !== "present" || cards === undefined ? {} : {
        open: {
          projectId: selection.projectId,
          name: groups?.find(group => group.projectId === selection.projectId)?.name ?? ctx.projectName(selection.projectId, selection.canonicalDir),
          directory: selection.canonicalDir,
          cards,
        },
      }),
      // The project that is being opened must not show up as another one first.
      feed: arriving ? undefined : groups,
      current, collapsed, subagents,
    });
  }

  function refresh(): void {
    model = build();
    changed.emit();
  }

  function setCollapsed(projectId: string, on: boolean): void {
    if (collapsed.has(projectId) === on) return;
    if (on) collapsed.add(projectId); else collapsed.delete(projectId);
    try {
      ctx.sessionStorage.setItem(COLLAPSED_GROUPS_KEY, JSON.stringify([...collapsed]));
    } catch { /* it holds for this page */ }
    refresh();
  }

  function setSubagents(next: OtherSubagents): void {
    subagents = next;
    try {
      if (next === DEFAULT_OTHER_SUBAGENTS) ctx.storage?.removeItem(OTHER_SUBAGENTS_STORAGE_KEY);
      else ctx.storage?.setItem(OTHER_SUBAGENTS_STORAGE_KEY, next);
    } catch { /* it holds for this page */ }
    refresh();
  }

  return {
    model: () => model,
    refresh,
    pane: {
      model: () => model,
      subscribe: listener => changed.on(listener),
      hrefOf: ({ projectId, chatId }) => webAppPath(projectId, chatId),
      open(target) {
        setCollapsed(target.projectId, false);
        ctx.switchProject(target);
      },
      newChat(projectId) {
        const { selection } = ctx.session;
        if (selection.kind === "present" && selection.projectId === projectId) ctx.openLauncher();
        else ctx.switchProject({ projectId, launcher: true });
      },
      setCollapsed,
    },
    mountPanel(settingsShell) {
      const panel = document.createElement("section");
      panel.id = "running-groups-panel";
      panel.setAttribute("aria-labelledby", "running-groups-heading");
      const heading = document.createElement("h3");
      heading.id = "running-groups-heading";
      heading.textContent = "Running agents";
      const label = document.createElement("label");
      label.className = "running-groups-choice";
      const text = document.createElement("span");
      text.textContent = OTHER_SUBAGENTS_LABEL;
      const select = document.createElement("select");
      select.id = "other-subagents";
      for (const choice of OTHER_SUBAGENTS_CHOICES) {
        const option = document.createElement("option");
        option.value = choice.value;
        option.textContent = choice.label;
        select.append(option);
      }
      select.value = subagents;
      select.addEventListener("change", () => setSubagents(parseOtherSubagents(select.value)));
      label.append(text, select);
      const hint = document.createElement("p");
      hint.className = "settings-hint";
      hint.textContent = "Applies to this browser only. The open project always shows all its subagents.";
      panel.append(heading, label, hint);
      settingsShell.append(panel);
    },
  };
}
