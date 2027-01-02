// 8F4: the settings drawer out of main.ts. State, save/remove controller and
// drawer hooks; the row DOM lives in settingsRow.ts and the shared controller
// in src/client/settingsEdits.ts. No module-scope mutable state.

import type { ServerFrame, ServerFrameOf } from "../../wire/standaloneFrames.js";
import {
  frameTable,
  type ShellFrames,
} from "../../client/frameHandler.js";
import { COMMAND_COPY, SHARED_TERMS, withEllipsis } from "../../presentation/commandCopy.js";
import { SCOPE_LABELS } from "../../presentation/scopeLabels.js";
import { AGENT_MANAGEMENT_COPY } from "../../presentation/agentManagement.js";
import { SETTINGS_META, SETTINGS_ORDER, SETTINGS_WRITE_COPY, settingsConflictCurrentText, type SettingSection } from "../../presentation/settingsView.js";
import { renderStatusChip } from "../statusChip.js";
import {
  createSettingsFrames,
  createSettingsSession,
  SETTINGS_SCOPES,
  type SettingsConflict,
  type SettingsRequest,
  type SettingsScope,
  type SettingsWriteResult,
  type StoredLayer,
} from "../../client/settingsEdits.js";
import { settingAllowsScope, type SettingsKey } from "../../domain/settingsCatalog.js";
import { createPermissionRulesList } from "./permissionRulesList.js";
import { createSignedInDevicesList } from "./signedInDevicesList.js";
import type { ClientHttp } from "../../client/ports.js";
import { rovingGroup, syncRoving } from "../roving.js";
import { settingsSection } from "../settingsSection.js";
import {
  createSettingsRows,
  type SettingsCommitOutcome,
  type SettingsRowNotice,
} from "./settingsRow.js";
import type {
  ShellSessionPort,
  HostPort,
  ConnectionPort,
} from "../featurePorts.js";

/** How long the inline "Saved · Undo" status stays at a row's end. */
const SAVED_NOTICE_MS = 5000;

/** Reassigned shell state is read through functions so the call site sees the
 * live value; the drawer pair stays in main and calls `open()`/`close()`. */
type SettingsFeatureCtx = ShellSessionPort & HostPort
  & Pick<ConnectionPort, "connectionIsUsable"> & {
  readonly drawerHome: HTMLElement;
  readonly http: ClientHttp;
  /** Open the reset-all dialog (the drawer item never resets directly). */
  openReset(): void;
  /** Injectable timers for the inline save-undo notice (tests). */
  setTimer?(run: () => void, ms: number): unknown;
  clearTimer?(handle: unknown): void;
};

export type SettingsFeature = {
  mount(): void;
  handleMessage(frame: ServerFrame): void;
  readonly frames: ShellFrames;
  /** The drawer-open hook main runs after `shell.openDrawer`. */
  open(): void;
  /** The drawer-close hook main runs before `shell.closeDrawer`. */
  close(): void;
  /** The old `!settingsPanel.hidden` read. */
  isOpen(): boolean;
  /** A row holds a value that was not saved. */
  hasUnsavedEdits(): boolean;
  requestRead(): void;
  setAuthorized(authorized: boolean): void;
  /** Connection loss: the pending write's answer is gone; drafts stay usable. */
  resetTransient(): void;
  /** A `settings/save` or `settings/remove` that never reached an open socket:
   * release its in-flight key and pending mutation, keep the edit unsaved. */
  refuseOffline(message: Record<string, unknown>): void;
  /** Host element for the appearance panel (appended after the settings panel). */
  readonly settingsShell: HTMLElement;
};

export function createSettingsFeature(ctx: SettingsFeatureCtx): SettingsFeature {
  const shell = ctx.shell;
  const setTimer = ctx.setTimer ?? ((run: () => void, ms: number): unknown =>
    typeof setTimeout === "function" ? setTimeout(run, ms) : undefined);
  const clearTimer = ctx.clearTimer ?? ((handle: unknown): void => {
    if (typeof clearTimeout === "function") clearTimeout(handle as ReturnType<typeof setTimeout>);
  });

  // ---------------------------------------------------------------------------
  // The dedicated settings view. It is body-owned
  // (reachable from the welcome surface, never inside #app) and distinct from
  // the agent definition panel. One scope switch at the top picks the layer;
  // each row shows its label, description and value control, saves on change,
  // and offers Undo/Reset inline. The full layer list lives in the info
  // button's title and accessible description. All values are rendered as
  // text via textContent/createElement.
  // ---------------------------------------------------------------------------

  const rowNotices = new Map<SettingsKey, SettingsRowNotice>();

  /** The one layer every row writes to; reset on each drawer open. */
  let selectedScope: SettingsScope = "global";
  /** Bumped on every row rebuild; a blur from a replaced row is not a commit. */
  let rowGeneration = 0;

  const session = createSettingsSession({
    projectId: () => {
      const { selection } = ctx.session;
      return selection.kind === "present" ? selection.projectId : undefined;
    },
    defaultScope: key => activeScope(key),
    usable: () => ctx.connectionIsUsable(),
    post: message => ctx.postToHost(message),
  });

  const settingsShell = document.createElement("section");
  settingsShell.id = "settings-shell";
  settingsShell.hidden = true;

  const settingsPanel = document.createElement("section");
  settingsPanel.id = "settings-panel";
  settingsPanel.hidden = true;

  const settingsHeading = document.createElement("h2");
  settingsHeading.id = "settings-heading";
  settingsHeading.textContent = SHARED_TERMS.panels.settings;
  settingsPanel.setAttribute("aria-labelledby", "settings-heading");

  const settingsScopeSwitch = document.createElement("div");
  settingsScopeSwitch.id = "settings-scope-switch";
  settingsScopeSwitch.className = "settings-scope-switch";
  settingsScopeSwitch.dataset.role = "settings-scope-switch";
  settingsScopeSwitch.setAttribute("role", "radiogroup");
  settingsScopeSwitch.setAttribute("aria-label", "Setting scope");

  const scopeButtons = {} as Record<SettingsScope, HTMLButtonElement>;
  const scopeButtonList: HTMLButtonElement[] = [];
  for (const [index, scopeValue] of SETTINGS_SCOPES.entries()) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "settings-scope-option";
    button.dataset.role = "settings-scope-option";
    button.dataset.scope = scopeValue;
    button.setAttribute("role", "radio");
    button.setAttribute("aria-checked", "false");
    button.textContent = SCOPE_LABELS[scopeValue];
    button.addEventListener("click", () => chooseScope(scopeValue));
    button.addEventListener("keydown", (event) => {
      rovingGroup(event, {
        items: scopeButtonList,
        index,
        activate: next => {
          const candidate = SETTINGS_SCOPES[next]!;
          const target = candidate === "project" && !projectOpen() ? "global" : candidate;
          chooseScope(target);
          scopeButtons[target].focus();
        },
      });
    });
    scopeButtons[scopeValue] = button;
    scopeButtonList.push(button);
    settingsScopeSwitch.append(button);
  }

  const settingsStatus = document.createElement("p");
  settingsStatus.id = "settings-status";
  settingsStatus.dataset.result = "";
  settingsStatus.setAttribute("role", "status");
  settingsStatus.setAttribute("aria-live", "polite");

  const settingsNotice = document.createElement("p");
  settingsNotice.id = "settings-notice";
  settingsNotice.hidden = true;
  settingsNotice.setAttribute("role", "status");
  settingsNotice.setAttribute("aria-live", "polite");

  const settingsEmpty = document.createElement("p");
  settingsEmpty.id = "settings-empty";
  settingsEmpty.hidden = true;

  const settingsList = document.createElement("div");
  settingsList.id = "settings-list";

  const settingsConflict = document.createElement("section");
  settingsConflict.id = "settings-conflict";
  settingsConflict.hidden = true;
  settingsConflict.setAttribute("role", "alert");

  const { section: settingsPermissions, list: settingsPermissionsList } = settingsSection(
    "settings-permissions",
    "Permissions",
  );
  const { section: settingsConversation, list: settingsConversationList } = settingsSection(
    "settings-conversation",
    SHARED_TERMS.panels.chat,
  );
  const { section: settingsLogging, list: settingsLoggingList } = settingsSection(
    "settings-logging",
    "Logging",
  );
  const settingsSections: Record<SettingSection, { readonly section: HTMLElement; readonly list: HTMLUListElement }> = {
    permissions: { section: settingsPermissions, list: settingsPermissionsList },
    conversation: { section: settingsConversation, list: settingsConversationList },
    logging: { section: settingsLogging, list: settingsLoggingList },
  };

  const permissionRules = createPermissionRulesList(ctx.postToHost);
  const devices = createSignedInDevicesList(ctx.http);
  const readPermissionRules = (): void => {
    const { selection } = ctx.session;
    permissionRules.read(selection.kind === "present" ? selection.projectId : undefined);
  };
  settingsList.append(settingsPermissions, permissionRules.element, settingsConversation, settingsLogging, devices.element);

  // The destructive item sits at the bottom, visually separated; it only opens the dialog.
  const settingsReset = document.createElement("div");
  settingsReset.className = "settings-reset";
  const settingsResetButton = document.createElement("button");
  settingsResetButton.type = "button";
  settingsResetButton.className = "settings-reset-button";
  settingsResetButton.dataset.role = "settings-reset";
  settingsResetButton.textContent = withEllipsis(COMMAND_COPY["panel.resetSettings"].label);
  settingsResetButton.addEventListener("click", () => ctx.openReset());
  settingsReset.append(settingsResetButton);

  settingsPanel.append(
    settingsHeading,
    settingsScopeSwitch,
    settingsStatus,
    settingsNotice,
    settingsEmpty,
    settingsList,
    settingsConflict,
    settingsReset,
  );
  settingsShell.append(settingsPanel);

  function projectOpen(): boolean {
    return ctx.session.selection.kind === "present";
  }

  /** The scope a key writes to: the top switch, clamped by the catalog and project presence. */
  function activeScope(key?: SettingsKey): SettingsScope {
    if (selectedScope === "project" && projectOpen() && (key === undefined || settingAllowsScope(key, "project"))) {
      return "project";
    }
    return "global";
  }

  const rows = createSettingsRows({
    list: settingsList,
    hidden: () => settingsPanel.hidden === true,
    rowGeneration: () => rowGeneration,
    activeScope,
    draftOf: (key, scope) => {
      const edit = session.edit(key, scope);
      return edit === undefined ? undefined : { value: edit.value, state: edit.state };
    },
    noticeOf: key => rowNotices.get(key),
    onDraftChange: (key, scope, value) => {
      session.change(key, scope, value);
      clearSettingsInvalid(key);
      clearRowNotice(key);
    },
    onSubmit: key => submitSetting(key),
    onRemove: key => { removeSetting(key); },
    onUndoNotice: key => undoNotice(key),
    takeBack: (key, scope, previousValue) => {
      session.takeBack(key, scope, previousValue);
    },
  });

  function chooseScope(scope: SettingsScope): void {
    if (scope === "project" && !projectOpen()) return;
    if (selectedScope === scope) return;
    selectedScope = scope;
    syncScopeSwitch();
    renderSettings();
  }

  function syncScopeSwitch(): void {
    if (selectedScope === "project" && !projectOpen()) selectedScope = "global";
    for (const scopeValue of SETTINGS_SCOPES) {
      scopeButtons[scopeValue].disabled = scopeValue === "project" && !projectOpen();
    }
    syncRoving(scopeButtonList, SETTINGS_SCOPES.indexOf(selectedScope), { checked: true });
  }

  function setSettingsStatus(text: string, result: string): void {
    renderStatusChip(settingsStatus, text, result);
  }

  function showSettingsInvalid(key: SettingsKey, message: string): void {
    rows.showInvalid(key, message);
  }

  function clearSettingsInvalid(key: SettingsKey): void {
    rows.clearInvalid(key);
  }

  function clearRowNotice(key: SettingsKey): void {
    const notice = rowNotices.get(key);
    if (notice === undefined) return;
    if (notice.timer !== undefined) clearTimer(notice.timer);
    rowNotices.delete(key);
    rows.refreshRowNotice(key);
  }

  function showRowNotice(key: SettingsKey, scope: SettingsScope, previous: StoredLayer, entryRevision: string | null): void {
    clearRowNotice(key);
    const entry: SettingsRowNotice = { scope, previous, entryRevision, timer: undefined };
    rowNotices.set(key, entry);
    entry.timer = setTimer(() => {
      if (rowNotices.get(key) !== entry) return;
      rowNotices.delete(key);
      rows.refreshRowNotice(key);
    }, SAVED_NOTICE_MS);
    rows.refreshRowNotice(key);
  }

  function undoNotice(key: SettingsKey): void {
    const notice = rowNotices.get(key);
    if (notice === undefined) return;
    // submitSetting/removeSetting clear the notice only once the write was
    // really sent; an offline or invalid refusal keeps Undo available to retry.
    if (notice.previous.present) {
      submitSetting(key, {
        scope: notice.scope,
        expectedRevision: notice.entryRevision,
        origin: "undo",
        value: String(notice.previous.value),
      });
    } else {
      removeSetting(key, { scope: notice.scope, expectedRevision: notice.entryRevision, origin: "undo" });
    }
  }

  function renderSettings(): void {
    const focus = rows.captureFocus();
    rowGeneration += 1;
    const facts = session.facts();
    syncScopeSwitch();
    settingsPermissionsList.replaceChildren();
    settingsConversationList.replaceChildren();
    settingsLoggingList.replaceChildren();
    if (facts === undefined) {
      settingsEmpty.hidden = false;
      settingsEmpty.textContent = "Loading settings…";
      settingsPermissions.hidden = true;
      settingsConversation.hidden = true;
      settingsLogging.hidden = true;
      rows.restoreFocus(focus);
      return;
    }
    settingsEmpty.hidden = true;
    settingsPermissions.hidden = false;
    settingsConversation.hidden = false;
    settingsLogging.hidden = true;
    for (const key of SETTINGS_ORDER) {
      if (facts.settings[key] === undefined) continue;
      const target = settingsSections[SETTINGS_META[key].section];
      target.list.append(rows.buildRow(key, facts));
      target.section.hidden = false;
    }
    rows.restoreFocus(focus);
  }

  let settingsNoticeKeys: SettingsKey[] = [];

  function showSettingsChangedNotice(keys: SettingsKey[]): void {
    settingsNoticeKeys = [...keys];
    settingsNotice.replaceChildren();
    const text = document.createElement("span");
    text.textContent = "Settings changed in another tab. Your edits are kept.";
    const use = document.createElement("button");
    use.type = "button";
    use.dataset.role = "settings-notice-use-current";
    use.textContent = "Use current";
    // Keep focus on a dirty input so this click never doubles as a blur-save.
    use.addEventListener("mousedown", (event) => event.preventDefault());
    use.addEventListener("click", () => {
      // Only the keys named by this notice are reset; an unrelated change
      // survives.
      useStored(settingsNoticeKeys);
      renderSettings();
      settingsNotice.hidden = true;
      setSettingsStatus("Using the current value.", "current");
    });
    settingsNotice.append(text, use);
    settingsNotice.hidden = false;
  }

  function hideSettingsConflict(): void {
    settingsConflict.replaceChildren();
    settingsConflict.hidden = true;
  }

  type SubmitOptions = {
    scope?: SettingsScope;
    expectedRevision?: string | null;
    origin?: SettingsRequest["origin"];
    value?: string;
  };

  type CommitOutcome = SettingsCommitOutcome;

  function applyOutcome(key: SettingsKey, outcome: SettingsWriteResult): CommitOutcome {
    switch (outcome.kind) {
      case "sent":
        setSettingsStatus(
          outcome.operation === "remove" ? SETTINGS_WRITE_COPY.removing : SETTINGS_WRITE_COPY.saving,
          "pending",
        );
        clearRowNotice(key);
        return "sent";
      case "offline":
        setSettingsStatus(SETTINGS_WRITE_COPY.offline(outcome.operation), "refused");
        return "refused-offline";
      case "no-project":
        setSettingsStatus(SETTINGS_WRITE_COPY.noProject(outcome.operation), "refused");
        return "skipped";
      case "invalid":
        showSettingsInvalid(key, outcome.message);
        setSettingsStatus(SETTINGS_WRITE_COPY.fixValue, "refused");
        return "skipped";
      case "nothing-to-remove":
        setSettingsStatus(SETTINGS_WRITE_COPY.nothingToRemove, "refused");
        return "skipped";
      case "busy":
      case "skipped":
        return "skipped";
    }
  }

  /** Give up the changes of `keys` and show what is stored. Other changes stay. */
  function useStored(keys: readonly SettingsKey[]): void {
    session.useStored(keys);
  }

  function submitSetting(key: SettingsKey, opts: SubmitOptions = {}): CommitOutcome {
    return applyOutcome(key, session.save(key, opts));
  }

  /** A removal deletes the layer entry (inherit/default). It is never a write
   * of 0 or of any other value — the clear-control cannot disable implicitly. */
  function removeSetting(key: SettingsKey, opts: Omit<SubmitOptions, "value"> = {}): CommitOutcome {
    return applyOutcome(key, session.remove(key, opts));
  }

  function renderSettingsConflict(conflict: SettingsConflict): void {
    settingsNotice.hidden = true;
    settingsConflict.replaceChildren();
    const heading = document.createElement("p");
    heading.textContent = conflict.operation === "remove"
      ? "This setting changed in another tab. Nothing was removed."
      : "This setting changed in another tab. Nothing was written.";
    const detail = document.createElement("p");
    detail.dataset.role = "settings-current";
    const scopeLabel = SCOPE_LABELS[conflict.scope];
    const currentText = settingsConflictCurrentText(conflict.key, conflict.current);
    detail.textContent = `Current in ${scopeLabel}: ${currentText}.`;
    const revision = document.createElement("details");
    const revisionSummary = document.createElement("summary");
    revisionSummary.textContent = "Revision";
    const revisionValue = document.createElement("code");
    revisionValue.textContent = conflict.entryRevision ?? "none";
    revision.append(revisionSummary, revisionValue);
    const applyMine = document.createElement("button");
    applyMine.type = "button";
    applyMine.dataset.role = "settings-apply-mine";
    applyMine.textContent = conflict.operation === "remove"
      ? AGENT_MANAGEMENT_COPY.retryRemoval
      : AGENT_MANAGEMENT_COPY.applyMine;
    applyMine.addEventListener("click", () => {
      // An offline retry leaves the conflict in place to retry once live.
      const outcome = conflict.operation === "remove"
        ? removeSetting(conflict.key, { scope: conflict.scope, expectedRevision: conflict.entryRevision, origin: "conflict" })
        : submitSetting(conflict.key, { scope: conflict.scope, expectedRevision: conflict.entryRevision, origin: "conflict" });
      if (outcome !== "refused-offline") hideSettingsConflict();
    });
    const useCurrent = document.createElement("button");
    useCurrent.type = "button";
    useCurrent.dataset.role = "settings-use-current";
    useCurrent.textContent = AGENT_MANAGEMENT_COPY.useCurrent;
    useCurrent.addEventListener("click", () => {
      // Sync from the facts first, then apply what the rejection told us — it
      // can be newer than the facts this page holds.
      session.useCurrent(conflict.key, conflict.scope, conflict.current, conflict.entryRevision);
      hideSettingsConflict();
      settingsNotice.hidden = true;
      renderSettings();
      setSettingsStatus(SETTINGS_WRITE_COPY.usingCurrent, "current");
    });
    settingsConflict.append(heading, detail, revision, applyMine, useCurrent);
    settingsConflict.hidden = false;
  }

  /** Frames by `t`; each frame type has exactly one handler. */
  const frames = frameTable("early", {
    ...createSettingsFrames(session, {
      render: renderSettings,
      showChangedNotice: showSettingsChangedNotice,
      showStatus: setSettingsStatus,
      showRowNotice,
      hideConflict: hideSettingsConflict,
      showConflict: renderSettingsConflict,
      submit: (key, scope) => { submitSetting(key, { scope }); },
    }),
    "permission-rules": (message: ServerFrameOf<"permission-rules">) => permissionRules.receive(message),
  });

  function mount(): void {
    ctx.drawerHome.append(settingsShell);
    shell.registerDrawer("settings", SHARED_TERMS.panels.settings, settingsShell, { onOpen: open, onClose: close });
  }

  /** The old openShellDrawer("settings") branch. */
  function open(): void {
    settingsPanel.hidden = false;
    selectedScope = projectOpen() ? "project" : "global";
    hideSettingsConflict();
    settingsNotice.hidden = true;
    const facts = session.facts();
    if (facts !== undefined) session.sync();
    renderSettings();
    session.read();
    readPermissionRules();
    devices.read();
  }

  /** The old closeShellDrawer settings branch. */
  function close(): void {
    settingsPanel.hidden = true;
  }

  function isOpen(): boolean {
    return shell.drawerKey() === "settings";
  }

  function requestRead(): void {
    session.read();
    if (isOpen()) { readPermissionRules(); devices.read(); }
  }

  function setAuthorized(authorized: boolean): void {
    settingsShell.hidden = !authorized;
  }

  function resetTransient(): void {
    // A reopened drawer must render server facts, not an edit whose save died
    // with the socket; a fresh edit marks it changed again.
    session.reset();
    if (settingsStatus.dataset.result === "pending") setSettingsStatus("", "");
  }

  function refuseOffline(message: Record<string, unknown>): void {
    const operation = message.command === "settings/remove" ? "remove" : "save";
    session.refuseOffline(message);
    setSettingsStatus(SETTINGS_WRITE_COPY.offline(operation), "refused");
  }

  return {
    mount,
    handleMessage: frame => frames.get(frame.t)?.handle(frame),
    frames,
    open,
    close,
    isOpen,
    hasUnsavedEdits: () => session.hasUnsaved(),
    requestRead,
    setAuthorized,
    resetTransient,
    refuseOffline,
    settingsShell,
  };
}
