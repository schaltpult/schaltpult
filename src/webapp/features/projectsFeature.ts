// 8F7: the Projects drawer, the recents catalog and the one-time
// startup hint out of main.ts. This is the composition of the recents view,
// the directory form and the catalog projection; the launcher/palette read the
// catalog through main's ctx forwarders.

import { SHARED_TERMS } from "../../presentation/commandCopy.js";
import type { ClientHttp, KeyValueStore } from "../../client/ports.js";
import type { ChatDisplay } from "../../client/ackGate.js";
import {
  launcherEntries,
  type CatalogRecord,
  type LauncherCatalogEntry,
} from "../../client/agentChoices.js";
import { projectDisplayName } from "../projectName.js";
import { LOCAL_KEYS } from "../../client/localMessages.js";
import { messageText } from "../../messages/catalog.js";
import type { StatusSink } from "../../messages/deliveryMessages.js";
import { fieldsOf } from "../../util/guards.js";
import type { SwitchTarget } from "../../client/switchTarget.js";
import type { SwitchOutcome } from "./projectSwitchFeature.js";
import type { RecentRecord } from "../featurePorts.js";
import type {
  ShellSessionPort,
  HostPort,
  ConnectionPort,
  DrawerPort,
} from "../featurePorts.js";
import { createProjectDirectoryForm } from "./projectDirectoryForm.js";
import { createRecentProjectsView } from "./recentProjectsView.js";
import { createProjectCatalog } from "./projectCatalog.js";
export type { RecentRecord } from "../featurePorts.js";

type PreSelection = { projectId: string; canonicalDir: string; displayName: string };

/** Reassigned shell state is read through functions so the call site sees the
 * live value. `freshBootstrap`/`bootProjectHint` are boot state in main;
 * `rememberProject` stays main's storage helper; `applyLauncherCatalog` is the
 * launcher feature's projection of the same catalog. */
type ProjectsFeatureCtx = ShellSessionPort & HostPort
  & Pick<ConnectionPort, "connectionIsUsable">
  & Pick<DrawerPort, "closeDrawer"> & {
  readonly http: ClientHttp;
  /** The window's local message sink. */
  readonly localStatus: StatusSink;
  readonly drawerHome: HTMLElement;
  /** Main's non-null application root (the old `root!`). */
  readonly root: HTMLElement;
  chatView(): { retire(): void } | undefined;
  chatIsLive(): boolean;
  /** Opening that project means that this tab leaves the one it shows. */
  leavesProjectFor(projectId: string): boolean;
  switchProject(target: SwitchTarget): Promise<SwitchOutcome>;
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
  /** Tab-local hint storage; absent reads as no hint. */
  readonly storage: KeyValueStore | undefined;
  /** What an earlier app of this page had listed. */
  readonly knownRecents?: readonly RecentRecord[];
  relativeTimeLabel(value: string): string;
  freshBootstrap(): boolean;
  bootProjectHint(): string | null;
};

type ProjectsFeature = {
  mount(): void;
  applyCatalog(projectId: string, entries: CatalogRecord[]): void;
  loadLauncherAgents(projectId: string, message: HTMLElement | null): Promise<void>;
  /** Loads launcher agents, reporting a catalog failure in the drawer's own message. */
  loadLauncherAgentsReporting(projectId: string): Promise<void>;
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

  /** One open/select request at a time: a second click must not race the first. */
  let projectOpenInFlight = false;

  const form = createProjectDirectoryForm({
    http: ctx.http,
    connectionIsUsable: ctx.connectionIsUsable,
    chatIsLive: ctx.chatIsLive,
    leavesProjectFor: ctx.leavesProjectFor,
    switchProject: ctx.switchProject,
    adoptProjectSelection: (projectId, canonicalDir) => adoptProjectSelection(projectId, canonicalDir),
    postToHost: ctx.postToHost,
    loadProjectDetail: (projectId, message) => loadProjectDetail(projectId, message),
    showRefusal: reason => showRefusal(reason),
    showSwitchOutcome: (outcome, message) => showSwitchOutcome(outcome, message),
    openInFlight: () => projectOpenInFlight,
    setOpenInFlight: next => { projectOpenInFlight = next; },
    drawerKey: () => shell.drawerKey(),
    closeDrawer: restoreFocus => ctx.closeDrawer(restoreFocus),
    openLauncher: () => ctx.openLauncher(),
  });

  const view = createRecentProjectsView({
    session: ctx.session,
    http: ctx.http,
    message: form.message,
    pathList: form.pathList,
    relativeTimeLabel: ctx.relativeTimeLabel,
    openRecent: (projectId, trigger) => openRecent(projectId, trigger),
    forgetRecord: projectId => catalog.forgetRecord(projectId),
    records: () => catalog.recentRecords(),
    loadRecents: () => catalog.loadRecents(),
    markHints: () => catalog.markHints(),
  });

  const catalog = createProjectCatalog({
    http: ctx.http,
    storage: ctx.storage,
    lastProjectKey: ctx.lastProjectKey,
    session: ctx.session,
    view,
    message: form.message,
    ...(ctx.knownRecents === undefined ? {} : { knownRecents: ctx.knownRecents }),
    freshBootstrap: ctx.freshBootstrap,
    bootProjectHint: ctx.bootProjectHint,
    applyLauncherCatalog: ctx.applyLauncherCatalog,
    chatView: ctx.chatView,
    renderChatEmpty: ctx.renderChatEmpty,
    renderNoConversationSurface: () => renderNoConversationSurface(),
    showProjectHeader: (projectId, canonicalDir) => showProjectHeader(projectId, canonicalDir),
    applySelectionDirectory: canonicalDir => form.applySelectionDirectory(canonicalDir),
  });

  view.shell.append(form.toggle, form.form, form.message, form.canonicalDir, form.pathList);

  /** The header title: the saved project name, or the folder name until the
   * catalog lands (the server's own default). Never the opaque project id. */
  function showProjectHeader(projectId: string, canonicalDir: string): void {
    shell.setProject({ name: projectDisplayName(catalog.recentRecords(), projectId, canonicalDir), path: canonicalDir });
  }

  function showRefusal(reason: string): void {
    form.message.dataset.result = "refused";
    form.message.textContent = messageText("project.refused", { reason });
    // The no-conversation CTA lives outside the drawer: a refusal must be
    // visible where it was clicked.
    if (shell.drawerKey() !== "projects") {
      ctx.localStatus.raise("project.refused", { kind: "app" }, { reason }, { key: LOCAL_KEYS.projects });
    }
  }

  /** Every selection-owned value and chrome label follows `selection`
   * synchronously once the server has confirmed it. Catalog and recents are
   * detail loads: they add agent facts, and their failure must never leave the
   * surface stale. */
  function applySelectionState(projectId: string, canonicalDir: string): void {
    catalog.clearPreselection();
    ctx.session.selection = { kind: "present", projectId, canonicalDir };
    ctx.root.dataset.project = projectId;
    ctx.rememberProject(projectId, canonicalDir);
    ctx.syncFilesProject();
    form.applySelectionDirectory(canonicalDir);
    ctx.syncDuplicateAvailability();
    showProjectHeader(projectId, canonicalDir);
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
      await catalog.loadLauncherAgents(projectId, message);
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
    await catalog.loadRecents();
  }

  /** Reopening a recent is a metadata operation — no spawn, no chat. */
  async function openRecent(projectId: string, trigger?: HTMLButtonElement): Promise<void> {
    if (projectOpenInFlight) return;
    projectOpenInFlight = true;
    const triggerText = trigger?.textContent ?? "";
    if (trigger) { trigger.disabled = true; trigger.textContent = "Opening…"; }
    const message = form.message;
    message.dataset.result = "opening";
    message.dataset.existed = "";
    delete message.dataset.detailError;
    message.textContent = "Opening project…";
    try {
      if (ctx.leavesProjectFor(projectId)) {
        showSwitchOutcome(await ctx.switchProject({ projectId }), message);
        return;
      }
      const response = await ctx.http("/api/projects/open", { method: "POST", json: { projectId } });
      if (!response.ok) {
        const detail = fieldsOf(await response.json().catch(() => ({ error: "refused" })));
        showRefusal(typeof detail.error === "string" ? detail.error : "refused");
        return;
      }
      const record = await response.json() as { projectId: string; canonicalDir: string };
      adoptProjectSelection(record.projectId, record.canonicalDir);
      message.dataset.result = "selected";
      message.textContent = "Selected project";
      // Readiness binds this connection to the project, as the directory form
      // does; without it every project command is refused.
      ctx.postToHost({ command: "webview/ready" });
      await loadProjectDetail(record.projectId, message);
    } catch {
      showRefusal("open request failed");
    } finally {
      projectOpenInFlight = false;
      if (trigger) { trigger.disabled = false; trigger.textContent = triggerText; }
      form.syncFormState();
    }
  }

  /** A tab that leaves keeps its "Opening project…" until it is gone. */
  function showSwitchOutcome(outcome: SwitchOutcome, message: HTMLElement | null): void {
    if (outcome.kind === "refused") return showRefusal(outcome.reason);
    if (outcome.kind === "stayed" && message !== null) {
      message.dataset.result = "";
      message.textContent = "";
    }
  }

  function setAuthorized(authorized: boolean): void {
    view.shell.hidden = !authorized;
  }

  function loadLauncherAgentsReporting(projectId: string): Promise<void> {
    return catalog.loadLauncherAgents(projectId, form.message);
  }

  function mount(): void {
    form.mount();
    ctx.drawerHome.append(view.shell);
    shell.registerDrawer("projects", SHARED_TERMS.panels.projects, view.shell, {
      onOpen: () => {
        form.syncFormState();
        void catalog.loadRecents(); // another client may have changed the catalog
      },
    });
  }

  return {
    mount,
    applyCatalog: (projectId, entries) => catalog.applyCatalog(projectId, entries),
    loadLauncherAgents: (projectId, message) => catalog.loadLauncherAgents(projectId, message),
    loadLauncherAgentsReporting,
    refreshLauncher: () => catalog.refreshLauncher(),
    launcherEntries,
    catalogEntries: () => catalog.catalogEntries(),
    recentRecords: () => catalog.recentRecords(),
    preselection: () => catalog.preselection(),
    applySelectionState,
    renderNoConversationSurface,
    adoptProjectSelection,
    applyInitialHint: () => catalog.applyInitialHint(),
    openRecent,
    setAuthorized,
    showRefusal,
    syncProjectFormState: () => form.syncFormState(),
    submitProjectDirectory: (input, button, message) => form.submitProjectDirectory(input, button, message),
    loadRecents: () => catalog.loadRecents(),
    renderRecents: () => catalog.renderRecents(),
  };
}
