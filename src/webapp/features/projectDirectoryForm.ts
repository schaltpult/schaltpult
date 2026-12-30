// The Projects drawer's add-directory form and the directory submit path it
// shares with the start page. The form owns the drawer's toggle, input, button,
// status line and datalist; the one-submit flow lives here for both callers.

import { COMMAND_COPY } from "../../presentation/commandCopy.js";
import { PROJECT_DIRECTORY_PLACEHOLDER } from "../projectDirectory.js";
import type { ClientHttp } from "../../client/ports.js";
import type { ClientCommand } from "../../wire/clientCommands.js";
import { messageText } from "../../messages/catalog.js";
import { fieldsOf } from "../../util/guards.js";
import type { SwitchTarget } from "../../client/switchTarget.js";
import type { SwitchOutcome } from "./projectSwitchFeature.js";
import type { DrawerKey } from "../shell.js";

export type DirectoryFields = {
  input: HTMLInputElement;
  button: HTMLButtonElement;
  message: HTMLParagraphElement;
};

export type DirectoryFieldsOptions = {
  inputId: string;
  buttonLabel: string;
  buttonId?: string;
  buttonClass?: string;
  buttonVariant?: string;
  messageId?: string;
  messageClass?: string;
  /** The drawer form's status line carries `data-result`. */
  messageResult?: boolean;
  listId?: string;
};

/** The path input, submit button and status line shared by the drawer add form
 * and the start page's inline open-folder form. */
export function createDirectoryFields(opts: DirectoryFieldsOptions): DirectoryFields {
  const input = document.createElement("input");
  input.id = opts.inputId;
  input.type = "text";
  input.autocomplete = "off";
  input.placeholder = PROJECT_DIRECTORY_PLACEHOLDER;
  if (opts.listId !== undefined) input.setAttribute("list", opts.listId);
  const button = document.createElement("button");
  if (opts.buttonId !== undefined) button.id = opts.buttonId;
  button.type = "submit";
  if (opts.buttonClass !== undefined) button.className = opts.buttonClass;
  if (opts.buttonVariant !== undefined) button.dataset.variant = opts.buttonVariant;
  button.textContent = opts.buttonLabel;
  const message = document.createElement("p");
  if (opts.messageId !== undefined) message.id = opts.messageId;
  if (opts.messageClass !== undefined) message.className = opts.messageClass;
  if (opts.messageResult === true) message.dataset.result = "";
  message.setAttribute("role", "status");
  message.setAttribute("aria-live", "polite");
  return { input, button, message };
}

export type ProjectDirectoryFormCtx = {
  readonly http: ClientHttp;
  connectionIsUsable(): boolean;
  chatIsLive(): boolean;
  /** Opening that project means that this tab leaves the one it shows. */
  leavesProjectFor(projectId: string): boolean;
  switchProject(target: SwitchTarget): Promise<SwitchOutcome>;
  adoptProjectSelection(projectId: string, canonicalDir: string): void;
  postToHost(message: ClientCommand): void;
  loadProjectDetail(projectId: string, message: HTMLElement | null): Promise<void>;
  showRefusal(reason: string): void;
  showSwitchOutcome(outcome: SwitchOutcome, message: HTMLElement | null): void;
  /** One open/select request at a time across the drawer's two paths. */
  openInFlight(): boolean;
  setOpenInFlight(next: boolean): void;
  drawerKey(): DrawerKey | undefined;
  closeDrawer(restoreFocus?: boolean): void;
  openLauncher(): void;
};

export type ProjectDirectoryForm = {
  readonly toggle: HTMLButtonElement;
  readonly form: HTMLFormElement;
  readonly message: HTMLParagraphElement;
  readonly canonicalDir: HTMLParagraphElement;
  readonly pathList: HTMLDataListElement;
  readonly input: HTMLInputElement;
  readonly button: HTMLButtonElement;
  mount(): void;
  syncFormState(): void;
  submitProjectDirectory(input: HTMLInputElement, button: HTMLButtonElement, message: HTMLElement): Promise<void>;
  /** The confirmed selection's path, and an empty add field. */
  applySelectionDirectory(canonicalDir: string): void;
};

export function createProjectDirectoryForm(ctx: ProjectDirectoryFormCtx): ProjectDirectoryForm {
  // The project add form lives in the Projects drawer.
  const form = document.createElement("form");
  form.id = "project-form";
  const formLabel = document.createElement("label");
  formLabel.htmlFor = "directory";
  formLabel.textContent = "Project directory";
  const formHeading = document.createElement("h3");
  formHeading.id = "project-form-heading";
  formHeading.textContent = "Add a project";
  const fields = createDirectoryFields({
    inputId: "directory",
    buttonId: "select-project",
    buttonLabel: COMMAND_COPY["projects.open"].label,
    messageId: "project-message",
    messageResult: true,
    listId: "project-directory-list",
  });
  const pathList = document.createElement("datalist");
  pathList.id = "project-directory-list";
  form.append(formHeading, formLabel, fields.input, fields.button);
  // Beside a conversation the add form is secondary, so it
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
  const canonicalDir = document.createElement("p");
  canonicalDir.id = "canonical-dir";

  function setFormExpanded(expanded: boolean): void {
    projectFormToggle.setAttribute("aria-expanded", String(expanded));
    form.hidden = !expanded;
  }

  /** The add form's success path — close the drawer, then open the
   * same launcher `#new-conversation` opens (with its first control focused). */
  function landOnLauncherAfterFormOpen(message: HTMLElement): void {
    // A project with a live chat re-presents that chat, so the drawer still
    // closes but no launcher may steal the surface.
    // A failed agent catalog is only reported in the drawer; keep it on screen.
    if (message.dataset.detailError === "true") return;
    if (ctx.chatIsLive()) {
      if (ctx.drawerKey() === "projects") ctx.closeDrawer(false);
      return;
    }
    // A project can be opened by the session route while the socket is down;
    // the launcher start it would land on is refused with a truthful reason.
    if (!ctx.connectionIsUsable()) {
      message.dataset.result = "refused";
      message.textContent = messageText("launch.connection-lost");
      return;
    }
    if (ctx.drawerKey() === "projects") ctx.closeDrawer(false);
    ctx.openLauncher();
  }

  /** One submit path for the directory input, wherever the form lives. The
   * drawer and the start page pass their own input, button and status node. */
  async function submitProjectDirectory(
    input: HTMLInputElement,
    button: HTMLButtonElement,
    message: HTMLElement,
  ): Promise<void> {
    if (!ctx.connectionIsUsable()) {
      message.dataset.result = "refused";
      message.textContent = messageText("launch.connection-lost");
      return;
    }
    if (ctx.openInFlight()) return;
    ctx.setOpenInFlight(true);
    button.disabled = true;
    message.dataset.result = "opening";
    message.dataset.existed = "";
    delete message.dataset.detailError;
    message.textContent = "Opening project…";
    try {
      const response = await ctx.http("/api/projects/select", { method: "POST", json: { directory: input.value } });
      if (!response.ok) {
        const detail = fieldsOf(await response.json().catch(() => ({ error: "refused" })));
        message.dataset.result = "refused";
        message.textContent = `Refused: ${detail.error}`;
        return;
      }
      const chosen = await response.json() as { projectId: string; canonicalDir: string; existed: boolean };
      if (ctx.chatIsLive() && !ctx.leavesProjectFor(chosen.projectId)) {
        message.dataset.result = "selected";
        message.textContent = "This project is already open here.";
        return;
      }
      if (ctx.leavesProjectFor(chosen.projectId)) {
        ctx.showSwitchOutcome(await ctx.switchProject({ projectId: chosen.projectId }), message);
        return;
      }
      // Apply the confirmed selection before any detail read: a slow or failed
      // catalog/recents fetch must never leave the surface claiming no project.
      ctx.adoptProjectSelection(chosen.projectId, chosen.canonicalDir);
      message.dataset.result = "selected";
      message.dataset.existed = String(chosen.existed);
      message.textContent = chosen.existed ? "Selected existing project" : "Selected project";
      // Selecting an EXISTING project lets the host re-present its live chat.
      // Readiness binds this connection either way, so a tab that
      // never launched a chat still receives the project's shared facts and its
      // other-tab notices. With no live chat there is nothing to present.
      ctx.postToHost({ command: "webview/ready" });
      await ctx.loadProjectDetail(chosen.projectId, message);
      // A successful open lands on the launcher instead of leaving
      // the drawer over the no-conversation surface.
      landOnLauncherAfterFormOpen(message);
    } catch {
      message.dataset.result = "refused";
      message.textContent = "Refused: selection request failed";
    } finally {
      ctx.setOpenInFlight(false);
      syncFormState();
      if (button !== fields.button) button.disabled = false;
    }
  }

  /** A chat can mount after this drawer was opened; the form then steps back. */
  let recentsLive = false;
  function syncFormState(): void {
    const live = ctx.chatIsLive();
    fields.button.disabled = ctx.openInFlight();
    projectFormToggle.hidden = !live;
    if (live === recentsLive) return;
    recentsLive = live;
    // The disclosure owns the form only beside a conversation; otherwise the form
    // is the drawer's primary action and stays open. Set on the flip only: this
    // runs on every overview snapshot and must not undo the user's expand.
    setFormExpanded(!live);
  }

  function applySelectionDirectory(directory: string): void {
    canonicalDir.textContent = directory;
    // The add field starts empty; a confirmed selection never becomes its value.
    fields.input.value = "";
  }

  function mount(): void {
    projectFormToggle.addEventListener("click", () => {
      setFormExpanded(projectFormToggle.getAttribute("aria-expanded") !== "true");
    });
    form.addEventListener("submit", event => {
      event.preventDefault();
      void submitProjectDirectory(fields.input, fields.button, fields.message);
    });
  }

  return {
    toggle: projectFormToggle,
    form,
    message: fields.message,
    canonicalDir,
    pathList,
    input: fields.input,
    button: fields.button,
    mount,
    syncFormState,
    submitProjectDirectory,
    applySelectionDirectory,
  };
}
