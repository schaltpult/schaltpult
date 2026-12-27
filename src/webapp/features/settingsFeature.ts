// 8F4: the settings drawer out of main.ts. The moved bodies are the
// pre-split text; only module-scope reads became `ctx.*`. No module-scope
// mutable state.

import type { ServerFrame, ServerFrameOf, SettingsFrame } from "../../wire/standaloneFrames.js";
import type { ClientCommand } from "../../wire/clientCommands.js";
import { GLOBAL_FACTS_KEY } from "../globalFacts.js";
import { frameTable, type FrameHandlers, type ShellFrames } from "../../client/frameHandler.js";
import { SCOPE_LABELS } from "../../presentation/scopeLabels.js";
import type { ShellController } from "../shell.js";
import { renderStatusChip } from "../statusChip.js";
import type { ViewSessionState } from "../../client/viewSessionState.js";
import {
  createSettingsEdits,
  SETTINGS_SCOPES,
  type SettingsFacts,
  type SettingsLayerFacts,
  type SettingsRequest,
  type SettingsScope,
  type SettingsValue,
  type SettingsValueFacts,
  type StoredLayer,
} from "../../client/settingsEdits.js";
import { SETTINGS_KEYS, isSettingsKey, settingAllowsScope, type SettingsKey } from "../../domain/settingsCatalog.js";
import { DEFAULT_LOG_LEVEL, LOG_LEVELS, type LogLevel } from "../../util/log.js";
import { MAX_INACTIVITY_WARNING_SECONDS } from "../../host/turnWatchdog.js";
import { createPermissionRulesList } from "./permissionRulesList.js";
import { icon } from "../../webview/icons.js";

/** How long the inline "Saved · Undo" status stays at a row's end. */
const SAVED_NOTICE_MS = 5000;

/** Reassigned shell state is read through functions so the call site sees the
 * live value; the drawer pair stays in main and calls `open()`/`close()`. */
export type SettingsFeatureCtx = {
  readonly shell: ShellController;
  readonly drawerHome: HTMLElement;
  readonly session: Pick<ViewSessionState, "selection">;
  postToHost(message: ClientCommand): void;
  /** The connection is live (or the initial authorized pre-bind boot): only
   * then may a settings commit reach the host. */
  connectionIsLive(): boolean;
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

  const LOG_LEVEL_LABELS: Record<LogLevel, string> = {
    error: "Error",
    warn: "Warning",
    info: "Info",
    debug: "Debug",
  };

  const SETTINGS_DESCRIPTIONS: Record<SettingsKey, string> = {
    autoApprovePermissions: "Whether permission requests ask first or are approved automatically.",
    busySendMode: "Whether a message sent while the agent works is queued or sent immediately.",
    inactivityWarningSeconds: "Seconds without agent activity before a warning; 0 disables the warning.",
    promptHistory: "Whether sent messages are saved on the server for “Search earlier messages”. Off also removes the saved ones.",
    keepUnsent: "Whether drafts and queued messages are saved on the server, so that they are still there after a restart. Off also removes the saved ones.",
    logLevel: "Least severe level written to the server log — not the diagnostics drawer.",
  };

  const settingsFacts = new Map<string, SettingsFacts>();

  const edits = createSettingsEdits(() => {
    const { selection } = ctx.session;
    return selection.kind === "present" ? selection.projectId : undefined;
  });

  type SettingsConflict = {
    operation: "save" | "remove";
    key: SettingsKey;
    scope: SettingsScope;
    entryRevision: string | null;
    current: unknown;
    reason: string;
  };
  type RowNotice = {
    scope: SettingsScope;
    previous: StoredLayer;
    entryRevision: string | null;
    timer: unknown;
  };
  const rowNotices = new Map<SettingsKey, RowNotice>();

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
  settingsHeading.textContent = "Settings";
  settingsPanel.setAttribute("aria-labelledby", "settings-heading");

  const settingsScopeSwitch = document.createElement("div");
  settingsScopeSwitch.id = "settings-scope-switch";
  settingsScopeSwitch.className = "settings-scope-switch";
  settingsScopeSwitch.dataset.role = "settings-scope-switch";
  settingsScopeSwitch.setAttribute("role", "radiogroup");
  settingsScopeSwitch.setAttribute("aria-label", "Setting scope");

  const scopeButtons = {} as Record<SettingsScope, HTMLButtonElement>;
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
      const key = event.key;
      if (key !== "ArrowRight" && key !== "ArrowDown" && key !== "ArrowLeft" && key !== "ArrowUp"
        && key !== "Home" && key !== "End") return;
      event.preventDefault();
      let next = index;
      if (key === "Home") next = 0;
      else if (key === "End") next = SETTINGS_SCOPES.length - 1;
      else if (key === "ArrowRight" || key === "ArrowDown") next = (index + 1) % SETTINGS_SCOPES.length;
      else next = (index - 1 + SETTINGS_SCOPES.length) % SETTINGS_SCOPES.length;
      const candidate = SETTINGS_SCOPES[next]!;
      const target = candidate === "project" && !projectOpen() ? "global" : candidate;
      chooseScope(target);
      scopeButtons[target].focus();
    });
    scopeButtons[scopeValue] = button;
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

  /** One settings section: its heading and key list. */
  function settingsSection(id: string, headingText: string): { section: HTMLElement; list: HTMLElement } {
    const section = document.createElement("section");
    section.id = id;
    section.setAttribute("aria-labelledby", `${id}-heading`);
    const heading = document.createElement("h3");
    heading.id = `${id}-heading`;
    heading.className = "settings-section-heading";
    heading.textContent = headingText;
    const list = document.createElement("ul");
    list.className = "settings-keys";
    section.append(heading, list);
    return { section, list };
  }

  const { section: settingsPermissions, list: settingsPermissionsList } = settingsSection(
    "settings-permissions",
    "Permissions",
  );
  const { section: settingsConversation, list: settingsConversationList } = settingsSection(
    "settings-conversation",
    "Conversation",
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
  settingsResetButton.textContent = "Reset settings and state…";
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
      const button = scopeButtons[scopeValue];
      const disabled = scopeValue === "project" && !projectOpen();
      button.disabled = disabled;
      button.setAttribute("aria-checked", String(selectedScope === scopeValue));
      button.tabIndex = selectedScope === scopeValue ? 0 : -1;
    }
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

  function settingsKeyLabel(key: SettingsKey): string {
    if (key === "autoApprovePermissions") return "Permission approval";
    if (key === "busySendMode") return "Send while busy";
    if (key === "inactivityWarningSeconds") return "Inactivity warning";
    if (key === "promptHistory") return "Saved messages";
    if (key === "keepUnsent") return "Unsent messages";
    return "Log level";
  }

  function isLogLevel(value: unknown): value is LogLevel {
    return typeof value === "string" && (LOG_LEVELS as readonly string[]).includes(value);
  }

  function formatSettingsValue(key: SettingsKey, value: SettingsValue): string {
    if (key === "autoApprovePermissions") return value === "allowAll" ? "Allow all" : "Ask";
    if (key === "busySendMode") return value === "sendNow" ? "Send now" : "Queue";
    if (key === "promptHistory" || key === "keepUnsent") return value === "off" ? "Off" : "Save";
    if (key === "logLevel") return isLogLevel(value) ? LOG_LEVEL_LABELS[value] : String(value);
    if (value === 0) return "0 seconds (disabled)";
    return typeof value === "number" ? `${value} seconds` : "300 seconds";
  }

  function shippedDefaultLayer(key: SettingsKey): SettingsLayerFacts {
    return {
      value: key === "autoApprovePermissions" ? "ask" : key === "busySendMode" ? "queue" : key === "inactivityWarningSeconds" ? 300 : key === "promptHistory" || key === "keepUnsent" ? "save" : DEFAULT_LOG_LEVEL,
      revision: "",
    };
  }

  function settingsLayerValue(key: SettingsKey, layer: SettingsLayerFacts | undefined): string {
    return layer === undefined ? "not set" : formatSettingsValue(key, layer.value);
  }

  /** The full Default / Global / This project list for the info button. */
  function settingsLayersText(key: SettingsKey, projection: SettingsValueFacts): string {
    return [
      `${SCOPE_LABELS.default}: ${settingsLayerValue(key, shippedDefaultLayer(key))} (shipped)`,
      `${SCOPE_LABELS.global}: ${settingsLayerValue(key, projection.layers.global)}`,
      `${SCOPE_LABELS.project}: ${settingsLayerValue(key, projection.layers.project)}`,
    ].join("\n");
  }

  /** For a scope that stores no value of its own. */
  function inheritedText(key: SettingsKey, scope: SettingsScope, projection: SettingsValueFacts): string {
    const from = (scope === "project" ? projection.layers.global : undefined) ?? shippedDefaultLayer(key);
    return `Not set, inherits ${formatSettingsValue(key, from.value)}`;
  }

  function settingsRowElement(key: SettingsKey): HTMLElement | undefined {
    for (const row of Array.from(settingsList.querySelectorAll<HTMLElement>("li"))) {
      if (row.dataset.key === key) return row;
    }
    return undefined;
  }

  function showSettingsInvalid(key: SettingsKey, message: string): void {
    const row = settingsRowElement(key);
    const target = row?.querySelector<HTMLElement>("[data-role='settings-invalid']");
    if (target === undefined || target === null) return;
    target.textContent = message;
    target.hidden = false;
  }

  function clearSettingsInvalid(key: SettingsKey): void {
    const row = settingsRowElement(key);
    const target = row?.querySelector<HTMLElement>("[data-role='settings-invalid']");
    if (target === undefined || target === null) return;
    target.textContent = "";
    target.hidden = true;
  }

  function paintRowNotice(slot: HTMLElement, key: SettingsKey): void {
    const notice = rowNotices.get(key);
    slot.replaceChildren();
    if (notice === undefined) {
      slot.hidden = true;
      return;
    }
    slot.hidden = false;
    const text = document.createElement("span");
    text.className = "settings-saved-text";
    text.textContent = "Saved";
    const undo = document.createElement("button");
    undo.type = "button";
    undo.className = "settings-undo-link";
    undo.dataset.role = "settings-undo";
    undo.textContent = "Undo";
    undo.setAttribute("aria-label", `Undo ${settingsKeyLabel(key)} save`);
    // Keep focus on a dirty input so this click never doubles as a blur-save.
    undo.addEventListener("mousedown", (event) => event.preventDefault());
    undo.addEventListener("click", () => undoNotice(key));
    slot.append(text, undo);
  }

  function refreshRowNotice(key: SettingsKey): void {
    const slot = settingsRowElement(key)?.querySelector<HTMLElement>("[data-role='settings-row-status']");
    if (slot !== undefined && slot !== null) paintRowNotice(slot, key);
  }

  function clearRowNotice(key: SettingsKey): void {
    const notice = rowNotices.get(key);
    if (notice === undefined) return;
    if (notice.timer !== undefined) clearTimer(notice.timer);
    rowNotices.delete(key);
    refreshRowNotice(key);
  }

  function showRowNotice(key: SettingsKey, scope: SettingsScope, previous: StoredLayer, entryRevision: string | null): void {
    clearRowNotice(key);
    const entry: RowNotice = { scope, previous, entryRevision, timer: undefined };
    rowNotices.set(key, entry);
    entry.timer = setTimer(() => {
      if (rowNotices.get(key) !== entry) return;
      rowNotices.delete(key);
      refreshRowNotice(key);
    }, SAVED_NOTICE_MS);
    refreshRowNotice(key);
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

  function buildSettingsRow(key: SettingsKey, facts: SettingsFacts): HTMLElement {
    const generation = rowGeneration;
    const projection = facts.settings[key];
    const scope = activeScope(key);
    const draft = edits.edit(key, scope);
    const inherited = inheritedText(key, scope, projection);
    const row = document.createElement("li");
    row.className = "settings-row";
    row.dataset.key = key;

    const main = document.createElement("div");
    main.className = "settings-row-main";

    const labelBlock = document.createElement("div");
    labelBlock.className = "settings-row-label";

    const titleLine = document.createElement("div");
    titleLine.className = "settings-row-title";

    const heading = document.createElement("h4");
    heading.className = "settings-key";
    heading.textContent = settingsKeyLabel(key);

    const layersText = settingsLayersText(key, projection);
    const layersDesc = document.createElement("span");
    layersDesc.className = "sr-only";
    layersDesc.id = `settings-layers-${key}`;
    layersDesc.textContent = layersText;

    const info = document.createElement("button");
    info.type = "button";
    info.className = "settings-info acp-icon-btn";
    info.dataset.role = "settings-layers-info";
    info.setAttribute("aria-label", `${settingsKeyLabel(key)} layers`);
    info.setAttribute("aria-describedby", layersDesc.id);
    info.title = layersText;
    info.append(icon("info", 14));

    titleLine.append(heading, info);

    const description = document.createElement("p");
    description.className = "settings-hint";
    description.textContent = SETTINGS_DESCRIPTIONS[key];

    labelBlock.append(titleLine, description, layersDesc);

    const side = document.createElement("div");
    side.className = "settings-row-side";

    let valueInput: HTMLInputElement | HTMLSelectElement;
    const makeSelect = (entries: ReadonlyArray<readonly [string, string]>): HTMLSelectElement => {
      const value = entries.some(([entryValue]) => entryValue === draft?.value) ? draft!.value : "";
      const select = document.createElement("select");
      select.dataset.role = "settings-value";
      if (value === "") {
        // Shown, never chosen: Reset is the way back to it.
        const none = document.createElement("option");
        none.value = "";
        none.textContent = inherited;
        none.disabled = true;
        none.hidden = true;
        select.append(none);
      }
      for (const [entryValue, entryLabel] of entries) {
        const option = document.createElement("option");
        option.value = entryValue;
        option.textContent = entryLabel;
        select.append(option);
      }
      select.value = value;
      return select;
    };
    if (key === "autoApprovePermissions") {
      valueInput = makeSelect([["ask", "Ask"], ["allowAll", "Allow all"]]);
    } else if (key === "busySendMode") {
      valueInput = makeSelect([["queue", "Queue"], ["sendNow", "Send now"]]);
    } else if (key === "promptHistory" || key === "keepUnsent") {
      valueInput = makeSelect([["save", "Save"], ["off", "Off"]]);
    } else if (key === "logLevel") {
      valueInput = makeSelect(
        LOG_LEVELS.map((level) => [level, LOG_LEVEL_LABELS[level]] as const),
      );
    } else {
      const input = document.createElement("input");
      input.type = "text";
      input.inputMode = "numeric";
      input.autocomplete = "off";
      input.dataset.role = "settings-value";
      input.value = draft?.value ?? "";
      input.placeholder = inherited;
      valueInput = input;
    }

    const keyLabel = settingsKeyLabel(key);
    valueInput.setAttribute("aria-label", `${keyLabel} value`);

    const storedLayer = scope === "project" ? projection.layers.project : projection.layers.global;
    const reset = document.createElement("button");
    reset.type = "button";
    reset.className = "settings-reset-link";
    reset.dataset.role = "settings-row-reset";
    reset.textContent = "Reset";
    reset.setAttribute("aria-label", `Reset ${keyLabel} in ${SCOPE_LABELS[scope]}`);
    // Keep focus on a dirty input so this click never doubles as a blur-save.
    reset.addEventListener("mousedown", (event) => event.preventDefault());
    reset.addEventListener("click", () => removeSetting(key));

    const noticeSlot = document.createElement("span");
    noticeSlot.className = "settings-row-notice";
    noticeSlot.dataset.role = "settings-row-status";
    noticeSlot.hidden = true;

    side.append(valueInput);
    if (storedLayer !== undefined) side.append(reset);
    side.append(noticeSlot);

    const invalid = document.createElement("p");
    invalid.dataset.role = "settings-invalid";
    invalid.hidden = true;

    const changed = (): void => {
      edits.change(key, scope, valueInput.value);
      clearSettingsInvalid(key);
      clearRowNotice(key);
    };
    const commitTyped = (): void => {
      if (edits.edit(key, scope)?.state === "typed") submitSetting(key);
    };

    if (key === "inactivityWarningSeconds") {
      valueInput.addEventListener("input", changed);
      valueInput.addEventListener("keydown", (event) => {
        if ((event as KeyboardEvent).key !== "Enter") return;
        event.preventDefault();
        commitTyped();
      });
      valueInput.addEventListener("blur", () => {
        // A broadcast re-render replaces the row; the replaced input's blur
        // is not a user commit and must never post with the stale revision.
        if (generation !== rowGeneration || !valueInput.isConnected) return;
        commitTyped();
      });
    } else {
      valueInput.addEventListener("change", () => {
        const previousValue = edits.edit(key, scope)?.value ?? valueInput.value;
        changed();
        if (submitSetting(key) !== "refused-offline") return;
        const edit = edits.edit(key, scope);
        if (edit !== undefined) edits.takeBack(edit, previousValue);
        valueInput.value = previousValue;
      });
    }

    main.append(labelBlock, side);
    row.append(main);

    // Round 3 polish: shipped defaults need no line; the control already
    // shows the value and the info button lists the layers.
    if (projection.scope !== scope && projection.scope !== "default") {
      const effective = document.createElement("p");
      effective.className = "settings-effective";
      effective.dataset.role = "settings-effective";
      effective.textContent = `Effective: ${formatSettingsValue(key, projection.value)} (from ${SCOPE_LABELS[projection.scope]})`;
      row.append(effective);
    }
    row.append(invalid);
    if (rowNotices.has(key)) paintRowNotice(noticeSlot, key);
    return row;
  }

  type SettingsFocus = {
    key: SettingsKey;
    role: string;
    selectionStart?: number;
    selectionEnd?: number;
  };

  /** The focused control inside a settings row, so a rebuild can restore it. */
  function captureSettingsFocus(): SettingsFocus | null {
    const active = document.activeElement as HTMLElement | null;
    if (settingsPanel.hidden || active === null || active === undefined || !settingsList.contains(active)) return null;
    let key: string | undefined;
    let role: string | undefined;
    let node: HTMLElement | null = active;
    while (node !== null && node !== settingsList) {
      if (role === undefined && node.dataset.role !== undefined && node.dataset.role !== "") role = node.dataset.role;
      if (key === undefined && node.dataset.key !== undefined && node.dataset.key !== "") key = node.dataset.key;
      node = node.parentElement;
    }
    if (key === undefined || role === undefined || !isSettingsKey(key)) return null;
    const snapshot: SettingsFocus = { key, role };
    const selectable = active as unknown as { selectionStart?: unknown; selectionEnd?: unknown };
    if (typeof selectable.selectionStart === "number" && typeof selectable.selectionEnd === "number") {
      snapshot.selectionStart = selectable.selectionStart;
      snapshot.selectionEnd = selectable.selectionEnd;
    }
    return snapshot;
  }

  function restoreSettingsFocus(snapshot: SettingsFocus | null): void {
    if (snapshot === null) return;
    const row = settingsRowElement(snapshot.key);
    if (row === undefined) return;
    let target: HTMLElement | null = null;
    for (const candidate of Array.from(row.querySelectorAll<HTMLElement>("[data-role]"))) {
      if (candidate.dataset.role === snapshot.role) { target = candidate; break; }
    }
    // A vanished control (Reset after removal, Undo after save) is not recreated.
    if (target === null) return;
    target.focus();
    if (snapshot.selectionStart !== undefined && snapshot.selectionEnd !== undefined) {
      const input = target as HTMLInputElement;
      if (typeof input.setSelectionRange === "function") {
        input.setSelectionRange(snapshot.selectionStart, snapshot.selectionEnd);
      }
    }
  }

  function renderSettings(): void {
    const focus = captureSettingsFocus();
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
      restoreSettingsFocus(focus);
      return;
    }
    settingsEmpty.hidden = true;
    settingsPermissions.hidden = false;
    settingsConversation.hidden = false;
    const logLevelFacts = facts.settings.logLevel;
    settingsLogging.hidden = logLevelFacts === undefined;
    settingsPermissionsList.append(buildSettingsRow("autoApprovePermissions", facts));
    settingsConversationList.append(buildSettingsRow("busySendMode", facts), buildSettingsRow("inactivityWarningSeconds", facts));
    if (facts.settings.promptHistory !== undefined) settingsConversationList.append(buildSettingsRow("promptHistory", facts));
    if (facts.settings.keepUnsent !== undefined) settingsConversationList.append(buildSettingsRow("keepUnsent", facts));
    if (logLevelFacts !== undefined) settingsLoggingList.append(buildSettingsRow("logLevel", facts));
    restoreSettingsFocus(focus);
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

  /** The editor refuses invalid input before any persistence; the same
   * bounds as the authority chain (integer seconds in [0, 86400]). */
  function parseLogLevelDraft(raw: string): { ok: true; value: LogLevel } | { ok: false; message: string } {
    if (isLogLevel(raw)) return { ok: true, value: raw };
    return { ok: false, message: `Refused: log level must be one of ${LOG_LEVELS.join(", ")}.` };
  }

  function parseInactivityDraft(raw: string): { ok: true; value: number } | { ok: false; message: string } {
    const trimmed = raw.trim();
    if (!/^\d+$/.test(trimmed)) {
      return { ok: false, message: "Refused: inactivity seconds must be a whole number between 0 and 86400 (0 disables)." };
    }
    const value = Number(trimmed);
    if (!Number.isSafeInteger(value) || value > MAX_INACTIVITY_WARNING_SECONDS) {
      return { ok: false, message: `Refused: inactivity seconds must be between 0 and ${MAX_INACTIVITY_WARNING_SECONDS} (0 disables).` };
    }
    return { ok: true, value };
  }

  function parseSettingDraft(key: SettingsKey, raw: string): { ok: true; value: SettingsValue } | { ok: false; message: string } {
    if (key === "inactivityWarningSeconds") return parseInactivityDraft(raw);
    if (key === "logLevel") return parseLogLevelDraft(raw);
    if (key === "promptHistory" || key === "keepUnsent") return { ok: true, value: raw === "off" ? "off" : "save" };
    if (key === "busySendMode") return { ok: true, value: raw === "sendNow" ? "sendNow" : "queue" };
    return { ok: true, value: raw === "allowAll" ? "allowAll" : "ask" };
  }

  type SubmitOptions = {
    scope?: SettingsScope;
    expectedRevision?: string | null;
    origin?: SettingsRequest["origin"];
    value?: string;
  };

  type CommitOutcome = "sent" | "refused-offline" | "skipped";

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
    if (!ctx.connectionIsLive()) {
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
    if (!ctx.connectionIsLive()) {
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
    const scopeLabel = conflict.scope === "project" ? "This project" : "Global";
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
      ? "Retry removal with the current revision"
      : "Apply mine with current revision";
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
    useCurrent.textContent = "Use current";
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
  const frames = frameTable("early", {
    "settings/management": (message) => {
      const selection = ctx.session.selection;
      const facts = rememberSettingsFacts(message);
      const isCurrent = settingsFactsKeyOf(message.projectId) === settingsFactsKeyOf(selection.kind === "present" ? selection.projectId : undefined);
      if (isCurrent) {
        edits.sync(facts);
        renderSettings();
      }
    },
    "settings/effective": (message) => {
      const selection = ctx.session.selection;
      // A foreign project's snapshot never rewrites this view or draft.
      if (selection.kind === "present" && message.projectId !== selection.projectId) return;
      if (selection.kind !== "present") return;
      const facts = rememberSettingsFacts(message);
      edits.sync(facts);
      renderSettings();
      const overtaken = (message.changed.length === 0 ? SETTINGS_KEYS : message.changed)
        .filter(key => edits.hasUnsaved(key) && !edits.takeOwnEcho(key, facts));
      if (overtaken.length > 0) showSettingsChangedNotice(overtaken);
    },
    "permission-rules": (message) => permissionRules.receive(message),
    "settings/saved": (message) => {
      const { key, entryRevision: revision } = message;
      setSettingsStatus(`Saved ${settingsKeyLabel(key)}.`, "saved");
      const { request, next } = edits.confirmed(key, revision);
      if (request?.origin === "user") showRowNotice(key, request.scope, request.previous, revision);
      hideSettingsConflict();
      ctx.postToHost({ command: "settings/read" });
      for (const edit of next) submitSetting(edit.key, { scope: edit.scope });
    },
    "settings/removed": (message) => {
      const { key } = message;
      setSettingsStatus(`Removed the ${settingsKeyLabel(key)} value.`, "removed");
      edits.confirmed(key, null);
      hideSettingsConflict();
      ctx.postToHost({ command: "settings/read" });
    },
    "settings/rejected": (message) => {
      const { key, operation, reason, scope } = message;
      edits.refused(key);
      if (reason === "stale" || reason === "not-found") {
        renderSettingsConflict({
          operation,
          key,
          scope,
          entryRevision: message.entryRevision,
          current: message.current,
          reason,
        });
        setSettingsStatus(operation === "remove" ? "Not removed — the setting changed in another tab." : "Not saved — the setting changed in another tab.", "stale");
      } else {
        const diagnostic = message.diagnostic === undefined ? "" : ` (${message.diagnostic})`;
        setSettingsStatus(`Refused: ${reason}${diagnostic}.`, "refused");
      }
    },
  } satisfies FrameHandlers<SettingsFrame["t"] | "permission-rules">);

  function mount(): void {
    ctx.drawerHome.append(settingsShell);
    shell.registerDrawer("settings", "Settings", settingsShell);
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
    return !settingsPanel.hidden;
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
