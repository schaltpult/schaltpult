// 8F4: the settings drawer out of main.ts. The moved bodies are the
// pre-split text; only module-scope reads became `ctx.*`. No module-scope
// mutable state.

import { GLOBAL_FACTS_KEY } from "../globalFacts.js";
import { framesOf, type ShellFrameHandler } from "../../client/frameHandler.js";
import { SCOPE_LABELS } from "../../presentation/scopeLabels.js";
import type { ShellController } from "../shell.js";
import { renderStatusChip } from "../statusChip.js";
import type { ViewSessionState } from "../../client/viewSessionState.js";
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
  
  readonly session: Pick<ViewSessionState, "selection">;postToHost(message: Record<string, unknown>): void;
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
  handleMessage(message: Record<string, unknown>): void;
  readonly frames: ReadonlyMap<string, ShellFrameHandler>;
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

  type SettingsValue = "ask" | "allowAll" | "queue" | "sendNow" | "save" | "off" | number | LogLevel;
  type SettingsLayerFacts = { value: SettingsValue; revision: string };
  type SettingsValueFacts = {
    value: SettingsValue;
    scope: "default" | "global" | "project";
    entryRevision: string | null;
    layers: { global?: SettingsLayerFacts; project?: SettingsLayerFacts };
  };
  type SettingsFacts = { revision: string; settings: Record<SettingsKey, SettingsValueFacts> };

  const settingsFacts = new Map<string, SettingsFacts>();

  /** The CAS basis and unfinished edit for one key. Captured when the
   * view read the facts; a broadcast never silently advances it. */
  type SettingsDraft = {
    value: string;
    revisions: { global: string | null; project: string | null };
    /** Not overwritten by broadcasts while true. */
    dirty: boolean;
    /** A number-input edit not yet submitted by Enter or blur. */
    savePending: boolean;
    /** Bumped on every user edit; a save reply compares it for a newer draft. */
    editSeq: number;
    /** The scope of a commit made while a save was in flight; sent after the reply. */
    commitAfterSave?: "global" | "project";
  };
  const settingsDrafts = new Map<SettingsKey, SettingsDraft>();

  type SettingsConflict = {
    operation: "save" | "remove";
    key: SettingsKey;
    scope: "global" | "project";
    entryRevision: string | null;
    current: unknown;
    reason: string;
  };
  /** One submit per key until the authority answers. */
  const settingsInFlight = new Set<SettingsKey>();

  /** What a scope stored before the save: Undo restores it or removes it. */
  type StoredLayer = { present: false } | { present: true; value: SettingsValue };

  type PendingMutation = {
    scope: "global" | "project";
    previous: StoredLayer;
    origin: "user" | "undo" | "conflict";
    /** Draft edit counter when a save was sent. */
    editSeq?: number;
  };
  const pendingSaves = new Map<SettingsKey, PendingMutation>();
  const pendingRemoves = new Map<SettingsKey, PendingMutation>();
  /** A save that answered a newer local draft: its own broadcast carries this
   * revision and must not raise the changed-in-another-tab notice. */
  const ownSavedRevisions = new Map<SettingsKey, { scope: "global" | "project"; revision: string | null }>();

  type RowNotice = {
    scope: "global" | "project";
    previous: StoredLayer;
    entryRevision: string | null;
    timer: unknown;
  };
  const rowNotices = new Map<SettingsKey, RowNotice>();

  /** The one layer every row writes to; reset on each drawer open. */
  let selectedScope: "global" | "project" = "global";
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

  const scopeOrder = ["global", "project"] as const;
  const scopeButtons = {} as Record<"global" | "project", HTMLButtonElement>;
  for (const [index, scopeValue] of scopeOrder.entries()) {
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
      else if (key === "End") next = scopeOrder.length - 1;
      else if (key === "ArrowRight" || key === "ArrowDown") next = (index + 1) % scopeOrder.length;
      else next = (index - 1 + scopeOrder.length) % scopeOrder.length;
      const candidate = scopeOrder[next]!;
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
  function activeScope(key?: SettingsKey): "global" | "project" {
    if (selectedScope === "project" && projectOpen() && (key === undefined || settingAllowsScope(key, "project"))) {
      return "project";
    }
    return "global";
  }

  function chooseScope(scope: "global" | "project"): void {
    if (scope === "project" && !projectOpen()) return;
    if (selectedScope === scope) return;
    selectedScope = scope;
    syncScopeSwitch();
    renderSettings();
  }

  function syncScopeSwitch(): void {
    if (selectedScope === "project" && !projectOpen()) selectedScope = "global";
    for (const scopeValue of scopeOrder) {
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

  function syncSettingsDrafts(facts: SettingsFacts): void {
    for (const key of SETTINGS_KEYS) {
      const projection = facts.settings[key];
      if (projection === undefined) continue;
      const existing = settingsDrafts.get(key);
      if (existing !== undefined && existing.dirty) continue;
      settingsDrafts.set(key, {
        value: String(projection.value),
        revisions: {
          global: projection.layers.global?.revision ?? null,
          project: projection.layers.project?.revision ?? null,
        },
        dirty: false,
        savePending: false,
        editSeq: 0,
      });
    }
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

  function showRowNotice(key: SettingsKey, scope: "global" | "project", previous: StoredLayer, entryRevision: string | null): void {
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
    const draft = settingsDrafts.get(key);
    const scope = activeScope(key);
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
    const makeSelect = (entries: ReadonlyArray<readonly [string, string]>, value: string): HTMLSelectElement => {
      const select = document.createElement("select");
      select.dataset.role = "settings-value";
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
      valueInput = makeSelect([["ask", "Ask"], ["allowAll", "Allow all"]], draft?.value === "allowAll" ? "allowAll" : "ask");
    } else if (key === "busySendMode") {
      valueInput = makeSelect([["queue", "Queue"], ["sendNow", "Send now"]], draft?.value === "sendNow" ? "sendNow" : "queue");
    } else if (key === "promptHistory" || key === "keepUnsent") {
      valueInput = makeSelect([["save", "Save"], ["off", "Off"]], draft?.value === "off" ? "off" : "save");
    } else if (key === "logLevel") {
      valueInput = makeSelect(
        LOG_LEVELS.map((level) => [level, LOG_LEVEL_LABELS[level]] as const),
        isLogLevel(draft?.value) ? draft!.value : DEFAULT_LOG_LEVEL,
      );
    } else {
      const input = document.createElement("input");
      input.type = "text";
      input.inputMode = "numeric";
      input.autocomplete = "off";
      input.dataset.role = "settings-value";
      input.value = draft?.value ?? "300";
      input.placeholder = "seconds";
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

    const updateDraftValue = (): void => {
      const currentDraft = settingsDrafts.get(key);
      if (currentDraft !== undefined) currentDraft.value = valueInput.value;
    };
    const markDirty = (): void => {
      const currentDraft = settingsDrafts.get(key);
      if (currentDraft !== undefined) {
        currentDraft.editSeq += 1;
        currentDraft.dirty = true;
        currentDraft.savePending = true;
        currentDraft.commitAfterSave = undefined;
      }
      clearSettingsInvalid(key);
      clearRowNotice(key);
    };

    const numeric = key === "inactivityWarningSeconds";
    if (numeric) {
      valueInput.addEventListener("input", () => {
        updateDraftValue();
        markDirty();
      });
      valueInput.addEventListener("keydown", (event) => {
        if ((event as KeyboardEvent).key !== "Enter") return;
        event.preventDefault();
        if (settingsDrafts.get(key)?.savePending === true) submitSetting(key);
      });
      valueInput.addEventListener("blur", () => {
        // A broadcast re-render replaces the row; the replaced input's blur
        // is not a user commit and must never post with the stale revision.
        if (generation !== rowGeneration || !valueInput.isConnected) return;
        if (settingsDrafts.get(key)?.savePending === true) submitSetting(key);
      });
    } else {
      valueInput.addEventListener("change", () => {
        const previousValue = settingsDrafts.get(key)?.value ?? valueInput.value;
        updateDraftValue();
        markDirty();
        if (submitSetting(key) === "refused-offline") {
          const current = settingsDrafts.get(key);
          if (current !== undefined) {
            current.value = previousValue;
            current.dirty = false;
            current.savePending = false;
          }
          valueInput.value = previousValue;
        }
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
      // Only the keys named by this notice are reset; an unrelated dirty draft
      // survives.
      syncDraftsClearing(settingsNoticeKeys);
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
    scope?: "global" | "project";
    expectedRevision?: string | null;
    origin?: "user" | "undo" | "conflict";
    value?: string;
  };

  type CommitOutcome = "sent" | "refused-offline" | "skipped";

  /** Clear the edit flags of `keys`, then rebuild drafts from the current
   * facts. Other dirty drafts survive the sync. */
  function syncDraftsClearing(keys: readonly SettingsKey[]): void {
    for (const key of keys) {
      const draft = settingsDrafts.get(key);
      if (draft !== undefined) {
        draft.dirty = false;
        draft.savePending = false;
      }
    }
    const facts = currentSettingsFacts();
    if (facts !== undefined) syncSettingsDrafts(facts);
  }

  function refuseOfflineText(operation: "save" | "remove"): string {
    return operation === "remove"
      ? "Refused: reconnecting — nothing was removed."
      : "Refused: reconnecting — the change was not saved.";
  }

  function submitSetting(key: SettingsKey, opts: SubmitOptions = {}): CommitOutcome {
    const draft = settingsDrafts.get(key);
    if (draft === undefined) return "skipped";
    if (settingsInFlight.has(key)) {
      if (opts.origin === undefined && draft.savePending) draft.commitAfterSave = activeScope(key);
      return "skipped";
    }
    if (!ctx.connectionIsLive()) {
      setSettingsStatus(refuseOfflineText("save"), "refused");
      return "refused-offline";
    }
    const scope: "global" | "project" = opts.scope !== undefined && settingAllowsScope(key, opts.scope)
      ? opts.scope
      : activeScope(key);
    if (scope === "project" && ctx.session.selection.kind !== "present") {
      setSettingsStatus("Refused: select a project before saving a project override.", "refused");
      return "skipped";
    }
    const parsed = parseSettingDraft(key, opts.value ?? draft.value);
    if (!parsed.ok) {
      showSettingsInvalid(key, parsed.message);
      setSettingsStatus("Refused: fix the highlighted value.", "refused");
      return "skipped";
    }
    const value = parsed.value;
    draft.savePending = false;
    draft.commitAfterSave = undefined;
    const expectedRevision = opts.expectedRevision !== undefined
      ? opts.expectedRevision
      : scope === "project" ? draft.revisions.project : draft.revisions.global;
    const projection = currentSettingsFacts()?.settings[key];
    const layer = scope === "project" ? projection?.layers.project : projection?.layers.global;
    const previous: StoredLayer = layer === undefined ? { present: false } : { present: true, value: layer.value };
    pendingSaves.set(key, { scope, previous, origin: opts.origin ?? "user", editSeq: draft.editSeq });
    settingsInFlight.add(key);
    setSettingsStatus("Saving…", "pending");
    ctx.postToHost({ command: "settings/save", scope, key, value, expectedRevision });
    if (!settingsInFlight.has(key)) return "refused-offline";
    clearRowNotice(key);
    return "sent";
  }

  type RemoveOptions = {
    scope?: "global" | "project";
    expectedRevision?: string | null;
    origin?: "user" | "undo" | "conflict";
  };

  /** A removal deletes the layer entry (inherit/default). It is never a write
   * of 0 or of any other value — the clear-control cannot disable implicitly. */
  function removeSetting(key: SettingsKey, opts: RemoveOptions = {}): CommitOutcome {
    if (settingsInFlight.has(key)) return "skipped";
    const draft = settingsDrafts.get(key);
    if (draft === undefined) return "skipped";
    if (!ctx.connectionIsLive()) {
      setSettingsStatus(refuseOfflineText("remove"), "refused");
      return "refused-offline";
    }
    const scope: "global" | "project" = opts.scope !== undefined && settingAllowsScope(key, opts.scope)
      ? opts.scope
      : activeScope(key);
    if (scope === "project" && ctx.session.selection.kind !== "present") {
      setSettingsStatus("Refused: select a project before removing a project override.", "refused");
      return "skipped";
    }
    const expectedRevision = opts.expectedRevision !== undefined
      ? opts.expectedRevision
      : scope === "project" ? draft.revisions.project : draft.revisions.global;
    if (expectedRevision === null) {
      setSettingsStatus("Nothing to remove — that scope has no stored value.", "refused");
      return "skipped";
    }
    pendingRemoves.set(key, { scope, previous: { present: false }, origin: opts.origin ?? "user" });
    settingsInFlight.add(key);
    setSettingsStatus("Removing…", "pending");
    ctx.postToHost({ command: "settings/remove", scope, key, expectedRevision });
    if (!settingsInFlight.has(key)) return "refused-offline";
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
      // can be newer than the facts this page holds. syncSettingsDrafts
      // replaces the draft object, so read it again after the sync.
      syncDraftsClearing([conflict.key]);
      const draft = settingsDrafts.get(conflict.key);
      if (draft !== undefined) {
        if (conflict.current !== null && conflict.current !== undefined) draft.value = String(conflict.current);
        draft.revisions[conflict.scope] = conflict.entryRevision;
      }
      hideSettingsConflict();
      settingsNotice.hidden = true;
      renderSettings();
      setSettingsStatus("Using the current value.", "current");
    });
    settingsConflict.append(heading, detail, revision, applyMine, useCurrent);
    settingsConflict.hidden = false;
  }

  function rememberSettingsFacts(projectId: unknown, message: Record<string, unknown>): SettingsFacts | undefined {
    const raw = message.settings;
    if (raw === null || typeof raw !== "object") return undefined;
    const facts: SettingsFacts = {
      revision: typeof message.revision === "string" ? message.revision : "",
      settings: raw as Record<SettingsKey, SettingsValueFacts>,
    };
    settingsFacts.set(settingsFactsKeyOf(projectId), facts);
    return facts;
  }

  function isOwnSavedChange(key: SettingsKey, facts: SettingsFacts): boolean {
    const own = ownSavedRevisions.get(key);
    if (own === undefined) return false;
    ownSavedRevisions.delete(key);
    const layer = facts.settings[key]?.layers[own.scope];
    return own.revision !== null && layer !== undefined && layer.revision === own.revision;
  }

  /** Frames by `t`; each frame type has exactly one handler. */
  const settingsFrameHandlers = new Map<string, (message: Record<string, unknown>) => void>([
    ["settings/management", (message) => {
      const selection = ctx.session.selection;
      const facts = rememberSettingsFacts(message.projectId, message);
      if (facts === undefined) return;
      const isCurrent = settingsFactsKeyOf(message.projectId) === settingsFactsKeyOf(selection.kind === "present" ? selection.projectId : undefined);
      if (isCurrent) {
        syncSettingsDrafts(facts);
        renderSettings();
      }
      return;
    }],
    ["settings/effective", (message) => {
      const selection = ctx.session.selection;
      const projectId = message.projectId;
      if (typeof projectId !== "string") return;
      // A foreign project's snapshot never rewrites this view or draft.
      if (selection.kind === "present" && projectId !== selection.projectId) return;
      if (selection.kind !== "present") return;
      const facts = rememberSettingsFacts(projectId, message);
      if (facts === undefined) return;
      syncSettingsDrafts(facts);
      renderSettings();
      const changed = Array.isArray(message.changed)
        ? message.changed.filter((key): key is SettingsKey => typeof key === "string" && isSettingsKey(key))
        : [];
      const dirtyKeys = changed.length === 0
        ? [...settingsDrafts.entries()].filter(([, draft]) => draft.dirty).map(([key]) => key)
        : changed.filter(key => settingsDrafts.get(key)?.dirty === true);
      const dirtyChanged = dirtyKeys.filter(key => !isOwnSavedChange(key, facts));
      if (dirtyChanged.length > 0) showSettingsChangedNotice(dirtyChanged);
      return;
    }],
    ["permission-rules", (message) => permissionRules.receive(message)],
    ["settings/saved", (message) => {
      const key = typeof message.key === "string" && isSettingsKey(message.key) ? message.key : undefined;
      setSettingsStatus(key === undefined ? "Saved." : `Saved ${settingsKeyLabel(key)}.`, "saved");
      if (key === undefined) {
        for (const draft of settingsDrafts.values()) { draft.dirty = false; draft.savePending = false; }
        settingsInFlight.clear();
        pendingSaves.clear();
        pendingRemoves.clear();
        ownSavedRevisions.clear();
      } else {
        const draft = settingsDrafts.get(key);
        const pending = pendingSaves.get(key);
        pendingSaves.delete(key);
        settingsInFlight.delete(key);
        pendingRemoves.delete(key);
        const entryRevision = typeof message.entryRevision === "string" ? message.entryRevision : null;
        if (draft !== undefined) {
          if (pending !== undefined && pending.editSeq !== undefined && draft.editSeq !== pending.editSeq) {
            draft.revisions[pending.scope] = entryRevision;
            ownSavedRevisions.set(key, { scope: pending.scope, revision: entryRevision });
          } else {
            draft.dirty = false;
            draft.savePending = false;
          }
        }
        if (pending !== undefined && pending.origin === "user") {
          showRowNotice(key, pending.scope, pending.previous, entryRevision);
        }
      }
      hideSettingsConflict();
      ctx.postToHost({ command: "settings/read" });
      const commitScope = key === undefined ? undefined : settingsDrafts.get(key)?.commitAfterSave;
      if (key !== undefined && commitScope !== undefined) submitSetting(key, { scope: commitScope });
      return;
    }],
    ["settings/removed", (message) => {
      const key = typeof message.key === "string" && isSettingsKey(message.key) ? message.key : undefined;
      setSettingsStatus(key === undefined ? "Removed." : `Removed the ${settingsKeyLabel(key)} value.`, "removed");
      if (key === undefined) {
        for (const draft of settingsDrafts.values()) { draft.dirty = false; draft.savePending = false; }
        settingsInFlight.clear();
        pendingSaves.clear();
        pendingRemoves.clear();
        ownSavedRevisions.clear();
      } else {
        const draft = settingsDrafts.get(key);
        if (draft !== undefined) { draft.dirty = false; draft.savePending = false; }
        settingsInFlight.delete(key);
        pendingSaves.delete(key);
        pendingRemoves.delete(key);
        ownSavedRevisions.delete(key);
      }
      hideSettingsConflict();
      ctx.postToHost({ command: "settings/read" });
      return;
    }],
    ["settings/rejected", (message) => {
      const key = typeof message.key === "string" && isSettingsKey(message.key) ? message.key : undefined;
      if (key === undefined) {
        settingsInFlight.clear();
        pendingSaves.clear();
        pendingRemoves.clear();
      } else {
        settingsInFlight.delete(key);
        pendingSaves.delete(key);
        pendingRemoves.delete(key);
      }
      const operation = message.operation === "remove" ? "remove" : "save";
      const reason = typeof message.reason === "string" ? message.reason : "rejected";
      const scope = message.scope === "project" ? "project" : "global";
      if (key === undefined) {
        setSettingsStatus(`Refused: ${reason}.`, "refused");
        return;
      }
      if (reason === "stale" || reason === "not-found") {
        renderSettingsConflict({
          operation,
          key,
          scope,
          entryRevision: typeof message.entryRevision === "string" ? message.entryRevision : null,
          current: message.current,
          reason,
        });
        setSettingsStatus(operation === "remove" ? "Not removed — the setting changed in another tab." : "Not saved — the setting changed in another tab.", "stale");
      } else {
        const diagnostic = typeof message.diagnostic === "string" ? ` (${message.diagnostic})` : "";
        setSettingsStatus(`Refused: ${reason}${diagnostic}.`, "refused");
      }
      return;
    }],
  ]);

  function handleSettingsMessage(message: Record<string, unknown>): void {
    settingsFrameHandlers.get(String(message.t))?.(message);
  }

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
    if (facts !== undefined) syncSettingsDrafts(facts);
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
    settingsInFlight.clear();
    pendingSaves.clear();
    pendingRemoves.clear();
    ownSavedRevisions.clear();
    // A reopened drawer must render server facts, not an edit whose save died
    // with the socket; a fresh edit marks dirty again.
    for (const draft of settingsDrafts.values()) {
      draft.dirty = false;
      draft.savePending = false;
    }
    if (settingsStatus.dataset.result === "pending") setSettingsStatus("", "");
  }

  function refuseOffline(message: Record<string, unknown>): void {
    const operation = message.command === "settings/remove" ? "remove" : "save";
    const key = typeof message.key === "string" && isSettingsKey(message.key) ? message.key : undefined;
    if (key === undefined) {
      settingsInFlight.clear();
      pendingSaves.clear();
      pendingRemoves.clear();
      ownSavedRevisions.clear();
    } else {
      settingsInFlight.delete(key);
      pendingSaves.delete(key);
      pendingRemoves.delete(key);
      ownSavedRevisions.delete(key);
    }
    for (const candidate of key === undefined ? SETTINGS_KEYS : [key]) {
      const draft = settingsDrafts.get(candidate);
      if (draft === undefined) continue;
      // The write never reached the host: the edit stays unsaved, never in flight.
      if (operation === "save") draft.dirty = true;
      draft.savePending = false;
    }
    setSettingsStatus(refuseOfflineText(operation), "refused");
  }

  const frames: ReadonlyMap<string, ShellFrameHandler> = framesOf(
    "early",
    handleSettingsMessage,
    ["settings/management", "settings/effective", "settings/saved", "settings/removed", "settings/rejected", "permission-rules"],
  );

  return {
    mount,
    handleMessage: handleSettingsMessage,
    frames,
    open,
    close,
    isOpen,
    hasUnsavedEdits: () => [...settingsDrafts.values()].some(draft => draft.dirty),
    requestRead,
    setAuthorized,
    resetTransient,
    refuseOffline,
    settingsShell,
  };
}
