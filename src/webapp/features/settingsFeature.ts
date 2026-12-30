// 8F4: the settings drawer out of main.ts. State, save/remove controller and
// drawer hooks; the row DOM lives in settingsRow.ts and the frame table in
// settingsFrames.ts. No module-scope mutable state.

import type { ServerFrame, ServerFrameOf } from "../../wire/standaloneFrames.js";
import { GLOBAL_FACTS_KEY } from "../globalFacts.js";
import {
  frameTable,
  type ShellFrames,
} from "../../client/frameHandler.js";
import { COMMAND_COPY, SHARED_TERMS, withEllipsis } from "../../presentation/commandCopy.js";
import { SCOPE_LABELS } from "../../presentation/scopeLabels.js";
import { AGENT_MANAGEMENT_COPY } from "../../presentation/agentManagement.js";
import { SETTINGS_META } from "../../presentation/settingsView.js";
import { renderStatusChip } from "../statusChip.js";
import {
  createSettingsEdits,
  SETTINGS_SCOPES,
  type SettingsFacts,
  type SettingsRequest,
  type SettingsScope,
  type SettingsValue,
  type StoredLayer,
} from "../../client/settingsEdits.js";
import {
  isSettingsKey,
  settingAllowsScope,
  type SettingsKey,
} from "../../domain/settingsCatalog.js";
import { createPermissionRulesList } from "./permissionRulesList.js";
import { rovingGroup, syncRoving } from "../roving.js";
import { settingsSection } from "../settingsSection.js";
import {
  createSettingsRows,
  formatSettingsValue,
  settingsKeyLabel,
  type SettingsCommitOutcome,
  type SettingsRowNotice,
} from "./settingsRow.js";
import { createSettingsFrames, type SettingsConflict } from "./settingsFrames.js";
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

  const settingsFacts = new Map<string, SettingsFacts>();

  const edits = createSettingsEdits(() => {
    const { selection } = ctx.session;
    return selection.kind === "present" ? selection.projectId : undefined;
  });

  const rowNotices = new Map<SettingsKey, SettingsRowNotice>();

  /** The one layer every row writes to; reset on each drawer open. */
  let selectedScope: SettingsScope = "global";
  /** Bumped on every row rebuild; a blur from a replaced row is not a commit. */
  let rowGeneration = 0;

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

  const permissionRules = createPermissionRulesList(ctx.postToHost);
  const readPermissionRules = (): void => {
    const { selection } = ctx.session;
    permissionRules.read(selection.kind === "present" ? selection.projectId : undefined);
  };
  settingsList.append(settingsPermissions, permissionRules.element, settingsConversation, settingsLogging);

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
      const edit = edits.edit(key, scope);
      return edit === undefined ? undefined : { value: edit.value, state: edit.state };
    },
    noticeOf: key => rowNotices.get(key),
    onDraftChange: (key, scope, value) => {
      edits.change(key, scope, value);
      clearSettingsInvalid(key);
      clearRowNotice(key);
    },
    onSubmit: key => submitSetting(key),
    onRemove: key => { removeSetting(key); },
    onUndoNotice: key => undoNotice(key),
    takeBack: (key, scope, previousValue) => {
      const edit = edits.edit(key, scope);
      if (edit !== undefined) edits.takeBack(edit, previousValue);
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

  function settingsFactsKeyOf(projectId: unknown): string {
    return typeof projectId === "string" ? projectId : GLOBAL_FACTS_KEY;
  }

  function currentSettingsFacts(): SettingsFacts | undefined {
    const selection = ctx.session.selection;
    return settingsFacts.get(settingsFactsKeyOf(selection.kind === "present" ? selection.projectId : undefined));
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
    const facts = currentSettingsFacts();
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
    const logLevelFacts = facts.settings.logLevel;
    settingsLogging.hidden = logLevelFacts === undefined;
    settingsPermissionsList.append(rows.buildRow("autoApprovePermissions", facts));
    settingsConversationList.append(rows.buildRow("busySendMode", facts), rows.buildRow("inactivityWarningSeconds", facts));
    if (facts.settings.promptHistory !== undefined) settingsConversationList.append(rows.buildRow("promptHistory", facts));
    if (facts.settings.keepUnsent !== undefined) settingsConversationList.append(rows.buildRow("keepUnsent", facts));
    if (logLevelFacts !== undefined) settingsLoggingList.append(rows.buildRow("logLevel", facts));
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

  function parseSettingDraft(key: SettingsKey, raw: string): { ok: true; value: SettingsValue } | { ok: false; message: string } {
    return SETTINGS_META[key].parseDraft(raw);
  }

  type SubmitOptions = {
    scope?: SettingsScope;
    expectedRevision?: string | null;
    origin?: SettingsRequest["origin"];
    value?: string;
  };

  type CommitOutcome = SettingsCommitOutcome;

  /** Give up the changes of `keys` and show what is stored. Other changes stay. */
  function useStored(keys: readonly SettingsKey[]): void {
    edits.discard(keys);
    const facts = currentSettingsFacts();
    if (facts !== undefined) edits.sync(facts);
  }

  function refuseOfflineText(operation: "save" | "remove"): string {
    return operation === "remove"
      ? "Refused: reconnecting — nothing was removed."
      : "Refused: reconnecting — the change was not saved.";
  }

  function submitSetting(key: SettingsKey, opts: SubmitOptions = {}): CommitOutcome {
    const scope: SettingsScope = opts.scope !== undefined && settingAllowsScope(key, opts.scope) ? opts.scope : activeScope(key);
    const edit = edits.edit(key, scope);
    if (edit === undefined) return "skipped";
    if (edits.busy(key)) {
      if (opts.origin === undefined && edit.state === "typed") edit.commitAfterSave = true;
      return "skipped";
    }
    if (!ctx.connectionIsUsable()) {
      setSettingsStatus(refuseOfflineText("save"), "refused");
      return "refused-offline";
    }
    if (scope === "project" && ctx.session.selection.kind !== "present") {
      setSettingsStatus("Refused: select a project before saving a project override.", "refused");
      return "skipped";
    }
    const parsed = parseSettingDraft(key, opts.value ?? edit.value);
    if (!parsed.ok) {
      showSettingsInvalid(key, parsed.message);
      setSettingsStatus("Refused: fix the highlighted value.", "refused");
      return "skipped";
    }
    const value = parsed.value;
    const expectedRevision = opts.expectedRevision !== undefined
      ? opts.expectedRevision
      : edit.revision;
    const projection = currentSettingsFacts()?.settings[key];
    const layer = scope === "project" ? projection?.layers.project : projection?.layers.global;
    const previous: StoredLayer = layer === undefined ? { present: false } : { present: true, value: layer.value };
    edits.begin(edit, { operation: "save", scope, previous, origin: opts.origin ?? "user" });
    setSettingsStatus("Saving…", "pending");
    ctx.postToHost({ command: "settings/save", scope, key, value, expectedRevision });
    if (!edits.busy(key)) return "refused-offline";
    clearRowNotice(key);
    return "sent";
  }

  /** A removal deletes the layer entry (inherit/default). It is never a write
   * of 0 or of any other value — the clear-control cannot disable implicitly. */
  function removeSetting(key: SettingsKey, opts: Omit<SubmitOptions, "value"> = {}): CommitOutcome {
    if (edits.busy(key)) return "skipped";
    const scope: SettingsScope = opts.scope !== undefined && settingAllowsScope(key, opts.scope) ? opts.scope : activeScope(key);
    const edit = edits.edit(key, scope);
    if (edit === undefined) return "skipped";
    if (!ctx.connectionIsUsable()) {
      setSettingsStatus(refuseOfflineText("remove"), "refused");
      return "refused-offline";
    }
    if (scope === "project" && ctx.session.selection.kind !== "present") {
      setSettingsStatus("Refused: select a project before removing a project override.", "refused");
      return "skipped";
    }
    const expectedRevision = opts.expectedRevision !== undefined
      ? opts.expectedRevision
      : edit.revision;
    if (expectedRevision === null) {
      setSettingsStatus("Nothing to remove — that scope has no stored value.", "refused");
      return "skipped";
    }
    edits.begin(edit, { operation: "remove", scope, previous: { present: false }, origin: opts.origin ?? "user" });
    setSettingsStatus("Removing…", "pending");
    ctx.postToHost({ command: "settings/remove", scope, key, expectedRevision });
    if (!edits.busy(key)) return "refused-offline";
    clearRowNotice(key);
    return "sent";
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
    const current = conflict.current;
    const currentText = current === null || current === undefined
      ? "this setting no longer exists in that scope"
      : formatSettingsValue(conflict.key, current as SettingsValue);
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
      useStored([conflict.key]);
      const edit = edits.edit(conflict.key, conflict.scope);
      if (edit !== undefined) {
        edit.value = conflict.current === null || conflict.current === undefined ? "" : String(conflict.current);
        edit.revision = conflict.entryRevision;
      }
      hideSettingsConflict();
      settingsNotice.hidden = true;
      renderSettings();
      setSettingsStatus("Using the current value.", "current");
    });
    settingsConflict.append(heading, detail, revision, applyMine, useCurrent);
    settingsConflict.hidden = false;
  }

  function rememberSettingsFacts({ projectId, revision, settings }: ServerFrameOf<"settings/management" | "settings/effective">): SettingsFacts {
    const facts: SettingsFacts = { revision, settings };
    settingsFacts.set(settingsFactsKeyOf(projectId), facts);
    return facts;
  }

  /** Frames by `t`; each frame type has exactly one handler. */
  const frames = frameTable("early", createSettingsFrames({
    selection: () => ctx.session.selection,
    postToHost: message => ctx.postToHost(message),
    permissionRules,
    rememberFacts: rememberSettingsFacts,
    factsKeyOf: settingsFactsKeyOf,
    syncFacts: facts => edits.sync(facts),
    renderSettings,
    hasUnsaved: key => edits.hasUnsaved(key),
    takeOwnEcho: (key, facts) => edits.takeOwnEcho(key, facts),
    showChangedNotice: showSettingsChangedNotice,
    showStatus: setSettingsStatus,
    keyLabel: settingsKeyLabel,
    confirmed: (key, revision) => edits.confirmed(key, revision),
    refused: key => edits.refused(key),
    showRowNotice,
    hideConflict: hideSettingsConflict,
    showConflict: renderSettingsConflict,
    submit: (key, opts) => { submitSetting(key, { scope: opts.scope }); },
  }));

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
    const facts = currentSettingsFacts();
    if (facts !== undefined) edits.sync(facts);
    renderSettings();
    ctx.postToHost({ command: "settings/read" });
    readPermissionRules();
  }

  /** The old closeShellDrawer settings branch. */
  function close(): void {
    settingsPanel.hidden = true;
  }

  function isOpen(): boolean {
    return shell.drawerKey() === "settings";
  }

  function requestRead(): void {
    ctx.postToHost({ command: "settings/read" });
    if (isOpen()) readPermissionRules();
  }

  function setAuthorized(authorized: boolean): void {
    settingsShell.hidden = !authorized;
  }

  function resetTransient(): void {
    // A reopened drawer must render server facts, not an edit whose save died
    // with the socket; a fresh edit marks it changed again.
    edits.reset();
    if (settingsStatus.dataset.result === "pending") setSettingsStatus("", "");
  }

  function refuseOffline(message: Record<string, unknown>): void {
    const operation = message.command === "settings/remove" ? "remove" : "save";
    const key = typeof message.key === "string" && isSettingsKey(message.key) ? message.key : undefined;
    edits.unsent(operation, key, message.scope);
    setSettingsStatus(refuseOfflineText(operation), "refused");
  }

  return {
    mount,
    handleMessage: frame => frames.get(frame.t)?.handle(frame),
    frames,
    open,
    close,
    isOpen,
    hasUnsavedEdits: () => edits.hasUnsaved(),
    requestRead,
    setAuthorized,
    resetTransient,
    refuseOffline,
    settingsShell,
  };
}
