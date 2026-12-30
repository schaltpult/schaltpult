// 8F7: the no-conversation surface out of main.ts. The moved bodies are
// the pre-split text; only module-scope reads became `ctx.*`. No module-scope
// mutable state; rendering is a projection of the live context, except for the
// open-folder form, which keeps what the user typed.

import { COMMAND_COPY, SHARED_TERMS, withEllipsis } from "../../presentation/commandCopy.js";
import { emptyState, type EmptyStateOptions } from "../emptyState.js";
import { compareRecents } from "../recentOrder.js";
import { createDirectoryFields } from "./projectDirectoryForm.js";
import type {
  ShellSessionPort,
  CatalogPort,
  DrawerPort,
} from "../featurePorts.js";
type PreSelection = { projectId: string; canonicalDir: string; displayName: string };

type EmptySurfaceFeatureCtx = ShellSessionPort
  & Pick<CatalogPort, "catalogEntries" | "recentRecords">
  & Pick<DrawerPort, "openDrawer"> & {
  /** The chat of another project that is being opened now. */
  opening(): { readonly name: string; readonly chatTitle?: string } | undefined;
  preselection(): PreSelection | undefined;
  directoryAvailable(directory: string): boolean;
  openRecent(projectId: string, trigger?: HTMLButtonElement): Promise<void>;
  openLauncher(): void;
  openAgentManagement(): void;
  /** The Projects drawer's directory submit path; one implementation. */
  submitProjectDirectory(input: HTMLInputElement, button: HTMLButtonElement, message: HTMLElement): Promise<void>;
  relativeTimeLabel(value: string): string;
};

type EmptySurfaceFeature = {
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
    manage.textContent = COMMAND_COPY["projects.manage"].label;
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
    label.textContent = COMMAND_COPY["projects.openFolder"].label;
    const row = document.createElement("div");
    row.className = "acp-empty-open-row";
    const { input, button, message } = createDirectoryFields({
      inputId: "chat-empty-directory",
      buttonLabel: "Open",
      buttonClass: "acp-btn",
      buttonVariant: "primary",
      messageClass: "acp-empty-open-message",
    });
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
      const browse = manageProjectsButton();
      state = {
        icon: "folder-open",
        title: `Open ${preselection.displayName}?`,
        body: `${preselection.canonicalDir} — this tab is not bound to a project yet.`,
        action: { label: COMMAND_COPY["projects.open"].label, role: "chat-empty-open", onClick: button => { void ctx.openRecent(target, button); } },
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
        title: SHARED_TERMS.emptyStates.noProjectSelected,
        body: SHARED_TERMS.emptyStates.noProjectSelectedBody,
        extra: start,
      };
    } else if (catalog !== undefined && catalog.length === 0) {
      // Zero agents is its own truthful surface.
      empty.dataset.kind = "zero-agents";
      state = {
        icon: "wrench",
        title: SHARED_TERMS.emptyStates.noAgentsConfiguredTitle,
        body: SHARED_TERMS.emptyStates.noAgentsConfiguredBody,
        action: {
          label: SHARED_TERMS.panels.openAgentDefinitions,
          onClick: () => ctx.openAgentManagement(),
        },
      };
    } else if (!ctx.directoryAvailable(selection.canonicalDir)) {
      // An unresolved directory is explicit, never a phantom card.
      empty.dataset.kind = "directory-unavailable";
      state = {
        icon: "triangle-alert",
        title: SHARED_TERMS.emptyStates.directoryUnavailable,
        body: SHARED_TERMS.emptyStates.directoryUnavailableBody,
        action: { label: COMMAND_COPY["projects.choose"].label, onClick: () => ctx.openDrawer("projects") },
      };
    } else {
      empty.dataset.kind = "no-selection";
      state = {
        icon: "list-checks",
        title: SHARED_TERMS.emptyStates.noChatSelected,
        body: SHARED_TERMS.emptyStates.noChatSelectedBody,
        action: { label: withEllipsis(COMMAND_COPY["chat.new"].label), role: "chat-empty-start", onClick: () => ctx.openLauncher() },
      };
    }
    empty.append(emptyState(state));
    if (focused !== undefined && empty.contains(focused)) focused.focus();
  }

  return { render: renderChatEmpty };
}
