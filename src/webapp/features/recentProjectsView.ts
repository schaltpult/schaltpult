// The saved-project recents surface in the Projects drawer: the row list, its
// path completion and the per-row actions. Catalog values are untrusted
// strings — they are always written with textContent, never markup.

import { SHARED_TERMS } from "../../presentation/commandCopy.js";
import { webAppPath } from "../../wire/sessionLink.js";
import type { ClientHttp } from "../../client/ports.js";
import type { ViewSessionState } from "../../client/viewSessionState.js";
import { confirmDialog } from "../confirmDialog.js";
import { FORGET_PROJECT_IN_USE, forgetProjectCopy } from "../../presentation/forgetProjectCopy.js";
import { CHOOSE_PATH } from "../bootTarget.js";
import { compareRecents } from "../recentOrder.js";
import { icon } from "../../webview/icons.js";
import type { RecentRecord } from "../featurePorts.js";

export type RecentProjectsViewCtx = {
  readonly session: ViewSessionState;
  readonly http: ClientHttp;
  /** The drawer form's own status line. */
  readonly message: HTMLElement;
  /** The form's path completion list. */
  readonly pathList: HTMLDataListElement;
  relativeTimeLabel(value: string): string;
  openRecent(projectId: string, trigger?: HTMLButtonElement): Promise<void>;
  forgetRecord(projectId: string): void;
  records(): readonly RecentRecord[];
  loadRecents(): Promise<void>;
  markHints(): void;
};

export type RecentProjectsView = {
  readonly shell: HTMLElement;
  readonly list: HTMLElement;
  renderRecents(records: RecentRecord[]): void;
  renderProjectPaths(records: readonly RecentRecord[]): void;
  forgetRecent(record: RecentRecord, row: HTMLElement): Promise<void>;
  showCatalogError(text: string): void;
  clearCatalogError(): void;
};

export function createRecentProjectsView(ctx: RecentProjectsViewCtx): RecentProjectsView {
  // The projects shell is body-owned so recents survive the shared
  // renderer taking over #app for a live chat.
  const projectsShell = document.createElement("section");
  projectsShell.id = "projects-shell";
  projectsShell.hidden = true;
  const projectsLink = document.createElement("a");
  projectsLink.id = "projects-link";
  projectsLink.href = CHOOSE_PATH;
  projectsLink.target = "_blank";
  projectsLink.rel = "noopener";
  projectsLink.textContent = SHARED_TERMS.panels.projects;
  // 6.3: the drawer title carries the name now; the link stays in the DOM for
  // the specs that assert its target, but it is not a second visible title.
  projectsLink.className = "sr-only";
  const recentsList = document.createElement("ul");
  recentsList.id = "recents";
  // No saved projects means no section and no divider above the add
  // form, including before the first catalog read lands.
  recentsList.hidden = true;
  const catalogErrorEl = document.createElement("p");
  catalogErrorEl.id = "catalog-error";
  catalogErrorEl.hidden = true;
  projectsShell.append(projectsLink, recentsList, catalogErrorEl);

  function createBadge(kind: "missing" | "running", text: string): HTMLSpanElement {
    const badge = document.createElement("span");
    badge.dataset.badge = kind;
    badge.className = "acp-chip";
    badge.dataset.tone = kind === "missing" ? "warn" : "accent";
    badge.textContent = text;
    return badge;
  }

  /** The drawer's path completion: the saved records it already loaded. */
  function renderProjectPaths(records: readonly RecentRecord[]): void {
    ctx.pathList.replaceChildren(...records.map(record => {
      const option = document.createElement("option");
      option.value = record.canonicalDir;
      return option;
    }));
  }

  function renderRecents(records: RecentRecord[]): void {
    // The row for the project this tab already has open says so
    // instead of offering a second same-tab Open.
    const selection = ctx.session.selection;
    const currentId = selection.kind === "present" ? selection.projectId : undefined;
    const sorted = [...records].sort(compareRecents);
    renderProjectPaths(sorted);
    const rows = sorted.map(record => {
      const row = document.createElement("li");
      row.dataset.projectId = record.id;
      const name = document.createElement("span");
      name.className = "recents-name";
      name.dataset.role = "recents-name";
      name.textContent = record.displayName;
      const path = document.createElement("span");
      path.className = "recents-path";
      path.dataset.role = "recents-path";
      path.textContent = record.canonicalDir;
      const opened = document.createElement("span");
      opened.className = "recents-last-opened tnum";
      opened.dataset.role = "recents-last-opened";
      opened.textContent = ctx.relativeTimeLabel(record.lastOpenedAt);
      const openedAt = Date.parse(record.lastOpenedAt);
      opened.title = Number.isNaN(openedAt) ? record.lastOpenedAt : new Date(openedAt).toLocaleString();
      row.append(name, path, opened);
      if (record.directory !== "available") row.append(createBadge("missing", "Missing"));
      // `selected` only means a runtime exists in this server. A row says
      // "Running" only when work actually runs (an active lifecycle/live chat).
      const liveChats = record.liveChats ?? 0;
      if (liveChats > 0) row.append(createBadge("running", liveChats === 1 ? "1 live chat" : `${liveChats} live chats`));
      else if (record.active) row.append(createBadge("running", SHARED_TERMS.runningWork));
      // Per-row controls are class-based: a per-row id is not document-unique.
      const current = record.id === currentId;
      if (current) {
        row.dataset.current = "true";
        const label = document.createElement("span");
        label.className = "recents-current acp-chip";
        label.dataset.role = "recents-current";
        label.dataset.tone = "accent";
        label.textContent = "Current";
        row.append(label);
      } else {
        const open = document.createElement("button");
        open.type = "button";
        open.className = "open-recent";
        open.dataset.role = "open-recent";
        open.textContent = "Open";
        open.addEventListener("click", () => { void ctx.openRecent(record.id, open); });
        row.append(open);
      }
      const openTab = document.createElement("button");
      openTab.type = "button";
      openTab.className = "open-in-new-tab acp-icon-btn";
      openTab.dataset.role = "open-in-new-tab";
      const openTabLabel = `Open ${record.displayName} in new tab`;
      openTab.setAttribute("aria-label", openTabLabel);
      openTab.title = openTabLabel;
      openTab.append(icon("external-link", 14));
      openTab.addEventListener("click", () => {
        window.open(webAppPath(record.id), "_blank", "noopener");
      });
      row.append(openTab);
      // Every saved row can be forgotten; the server refuses a row whose
      // runtime, tab or chat still uses it. The current row is in use here.
      const forget = document.createElement("button");
      forget.type = "button";
      forget.className = "forget-project";
      forget.dataset.role = "forget-project";
      forget.textContent = "Forget";
      if (current) {
        forget.disabled = true;
        forget.title = FORGET_PROJECT_IN_USE;
        forget.setAttribute("aria-label", `Forget ${record.displayName} — ${FORGET_PROJECT_IN_USE}`);
      } else {
        forget.addEventListener("click", () => { void forgetRecent(record, row); });
      }
      row.append(forget);
      return row;
    });
    recentsList.replaceChildren(...rows);
    ctx.markHints();
    recentsList.hidden = records.length === 0;
    // A rendered current row carries the path itself; the separate "Selected
    // project" block would repeat it.
    projectsShell.dataset.currentProject = String(currentId !== undefined && rows.some(row => row.dataset.current === "true"));
  }

  async function forgetRecent({ id: projectId, displayName }: RecentRecord, row: HTMLElement): Promise<void> {
    if (!await confirmDialog(forgetProjectCopy(displayName))) return;
    const message = ctx.message;
    try {
      const response = await ctx.http("/api/projects/forget", { method: "POST", json: { projectId } });
      if (response.ok) {
        row.remove();
        ctx.forgetRecord(projectId);
        renderProjectPaths([...ctx.records()].sort(compareRecents));
        message.dataset.result = "forgotten";
        message.textContent = "Project forgotten";
        return;
      }
      if (response.status === 409) {
        message.dataset.result = "project-in-use";
        message.textContent = FORGET_PROJECT_IN_USE;
        return;
      }
      if (response.status === 404) {
        await ctx.loadRecents();
        message.dataset.result = "refused";
        message.textContent = "Refused: the project is no longer in the catalog";
        return;
      }
      message.dataset.result = "refused";
      message.textContent = `Could not forget the project (${response.status}).`;
    } catch {
      message.dataset.result = "refused";
      message.textContent = "Could not forget the project — the server could not be reached.";
    }
  }

  function showCatalogError(text: string): void {
    recentsList.replaceChildren();
    recentsList.hidden = true;
    renderProjectPaths([]);
    projectsShell.dataset.currentProject = "false";
    catalogErrorEl.textContent = text;
    catalogErrorEl.hidden = false;
  }

  function clearCatalogError(): void {
    catalogErrorEl.hidden = true;
  }

  return {
    shell: projectsShell,
    list: recentsList,
    renderRecents,
    renderProjectPaths,
    forgetRecent,
    showCatalogError,
    clearCatalogError,
  };
}
