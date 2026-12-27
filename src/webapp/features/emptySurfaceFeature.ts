// 8F7: the no-conversation surface out of main.ts. The moved bodies are
// the pre-split text; only module-scope reads became `ctx.*`. No module-scope
// mutable state; rendering is a projection of the live context, except for the
// open-folder form, which keeps what the user typed.

import { emptyState, type EmptyStateOptions } from "../emptyState.js";
import { PROJECT_DIRECTORY_PLACEHOLDER } from "../projectDirectory.js";
import { compareRecents } from "../recentOrder.js";
import type { DrawerKey, ShellController } from "../shell.js";
import type { CatalogRecord } from "../../client/agentChoices.js";
import type { ViewSessionState } from "../../client/viewSessionState.js";
type PreSelection = { projectId: string; canonicalDir: string; displayName: string };

type RecentRecord = {
  id: string;
  displayName: string;
  canonicalDir: string;
  createdAt: string;
  lastOpenedAt: string;
  directory: "available" | "missing" | "unreachable";
};

export type EmptySurfaceFeatureCtx = {
  readonly shell: ShellController;
  readonly session: Pick<ViewSessionState, "selection">;
  /** The chat of another project that is being opened now. */
  opening(): { readonly name: string; readonly chatTitle?: string } | undefined;
  preselection(): PreSelection | undefined;
  catalogEntries(): { readonly projectId: string; readonly entries: readonly CatalogRecord[] } | undefined;
  recentRecords(): readonly RecentRecord[];
  directoryAvailable(directory: string): boolean;
  openRecent(projectId: string, trigger?: HTMLButtonElement): Promise<void>;
  openLauncher(): void;
  openAgentManagement(): void;
  openDrawer(key: DrawerKey): void;
  /** The Projects drawer's directory submit path; one implementation. */
  submitProjectDirectory(input: HTMLInputElement, button: HTMLButtonElement, message: HTMLElement): Promise<void>;
  relativeTimeLabel(value: string): string;
};

export type EmptySurfaceFeature = {
  render(): void;
};

export function createEmptySurfaceFeature(ctx: EmptySurfaceFeatureCtx): EmptySurfaceFeature {
  const shell = ctx.shell;
  /** Kept over renders until a project is selected. */
  let openFolder: HTMLFormElement | undefined;

  /** 6.1: up to three saved projects above the inline open-folder form. The
   * rows reuse `openRecent`, so they follow the same path as the drawer. */
  function recentProjectButtons(limit: number): HTMLElement | undefined {
    const recentRecords = ctx.recentRecords();
    if (recentRecords.length === 0) return undefined;
    const list = document.createElement("div");
    list.className = "acp-empty-recents";
    list.dataset.role = "chat-empty-recents";
    for (const record of [...recentRecords].sort(compareRecents).slice(0, limit)) {
      const row = document.createElement("button");
      row.type = "button";
      row.className = "acp-empty-recent";
      row.dataset.role = "chat-empty-recent";
      row.dataset.projectId = record.id;
      const name = document.createElement("span");
      name.className = "acp-empty-recent-name";
      name.textContent = record.displayName;
      const path = document.createElement("span");
      path.className = "acp-empty-recent-path";
      path.textContent = record.canonicalDir;
      row.append(name, path);
      if (record.directory !== "available") {
        const missing = document.createElement("span");
        missing.className = "acp-chip";
        missing.dataset.tone = "warn";
        missing.textContent = "Missing";
        row.append(missing);
      }
      const meta = document.createElement("span");
      meta.className = "acp-empty-recent-meta tnum";
      meta.textContent = ctx.relativeTimeLabel(record.lastOpenedAt);
      row.append(meta);
      row.addEventListener("click", () => { void ctx.openRecent(record.id); });
      list.append(row);
    }
    return list;
  }

  function manageProjectsButton(): HTMLButtonElement {
    const manage = document.createElement("button");
    manage.type = "button";
    manage.className = "acp-btn acp-empty-manage";
    manage.dataset.variant = "ghost";
    manage.textContent = "Manage projects";
    manage.addEventListener("click", () => ctx.openDrawer("projects"));
    return manage;
  }

  /** The inline open-folder form: same fields and shared submit path as the
   * Projects drawer's add form, without leaving the start page. */
  function openFolderForm(): HTMLFormElement {
    const form = document.createElement("form");
    form.className = "acp-empty-open";
    form.dataset.role = "chat-empty-open-form";
    const label = document.createElement("label");
    label.htmlFor = "chat-empty-directory";
    label.className = "acp-empty-open-label";
    label.textContent = "Open a folder";
    const row = document.createElement("div");
    row.className = "acp-empty-open-row";
    const input = document.createElement("input");
    input.id = "chat-empty-directory";
    input.type = "text";
    input.autocomplete = "off";
    input.placeholder = PROJECT_DIRECTORY_PLACEHOLDER;
    const button = document.createElement("button");
    button.type = "submit";
    button.className = "acp-btn";
    button.dataset.variant = "primary";
    button.textContent = "Open";
    const message = document.createElement("p");
    message.className = "acp-empty-open-message";
    message.setAttribute("role", "status");
    message.setAttribute("aria-live", "polite");
    form.addEventListener("submit", event => {
      event.preventDefault();
      void ctx.submitProjectDirectory(input, button, message);
    });
    row.append(input, button);
    form.append(label, row, message);
    return form;
  }

  /** Exactly one chat-body surface is visible. The empty surface is
   * shell-owned copy plus at most one action; it never contains a composer. */
  function renderChatEmpty(): void {
    const empty = shell.regions.chatEmpty;
    const selection = ctx.session.selection;
    const preselection = ctx.preselection();
    const catalogEntries = ctx.catalogEntries();
    if (selection.kind === "present") openFolder = undefined;
    const active = document.activeElement;
    const focused = active !== null && openFolder?.contains(active) === true ? active as HTMLElement : undefined;
    empty.replaceChildren();
    const catalog = selection.kind === "present" && catalogEntries?.projectId === selection.projectId
      ? catalogEntries.entries
      : undefined;
    let state: EmptyStateOptions;
    const opening = ctx.opening();
    if (opening !== undefined) {
      empty.dataset.kind = "opening";
      state = { icon: "folder-open", title: `Opening ${opening.chatTitle ?? opening.name}…`, body: `Project ${opening.name}` };
    } else if (preselection !== undefined) {
      // The hint is never authority; this one explicit action is.
      const target = preselection.projectId;
      empty.dataset.kind = "preselected";
      const browse = document.createElement("button");
      browse.type = "button";
      browse.className = "acp-btn acp-empty-manage";
      browse.dataset.variant = "ghost";
      browse.textContent = "Manage projects";
      browse.addEventListener("click", () => ctx.openDrawer("projects"));
      state = {
        icon: "folder-open",
        title: `Open ${preselection.displayName}?`,
        body: `${preselection.canonicalDir} — this tab is not bound to a project yet.`,
        action: { label: "Open project", role: "chat-empty-open", onClick: button => { void ctx.openRecent(target, button); } },
        extra: browse,
      };
    } else if (selection.kind !== "present") {
      empty.dataset.kind = "no-project";
      const recents = recentProjectButtons(3);
      const start = document.createElement("div");
      start.className = "acp-empty-start";
      if (recents !== undefined) start.append(recents);
      openFolder ??= openFolderForm();
      start.append(openFolder, manageProjectsButton());
      state = {
        icon: "brand",
        title: "No project selected",
        body: "Open a saved project or enter an absolute path.",
        extra: start,
      };
    } else if (catalog !== undefined && catalog.length === 0) {
      // Zero agents is its own truthful surface.
      empty.dataset.kind = "zero-agents";
      state = {
        icon: "wrench",
        title: "No agents configured",
        body: "Add an agent definition, then start a conversation.",
        action: {
          label: "Open agent management",
          onClick: () => ctx.openAgentManagement(),
        },
      };
    } else if (!ctx.directoryAvailable(selection.canonicalDir)) {
      // An unresolved directory is explicit, never a phantom card.
      empty.dataset.kind = "directory-unavailable";
      state = {
        icon: "triangle-alert",
        title: "Working directory unavailable",
        body: "This project's directory is not available. Reopen the project from Projects or choose another project.",
        action: { label: "Choose a project", onClick: () => ctx.openDrawer("projects") },
      };
    } else {
      empty.dataset.kind = "no-selection";
      state = {
        icon: "list-checks",
        title: "No conversation selected",
        body: "Start a conversation or choose one from Running agents.",
        action: { label: "New conversation", role: "chat-empty-start", onClick: () => ctx.openLauncher() },
      };
    }
    empty.append(emptyState(state));
    if (focused !== undefined && empty.contains(focused)) focused.focus();
  }

  return { render: renderChatEmpty };
}
