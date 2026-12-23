// 8F7: the Projects drawer, the recents catalog and the one-time
// startup hint out of main.ts. The moved bodies are the pre-split text; only
// module-scope reads became `ctx.*`. The catalog view (`recentRecords`,
// `catalogEntries`, `preselection`) is private state with one writer; the
// launcher/palette read it through main's ctx forwarders.

import type { ChatDisplay } from "../ackGate.js";
import type { CatalogRecord } from "../catalogRecord.js";
import { projectDisplayName } from "../projectName.js";
import { PROJECT_DIRECTORY_PLACEHOLDER } from "../projectDirectory.js";
import { compareRecents } from "../recentOrder.js";
import type { DrawerKey, ShellController } from "../shell.js";
import type { LauncherCatalogEntry } from "../launcherState.js";
import { LOCAL_KEYS } from "../localMessages.js";
import { messageText } from "../../messages/catalog.js";
import type { StatusSink } from "../../messages/deliveryMessages.js";
import { basename } from "../../util/format.js";
import { fieldsOf } from "../../util/guards.js";
import { icon } from "../../webview/icons.js";
import type { ViewSessionState } from "../viewSessionState.js";
export type RecentRecord = {
  id: string;
  displayName: string;
  canonicalDir: string;
  createdAt: string;
  lastOpenedAt: string;
  directory: "available" | "missing" | "unreachable";
  selected: boolean;
  active: boolean;
  liveChats?: number;
};

type PreSelection = { projectId: string; canonicalDir: string; displayName: string };

/** Reassigned shell state is read through functions so the call site sees the
 * live value. `freshBootstrap`/`bootProjectHint` are boot state in main;
 * `rememberProject` stays main's storage helper; `applyLauncherCatalog` is the
 * launcher feature's projection of the same catalog. */
export type ProjectsFeatureCtx = {
  readonly shell: ShellController;
  /** The window's local message sink. */
  readonly localStatus: StatusSink;
  readonly drawerHome: HTMLElement;
  /** Main's non-null application root (the old `root!`). */
  readonly root: HTMLElement;
  
  readonly session: Pick<ViewSessionState, "selection">;chatView(): { retire(): void } | undefined;
  chatIsLive(): boolean;
  connectionIsLive(): boolean;
  postToHost(message: Record<string, unknown>): void;
  openDrawer(key: DrawerKey): void;
  closeDrawer(restoreFocus: boolean): void;
  openLauncher(): void;
  renderChatEmpty(): void;
  syncFilesProject(): void;
  syncDuplicateAvailability(): void;
  applyLauncherCatalog(projectId: string, entries: CatalogRecord[]): void;
  refreshConfiguration(): Promise<void>;
  applyConfigurationPreselect(): void;
  settingsOpen(): boolean;
  requestSettingsRead(): void;
  setDisplay(state: ChatDisplay): void;
  clearLoadingConversation(): void;
  rememberProject(projectId: string, canonicalDir: string): void;
  /** The tab-local last-project key; main owns the storage helper. */
  readonly lastProjectKey: string;
  relativeTimeLabel(value: string): string;
  freshBootstrap(): boolean;
  bootProjectHint(): string | null;
};

export type ProjectsFeature = {
  mount(): void;
  applyCatalog(projectId: string, entries: CatalogRecord[]): void;
  loadLauncherAgents(projectId: string, message: HTMLElement | null): Promise<void>;
  refreshLauncher(): void;
  launcherEntries(entries: readonly CatalogRecord[]): LauncherCatalogEntry[];
  catalogEntries(): { readonly projectId: string; readonly entries: readonly CatalogRecord[] } | undefined;
  recentRecords(): readonly RecentRecord[];
  preselection(): PreSelection | undefined;
  applySelectionState(projectId: string, canonicalDir: string): void;
  renderNoConversationSurface(): void;
  adoptProjectSelection(projectId: string, canonicalDir: string): void;
  applyInitialHint(): void;
  openRecent(projectId: string, trigger?: HTMLButtonElement): Promise<void>;
  setAuthorized(authorized: boolean): void;
  /** Show "Refused: {reason}" where the click happened (the project form, else the message bar). */
  showRefusal(reason: string): void;
  syncProjectFormState(): void;
  /** The one directory-form submit path shared by the drawer and the start page. */
  submitProjectDirectory(input: HTMLInputElement, button: HTMLButtonElement, message: HTMLElement): Promise<void>;
  loadRecents(): Promise<void>;
  /** The socket tail re-projects the live catalog after a chat is presented. */
  renderRecents(): void;
};

export function createProjectsFeature(ctx: ProjectsFeatureCtx): ProjectsFeature {
  const shell = ctx.shell;
  const drawerHome = ctx.drawerHome;

  /** One open/select request at a time: a second click must not race the first. */
  let projectOpenInFlight = false;

  // The saved-project recents surface. Catalog values are untrusted
  // strings — they are always written with textContent, never markup.
  // The projects shell is body-owned so recents survive the shared
  // renderer taking over #app for a live chat (the one-project-per-tab lock
  // must leave the per-row new-tab action reachable).
  const projectsShell = document.createElement("section");
  projectsShell.id = "projects-shell";
  projectsShell.hidden = true;
  const projectsLink = document.createElement("a");
  projectsLink.id = "projects-link";
  projectsLink.href = "/";
  projectsLink.target = "_blank";
  projectsLink.rel = "noopener";
  projectsLink.textContent = "Projects";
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
  // The lock sentence leads the drawer while a conversation pins the
  // tab; it is outside the add form, which the disclosure then collapses.
  const projectFormLock = document.createElement("p");
  projectFormLock.id = "project-form-lock";
  projectFormLock.hidden = true;
  projectFormLock.textContent = "This tab is in a conversation. Open another project in a new tab.";
  projectsShell.append(projectsLink, projectFormLock, recentsList, catalogErrorEl);
  // The project add form lives in the Projects drawer.
  const projectForm = document.createElement("form");
  projectForm.id = "project-form";
  const projectFormLabel = document.createElement("label");
  projectFormLabel.htmlFor = "directory";
  projectFormLabel.textContent = "Project directory";
  const projectFormHeading = document.createElement("h3");
  projectFormHeading.id = "project-form-heading";
  projectFormHeading.textContent = "Add a project";
  const projectDirectory = document.createElement("input");
  projectDirectory.id = "directory";
  projectDirectory.type = "text";
  projectDirectory.autocomplete = "off";
  projectDirectory.placeholder = PROJECT_DIRECTORY_PLACEHOLDER;
  projectDirectory.setAttribute("list", "project-directory-list");
  const projectPathList = document.createElement("datalist");
  projectPathList.id = "project-directory-list";
  const selectProjectButton = document.createElement("button");
  selectProjectButton.id = "select-project";
  selectProjectButton.type = "submit";
  selectProjectButton.textContent = "Open project";
  projectDirectory.setAttribute("aria-describedby", "project-form-lock");
  projectForm.append(projectFormHeading, projectFormLabel, projectDirectory, selectProjectButton);
  // With the tab pinned to a project the add form is secondary, so it
  // starts collapsed behind one disclosure. The form itself is unchanged.
  const projectFormToggle = document.createElement("button");
  projectFormToggle.id = "project-form-toggle";
  projectFormToggle.type = "button";
  projectFormToggle.className = "acp-btn";
  projectFormToggle.dataset.variant = "ghost";
  projectFormToggle.textContent = "Add a project";
  projectFormToggle.setAttribute("aria-controls", "project-form");
  projectFormToggle.setAttribute("aria-expanded", "true");
  projectFormToggle.hidden = true;
  const projectMessage = document.createElement("p");
  projectMessage.id = "project-message";
  projectMessage.dataset.result = "";
  projectMessage.setAttribute("role", "status");
  projectMessage.setAttribute("aria-live", "polite");
  const canonicalDir = document.createElement("p");
  canonicalDir.id = "canonical-dir";
  projectsShell.append(projectFormToggle, projectForm, projectMessage, canonicalDir, projectPathList);

  function setProjectFormExpanded(expanded: boolean): void {
    projectFormToggle.setAttribute("aria-expanded", String(expanded));
    projectForm.hidden = !expanded;
  }

  /** The add form's success path — close the drawer, then open the
   * same launcher `#new-conversation` opens (with its first control focused). */
  function landOnLauncherAfterFormOpen(message: HTMLElement): void {
    // A project with a live chat re-presents that chat, so the drawer still
    // closes but no launcher may steal the surface.
    // A failed agent catalog is only reported in the drawer; keep it on screen.
    if (message.dataset.detailError === "true") return;
    if (ctx.chatIsLive()) {
      if (shell.drawerKey() === "projects") ctx.closeDrawer(false);
      return;
    }
    // A project can be opened by the session route while the socket is down;
    // the launcher start it would land on is refused with a truthful reason.
    if (!ctx.connectionIsLive()) {
      message.dataset.result = "refused";
      message.textContent = messageText("launch.connection-lost");
      return;
    }
    if (shell.drawerKey() === "projects") ctx.closeDrawer(false);
    ctx.openLauncher();
  }

  /** One submit path for the directory input, wherever the form lives. The
   * drawer and the start page pass their own input, button and status node. */
  async function submitProjectDirectory(
    input: HTMLInputElement,
    button: HTMLButtonElement,
    message: HTMLElement,
  ): Promise<void> {
    // A live chat pins this tab's project; switching requires a new tab.
    if (ctx.chatIsLive()) {
      message.dataset.result = "locked";
      message.textContent = "This tab is in a conversation. Open the project in a new tab.";
      return;
    }
    if (!ctx.connectionIsLive()) {
      message.dataset.result = "refused";
      message.textContent = messageText("launch.connection-lost");
      return;
    }
    if (projectOpenInFlight) return;
    projectOpenInFlight = true;
    button.disabled = true;
    message.dataset.result = "opening";
    message.dataset.existed = "";
    delete message.dataset.detailError;
    message.textContent = "Opening project…";
    try {
      const response = await fetch("/api/projects/select", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ directory: input.value }) });
      if (!response.ok) {
        const detail = await response.json().catch(() => ({ error: "refused" }));
        message.dataset.result = "refused";
        message.textContent = `Refused: ${detail.error}`;
        return;
      }
      const chosen = await response.json() as { projectId: string; canonicalDir: string; existed: boolean };
      // Apply the confirmed selection before any detail read: a slow or failed
      // catalog/recents fetch must never leave the surface claiming no project.
      adoptProjectSelection(chosen.projectId, chosen.canonicalDir);
      message.dataset.result = "selected";
      message.dataset.existed = String(chosen.existed);
      message.textContent = chosen.existed ? "Selected existing project" : "Selected project";
      // Selecting an EXISTING project lets the host re-present its live chat.
      // Readiness binds this connection either way, so a tab that
      // never launched a chat still receives the project's shared facts and its
      // other-tab notices. With no live chat there is nothing to present.
      ctx.postToHost({ command: "webview/ready" });
      await loadProjectDetail(chosen.projectId, message);
      // A successful open lands on the launcher instead of leaving
      // the drawer over the no-conversation surface.
      landOnLauncherAfterFormOpen(message);
    } catch {
      message.dataset.result = "refused";
      message.textContent = "Refused: selection request failed";
    } finally {
      projectOpenInFlight = false;
      syncProjectFormState();
      if (button !== selectProjectButton) button.disabled = ctx.chatIsLive();
    }
  }

  /** A chat can mount after this drawer was opened; the lock must follow.
   * The same flip retires per-row same-tab Open, which is not live-safe. */
  let recentsLive = false;
  function syncProjectFormState(): void {
    const live = ctx.chatIsLive();
    projectDirectory.disabled = live;
    selectProjectButton.disabled = live || projectOpenInFlight;
    projectFormLock.hidden = !live;
    projectFormToggle.hidden = !live;
    if (live === recentsLive) return;
    recentsLive = live;
    // The disclosure owns the form only in the pinned case; otherwise the form
    // is the drawer's primary action and stays open. Set on the flip only: this
    // runs on every overview snapshot and must not undo the user's expand.
    setProjectFormExpanded(!live);
    renderRecents(recentRecords);
  }

  function mount(): void {
    projectFormToggle.addEventListener("click", () => {
      setProjectFormExpanded(projectFormToggle.getAttribute("aria-expanded") !== "true");
    });
    drawerHome.append(projectsShell);
    shell.registerDrawer("projects", "Projects", projectsShell);
    projectForm.addEventListener("submit", event => {
      event.preventDefault();
      void submitProjectDirectory(projectDirectory, selectProjectButton, projectMessage);
    });
  }

  /** The latest catalog list, reused for the one-time startup hint. */
  let recentRecords: RecentRecord[] = [];
  let initialHintApplied = false;

  function createBadge(kind: "missing" | "running", text: string): HTMLSpanElement {
    const badge = document.createElement("span");
    badge.dataset.badge = kind;
    badge.className = "acp-chip";
    badge.dataset.tone = kind === "missing" ? "warn" : "accent";
    badge.textContent = text;
    return badge;
  }

  function renderRecents(records: RecentRecord[]): void {
    const live = ctx.chatIsLive();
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
      name.textContent = record.displayName;
      const path = document.createElement("span");
      path.className = "recents-path";
      path.textContent = record.canonicalDir;
      const opened = document.createElement("span");
      opened.className = "recents-last-opened tnum";
      opened.textContent = ctx.relativeTimeLabel(record.lastOpenedAt);
      const openedAt = Date.parse(record.lastOpenedAt);
      opened.title = Number.isNaN(openedAt) ? record.lastOpenedAt : new Date(openedAt).toLocaleString();
      row.append(name, path, opened);
      if (record.directory !== "available") row.append(createBadge("missing", "Missing"));
      // `selected` only means a runtime exists in this server. A row says
      // "Running" only when work actually runs (an active lifecycle/live chat).
      const liveChats = record.liveChats ?? 0;
      if (liveChats > 0) row.append(createBadge("running", liveChats === 1 ? "1 live chat" : `${liveChats} live chats`));
      else if (record.active) row.append(createBadge("running", "Running"));
      // Per-row controls are class-based: a per-row id is not document-unique.
      const current = record.id === currentId;
      if (current) {
        row.dataset.current = "true";
        const label = document.createElement("span");
        label.className = "recents-current acp-chip";
        label.dataset.tone = "accent";
        label.textContent = "Current";
        row.append(label);
      } else if (!live) {
        const open = document.createElement("button");
        open.type = "button";
        open.className = "open-recent";
        open.textContent = "Open";
        open.addEventListener("click", () => { void openRecent(record.id, open); });
        row.append(open);
      }
      const openTab = document.createElement("button");
      openTab.type = "button";
      openTab.className = "open-in-new-tab acp-icon-btn";
      const openTabLabel = `Open ${record.displayName} in new tab`;
      openTab.setAttribute("aria-label", openTabLabel);
      openTab.title = openTabLabel;
      openTab.append(icon("external-link", 14));
      openTab.addEventListener("click", () => {
        window.open(`/?project=${encodeURIComponent(record.id)}`, "_blank", "noopener");
      });
      row.append(openTab);
      // Forget is offered only for rows whose directory is gone; the server
      // still refuses any row with a live runtime.
      if (record.directory !== "available") {
        const forget = document.createElement("button");
        forget.type = "button";
        forget.className = "forget-project";
        forget.textContent = "Forget";
        forget.addEventListener("click", () => { void forgetRecent(record.id, row); });
        row.append(forget);
      }
      return row;
    });
    recentsList.replaceChildren(...rows);
    recentsList.hidden = records.length === 0;
    // A rendered current row carries the path itself; the separate "Selected
    // project" block would repeat it.
    projectsShell.dataset.currentProject = String(currentId !== undefined && rows.some(row => row.dataset.current === "true"));
  }

  /** The drawer's path completion: the saved records it already loaded. */
  function renderProjectPaths(records: readonly RecentRecord[]): void {
    projectPathList.replaceChildren(...records.map(record => {
      const option = document.createElement("option");
      option.value = record.canonicalDir;
      return option;
    }));
  }

  async function forgetRecent(projectId: string, row: HTMLElement): Promise<void> {
    const message = document.getElementById("project-message");
    try {
      const response = await fetch("/api/projects/forget", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId }),
      });
      if (response.ok) {
        row.remove();
        recentRecords = recentRecords.filter(record => record.id !== projectId);
        renderProjectPaths([...recentRecords].sort(compareRecents));
        if (message) { message.dataset.result = "forgotten"; message.textContent = "Project forgotten"; }
        return;
      }
      if (response.status === 409) {
        if (message) { message.dataset.result = "project-in-use"; message.textContent = "Project in use — stop its work first"; }
        return;
      }
      if (response.status === 404) {
        await loadRecents();
        if (message) { message.dataset.result = "refused"; message.textContent = "Refused: the project is no longer in the catalog"; }
        return;
      }
      if (message) { message.dataset.result = "refused"; message.textContent = `Could not forget the project (${response.status}).`; }
    } catch {
      if (message) { message.dataset.result = "refused"; message.textContent = "Could not forget the project — the server could not be reached."; }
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

  async function loadRecents(): Promise<void> {
    if (!recentsList || ctx.chatView()) return;
    try {
      const response = await fetch("/api/projects");
      if (!response.ok) { showCatalogError(`Project catalog unavailable (${response.status})`); return; }
      const data = await response.json() as {
        catalog?: { state?: unknown; diagnostics?: unknown; error?: { detail?: unknown } };
        projects?: RecentRecord[];
      };
      if (data.catalog?.state === "error") {
        const detail = typeof data.catalog.error?.detail === "string"
          ? data.catalog.error.detail
          : Array.isArray(data.catalog.diagnostics) ? data.catalog.diagnostics.join("; ") : "unreadable catalog";
        showCatalogError(`Project catalog error: ${detail}`);
        return;
      }
      if (catalogErrorEl) catalogErrorEl.hidden = true;
      recentRecords = Array.isArray(data.projects) ? data.projects : [];
      renderRecents(recentRecords);
      const selection = ctx.session.selection;
      if (selection.kind === "present") showProjectHeader(selection.projectId, selection.canonicalDir);
      // The no-project surface lists up to three recents; refresh it once the
      // catalog lands (the first render can predate the fetch).
      if (selection.kind !== "present" && ctx.chatView() === undefined) ctx.renderChatEmpty();
    } catch {
      showCatalogError("Project catalog unavailable");
    }
  }

  /** A validated `?project=` stays a hint until the user opens it; the
   * visible no-conversation surface carries that one action. */
  let preselection: PreSelection | undefined;

  // `?project=` is a display hint validated against the catalog list only.
  // It never opens a project, sets selection or creates a runtime.
  function applyPreselect(projectId: string): void {
    history.replaceState(null, "", location.pathname);
    if (ctx.session.selection.kind === "present") return;
    const message = document.getElementById("project-message");
    const record = recentRecords.find(candidate => candidate.id === projectId);
    if (record === undefined) {
      if (message) {
        message.dataset.result = "refused";
        message.textContent = "Refused: unknown saved project";
      }
      return;
    }
    preselection = { projectId: record.id, canonicalDir: record.canonicalDir, displayName: record.displayName };
    updateSelectionSurface(record.canonicalDir);
    const rows = recentsList ? Array.from(recentsList.querySelectorAll<HTMLElement>("li[data-project-id]")) : [];
    for (const row of rows) row.dataset.preselected = row.dataset.projectId === record.id ? "true" : "false";
    if (message) {
      message.dataset.result = "preselected";
      message.textContent = "Preselected — open it when you are ready.";
    }
    renderNoConversationSurface();
  }

  /** After a restart the newest durable catalog record is the hint.
   * sessionStorage is preferred only when this origin actually has it. */
  function applyRestartHint(): void {
    if (recentRecords.length === 0) return;
    let storedId: string | undefined;
    try {
      const parsed = fieldsOf(JSON.parse(sessionStorage.getItem(ctx.lastProjectKey) ?? "null"));
      if (typeof parsed.projectId === "string") storedId = parsed.projectId;
    } catch { /* storage is a hint only */ }
    const candidate = storedId !== undefined
      ? recentRecords.find(record => record.id === storedId)
      : [...recentRecords].sort(compareRecents)[0];
    if (candidate === undefined) return;
    for (const row of Array.from(recentsList.querySelectorAll<HTMLElement>("li[data-project-id]"))) {
      if (row.dataset.projectId !== candidate.id) continue;
      row.dataset.highlight = "true";
      const hint = document.createElement("span");
      hint.className = "recents-hint";
      hint.textContent = "Last opened — reopen explicitly.";
      row.append(hint);
    }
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

  function showRefusal(reason: string): void {
    const message = document.getElementById("project-message");
    if (message) {
      message.dataset.result = "refused";
      message.textContent = messageText("project.refused", { reason });
    }
    // The no-conversation CTA lives outside the drawer: a refusal must be
    // visible where it was clicked.
    if (shell.drawerKey() !== "projects") {
      ctx.localStatus.raise("project.refused", { kind: "app" }, { reason }, { key: LOCAL_KEYS.projects });
    }
  }

  function updateSelectionSurface(canonicalDir: string): void {
    const canonical = document.getElementById("canonical-dir");
    if (canonical) canonical.textContent = canonicalDir;
    // The add field starts empty; a confirmed selection never becomes its value.
    projectDirectory.value = "";
  }

  let launcherRequestSeq = 0;
  /** The effective catalog of the bound project (last successful load) —
   * one projection for the launcher options and the empty-state facts. */
  let catalogEntries: { projectId: string; entries: CatalogRecord[] } | undefined;

  function launcherEntries(entries: readonly CatalogRecord[]): LauncherCatalogEntry[] {
    return entries.map(entry => {
      const description = nonEmptyText(entry.description)
        ?? nonEmptyText(entry.agentDefinition.description)
        ?? commandLine(entry);
      return {
        agentKey: entry.name,
        displayName: entry.agentDefinition.displayName ?? entry.name,
        // The command is a tooltip; the visible meta line uses its basename.
        title: `${entry.name}: ${entry.agentDefinition.command}`,
        ...(description !== undefined ? { description } : {}),
      };
    });
  }

  function nonEmptyText(value: unknown): string | undefined {
    return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
  }

  function commandLine(entry: CatalogRecord): string | undefined {
    const command = basename(entry.agentDefinition.command.trim());
    if (command === "") return undefined;
    const version = nonEmptyText(entry.version) ?? nonEmptyText(entry.agentDefinition.version);
    return version === undefined ? command : `${command} ${version}`;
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
    const response = await fetch(`/api/projects/${encodeURIComponent(projectId)}/catalog`);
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

  /** Every selection-owned value and chrome label follows `selection`
   * synchronously once the server has confirmed it. Catalog and recents are
   * detail loads: they add agent facts, and their failure must never leave the
   * surface stale. */
  function applySelectionState(projectId: string, canonicalDir: string): void {
    preselection = undefined;
    ctx.session.selection = { kind: "present", projectId, canonicalDir };
    ctx.root.dataset.project = projectId;
    ctx.rememberProject(projectId, canonicalDir);
    ctx.syncFilesProject();
    updateSelectionSurface(canonicalDir);
    ctx.syncDuplicateAvailability();
    showProjectHeader(projectId, canonicalDir);
  }

  /** The header title: the saved project name, or the folder name until the
   * catalog lands (the server's own default). Never the opaque project id. */
  function showProjectHeader(projectId: string, canonicalDir: string): void {
    shell.setProject({ name: projectDisplayName(recentRecords, projectId, canonicalDir), path: canonicalDir });
  }

  function renderNoConversationSurface(): void {
    if (ctx.chatView()) return;
    ctx.renderChatEmpty();
    shell.showSurface("empty");
    ctx.setDisplay("empty");
    // The empty surface replaces the chat; no switch is pending any more.
    ctx.clearLoadingConversation();
  }

  /** The confirmed selection plus the no-conversation body. A restore in flight
   * keeps its loading surface and only adopts the state. */
  function adoptProjectSelection(projectId: string, canonicalDir: string): void {
    applySelectionState(projectId, canonicalDir);
    renderNoConversationSurface();
  }

  /** Additive reads after a confirmed selection. Each reports its own failure and
   * none can turn a successful open into a refusal. */
  async function loadProjectDetail(projectId: string, message: HTMLElement | null): Promise<void> {
    try {
      await loadLauncherAgents(projectId, message);
    } catch {
      if (message) {
        message.dataset.result = "selected";
        message.dataset.detailError = "true";
        message.textContent = "Selected project — agent catalog request failed";
      }
    }
    ctx.applyConfigurationPreselect();
    if (shell.drawerKey() === "agent-management") await ctx.refreshConfiguration();
    if (ctx.settingsOpen()) ctx.requestSettingsRead();
    await loadRecents();
  }

  /** Reopening a recent is a metadata operation — no spawn, no chat. */
  async function openRecent(projectId: string, trigger?: HTMLButtonElement): Promise<void> {
    // A live chat pins this tab's project; switching requires a new tab.
    if (ctx.chatIsLive() || projectOpenInFlight) return;
    projectOpenInFlight = true;
    const triggerText = trigger?.textContent ?? "";
    if (trigger) { trigger.disabled = true; trigger.textContent = "Opening…"; }
    const message = document.getElementById("project-message");
    if (message) {
      message.dataset.result = "opening";
      message.dataset.existed = "";
      delete message.dataset.detailError;
      message.textContent = "Opening project…";
    }
    try {
      const response = await fetch("/api/projects/open", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ projectId }) });
      if (!response.ok) {
        const detail = await response.json().catch(() => ({ error: "refused" }));
        showRefusal(typeof detail.error === "string" ? detail.error : "refused");
        return;
      }
      const record = await response.json() as { projectId: string; canonicalDir: string };
      adoptProjectSelection(record.projectId, record.canonicalDir);
      if (message) { message.dataset.result = "selected"; message.textContent = "Selected project"; }
      // Readiness binds this connection to the project, as the directory form
      // does; without it every project command is refused.
      ctx.postToHost({ command: "webview/ready" });
      await loadProjectDetail(record.projectId, message);
    } catch {
      showRefusal("open request failed");
    } finally {
      projectOpenInFlight = false;
      if (trigger) { trigger.disabled = false; trigger.textContent = triggerText; }
      syncProjectFormState();
    }
  }

  function setAuthorized(authorized: boolean): void {
    projectsShell.hidden = !authorized;
  }

  return {
    mount,
    applyCatalog,
    loadLauncherAgents,
    refreshLauncher,
    launcherEntries,
    catalogEntries: () => catalogEntries,
    recentRecords: () => recentRecords,
    preselection: () => preselection,
    applySelectionState,
    renderNoConversationSurface,
    adoptProjectSelection,
    applyInitialHint,
    openRecent,
    setAuthorized,
    showRefusal,
    syncProjectFormState,
    submitProjectDirectory,
    loadRecents,
    renderRecents: () => renderRecents(recentRecords),
  };
}
