// The Projects catalog projection: recents loading, the bound project's agent
// catalog, the `?project=`/restart hints and the shared directory-form submit
// path's detail loads.

import type { ClientHttp, KeyValueStore } from "../../client/ports.js";
import type { ViewSessionState } from "../../client/viewSessionState.js";
import { readJson } from "../safeStorage.js";
import { compareRecents } from "../recentOrder.js";
import { fieldsOf } from "../../util/guards.js";
import type { CatalogRecord } from "../../client/agentChoices.js";
import type { RecentRecord } from "../featurePorts.js";
import type { RecentProjectsView } from "./recentProjectsView.js";

export type ProjectCatalogCtx = {
  readonly http: ClientHttp;
  /** Tab-local hint storage; absent reads as no hint. */
  readonly storage: KeyValueStore | undefined;
  /** The tab-local last-project key; main owns the storage helper. */
  readonly lastProjectKey: string;
  readonly session: Pick<ViewSessionState, "selection">;
  readonly view: RecentProjectsView;
  readonly message: HTMLElement;
  /** What an earlier app of this page had listed. */
  readonly knownRecents?: readonly RecentRecord[];
  freshBootstrap(): boolean;
  bootProjectHint(): string | null;
  applyLauncherCatalog(projectId: string, entries: CatalogRecord[]): void;
  chatView(): { retire(): void } | undefined;
  renderChatEmpty(): void;
  renderNoConversationSurface(): void;
  showProjectHeader(projectId: string, canonicalDir: string): void;
  applySelectionDirectory(canonicalDir: string): void;
};

export type ProjectCatalog = {
  applyCatalog(projectId: string, entries: CatalogRecord[]): void;
  loadLauncherAgents(projectId: string, message: HTMLElement | null): Promise<void>;
  refreshLauncher(): void;
  catalogEntries(): { readonly projectId: string; readonly entries: readonly CatalogRecord[] } | undefined;
  recentRecords(): readonly RecentRecord[];
  preselection(): { projectId: string; canonicalDir: string; displayName: string } | undefined;
  clearPreselection(): void;
  applyInitialHint(): void;
  loadRecents(): Promise<void>;
  renderRecents(): void;
  forgetRecord(projectId: string): void;
  markHints(): void;
};

export function createProjectCatalog(ctx: ProjectCatalogCtx): ProjectCatalog {
  /** The latest catalog list, reused for the one-time startup hint. */
  let recentRecords: RecentRecord[] = [...ctx.knownRecents ?? []];
  let initialHintApplied = false;
  /** A validated `?project=` stays a hint until the user opens it. */
  let preselection: { projectId: string; canonicalDir: string; displayName: string } | undefined;
  /** The project a restarted server offers to reopen. */
  let restartHintId: string | undefined;
  let launcherRequestSeq = 0;
  /** The effective catalog of the bound project (last successful load) —
   * one projection for the launcher options and the empty-state facts. */
  let catalogEntries: { projectId: string; entries: CatalogRecord[] } | undefined;

  /** The hints on the rows on screen; the list is drawn again whenever it is
   * read, and they hold until a project is open. */
  function markHints(): void {
    if (ctx.session.selection.kind === "present") return;
    for (const row of Array.from(ctx.view.list.querySelectorAll<HTMLElement>("li[data-project-id]"))) {
      if (preselection !== undefined) row.dataset.preselected = String(row.dataset.projectId === preselection.projectId);
      if (row.dataset.projectId !== restartHintId || row.dataset.highlight === "true") continue;
      row.dataset.highlight = "true";
      const hint = document.createElement("span");
      hint.className = "recents-hint";
      hint.dataset.role = "recents-hint";
      hint.textContent = "Last opened — reopen explicitly.";
      row.append(hint);
    }
  }

  function renderRecents(records: RecentRecord[]): void {
    ctx.view.renderRecents(records);
  }

  async function loadRecents(): Promise<void> {
    try {
      const response = await ctx.http("/api/projects");
      if (!response.ok) { ctx.view.showCatalogError(`Project catalog unavailable (${response.status})`); return; }
      const data = await response.json() as {
        catalog?: { state?: unknown; diagnostics?: unknown; error?: { detail?: unknown } };
        projects?: RecentRecord[];
      };
      if (data.catalog?.state === "error") {
        const detail = typeof data.catalog.error?.detail === "string"
          ? data.catalog.error.detail
          : Array.isArray(data.catalog.diagnostics) ? data.catalog.diagnostics.join("; ") : "unreadable catalog";
        ctx.view.showCatalogError(`Project catalog error: ${detail}`);
        return;
      }
      ctx.view.clearCatalogError();
      recentRecords = Array.isArray(data.projects) ? data.projects : [];
      renderRecents(recentRecords);
      const selection = ctx.session.selection;
      if (selection.kind === "present") ctx.showProjectHeader(selection.projectId, selection.canonicalDir);
      // The no-project surface lists up to three recents; refresh it once the
      // catalog lands (the first render can predate the fetch).
      if (selection.kind !== "present" && ctx.chatView() === undefined) ctx.renderChatEmpty();
    } catch {
      ctx.view.showCatalogError("Project catalog unavailable");
    }
  }

  function forgetRecord(projectId: string): void {
    recentRecords = recentRecords.filter(record => record.id !== projectId);
  }

  // `?project=` is a display hint validated against the catalog list only.
  // It never opens a project, sets selection or creates a runtime.
  function applyPreselect(projectId: string): void {
    history.replaceState(null, "", location.pathname);
    if (ctx.session.selection.kind === "present") return;
    const message = ctx.message;
    const record = recentRecords.find(candidate => candidate.id === projectId);
    if (record === undefined) {
      message.dataset.result = "refused";
      message.textContent = "Refused: unknown saved project";
      return;
    }
    preselection = { projectId: record.id, canonicalDir: record.canonicalDir, displayName: record.displayName };
    ctx.applySelectionDirectory(record.canonicalDir);
    markHints();
    message.dataset.result = "preselected";
    message.textContent = "Preselected — open it when you are ready.";
    ctx.renderNoConversationSurface();
  }

  /** After a restart the newest durable catalog record is the hint.
   * sessionStorage is preferred only when this origin actually has it. */
  function applyRestartHint(): void {
    if (recentRecords.length === 0) return;
    const parsed = readJson(ctx.storage, ctx.lastProjectKey, {} as Record<string, unknown>, fieldsOf);
    const storedId = typeof parsed.projectId === "string" ? parsed.projectId : undefined;
    const candidate = storedId !== undefined
      ? recentRecords.find(record => record.id === storedId)
      : [...recentRecords].sort(compareRecents)[0];
    if (candidate === undefined) return;
    restartHintId = candidate.id;
    markHints();
  }

  function applyInitialHint(): void {
    if (initialHintApplied) return;
    initialHintApplied = true;
    const bootProjectHint = ctx.bootProjectHint();
    if (bootProjectHint !== null) {
      applyPreselect(bootProjectHint);
      return;
    }
    if (ctx.freshBootstrap()) applyRestartHint();
  }

  function applyCatalog(projectId: string, entries: CatalogRecord[]): void {
    catalogEntries = { projectId, entries };
    ctx.applyLauncherCatalog(projectId, entries);
    // The no-selection surface owes zero-agent/directory copy once facts exist.
    if (ctx.chatView() === undefined) ctx.renderChatEmpty();
  }

  /** The effective catalog becomes the launcher's agent options. Values
   * are the agent keys; the visible text is the display name. */
  async function loadLauncherAgents(projectId: string, message: HTMLElement | null): Promise<void> {
    // A slow earlier request must never overwrite newer facts.
    const seq = ++launcherRequestSeq;
    const response = await ctx.http(`/api/projects/${encodeURIComponent(projectId)}/catalog`);
    if (seq !== launcherRequestSeq) return;
    if (!response.ok) {
      if (message) {
        // The project is already selected; only its agent catalog is missing.
        message.dataset.result = "selected";
        // The duplicate success block stays hidden, but a missing
        // catalog is a fact the drawer must still show.
        message.dataset.detailError = "true";
        message.textContent = `Selected project — agent catalog unavailable (${response.status})`;
      }
      return;
    }
    const catalog = await response.json() as { entries: CatalogRecord[] };
    if (seq !== launcherRequestSeq) return;
    if (message) delete message.dataset.detailError;
    applyCatalog(projectId, catalog.entries);
  }

  /** The launcher list is its own projection; refresh it explicitly. */
  function refreshLauncher(): void {
    const selection = ctx.session.selection;
    if (selection.kind !== "present") return;
    void loadLauncherAgents(selection.projectId, null);
  }

  return {
    applyCatalog,
    loadLauncherAgents,
    refreshLauncher,
    catalogEntries: () => catalogEntries,
    recentRecords: () => recentRecords,
    preselection: () => preselection,
    clearPreselection: () => { preselection = undefined; },
    applyInitialHint,
    loadRecents,
    renderRecents: () => renderRecents(recentRecords),
    forgetRecord,
    markHints,
  };
}
